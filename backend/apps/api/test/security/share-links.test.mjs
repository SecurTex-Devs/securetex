// Enlaces de compartición (F-054, F-055, CU-14 flujo 3a). Amenazas: T-P02
// (enlace adivinado o filtrado), T-A11 (rol owner), T-P07 (enumeración),
// acceso cruzado e IDOR. Requiere la pila levantada con `docker compose up`
// (usa `docker compose exec` para vencer un enlace y para comprobar RLS).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { before, describe, it } from 'node:test';
import { Client, strongPassword, uniqueEmail, verifiedUser } from './helpers.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LINK = /\/unirse#token=([A-Za-z0-9_-]{43})$/;

function sql(role, statement) {
  const r = spawnSync('docker', ['compose', 'exec', '-T', 'postgres', 'psql', '-U', role, '-d', 'securtex', '-v', 'ON_ERROR_STOP=1', '-At', '-c', statement], { cwd: ROOT, encoding: 'utf8' });
  return { ok: r.status === 0, out: r.stdout.trim(), err: r.stderr.trim() };
}
// Propietario de la base: solo para preparar escenarios (vencer un enlace).
const asOwner = (s) => sql('securtex_owner', s);
/** Lo que vería la API (rol securtex_app) con la identidad indicada, sin pasar por el dominio. */
const asAppUser = (userId, s) => {
  assert.match(userId, UUID);
  return sql('securtex_app', `SELECT set_config('app.user_id', '${userId}', false); ${s}`);
};

const tokenOf = (res) => {
  assert.equal(typeof res.body?.url, 'string', JSON.stringify(res.body));
  const match = LINK.exec(res.body.url);
  assert.ok(match, `el token debe ir en el fragmento: ${res.body.url}`);
  return match[1];
};
const randomToken = () => randomBytes(32).toString('base64url');

async function newProject(owner, name = 'Proyecto compartido por enlace') {
  const created = await owner.client.post('/projects', { name });
  assert.equal(created.status, 201);
  return created.body.id;
}

async function addInvited(owner, projectId, member, role) {
  assert.equal((await owner.client.post(`/projects/${projectId}/invitations`, { email: member.email, role })).status, 201);
  const invitation = (await member.client.get('/invitations')).body.find((i) => i.project.id === projectId);
  assert.ok(invitation);
  assert.equal((await member.client.post(`/invitations/${invitation.id}/accept`)).status, 200);
}

