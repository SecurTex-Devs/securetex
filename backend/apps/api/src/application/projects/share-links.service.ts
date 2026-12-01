import { Injectable } from '@nestjs/common';
import type { Prisma, ProjectRole as DbRole } from '@prisma/client';
import { loadEnv } from '../../config/env';
import { SHARE_LINKS } from '../../domain/constants';
import { ConflictError, ForbiddenError, NotFoundError } from '../../domain/errors';
import { originalTtlDays, shareLinkStatus, type ShareLinkStatus } from '../../domain/share-link';
import { ShareLinkSettings, ShareToken, asUserId, type ProjectId } from '../../domain/values';
import { Databases } from '../../infrastructure/db/databases';
import { randomSecret, sha256, sha256Hex } from '../../infrastructure/security/tokens';
import { AuditLog } from '../audit/audit-log';
import type { Actor, RequestMeta } from '../request-meta';
import { grantMembership } from './membership';
import { ProjectsService } from './projects.service';

/** Nunca se selecciona token_hash: la API ni siquiera tiene permiso para leerlo (migración s6). */
const LINK_SELECT = {
  id: true, role: true, createdAt: true, expiresAt: true, maxUses: true, useCount: true, lastUsedAt: true,
} satisfies Prisma.ShareLinkSelect;

type LinkRow = Prisma.ShareLinkGetPayload<{ select: typeof LINK_SELECT }>;

export interface ShareLinkView {
  readonly id: string;
  readonly role: DbRole;
  readonly createdAt: Date;
  readonly expiresAt: Date | null;
  readonly maxUses: number | null;
  readonly useCount: number;
  readonly lastUsedAt: Date | null;
  readonly status: ShareLinkStatus;
}

export interface IssuedShareLink {
  readonly link: ShareLinkView;
  /** Única vez que sale el token: en el fragmento, nunca en la query (T-P02). */
  readonly url: string;
}

export interface RedeemedShareLink {
  readonly projectId: string;
  readonly role: DbRole;
  readonly status: 'joined' | 'already_member';
}

interface ClaimRow {
  readonly project_id: string;
  readonly role: DbRole;
  readonly granted_by: string;
  readonly outcome: 'claimed' | 'member' | 'revoked';
}

/**
 * Enlaces de compartición (CU-14 flujo 3a · F-054, F-055 · T-P02).
 *
 * Gestionarlos es cosa del propietario (manage_access) y RLS lo repite. El
 * token se genera aquí, se entrega una sola vez y en la base solo queda su
 * SHA-256. Canjearlo exige una cuenta verificada que no sea la demo; la
 * validez, la caducidad y el límite de usos los comprueba PostgreSQL con la
 * fila bloqueada (share_link_claim), y el alta sigue el mismo camino que una
 * invitación aceptada (grantMembership).
 */
@Injectable()
export class ShareLinksService {
  private readonly origin = loadEnv().APP_ORIGIN;

  constructor(
    private readonly db: Databases,
    private readonly audit: AuditLog,
    private readonly projects: ProjectsService,
  ) {}

  async current(actor: Actor, rawId: string, meta: RequestMeta): Promise<{ link: ShareLinkView | null }> {
    const { id } = await this.projects.authorize(actor, rawId, 'manage_access', meta);
    const link = await this.db.asUser(asUserId(actor.userId), (tx) =>
      tx.shareLink.findFirst({ where: { projectId: id, revokedAt: null }, select: LINK_SELECT }),
    );
    return { link: link ? toView(link, new Date()) : null };
  }

  async create(actor: Actor, rawId: string, raw: { role: string; expiresInDays?: number; maxUses?: number }, meta: RequestMeta): Promise<IssuedShareLink> {
    denyDemo(actor);
    const settings = ShareLinkSettings.of(raw);
    const id = await this.shareableProject(actor, rawId, meta);
    const issued = await this.issue(actor, id, settings);
    if (issued.replaced) await this.recordRevoked(actor, id, 'replaced', meta);
    await this.recordCreated(actor, id, settings, false, meta);
    return { link: issued.link, url: issued.url };
  }

  /** Revoca el enlace vigente y emite otro con los mismos ajustes; el token anterior deja de servir. */
  async regenerate(actor: Actor, rawId: string, meta: RequestMeta): Promise<IssuedShareLink> {
    denyDemo(actor);
    const id = await this.shareableProject(actor, rawId, meta);
    const current = await this.db.asUser(asUserId(actor.userId), (tx) =>
      tx.shareLink.findFirst({ where: { projectId: id, revokedAt: null }, select: LINK_SELECT }),
    );
    if (!current) throw new NotFoundError();
    const settings = ShareLinkSettings.of({ role: current.role, expiresInDays: originalTtlDays(current, SHARE_LINKS.DAY_MS), maxUses: current.maxUses });
    const issued = await this.issue(actor, id, settings);
    await this.recordRevoked(actor, id, 'regenerated', meta);
    await this.recordCreated(actor, id, settings, true, meta);
    return { link: issued.link, url: issued.url };
  }

  /** Revocar no expulsa a quien ya se unió: se gestiona en la lista de colaboradores. */
  async revoke(actor: Actor, rawId: string, meta: RequestMeta): Promise<void> {
    denyDemo(actor);
    const { id } = await this.projects.authorize(actor, rawId, 'manage_access', meta);
    const result = await this.db.asUser(asUserId(actor.userId), (tx) =>
      tx.shareLink.updateMany({ where: { projectId: id, revokedAt: null }, data: { revokedAt: new Date() } }),
    );
    if (result.count === 0) throw new NotFoundError();
    await this.recordRevoked(actor, id, 'owner', meta);
  }

