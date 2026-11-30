import createClient from 'openapi-fetch';
import { ApiError } from './errors';
import type { paths } from './generated';

/**
 * Cliente REST generado desde el contrato del backend (los tipos de
 * `generated.ts` NO se escriben a mano). Interceptores, en orden
 * (Docs/05-Integracion-con-la-API.md §2.1):
 *
 *  1. Correlación · X-Request-Id
 *  2. CSRF · X-CSRF-Token en toda petición que cambia estado
 *  3. Sesión · ante un 401 intenta refrescar UNA sola vez y repite
 *  4. Errores · Problem Details → ApiError tipado
 *
 * Las credenciales viajan en cookies HttpOnly que este código no puede leer.
 * El token CSRF se pide a GET /auth/csrf y vive solo en memoria: ningún token
 * se guarda en cookies legibles, localStorage ni sessionStorage (T-A03).
 */

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const NO_REFRESH_PATHS = ['/api/v1/auth/login', '/api/v1/auth/refresh', '/api/v1/auth/mfa/verify', '/api/v1/auth/register'];
/** Endpoints que también se usan sin sesión: no se pide el token por adelantado. */
const NO_SESSION_PATHS = new Set([
  '/api/v1/auth/login', '/api/v1/auth/register', '/api/v1/auth/mfa/verify', '/api/v1/auth/verify-email',
  '/api/v1/auth/password/forgot', '/api/v1/auth/password/reset', '/api/v1/auth/demo',
]);

let csrfToken: string | null = null;
let csrfLoading: Promise<string | null> | null = null;

/** Un único GET /auth/csrf en vuelo; sin sesión devuelve null. */
function loadCsrfToken(): Promise<string | null> {
  if (csrfToken) return Promise.resolve(csrfToken);
  csrfLoading ??= fetch('/api/v1/auth/csrf', { credentials: 'same-origin', headers: { 'X-Request-Id': requestId() } })
    .then(async (r) => (r.ok ? ((await r.json()) as { csrfToken?: string }).csrfToken ?? null : null))
    .catch(() => null)
    .then((token) => {
      csrfToken = token;
      return token;
    })
    .finally(() => {
      csrfLoading = null;
    });
  return csrfLoading;
}

async function rejectedForCsrf(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  const body = (await response.clone().json().catch(() => null)) as { code?: string } | null;
  return body?.code === 'csrf_token';
}

function requestId(): string {
  // getRandomValues funciona también en http://IP (red local); randomUUID solo en contextos seguros.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

let refreshing: Promise<boolean> | null = null;

/** Un único refresco en vuelo aunque fallen varias peticiones a la vez. */
export function refreshSession(): Promise<boolean> {
  refreshing ??= fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'same-origin', headers: { 'X-Request-Id': requestId() } })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => {
      setTimeout(() => { refreshing = null; }, 0);
    });
  return refreshing;
}

async function prepare(request: Request): Promise<Request> {
  const headers = new Headers(request.headers);
  headers.set('X-Request-Id', requestId());
  if (UNSAFE.has(request.method)) {
    const csrf = csrfToken ?? (NO_SESSION_PATHS.has(new URL(request.url).pathname) ? null : await loadCsrfToken());
    if (csrf) headers.set('X-CSRF-Token', csrf);
  }
  return new Request(request, { headers, credentials: 'same-origin' });
}

async function sessionAwareFetch(input: Request): Promise<Response> {
  const sessionRetry = input.clone();
  const csrfRetry = input.clone();
  const path = new URL(input.url).pathname;
  let response = await fetch(await prepare(input));
  if (response.status === 401 && !NO_REFRESH_PATHS.includes(path)) {
    if (await refreshSession()) response = await fetch(await prepare(sessionRetry));
  }
  if (!UNSAFE.has(input.method)) return response;
  // Token de otra sesión (inicio de sesión en otra pestaña, demo…): se pide de nuevo y se repite UNA vez.
  if (await rejectedForCsrf(response)) {
    csrfToken = null;
    if (await loadCsrfToken()) response = await fetch(await prepare(csrfRetry));
  }
  // Iniciar o cerrar sesión cambia la sesión y, con ella, el token.
  if (response.ok && path.startsWith('/api/v1/auth/')) csrfToken = null;
  return response;
}

export const api = createClient<paths>({ baseUrl: '', fetch: sessionAwareFetch });

interface FetchResult<T> {
  readonly data?: T;
  readonly error?: unknown;
  readonly response: Response;
}

/** Devuelve los datos o lanza un ApiError tipado. */
export async function unwrap<T>(promise: Promise<FetchResult<T>>): Promise<T> {
  let result: FetchResult<T>;
  try {
    result = await promise;
  } catch {
    throw new ApiError(0, { detail: 'No hemos podido conectar. Comprueba tu conexión.' });
  }
  if (result.response.ok) return result.data as T;
  throw new ApiError(result.response.status, (result.error ?? null) as ConstructorParameters<typeof ApiError>[1]);
}