describe('Enlaces de compartición', () => {
  let owner, editor, stranger, projectId;

  before(async () => {
    [owner, editor, stranger] = await Promise.all([verifiedUser('enlace-propia'), verifiedUser('enlace-editor'), verifiedUser('enlace-ajeno')]);
    projectId = await newProject(owner);
    await addInvited(owner, projectId, editor, 'editor');
  });

  it('solo el propietario crea, consulta, regenera o revoca el enlace', async () => {
    for (const [who, expected] of [[editor, 403], [stranger, 404]]) {
      assert.equal((await who.client.post(`/projects/${projectId}/share-link`, { role: 'viewer' })).status, expected);
      assert.equal((await who.client.get(`/projects/${projectId}/share-link`)).status, expected);
      assert.equal((await who.client.post(`/projects/${projectId}/share-link/regenerate`)).status, expected);
      assert.equal((await who.client.del(`/projects/${projectId}/share-link`)).status, expected);
    }
    assert.deepEqual((await owner.client.get(`/projects/${projectId}/share-link`)).body, { link: null });
  });

  it('el rol owner y los campos de autoridad no se aceptan (T-A11)', async () => {
    assert.equal((await owner.client.post(`/projects/${projectId}/share-link`, { role: 'owner' })).status, 400);
    const extra = await owner.client.post(`/projects/${projectId}/share-link`, { role: 'viewer', projectId, createdBy: stranger.id, useCount: -5 });
    assert.equal(extra.status, 400);
    for (const bad of [{ role: 'viewer', expiresInDays: 0 }, { role: 'viewer', expiresInDays: 31 }, { role: 'viewer', maxUses: 0 }, { role: 'viewer', maxUses: 1.5 }]) {
      assert.equal((await owner.client.post(`/projects/${projectId}/share-link`, bad)).status, 400, JSON.stringify(bad));
    }
  });

  it('una cuenta verificada entra con el rol del enlace y queda contada', async () => {
    const created = await owner.client.post(`/projects/${projectId}/share-link`, { role: 'reviewer', expiresInDays: 7, maxUses: 10 });
    assert.equal(created.status, 201);
    assert.equal(created.body.link.role, 'reviewer');
    assert.equal(created.body.link.useCount, 0);
    const token = tokenOf(created);

    const guest = await verifiedUser('enlace-invitada');
    assert.equal((await guest.client.get(`/projects/${projectId}`)).status, 404);
    const joined = await guest.client.post('/share-links/redeem', { token });
    assert.equal(joined.status, 200);
    assert.deepEqual(joined.body, { projectId, role: 'reviewer', status: 'joined' });
    const project = await guest.client.get(`/projects/${projectId}`);
    assert.equal(project.status, 200);
    assert.equal(project.body.role, 'reviewer');
    // Revisor: puede leer, no editar ni gestionar el acceso.
    assert.equal((await guest.client.patch(`/projects/${projectId}`, { compiler: 'xelatex' })).status, 403);
    assert.equal((await guest.client.post(`/projects/${projectId}/share-link`, { role: 'editor' })).status, 403);

    // Volver a canjearlo no gasta usos ni cambia el rol.
    assert.deepEqual((await guest.client.post('/share-links/redeem', { token })).body, { projectId, role: 'reviewer', status: 'already_member' });
    assert.equal((await owner.client.get(`/projects/${projectId}/share-link`)).body.link.useCount, 1);
    // Quien ya era editor no baja a revisor por abrir el enlace.
    assert.deepEqual((await editor.client.post('/share-links/redeem', { token })).body, { projectId, role: 'editor', status: 'already_member' });
  });

  it('el token no aparece en ninguna respuesta de consulta ni listado', async () => {
    const token = tokenOf(await owner.client.post(`/projects/${projectId}/share-link`, { role: 'viewer' }));
    const hash = createHash('sha256').update(token).digest();
    const forbidden = [token, hash.toString('hex'), hash.toString('base64'), hash.toString('base64url')];
    const responses = await Promise.all([
      owner.client.get(`/projects/${projectId}/share-link`), owner.client.get(`/projects/${projectId}/members`),
      owner.client.get(`/projects/${projectId}`), owner.client.get('/projects'), editor.client.get(`/projects/${projectId}/members`),
    ]);
    for (const res of responses) {
      assert.equal(res.status, 200);
      const text = JSON.stringify(res.body);
      for (const secret of forbidden) assert.ok(!text.includes(secret), 'una consulta devolvió el token o su hash');
      assert.ok(!/tokenHash|token_hash|"url"/.test(text));
    }
  });

  it('la API no puede leer el hash del token ni siquiera como propietaria (RLS y permisos de columna)', () => {
    const denied = asAppUser(owner.id, 'SELECT token_hash FROM share_links');
    assert.equal(denied.ok, false);
    assert.match(denied.err, /permission denied/);
  });

  it('un ajeno o un colaborador no ven los enlaces del proyecto en la base (acceso cruzado)', () => {
    for (const who of [stranger, editor]) {
      const res = asAppUser(who.id, `SELECT count(*) FROM share_links WHERE project_id = '${projectId}'`);
      assert.ok(res.ok, res.err);
      assert.ok(res.out.split('\n').includes('0'), res.out);
    }
    const mine = asAppUser(owner.id, `SELECT count(*) > 0 FROM share_links WHERE project_id = '${projectId}'`);
    assert.ok(mine.out.split('\n').includes('t'), mine.out);
  });

  it('nadie se da de alta en project_members sin un canje válido (RLS)', () => {
    const forged = asAppUser(stranger.id, `INSERT INTO project_members (project_id, user_id, role) VALUES ('${projectId}', '${stranger.id}', 'viewer')`);
    assert.equal(forged.ok, false);
    assert.match(forged.err, /row-level security/);
  });

  it('un enlace revocado deja de servir, pero no expulsa a quien ya entró', async () => {
    const token = tokenOf(await owner.client.post(`/projects/${projectId}/share-link`, { role: 'viewer' }));
    const early = await verifiedUser('enlace-temprana');
    assert.equal((await early.client.post('/share-links/redeem', { token })).status, 200);
    assert.deepEqual((await owner.client.del(`/projects/${projectId}/share-link`)).body, { status: 'revoked' });
    assert.deepEqual((await owner.client.get(`/projects/${projectId}/share-link`)).body, { link: null });
    const late = await verifiedUser('enlace-tardia');
    const rejected = await late.client.post('/share-links/redeem', { token });
    assert.equal(rejected.status, 404);
    assert.equal((await late.client.get(`/projects/${projectId}`)).status, 404);
    assert.equal((await early.client.get(`/projects/${projectId}`)).status, 200);
    assert.equal((await owner.client.del(`/projects/${projectId}/share-link`)).status, 404);
  });

  it('regenerar invalida el token anterior y conserva los ajustes', async () => {
    const old = await owner.client.post(`/projects/${projectId}/share-link`, { role: 'viewer', expiresInDays: 7, maxUses: 3 });
    const oldToken = tokenOf(old);
    const fresh = await owner.client.post(`/projects/${projectId}/share-link/regenerate`);
    assert.equal(fresh.status, 200);
    const freshToken = tokenOf(fresh);
    assert.notEqual(freshToken, oldToken);
    assert.equal(fresh.body.link.role, 'viewer');
    assert.equal(fresh.body.link.maxUses, 3);
    assert.equal(Math.round((Date.parse(fresh.body.link.expiresAt) - Date.parse(fresh.body.link.createdAt)) / 86_400_000), 7);
    const guest = await verifiedUser('enlace-regenerado');
    assert.equal((await guest.client.post('/share-links/redeem', { token: oldToken })).status, 404);
    assert.equal((await guest.client.post('/share-links/redeem', { token: freshToken })).status, 200);
  });

  it('un enlace caducado se rechaza', async () => {
    const token = tokenOf(await owner.client.post(`/projects/${projectId}/share-link`, { role: 'viewer', expiresInDays: 1 }));
    const expired = asOwner(`UPDATE share_links SET expires_at = now() - interval '1 minute' WHERE project_id = '${projectId}' AND revoked_at IS NULL`);
    assert.ok(expired.ok, expired.err);
    assert.equal((await owner.client.get(`/projects/${projectId}/share-link`)).body.link.status, 'expired');
    const guest = await verifiedUser('enlace-caducado');
    assert.equal((await guest.client.post('/share-links/redeem', { token })).status, 404);
    assert.equal((await guest.client.get(`/projects/${projectId}`)).status, 404);
  });

  it('un enlace agotado se rechaza, también con canjes simultáneos', async () => {
    const token = tokenOf(await owner.client.post(`/projects/${projectId}/share-link`, { role: 'viewer', maxUses: 2 }));
    const guests = await Promise.all([1, 2, 3, 4, 5].map((n) => verifiedUser(`enlace-carrera-${n}`)));
    const results = await Promise.all(guests.map((g) => g.client.post('/share-links/redeem', { token })));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 404, 404, 404]);
    const state = (await owner.client.get(`/projects/${projectId}/share-link`)).body.link;
    assert.equal(state.useCount, 2);
    assert.equal(state.status, 'exhausted');
  });

  it('inexistente o mal formado: 404 o 400, nunca otra cosa', async () => {
    assert.equal((await stranger.client.post('/share-links/redeem', { token: randomToken() })).status, 404);
    for (const token of ['', 'corto', `${randomToken()}x`, "' OR '1'='1", null, 42]) {
      assert.equal((await stranger.client.post('/share-links/redeem', { token })).status, 400, String(token));
    }
  });

  it('el token no se admite en la URL', async () => {
    const res = await stranger.client.request('POST', `/share-links/redeem?token=${randomToken()}`, {});
    assert.equal(res.status, 400);
  });

  it('canjear exige sesión, cuenta verificada y CSRF', async () => {
    const token = tokenOf(await owner.client.post(`/projects/${projectId}/share-link`, { role: 'viewer' }));
    assert.equal((await new Client().post('/share-links/redeem', { token })).status, 401);
    assert.equal((await stranger.client.post('/share-links/redeem', { token }, { csrf: false })).status, 403);
    assert.equal((await stranger.client.post('/share-links/redeem', { token }, { origin: 'https://evil.test' })).status, 403);

    const email = uniqueEmail('enlace-sin-verificar');
    const password = strongPassword();
    const unverified = new Client();
    assert.equal((await unverified.post('/auth/register', { email, password, firstName: 'Sin', lastName: 'Verificar', acceptTerms: true })).status, 202);
    assert.equal((await unverified.post('/auth/login', { email, password })).status, 200);
    const res = await unverified.post('/share-links/redeem', { token });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'email_not_verified');
  });

  it('quien fue expulsado por el propietario no vuelve a entrar con el enlace', async () => {
    const token = tokenOf(await owner.client.post(`/projects/${projectId}/share-link`, { role: 'viewer' }));
    const guest = await verifiedUser('enlace-expulsada');
    assert.equal((await guest.client.post('/share-links/redeem', { token })).status, 200);
    assert.equal((await owner.client.del(`/projects/${projectId}/members/${guest.id}`)).status, 200);
    const again = await guest.client.post('/share-links/redeem', { token });
    assert.equal(again.status, 403);
    assert.equal(again.body.code, 'membership_revoked');
    assert.equal((await guest.client.get(`/projects/${projectId}`)).status, 404);
  });

  it('un proyecto en la papelera no admite enlaces ni canjes', async () => {
    const other = await newProject(owner, 'Proyecto que irá a la papelera');
    const token = tokenOf(await owner.client.post(`/projects/${other}/share-link`, { role: 'viewer' }));
    assert.equal((await owner.client.post(`/projects/${other}/trash`)).status, 200);
    // El editor no es miembro de este otro proyecto (y no ha gastado su cupo de canjes).
    assert.equal((await editor.client.post('/share-links/redeem', { token })).status, 404);
    assert.equal((await editor.client.get(`/projects/${other}`)).status, 404);
    assert.equal((await owner.client.post(`/projects/${other}/share-link`, { role: 'viewer' })).status, 409);
  });

  it('la demo no crea ni canjea enlaces', async () => {
    const token = tokenOf(await owner.client.post(`/projects/${projectId}/share-link`, { role: 'viewer' }));
    const visitor = new Client();
    const demo = await visitor.post('/auth/demo');
    assert.equal(demo.status, 201, 'la demo debe estar habilitada y sembrada');
    const redeem = await visitor.post('/share-links/redeem', { token });
    assert.equal(redeem.status, 403);
    assert.equal(redeem.body.code, 'demo_restricted');
    for (const [method, path] of [['post', `/projects/${demo.body.projectId}/share-link`], ['get', `/projects/${demo.body.projectId}/share-link`]]) {
      const res = await visitor[method](path, { role: 'viewer' });
      assert.equal(res.status, 403);
      assert.equal(res.body.code, 'demo_restricted');
    }
  });

  it('el canje tiene límite de tasa', async () => {
    const attacker = await verifiedUser('enlace-fuerza-bruta');
    const statuses = [];
    for (let i = 0; i < 12; i += 1) statuses.push((await attacker.client.post('/share-links/redeem', { token: randomToken() })).status);
    assert.ok(statuses.includes(429), `se esperaba 429: ${statuses.join(',')}`);
    assert.ok(statuses.every((s) => s === 404 || s === 429), statuses.join(','));
  });
});