  /**
   * Canje. Token inexistente, revocado, caducado o agotado: el mismo 404 en
   * todos los casos, para no servir de oráculo (T-P02). El token nunca se
   * registra; a PostgreSQL solo llega su hash.
   */
  async redeem(actor: Actor, rawToken: string, meta: RequestMeta): Promise<RedeemedShareLink> {
    denyDemo(actor);
    if (!actor.emailVerified) throw new ForbiddenError('email_not_verified', 'Verifica tu correo para unirte a proyectos.');
    const tokenHash = sha256Hex(ShareToken.of(rawToken).toString());
    const claim = await this.db.asUser(asUserId(actor.userId), async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.share_token_hash', ${tokenHash}, true)`;
      const [row] = await tx.$queryRaw<ClaimRow[]>`SELECT project_id, role::text AS role, granted_by, outcome FROM share_link_claim()`;
      if (row?.outcome === 'claimed') {
        await grantMembership(tx, { projectId: row.project_id, userId: actor.userId, role: row.role, grantedBy: row.granted_by });
      }
      if (row?.outcome === 'member') {
        const mine = await tx.projectMember.findUnique({ where: { projectId_userId: { projectId: row.project_id, userId: actor.userId } }, select: { role: true } });
        return { ...row, role: mine?.role ?? row.role };
      }
      return row ?? null;
    });
    return this.redeemOutcome(actor, claim, meta);
  }

  // ─────────────────────────── Internos ───────────────────────────

  private async redeemOutcome(actor: Actor, claim: ClaimRow | null, meta: RequestMeta): Promise<RedeemedShareLink> {
    if (!claim || claim.outcome === 'revoked') {
      const reason = claim ? 'membership_revoked' : 'invalid_or_expired';
      await this.audit.record({ type: 'project.share_link.rejected', severity: 'warning', actorUserId: actor.userId, outcome: 'denied', reason }, meta);
      if (!claim) throw new NotFoundError();
      throw new ForbiddenError('membership_revoked', 'El propietario te retiró el acceso a este proyecto. Pídele que te invite de nuevo.');
    }
    if (claim.outcome === 'claimed') {
      await this.audit.record({ type: 'project.share_link.redeemed', severity: 'notice', actorUserId: actor.userId, target: { type: 'project', id: claim.project_id }, outcome: 'success', metadata: { role: claim.role } }, meta);
    }
    return { projectId: claim.project_id, role: claim.role, status: claim.outcome === 'claimed' ? 'joined' : 'already_member' };
  }

  /** Propietario y proyecto que admite enlaces: ni en la papelera ni confidencial (F-268). */
  private async shareableProject(actor: Actor, rawId: string, meta: RequestMeta): Promise<ProjectId> {
    const { id, row } = await this.projects.authorize(actor, rawId, 'manage_access', meta);
    if (row.trashedAt) throw new ConflictError('project_in_trash', 'Restaura el proyecto antes de compartirlo.');
    if (row.confidential) throw new ConflictError('confidential_project', 'Los proyectos confidenciales no admiten enlaces de compartición.');
    return id;
  }

  /** Revoca el enlace sin revocar (si lo hay) y crea otro, en una transacción: nunca hay dos a la vez. */
  private async issue(actor: Actor, projectId: ProjectId, settings: ShareLinkSettings): Promise<IssuedShareLink & { replaced: boolean }> {
    const secret = randomSecret();
    const now = new Date();
    const { link, replaced } = await this.db.asUser(asUserId(actor.userId), async (tx) => {
      const previous = await tx.shareLink.updateMany({ where: { projectId, revokedAt: null }, data: { revokedAt: now } });
      const created = await tx.shareLink.create({
        data: { projectId, tokenHash: sha256(secret), role: settings.role, createdBy: actor.userId, expiresAt: settings.expiresAt(now), maxUses: settings.maxUses },
        select: LINK_SELECT,
      });
      return { link: created, replaced: previous.count > 0 };
    });
    return { link: toView(link, now), url: `${this.origin}/unirse#token=${secret}`, replaced };
  }

  private async recordCreated(actor: Actor, projectId: ProjectId, settings: ShareLinkSettings, regenerated: boolean, meta: RequestMeta): Promise<void> {
    await this.audit.record({
      type: 'project.share_link.created', severity: 'notice', actorUserId: actor.userId, target: { type: 'project', id: projectId }, outcome: 'success',
      metadata: { role: settings.role, expiresInDays: settings.expiresInDays, maxUses: settings.maxUses, regenerated },
    }, meta);
  }

  private async recordRevoked(actor: Actor, projectId: ProjectId, reason: 'owner' | 'regenerated' | 'replaced', meta: RequestMeta): Promise<void> {
    await this.audit.record({ type: 'project.share_link.revoked', severity: 'notice', actorUserId: actor.userId, target: { type: 'project', id: projectId }, outcome: 'success', reason }, meta);
  }
}

function denyDemo(actor: Actor): void {
  if (actor.isDemo) throw new ForbiddenError('demo_restricted', 'Esta acción no está disponible en la demo.');
}

function toView(link: LinkRow, now: Date): ShareLinkView {
  return {
    id: link.id, role: link.role, createdAt: link.createdAt, expiresAt: link.expiresAt,
    maxUses: link.maxUses, useCount: link.useCount, lastUsedAt: link.lastUsedAt, status: shareLinkStatus(link, now),
  };
}
