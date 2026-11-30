-- ─────────────────────────────────────────────────────────────────────────────
-- S6 · Enlaces de compartición (F-054, F-055, RF-027, T-P02)
--
-- Un enlace es un token portador: quien lo tiene puede unirse al proyecto con
-- el rol del enlace. Por eso:
--
--  · El token son 256 bits del CSPRNG y aquí solo se guarda su SHA-256.
--  · Solo el propietario ve, crea y revoca los enlaces de su proyecto (RLS).
--    Nadie más, tampoco quien canjea, puede leer esta tabla.
--  · Como mucho hay un enlace sin revocar por proyecto; regenerar revoca el
--    anterior en la misma transacción.
--  · El rol del enlace nunca es «owner» (T-A11).
--  · El canje lo valida PostgreSQL: la función share_link_claim() comprueba el
--    token, la caducidad y el límite de usos con la fila bloqueada, y cuenta el
--    uso. El alta en project_members sigue el mismo camino que una invitación:
--    la inserta la API bajo RLS y la política solo la admite si hay un canje
--    válido de ese mismo enlace, para ese proyecto y rol, en esta transacción.
--  · Revocar un enlace no expulsa a quien ya se unió: el propietario gestiona
--    a esas personas en la lista de colaboradores.
--
-- Reversión: restaurar members_insert tal como la dejó s1, DROP de las tres
-- funciones de este archivo, DROP TABLE share_links y DROP ROLE
-- securtex_share_links. Los miembros que entraron por enlace se conservan.
-- ─────────────────────────────────────────────────────────────────────────────

-- CreateTable
CREATE TABLE "share_links" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "project_id" UUID NOT NULL,
    "token_hash" BYTEA NOT NULL,
    "role" "project_role" NOT NULL,
    "created_by" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3),
    "max_uses" INTEGER,
    "use_count" INTEGER NOT NULL DEFAULT 0,
    "last_used_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "share_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "share_links_token_hash_len" CHECK (octet_length("token_hash") = 32),
    CONSTRAINT "share_links_role_not_owner" CHECK ("role" <> 'owner'),
    CONSTRAINT "share_links_uses" CHECK (
      "use_count" >= 0 AND ("max_uses" IS NULL OR ("max_uses" > 0 AND "use_count" <= "max_uses"))
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "share_links_token_hash_key" ON "share_links"("token_hash");
CREATE INDEX "share_links_project_id_idx" ON "share_links"("project_id");
-- Un único enlace sin revocar por proyecto (Prisma no expresa índices parciales).
CREATE UNIQUE INDEX "share_links_one_open_per_project" ON "share_links"("project_id") WHERE "revoked_at" IS NULL;

-- AddForeignKey
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ───────────────────────────── RLS · rol securtex_app ─────────────────────────────

ALTER TABLE "share_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "share_links" FORCE  ROW LEVEL SECURITY;

-- Sin DELETE: el historial de enlaces se conserva hasta el borrado del proyecto.
-- Solo se puede revocar: ni el token, ni el rol, ni el contador son modificables.
-- La API escribe el hash al crear el enlace, pero no puede volver a leerlo.
GRANT INSERT ON "share_links" TO securtex_app;
GRANT SELECT ("id", "project_id", "role", "created_by", "expires_at", "max_uses", "use_count",
              "last_used_at", "revoked_at", "created_at", "updated_at") ON "share_links" TO securtex_app;
GRANT UPDATE ("revoked_at", "updated_at") ON "share_links" TO securtex_app;

CREATE POLICY share_links_owner_select ON "share_links" FOR SELECT TO securtex_app
  USING (app_is_project_owner("project_id"));
CREATE POLICY share_links_owner_insert ON "share_links" FOR INSERT TO securtex_app
  WITH CHECK (
    app_is_project_owner("project_id") AND "created_by" = app_current_user()
    AND "role" <> 'owner' AND "use_count" = 0 AND "revoked_at" IS NULL
  );
-- Un enlace revocado no se puede reactivar.
CREATE POLICY share_links_owner_update ON "share_links" FOR UPDATE TO securtex_app
  USING      (app_is_project_owner("project_id") AND "revoked_at" IS NULL)
  WITH CHECK (app_is_project_owner("project_id") AND "revoked_at" IS NOT NULL);

-- ───────────────────────────── Canje ─────────────────────────────
-- Las funciones pertenecen a un rol propio sin inicio de sesión: el helper de
-- RLS de s1 sigue siendo de solo lectura.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'securtex_share_links') THEN
    CREATE ROLE securtex_share_links NOLOGIN BYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO securtex_share_links;
GRANT SELECT ("id", "project_id", "token_hash", "role", "created_by", "expires_at", "max_uses", "use_count", "revoked_at")
  ON "share_links" TO securtex_share_links;
GRANT UPDATE ("use_count", "last_used_at") ON "share_links" TO securtex_share_links;
GRANT SELECT ("id", "status", "email_verified_at") ON "users" TO securtex_share_links;
GRANT SELECT ("id", "trashed_at", "confidential") ON "projects" TO securtex_share_links;
GRANT SELECT ("project_id", "user_id", "revoked_at") ON "project_members" TO securtex_share_links;

