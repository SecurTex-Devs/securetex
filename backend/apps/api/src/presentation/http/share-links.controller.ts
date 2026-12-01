import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ShareLinksService } from '../../application/projects/share-links.service';
import type { Actor, RequestMeta } from '../../application/request-meta';
import { CreateShareLinkDto, RedeemShareLinkDto } from './projects.dto';
import { CreatedShareLinkDto, RedeemedShareLinkDto, ShareLinkStateDto, StatusResponseDto } from './responses.dto';
import { CurrentActor, Meta, Policy } from './security';

const MINUTE = 60_000;
const uuid = new ParseUUIDPipe();

/**
 * Enlace de compartición de un proyecto (F-054, F-055). Solo el propietario
 * lo gestiona: lo decide el dominio (manage_access) y lo repite RLS. Ninguno
 * admite la demo (sin @AllowDemo, el guard la rechaza) y el servicio vuelve
 * a comprobarlo. Ninguna respuesta, salvo la de crearlo o regenerarlo, lleva
 * el token.
 */
@ApiTags('Proyectos')
@Controller({ path: 'projects', version: '1' })
export class ShareLinksController {
  constructor(private readonly links: ShareLinksService) {}

  @Get(':projectId/share-link')
  @Policy('authenticated')
  @ApiOperation({ summary: 'Estado del enlace de compartición', description: 'Solo el propietario. Nunca devuelve el token.' })
  async current(@Param('projectId', uuid) id: string, @CurrentActor() actor: Actor, @Meta() meta: RequestMeta): Promise<ShareLinkStateDto> {
    return this.links.current(actor, id, meta);
  }

  @Post(':projectId/share-link')
  @Policy('authenticated')
  @Throttle({ default: { limit: 30, ttl: 10 * MINUTE } })
  @ApiOperation({ summary: 'Crear el enlace de compartición', description: 'Solo el propietario. Revoca el anterior. El token se muestra una sola vez, en el fragmento de `url`.' })
  async create(@Param('projectId', uuid) id: string, @Body() dto: CreateShareLinkDto, @CurrentActor() actor: Actor, @Meta() meta: RequestMeta): Promise<CreatedShareLinkDto> {
    return this.links.create(actor, id, {
      role: dto.role,
      ...(dto.expiresInDays !== undefined ? { expiresInDays: dto.expiresInDays } : {}),
      ...(dto.maxUses !== undefined ? { maxUses: dto.maxUses } : {}),
    }, meta);
  }

  @Post(':projectId/share-link/regenerate')
  @HttpCode(200)
  @Policy('authenticated')
  @Throttle({ default: { limit: 30, ttl: 10 * MINUTE } })
  @ApiOperation({ summary: 'Regenerar el enlace de compartición', description: 'Mismos ajustes, token nuevo; el anterior deja de servir. Quien ya se unió sigue en el proyecto.' })
  async regenerate(@Param('projectId', uuid) id: string, @CurrentActor() actor: Actor, @Meta() meta: RequestMeta): Promise<CreatedShareLinkDto> {
    return this.links.regenerate(actor, id, meta);
  }

  @Delete(':projectId/share-link')
  @HttpCode(200)
  @Policy('authenticated')
  @ApiOperation({ summary: 'Revocar el enlace de compartición', description: 'No expulsa a quien ya se unió: se gestiona en la lista de colaboradores.' })
  async revoke(@Param('projectId', uuid) id: string, @CurrentActor() actor: Actor, @Meta() meta: RequestMeta): Promise<StatusResponseDto> {
    await this.links.revoke(actor, id, meta);
    return { status: 'revoked' };
  }
}

@ApiTags('Proyectos')
@Controller({ path: 'share-links', version: '1' })
export class ShareLinkRedemptionController {
  constructor(private readonly links: ShareLinksService) {}

  @Post('redeem')
  @HttpCode(200)
  @Policy('authenticated')
  @Throttle({ default: { limit: 10, ttl: MINUTE } })
  @ApiOperation({
    summary: 'Unirse a un proyecto con un enlace de compartición',
    description: 'Exige una cuenta verificada que no sea la demo. Token inexistente, revocado, caducado o agotado: 404 en todos los casos.',
  })
  async redeem(@Body() dto: RedeemShareLinkDto, @CurrentActor() actor: Actor, @Meta() meta: RequestMeta): Promise<RedeemedShareLinkDto> {
    return this.links.redeem(actor, dto.token, meta);
  }
}
