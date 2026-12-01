import { describe, expect, it, vi } from 'vitest';
import { originalTtlDays, shareLinkStatus } from '../../src/domain/share-link';
import { ShareLinkSettings, ShareToken } from '../../src/domain/values';
import { SHARE_LINKS } from '../../src/domain/constants';

vi.mock('../../src/config/env', () => ({ loadEnv: () => ({ APP_ORIGIN: 'https://app.securtex.test' }) }));

const { ShareLinksService } = await import('../../src/application/projects/share-links.service');
type Service = InstanceType<typeof ShareLinksService>;

const PROJECT = '0190a000-0000-7000-8000-000000000001';
const OWNER = '0190a000-0000-7000-8000-0000000000aa';
const GUEST = '0190a000-0000-7000-8000-0000000000bb';
const TOKEN = 'A'.repeat(43);
const meta = { traceId: 't', ip: '198.51.100.7', userAgent: 'vitest' };
const actor = (over: Record<string, unknown> = {}) => ({
  userId: GUEST, sessionId: 's', email: 'invitada@securtex.test', emailVerified: true, isSystemAdmin: false, elevatedUntil: null, ...over,
});

describe('ShareToken (T-P02)', () => {
  it('acepta 256 bits en base64url y nada más', () => {
    expect(ShareToken.of(TOKEN).toString()).toBe(TOKEN);
    for (const bad of ['', 'A'.repeat(42), 'A'.repeat(44), `${'A'.repeat(42)}=`, `${'A'.repeat(42)}/`, `${'A'.repeat(40)}%2F`]) {
      expect(() => ShareToken.of(bad)).toThrow();
    }
  });
});

describe('ShareLinkSettings', () => {
  it('nunca admite owner ni roles inventados (T-A11)', () => {
    for (const role of ['owner', 'admin', '']) expect(() => ShareLinkSettings.of({ role })).toThrow();
    expect(ShareLinkSettings.of({ role: 'viewer' }).role).toBe('viewer');
  });

  it('caducidad y límite de usos opcionales y acotados', () => {
    const open = ShareLinkSettings.of({ role: 'reviewer' });
    expect(open.expiresInDays).toBeNull();
    expect(open.maxUses).toBeNull();
    expect(open.expiresAt(new Date())).toBeNull();
    for (const days of [0, -1, 1.5, SHARE_LINKS.MAX_TTL_DAYS + 1]) expect(() => ShareLinkSettings.of({ role: 'viewer', expiresInDays: days })).toThrow();
    for (const uses of [0, -3, 2.5, SHARE_LINKS.MAX_USES + 1]) expect(() => ShareLinkSettings.of({ role: 'viewer', maxUses: uses })).toThrow();
    const now = new Date('2026-11-30T12:00:00Z');
    expect(ShareLinkSettings.of({ role: 'editor', expiresInDays: 7 }).expiresAt(now)?.toISOString()).toBe('2026-12-07T12:00:00.000Z');
  });
});

describe('Estado de un enlace', () => {
  const now = new Date('2026-11-30T12:00:00Z');
  it('caducado, agotado o activo', () => {
    expect(shareLinkStatus({ expiresAt: new Date('2026-11-30T11:59:59Z'), maxUses: null, useCount: 0 }, now)).toBe('expired');
    expect(shareLinkStatus({ expiresAt: null, maxUses: 3, useCount: 3 }, now)).toBe('exhausted');
    expect(shareLinkStatus({ expiresAt: new Date('2026-12-01T00:00:00Z'), maxUses: 3, useCount: 2 }, now)).toBe('active');
  });

  it('regenerar conserva la duración original', () => {
    expect(originalTtlDays({ createdAt: now, expiresAt: null }, SHARE_LINKS.DAY_MS)).toBeNull();
    expect(originalTtlDays({ createdAt: now, expiresAt: new Date('2026-12-07T12:00:00Z') }, SHARE_LINKS.DAY_MS)).toBe(7);
  });
});

/** Base de datos falsa: registra lo que hace la transacción y devuelve el resultado del canje que se le diga. */
function harness(claim: Record<string, unknown> | undefined) {
  const calls: { sql: string[]; upserts: unknown[] } = { sql: [], upserts: [] };
  const tx = {
    $executeRaw: vi.fn(async (parts: TemplateStringsArray, ...values: unknown[]) => { calls.sql.push(parts.join('?') + JSON.stringify(values)); return 1; }),
    $queryRaw: vi.fn(async (parts: TemplateStringsArray) => { calls.sql.push(parts.join('?')); return claim ? [claim] : []; }),
    projectMember: {
      upsert: vi.fn(async (args: unknown) => { calls.upserts.push(args); return {}; }),
      findUnique: vi.fn(async () => ({ role: 'editor' })),
    },
    shareLink: {
      updateMany: vi.fn(async () => ({ count: 0 })),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'l1', role: data['role'], createdAt: new Date(), expiresAt: data['expiresAt'], maxUses: data['maxUses'], useCount: 0, lastUsedAt: null,
      })),
      findFirst: vi.fn(async () => null),
    },
  };
  const db = { asUser: vi.fn(async (_: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)) };
  const audit = { record: vi.fn(async () => undefined) };
  const projects = { authorize: vi.fn(async () => ({ id: PROJECT, row: { trashedAt: null, confidential: false }, role: 'owner' })) };
  const service = new ShareLinksService(db as never, audit as never, projects as never) as Service;
  return { service, tx, audit, projects, calls };
}