/**
 * Hash del token que presenta la persona en esta transacción. La API lo fija
 * con set_config('app.share_token_hash', <hex>, true) y nunca el token en
 * claro, que así no llega a PostgreSQL ni a sus registros.
 */
CREATE FUNCTION app_share_token_hash() RETURNS bytea
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN current_setting('app.share_token_hash', true) ~ '^[0-9a-f]{64}$'
    THEN decode(current_setting('app.share_token_hash', true), 'hex')
  END
$$;

/**
 * Canjea el enlace del token de la transacción para el usuario actual.
 *
 * Sin filas: el token no existe, está revocado, caducado o agotado, el
 * proyecto está en la papelera o es confidencial (F-268), o la cuenta no
 * está verificada. Siempre la
 * misma respuesta: no sirve para distinguir un caso de otro (T-P02).
 *
 * outcome:
 *  · claimed — se cuenta un uso y se autoriza el alta en project_members
 *              para este proyecto y rol, solo en esta transacción.
 *  · member  — ya es miembro: no se gasta ningún uso ni cambia su rol.
 *  · revoked — el propietario le retiró el acceso: el enlace no lo deshace.
 */
CREATE FUNCTION share_link_claim()
RETURNS TABLE (project_id uuid, role project_role, granted_by uuid, outcome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user   uuid := app_current_user();
  v_link   RECORD;
  v_member RECORD;
BEGIN
  IF v_user IS NULL OR NOT EXISTS (
    SELECT 1 FROM "users" u WHERE u."id" = v_user AND u."status" = 'active' AND u."email_verified_at" IS NOT NULL
  ) THEN
    RETURN;
  END IF;

  -- FOR UPDATE serializa los canjes simultáneos del mismo enlace: el límite
  -- de usos no se puede superar con peticiones en paralelo.
  SELECT l."id", l."project_id", l."role", l."created_by", l."max_uses", l."use_count" INTO v_link
  FROM "share_links" l
  WHERE l."token_hash" = app_share_token_hash()
    AND l."revoked_at" IS NULL
    AND (l."expires_at" IS NULL OR l."expires_at" > now())
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF EXISTS (
    SELECT 1 FROM "projects" p WHERE p."id" = v_link."project_id" AND (p."trashed_at" IS NOT NULL OR p."confidential")
  ) THEN
    RETURN;
  END IF;

  SELECT m."revoked_at" INTO v_member
  FROM "project_members" m WHERE m."project_id" = v_link."project_id" AND m."user_id" = v_user;
  IF FOUND THEN
    RETURN QUERY SELECT v_link."project_id", v_link."role", v_link."created_by",
      CASE WHEN v_member."revoked_at" IS NULL THEN 'member' ELSE 'revoked' END;
    RETURN;
  END IF;

  IF v_link."max_uses" IS NOT NULL AND v_link."use_count" >= v_link."max_uses" THEN RETURN; END IF;

  UPDATE "share_links" SET "use_count" = "use_count" + 1, "last_used_at" = now() WHERE "id" = v_link."id";
  PERFORM set_config('app.share_link_claim', v_link."id"::text || ':' || v_user::text, true);
  RETURN QUERY SELECT v_link."project_id", v_link."role", v_link."created_by", 'claimed'::text;
END $$;

/** ¿Hay en esta transacción un canje válido de este enlace para este proyecto y rol? */
CREATE FUNCTION app_has_share_link_grant(p_project uuid, p_role project_role) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM "share_links" l
    WHERE l."token_hash" = app_share_token_hash()
      AND current_setting('app.share_link_claim', true) = l."id"::text || ':' || app_current_user()::text
      AND l."project_id" = p_project
      AND l."role" = p_role
      AND l."revoked_at" IS NULL
      AND (l."expires_at" IS NULL OR l."expires_at" > now())
  )
$$;

ALTER FUNCTION share_link_claim()                                OWNER TO securtex_share_links;
ALTER FUNCTION app_has_share_link_grant(uuid, project_role)      OWNER TO securtex_share_links;
REVOKE ALL ON FUNCTION share_link_claim(), app_has_share_link_grant(uuid, project_role) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION share_link_claim(), app_has_share_link_grant(uuid, project_role) TO securtex_app;

-- Alta de miembros: a las dos vías de s1 (propietario e invitación pendiente)
-- se suma el canje de un enlace. Nadie que no sea el propietario se da «owner».
DROP POLICY members_insert ON "project_members";
CREATE POLICY members_insert ON "project_members" FOR INSERT TO securtex_app WITH CHECK (
  (app_is_project_owner(project_id) AND (role <> 'owner' OR user_id = app_current_user()))
  OR (user_id = app_current_user() AND role <> 'owner' AND app_has_pending_invitation(project_id, role))
  OR (user_id = app_current_user() AND role <> 'owner' AND app_has_share_link_grant(project_id, role))
);
