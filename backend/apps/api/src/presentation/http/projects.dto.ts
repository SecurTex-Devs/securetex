import { ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { SHARE_LINKS } from '../../domain/constants';
import { TEMPLATE_IDS, type TemplateId } from '../../domain/templates';
import { INVITABLE_ROLES, type InvitableRole } from '../../domain/values';

const ENGINES = ['pdflatex', 'xelatex', 'lualatex'] as const;
type Engine = (typeof ENGINES)[number];
const FILTERS = ['all', 'owned', 'shared', 'archived', 'trash'] as const;
const SORTS = ['name', '-name', 'lastActivity', '-lastActivity'] as const;
const TAG_COLORS = ['blue', 'green', 'amber', 'red', 'violet', 'slate'] as const;

export class ListProjectsQueryDto {
  @IsOptional() @IsIn(FILTERS) readonly filter?: (typeof FILTERS)[number];
  @IsOptional() @IsString() @MaxLength(80) readonly q?: string;
  @IsOptional() @IsUUID() readonly tag?: string;
  @IsOptional() @IsIn(SORTS) readonly sort?: (typeof SORTS)[number];
}

export class CreateProjectDto {
  @IsString() @Length(1, 120, { message: 'Ponle un nombre de entre 1 y 120 caracteres.' })
  readonly name!: string;

  @IsOptional() @IsIn(ENGINES)
  readonly compiler?: Engine;

  /** Plantilla de partida del catálogo del equipo. Por defecto, documento en blanco. */
  @IsOptional() @IsIn(TEMPLATE_IDS)
  readonly template?: TemplateId;
}

export class DuplicateProjectDto {
  @IsString() @Length(1, 120, { message: 'Ponle un nombre de entre 1 y 120 caracteres.' })
  readonly name!: string;
}

/**
 * No incluye ownerId, confidential ni ningún campo de acceso: el propietario
 * no se cambia con un PATCH y RLS además lo impide a nivel de columna.
 */
export class UpdateProjectDto {
  @IsOptional() @IsString() @Length(1, 120)
  readonly name?: string;

  @IsOptional() @IsIn(ENGINES)
  readonly compiler?: Engine;

  @IsOptional() @IsString() @MaxLength(200)
  readonly mainFile?: string;
}

export class InviteMemberDto {
  @IsString() @MaxLength(254)
  readonly email!: string;

  /** `owner` NO es asignable por invitación (T-A11). */
  @IsIn(INVITABLE_ROLES, { message: 'Elige Editor, Revisor o Lector.' })
  readonly role!: InvitableRole;
}

export class ChangeRoleDto {
  @IsIn(INVITABLE_ROLES)
  readonly role!: InvitableRole;
}

/** Ajustes del enlace de compartición (F-054). Sin proyecto ni creador en el cuerpo: salen de la ruta y de la sesión. */
export class CreateShareLinkDto {
  /** Rol con el que entra quien canjea el enlace. `owner` no es asignable (T-A11). */
  @IsIn(INVITABLE_ROLES, { message: 'Elige Lector, Revisor o Editor.' })
  readonly role!: InvitableRole;

  /** Días hasta que caduca. Sin valor, no caduca. */
  @IsOptional() @IsInt() @Min(1) @Max(SHARE_LINKS.MAX_TTL_DAYS)
  readonly expiresInDays?: number;

  /** Número máximo de personas que pueden unirse con él. Sin valor, no tiene límite. */
  @IsOptional() @IsInt() @Min(1) @Max(SHARE_LINKS.MAX_USES)
  readonly maxUses?: number;
}

export class RedeemShareLinkDto {
  /** Token del fragmento `#token=` del enlace. Viaja en el cuerpo, nunca en la URL (T-P02). */
  @IsString() @Matches(/^[A-Za-z0-9_-]{43}$/, { message: 'El enlace no es válido.' })
  readonly token!: string;
}

export class CreateTagDto {
  @IsString() @Length(1, 40)
  readonly name!: string;

  @IsOptional() @IsIn(TAG_COLORS)
  readonly color?: (typeof TAG_COLORS)[number];
}

export class SetTagsDto {
  @IsArray() @ArrayMaxSize(20) @IsUUID('all', { each: true })
  readonly tagIds!: string[];
}
