import { isIP } from 'node:net';
import { sha256Hex } from './tokens';

/**
 * Minimización de datos (05-Seguridad §10.1): la IP se guarda truncada a /24
 * (IPv4) o /48 (IPv6) y el agente de usuario como hash. Se conserva la
 * utilidad forense sin acumular datos personales innecesarios. Una dirección
 * interna (privada, de bucle local o de enlace local) no identifica a nadie y
 * revelaría la red del despliegue: se guarda como «red interna».
 */
export function anonymizeIp(ip: string | undefined): string {
  if (!ip) return 'desconocida';
  const clean = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (isIP(clean) === 4) {
    const parts = clean.split('.');
    if (isInternalIpv4(parts.map(Number))) return INTERNAL;
    return `${parts.slice(0, 3).join('.')}.0/24`;
  }
  if (isIP(clean) === 6) {
    const groups = expandIpv6(clean);
    if (isInternalIpv6(groups)) return INTERNAL;
    return `${groups.slice(0, 3).join(':')}::/48`;
  }
  return 'desconocida';
}

const INTERNAL = 'red interna';

/** 10/8, 127/8, 169.254/16, 172.16/12, 192.168/16 y 100.64/10 (CGNAT). */
function isInternalIpv4([a = 0, b = 0]: number[]): boolean {
  return a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** ::1, fc00::/7 (locales únicas) y fe80::/10 (enlace local). */
function isInternalIpv6(groups: string[]): boolean {
  if (groups.slice(0, 7).every((g) => Number.parseInt(g || '0', 16) === 0) && Number.parseInt(groups[7] ?? '0', 16) === 1) return true;
  const first = Number.parseInt(groups[0] || '0', 16);
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
}

function expandIpv6(ip: string): string[] {
  const [head = '', tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = new Array<string>(Math.max(0, 8 - h.length - t.length)).fill('0');
  return [...h, ...fill, ...t];
}

export function hashUserAgent(ua: string | undefined): string {
  return `sha256:${sha256Hex(ua ?? '')}`;
}

const BROWSERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Edg\//, 'Edge'],
  [/OPR\//, 'Opera'],
  [/Firefox\//, 'Firefox'],
  [/Chrome\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];
const SYSTEMS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Windows/, 'Windows'],
  [/iPhone|iPad/, 'iOS'],
  [/Android/, 'Android'],
  [/Mac OS X/, 'macOS'],
  [/Linux/, 'Linux'],
];

/** «Chrome · Windows». Solo se deriva el texto para mostrarlo; no se usa para decidir nada. */
export function deviceLabel(ua: string | undefined): string {
  const source = ua ?? '';
  const browser = BROWSERS.find(([re]) => re.test(source))?.[1] ?? 'Navegador';
  const system = SYSTEMS.find(([re]) => re.test(source))?.[1] ?? 'dispositivo desconocido';
  return `${browser} · ${system}`;
}
