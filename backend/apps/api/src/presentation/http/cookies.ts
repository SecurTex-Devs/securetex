import type { FastifyReply } from 'fastify';
import { loadEnv } from '../../config/env';
import type { IssuedSession } from '../../application/auth/sessions';

const secure = loadEnv().COOKIE_SECURE;

/**
 * Nombres de cookie. Con HTTPS se usan los prefijos `__Host-` / `__Secure-`,
 * que el navegador solo acepta con Secure y (en __Host-) sin Domain y con
 * Path=/: un subdominio comprometido no puede sobrescribirlas.
 */
export const COOKIES = {
  access: secure ? '__Host-stx_at' : 'stx_at',
  refresh: secure ? '__Secure-stx_rt' : 'stx_rt',
  /** Retirada: solo se borra al cerrar sesión en navegadores que aún la conserven. */
  legacyCsrf: secure ? '__Host-stx_csrf' : 'stx_csrf',
  mfa: secure ? '__Secure-stx_mfa' : 'stx_mfa',
  oidc: secure ? '__Secure-stx_oidc' : 'stx_oidc',
} as const;

const AUTH_PATH = '/api/v1/auth';

/**
 * · access: HttpOnly, el JavaScript no puede leerlo (T-A03).
 * · refresh: HttpOnly, SameSite=Strict y limitado a /api/v1/auth: solo viaja
 *   al endpoint que lo necesita.
 *
 * Ninguna cookie es legible desde JavaScript. El token CSRF no viaja en cookies:
 * se obtiene con GET /auth/csrf y el cliente lo guarda solo en memoria.
 */
export function setSessionCookies(reply: FastifyReply, s: Pick<IssuedSession, 'accessToken' | 'refreshToken' | 'remember' | 'expiresAt'>): void {
  const persistent = s.remember ? { expires: s.expiresAt } : {};
  reply.setCookie(COOKIES.access, s.accessToken, { httpOnly: true, secure, sameSite: 'lax', path: '/', ...persistent });
  reply.setCookie(COOKIES.refresh, s.refreshToken, { httpOnly: true, secure, sameSite: 'strict', path: AUTH_PATH, ...persistent });
}

export function clearSessionCookies(reply: FastifyReply): void {
  reply.clearCookie(COOKIES.access, { path: '/', secure });
  reply.clearCookie(COOKIES.refresh, { path: AUTH_PATH, secure });
  reply.clearCookie(COOKIES.legacyCsrf, { path: '/', secure, httpOnly: true, sameSite: 'strict' });
}

export function setChallengeCookie(reply: FastifyReply, name: string, value: string, maxAgeSeconds: number, sameSite: 'strict' | 'lax'): void {
  reply.setCookie(name, value, { httpOnly: true, secure, sameSite, path: AUTH_PATH, maxAge: maxAgeSeconds });
}

export function clearChallengeCookie(reply: FastifyReply, name: string): void {
  reply.clearCookie(name, { path: AUTH_PATH, secure });
}