describe('Canje de un enlace', () => {
  it('la demo y las cuentas sin verificar no canjean, y nada llega a la base', async () => {
    const h = harness({ project_id: PROJECT, role: 'viewer', granted_by: OWNER, outcome: 'claimed' });
    await expect(h.service.redeem(actor({ isDemo: true }), TOKEN, meta)).rejects.toMatchObject({ code: 'demo_restricted' });
    await expect(h.service.redeem(actor({ emailVerified: false }), TOKEN, meta)).rejects.toMatchObject({ code: 'email_not_verified' });
    expect(h.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('a PostgreSQL solo llega el hash del token, nunca el token', async () => {
    const h = harness({ project_id: PROJECT, role: 'viewer', granted_by: OWNER, outcome: 'claimed' });
    await h.service.redeem(actor(), TOKEN, meta);
    expect(h.calls.sql.join('\n')).not.toContain(TOKEN);
    expect(h.calls.sql[0]).toMatch(/app\.share_token_hash.*"[0-9a-f]{64}"/);
  });

  it('un canje válido da de alta por el mismo camino que una invitación y se audita', async () => {
    const h = harness({ project_id: PROJECT, role: 'reviewer', granted_by: OWNER, outcome: 'claimed' });
    await expect(h.service.redeem(actor(), TOKEN, meta)).resolves.toEqual({ projectId: PROJECT, role: 'reviewer', status: 'joined' });
    expect(h.calls.upserts).toEqual([{
      where: { projectId_userId: { projectId: PROJECT, userId: GUEST } },
      create: { projectId: PROJECT, userId: GUEST, role: 'reviewer', invitedBy: OWNER },
      update: { role: 'reviewer', revokedAt: null },
    }]);
    expect(h.audit.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'project.share_link.redeemed', outcome: 'success' }), meta);
    expect(JSON.stringify(h.audit.record.mock.calls)).not.toContain(TOKEN);
  });

  it('inexistente, revocado, caducado o agotado: el mismo 404, auditado', async () => {
    const h = harness(undefined);
    await expect(h.service.redeem(actor(), TOKEN, meta)).rejects.toMatchObject({ httpStatus: 404 });
    expect(h.calls.upserts).toEqual([]);
    expect(h.audit.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'project.share_link.rejected', outcome: 'denied' }), meta);
  });

  it('quien ya es miembro conserva su rol y no se le da de alta otra vez', async () => {
    const h = harness({ project_id: PROJECT, role: 'viewer', granted_by: OWNER, outcome: 'member' });
    await expect(h.service.redeem(actor(), TOKEN, meta)).resolves.toEqual({ projectId: PROJECT, role: 'editor', status: 'already_member' });
    expect(h.calls.upserts).toEqual([]);
  });

  it('a quien el propietario expulsó, el enlace no le devuelve el acceso', async () => {
    const h = harness({ project_id: PROJECT, role: 'viewer', granted_by: OWNER, outcome: 'revoked' });
    await expect(h.service.redeem(actor(), TOKEN, meta)).rejects.toMatchObject({ code: 'membership_revoked' });
    expect(h.calls.upserts).toEqual([]);
  });
});

describe('Gestión del enlace', () => {
  it('crea un token de 256 bits que solo viaja en el fragmento y nunca se audita', async () => {
    const h = harness(undefined);
    const owner = actor({ userId: OWNER });
    const issued = await h.service.create(owner, PROJECT, { role: 'viewer', expiresInDays: 7, maxUses: 5 }, meta);
    const match = /^https:\/\/app\.securtex\.test\/unirse#token=([A-Za-z0-9_-]{43})$/.exec(issued.url);
    expect(match).not.toBeNull();
    const data = h.tx.shareLink.create.mock.calls[0]?.[0].data as Record<string, unknown>;
    expect(data['tokenHash']).toBeInstanceOf(Uint8Array);
    expect((data['tokenHash'] as Uint8Array).length).toBe(32);
    expect(JSON.stringify(issued.link)).not.toContain(match?.[1] ?? '');
    expect(JSON.stringify(h.audit.record.mock.calls)).not.toContain(match?.[1] ?? '');
    expect(h.projects.authorize).toHaveBeenCalledWith(owner, PROJECT, 'manage_access', meta);
  });

  it('la demo no crea enlaces', async () => {
    const h = harness(undefined);
    await expect(h.service.create(actor({ isDemo: true }), PROJECT, { role: 'viewer' }, meta)).rejects.toMatchObject({ code: 'demo_restricted' });
    expect(h.projects.authorize).not.toHaveBeenCalled();
  });

  it('ni en la papelera ni en un proyecto confidencial', async () => {
    const h = harness(undefined);
    h.projects.authorize.mockResolvedValueOnce({ id: PROJECT, row: { trashedAt: new Date(), confidential: false }, role: 'owner' });
    await expect(h.service.create(actor(), PROJECT, { role: 'viewer' }, meta)).rejects.toMatchObject({ code: 'project_in_trash' });
    h.projects.authorize.mockResolvedValueOnce({ id: PROJECT, row: { trashedAt: null, confidential: true }, role: 'owner' });
    await expect(h.service.create(actor(), PROJECT, { role: 'viewer' }, meta)).rejects.toMatchObject({ code: 'confidential_project' });
  });

  it('revocar o regenerar sin enlace vigente: 404', async () => {
    const h = harness(undefined);
    await expect(h.service.revoke(actor(), PROJECT, meta)).rejects.toMatchObject({ httpStatus: 404 });
    await expect(h.service.regenerate(actor(), PROJECT, meta)).rejects.toMatchObject({ httpStatus: 404 });
  });
});
