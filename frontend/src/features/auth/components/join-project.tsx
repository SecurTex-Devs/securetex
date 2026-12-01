'use client';

import { CircleX, Link2, Lock, LogIn } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { humanWait, isApiError } from '@/shared/api/errors';
import { useRedeemShareLink } from '@/shared/api/projects';
import { useMe } from '@/shared/api/session';
import { getT, type MessageKey } from '@/shared/i18n';
import { consumeFragmentToken } from '@/shared/lib/fragment-token';
import { clearShareToken, holdShareToken, peekShareToken } from '@/shared/lib/pending-share-token';
import { Button } from '@/shared/ui/button';
import { Notice } from '@/shared/ui/notice';
import { Spinner } from '@/shared/ui/spinner';
import { toast } from '@/shared/ui/toast';
import { AuthHeading } from './auth-heading';

type Problem = { readonly title: MessageKey<'auth'>; readonly body: string };

/**
 * P-03b · unirse con un enlace de compartición (CU-14 flujo 3a). El token
 * llega en el fragmento, se borra de la barra de direcciones al leerlo y solo
 * se guarda en memoria. Unirse exige pulsar el botón: abrir un enlace nunca
 * añade a nadie a un proyecto sin que lo decida.
 */
export function JoinProject() {
  const t = getT('auth');
  const me = useMe({ silent401: true });
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | null>(null);

  useEffect(() => {
    // También al pegar otro enlace estando ya en /unirse: el navegador solo
    // cambia el fragmento, sin recargar la página.
    const read = () => {
      const fromFragment = consumeFragmentToken();
      if (fromFragment) {
        holdShareToken(fromFragment);
        setProblem(null);
      }
      setToken(peekShareToken());
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  if (token === undefined || me.isLoading) return <Busy label={t('join.checking')} />;
  if (!token) return <Message icon={<CircleX className="text-danger" strokeWidth={1.5} />} title={t('join.noToken')} body={t('join.noTokenBody')} />;
  if (problem) return <Message icon={<CircleX className="text-danger" strokeWidth={1.5} />} title={t(problem.title)} body={problem.body} />;
  if (!me.isSuccess) return <SignInPrompt />;
  if (me.data.isDemo) return <Message icon={<Lock strokeWidth={1.5} />} title={t('join.title')} body={t('join.demo')} />;
  if (!me.data.emailVerified) return <Message icon={<Lock strokeWidth={1.5} />} title={t('join.unverified')} body={t('join.unverifiedBody')} />;
  return <ConfirmJoin token={token} onProblem={setProblem} />;
}

function ConfirmJoin({ token, onProblem }: { readonly token: string; readonly onProblem: (p: Problem) => void }) {
  const t = getT('auth');
  const c = getT('common');
  const router = useRouter();
  const redeem = useRedeemShareLink();

  const onJoin = () => redeem.mutate(token, {
    onSuccess: (r) => {
      clearShareToken();
      toast.success(r.status === 'joined' ? t('join.joined', { role: c(`roles.${r.role}`) }) : t('join.already'));
      router.replace(`/proyecto/${r.projectId}`);
    },
    onError: (err) => {
      if (!isApiError(err)) return onProblem({ title: 'join.invalid', body: t('join.failed') });
      if (err.kind === 'rate_limited') return toast.error(t('join.rateLimited', { time: humanWait(err.retryAfterSeconds ?? 60) }));
      clearShareToken();
      if (err.code === 'membership_revoked') return onProblem({ title: 'join.revoked', body: err.message });
      if (err.kind === 'not_found' || err.kind === 'validation') return onProblem({ title: 'join.invalid', body: t('join.invalidBody') });
      return onProblem({ title: 'join.invalid', body: err.message });
    },
  });

  return (
    <div>
      <AuthHeading icon={<Link2 strokeWidth={1.5} />} title={t('join.title')} subtitle={t('join.body')} />
      <Button variant="primary" size="lg" className="w-full" loading={redeem.isPending} onClick={onJoin}>{t('join.submit')}</Button>
    </div>
  );
}

function SignInPrompt() {
  const t = getT('auth');
  return (
    <div>
      <AuthHeading icon={<LogIn strokeWidth={1.5} />} title={t('join.signIn')} subtitle={t('join.signInBody')} />
      <Button asChild variant="primary" size="lg" className="w-full"><Link href="/entrar?next=%2Funirse">{t('join.login')}</Link></Button>
      <Button asChild size="lg" className="mt-3 w-full"><Link href="/registro">{t('join.register')}</Link></Button>
      <Notice tone="info" className="mt-5">{t('join.registerHint')}</Notice>
    </div>
  );
}

function Message({ icon, title, body }: { readonly icon: ReactNode; readonly title: string; readonly body: string }) {
  const t = getT('auth');
  return (
    <div>
      <AuthHeading icon={icon} title={title} subtitle={body} />
      <Button asChild size="lg" className="w-full"><Link href="/proyectos">{t('join.goProjects')}</Link></Button>
    </div>
  );
}

function Busy({ label }: { readonly label: string }) {
  return (
    <div className="flex flex-col items-center py-10 text-center" role="status">
      <Spinner className="size-6 text-brand" />
      <p className="mt-4 text-sm text-fg-2">{label}</p>
    </div>
  );
}
