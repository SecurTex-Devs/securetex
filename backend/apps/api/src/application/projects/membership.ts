import type { ProjectRole as DbRole } from '@prisma/client';
import type { AppTx } from '../../infrastructure/db/databases';

export interface MembershipGrant {
  readonly projectId: string;
  readonly userId: string;
  readonly role: DbRole;
  /** Quien concedió el acceso: el que invitó o el propietario que creó el enlace. */
  readonly grantedBy: string;
}

/**
 * Alta de un colaborador. Es el MISMO camino para una invitación aceptada y
 * para un enlace canjeado: la fila de project_members es lo único que da
 * acceso. Con ella, RLS deja leer la clave del proyecto (project_keys) y por
 * tanto descifrar sus archivos, abrir la sala de colaboración y compilar; sin
 * ella, nada de eso existe para la persona.
 *
 * RLS (members_insert) solo admite la fila si en esta transacción hay una
 * invitación pendiente o un canje válido de un enlace para ese proyecto y ese
 * rol exactos: un fallo aquí no puede dar acceso a otro proyecto ni otro rol.
 */
export async function grantMembership(tx: AppTx, grant: MembershipGrant): Promise<void> {
  await tx.projectMember.upsert({
    where: { projectId_userId: { projectId: grant.projectId, userId: grant.userId } },
    create: { projectId: grant.projectId, userId: grant.userId, role: grant.role, invitedBy: grant.grantedBy },
    update: { role: grant.role, revokedAt: null },
  });
}
