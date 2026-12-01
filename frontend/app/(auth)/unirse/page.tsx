import type { Metadata } from 'next';
import { JoinProject } from '@/features/auth/components/join-project';

// Ruta pública a propósito: si fuera privada, la redirección a /entrar
// arrastraría el fragmento #token= a otra URL. La sesión se comprueba dentro.
export const metadata: Metadata = { title: 'Unirse a un proyecto', referrer: 'no-referrer' };

export default function JoinPage() {
  return <JoinProject />;
}
