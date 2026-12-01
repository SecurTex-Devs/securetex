import { NextResponse, type NextRequest } from 'next/server';

/**
 * Middleware de borde (Docs/02-Seguridad-en-el-Cliente.md §3):
 *  · CSP estricta con nonce por petición: sin 'unsafe-inline' ni 'unsafe-eval'
 *    en scripts (RS-023).
 *  · Cabeceras de seguridad en todas las respuestas (RS-024).
 *  · Puerta de rutas privadas: sin cookie de sesión, a /entrar. Es solo
 *    comodidad: la autorización real la hace la API en cada petición.
 */

const PRIVATE_PREFIXES = ['/proyectos', '/proyecto/', '/ajustes', '/admin', '/plantillas/publicar'];
const SESSION_COOKIES = ['stx_at', 'stx_rt', '__Host-stx_at', '__Secure-stx_rt'];
/** Páginas que reciben un token en el fragmento: no deben filtrar nada por Referer. */
const NO_REFERRER_PATHS = ['/verificar', '/nueva-contrasena', '/unirse'];
/** Cabeceras de reescritura de ruta que respetan algunos proxies: ninguna capa de SecurTex las usa. */
const REWRITE_HEADERS = ['x-original-url', 'x-rewrite-url'];
/** Tamaños por defecto de next/image (deviceSizes + imageSizes). El optimizador solo sirve /landing/**. */
const IMAGE_WIDTHS = new Set([16, 32, 48, 64, 96, 128, 256, 384, 640, 750, 828, 1080, 1200, 1920, 2048, 3840]);
const LANDING_IMAGE = /^\/landing\/(?:[\w-]+\/)*[\w.-]+\.(?:avif|gif|jpe?g|png|svg|webp)$/;

function rejected(body: string): NextResponse {
  return new NextResponse(body, { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
}

/**
 * El optimizador de Next responde mensajes distintos según el motivo del rechazo
 * («invalid», «not allowed», ancho no admitido…), lo que revela qué admite. Toda
 * petición que no sea una imagen de la portada con un tamaño válido recibe la misma respuesta.
 */
function allowedImage(params: URLSearchParams): boolean {
  const urls = params.getAll('url');
  const url = urls[0] ?? '';
  const quality = params.get('q') ?? '';
  return urls.length === 1 && LANDING_IMAGE.test(url) && !url.includes('..')
    && IMAGE_WIDTHS.has(Number(params.get('w'))) && /^\d{1,3}$/.test(quality) && Number(quality) >= 1 && Number(quality) <= 100;
}

/**
 * Origen del WebSocket de colaboración: el MISMO host con el que se abrió la
 * página (localhost o la IP de la red local) y el puerto del servicio. El
 * host se valida antes de escribirlo en la cabecera (sin inyección en la CSP).
 */
function collabSource(host: string | null): string {
  const port = process.env['COLLAB_PUBLIC_PORT'] ?? '4000';
  const hostname = (host ?? '').replace(/:\d+$/, '');
  if (!/^[a-z0-9.-]{1,253}$/i.test(hostname) || !/^\d{2,5}$/.test(port)) return '';
  return ` ws://${hostname}:${port} wss://${hostname}:${port}`;
}

function contentSecurityPolicy(nonce: string, dev: boolean, collab: string): string {
  return [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    // En desarrollo, el overlay de Next inyecta estilos en línea; en producción, solo con nonce.
    dev ? "style-src 'self' 'unsafe-inline'" : `style-src 'self' 'nonce-${nonce}'`,
    // Radix y KaTeX posicionan con atributos style; no ejecutan código.
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self'",
    `connect-src 'self'${collab}${dev ? ' ws: wss:' : ''}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
}

export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (REWRITE_HEADERS.some((h) => request.headers.has(h))) return rejected('Petición no admitida.');
  if (pathname === '/_next/image') return allowedImage(request.nextUrl.searchParams) ? NextResponse.next() : rejected('Imagen no disponible.');

  const isPrivate = PRIVATE_PREFIXES.some((p) => pathname === p.replace(/\/$/, '') || pathname.startsWith(p));
  const hasSession = SESSION_COOKIES.some((c) => request.cookies.has(c));
  if (isPrivate && !hasSession) {
    const url = request.nextUrl.clone();
    url.pathname = '/entrar';
    url.search = `?next=${encodeURIComponent(pathname + search)}`;
    const redirect = NextResponse.redirect(url);
    redirect.headers.set('Content-Type', 'text/plain; charset=utf-8');
    return redirect;
  }

  const nonce = btoa(crypto.randomUUID());
  const csp = contentSecurityPolicy(nonce, process.env.NODE_ENV !== 'production', collabSource(request.headers.get('host')));

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  // Cabeceras comunes en next.config.ts: también cubren estáticos y redirecciones.
  response.headers.set('Referrer-Policy', NO_REFERRER_PATHS.includes(pathname) ? 'no-referrer' : 'strict-origin-when-cross-origin');
  return response;
}

export const config = {
  matcher: [{ source: '/((?!api/|_next/static|favicon.ico|icon.svg).*)' }],
};
