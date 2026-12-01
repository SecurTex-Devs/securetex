/**
 * Token de un enlace de compartición mientras la persona inicia sesión. Vive
 * SOLO en la memoria de esta pestaña (AGENTS.md §1.3: nunca en localStorage ni
 * en sessionStorage, ni en la URL): sobrevive a la navegación interna hasta
 * /entrar y de vuelta a /unirse, y desaparece al recargar o cerrar la pestaña.
 */
let pending: string | null = null;

export function holdShareToken(token: string): void {
  pending = token;
}

export function peekShareToken(): string | null {
  return pending;
}

export function clearShareToken(): void {
  pending = null;
}
