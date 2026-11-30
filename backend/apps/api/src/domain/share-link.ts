/**
 * Estado de un enlace de compartición sin revocar, tal como lo ve su
 * propietario. PostgreSQL vuelve a decidirlo en cada canje (share_link_claim):
 * esto solo sirve para explicarlo en la interfaz.
 */
export type ShareLinkStatus = 'active' | 'expired' | 'exhausted';

export interface ShareLinkUsage {
  readonly expiresAt: Date | null;
  readonly maxUses: number | null;
  readonly useCount: number;
}

export function shareLinkStatus(link: ShareLinkUsage, now: Date): ShareLinkStatus {
  if (link.expiresAt !== null && link.expiresAt.getTime() <= now.getTime()) return 'expired';
  if (link.maxUses !== null && link.useCount >= link.maxUses) return 'exhausted';
  return 'active';
}

/** Días de vigencia de un enlace, para regenerarlo con la misma caducidad que tenía. */
export function originalTtlDays(link: { readonly createdAt: Date; readonly expiresAt: Date | null }, dayMs: number): number | null {
  if (link.expiresAt === null) return null;
  return Math.max(1, Math.round((link.expiresAt.getTime() - link.createdAt.getTime()) / dayMs));
}
