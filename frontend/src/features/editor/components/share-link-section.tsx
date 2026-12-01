'use client';

import { Link2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { isApiError } from '@/shared/api/errors';
import { useCreateShareLink, useRegenerateShareLink, useRevokeShareLink, useShareLink } from '@/shared/api/projects';
import type { InvitableRole, ShareLink } from '@/shared/api/types';
import { getT } from '@/shared/i18n';
import { shortDate } from '@/shared/lib/format';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { Select } from '@/shared/ui/controls';
import { Notice } from '@/shared/ui/notice';
import { ErrorState, Skeleton } from '@/shared/ui/states';
import { toast } from '@/shared/ui/toast';
import { IssuedShareLink } from './issued-share-link';

const ROLES: readonly InvitableRole[] = ['viewer', 'reviewer', 'editor'];
const EXPIRY = ['7', '1', '30', 'none'] as const;
const USES = ['none', '1', '5', '25', '100'] as const;
type Expiry = (typeof EXPIRY)[number];
type Uses = (typeof USES)[number];
const STATUS_TONE = { active: 'ok', expired: 'warn', exhausted: 'warn' } as const;

/**
 * F-054, F-055 · enlace de compartición, solo para el propietario (la API lo
 * vuelve a comprobar). El enlace completo solo existe en la respuesta de
 * crearlo o regenerarlo: se guarda en el estado de este componente y
 * desaparece al cerrar el diálogo.
 */
export function ShareLinkSection({ projectId }: { readonly projectId: string }) {
  const t = getT('share');
  const state = useShareLink(projectId);
  const create = useCreateShareLink(projectId);
  const regenerate = useRegenerateShareLink(projectId);
  const revoke = useRevokeShareLink(projectId);
  const [issuedUrl, setIssuedUrl] = useState<string | null>(null);
  const onError = (err: unknown) => toast.error(isApiError(err) ? err.message : t('link.failed'));

  const onCreate = (body: { role: InvitableRole; expiresInDays?: number; maxUses?: number }) =>
    create.mutate(body, { onSuccess: (r) => { setIssuedUrl(r.url); toast.security(t('link.created')); }, onError });
  const onRegenerate = () =>
    regenerate.mutate(undefined, { onSuccess: (r) => { setIssuedUrl(r.url); toast.security(t('link.regenerated')); }, onError });
  const onRevoke = () =>
    revoke.mutate(undefined, { onSuccess: () => { setIssuedUrl(null); toast.security(t('link.revoked'), t('link.revokedHint')); }, onError });

  return (
    <section aria-labelledby="share-link-title" className="mt-6">
      <h3 id="share-link-title" className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-fg-3">
        <Link2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />{t('link.title')}
      </h3>
      {state.isLoading ? <Skeleton className="h-24" /> : state.error ? <ErrorState compact error={state.error} onRetry={() => void state.refetch()} /> : (
        <div className="grid gap-3 rounded-[12px] p-3 shadow-[inset_0_0_0_1px_var(--border)]">
          {state.data?.link ? (
            <CurrentLink link={state.data.link} hasUrl={issuedUrl !== null} busy={regenerate.isPending || revoke.isPending} onRegenerate={onRegenerate} onRevoke={onRevoke} />
          ) : <NewLinkForm busy={create.isPending} onCreate={onCreate} />}
          {issuedUrl && state.data?.link && <IssuedShareLink url={issuedUrl} />}
          <p className="text-xs leading-relaxed text-fg-3">{t('link.revokeNote')}</p>
        </div>
      )}
    </section>
  );
}

function NewLinkForm({ busy, onCreate }: { readonly busy: boolean; readonly onCreate: (b: { role: InvitableRole; expiresInDays?: number; maxUses?: number }) => void }) {
  const t = getT('share');
  const c = getT('common');
  const [role, setRole] = useState<InvitableRole>('viewer');
  const [expiry, setExpiry] = useState<Expiry>('7');
  const [uses, setUses] = useState<Uses>('none');
  const submit = () => onCreate({ role, ...(expiry !== 'none' ? { expiresInDays: Number(expiry) } : {}), ...(uses !== 'none' ? { maxUses: Number(uses) } : {}) });
  return (
    <>
      <p className="text-[13px] leading-relaxed text-fg-2">{t('link.description')}</p>
      <div className="grid gap-2 sm:grid-cols-3">
        <Labeled text={t('link.role')}><Select label={t('link.role')} value={role} onValueChange={setRole} options={ROLES.map((r) => ({ value: r, label: c(`roles.${r}`), hint: c(`roles.${r}.hint`) }))} /></Labeled>
        <Labeled text={t('link.expiry')}><Select label={t('link.expiry')} value={expiry} onValueChange={setExpiry} options={EXPIRY.map((v) => ({ value: v, label: t(`link.expiry.${v}`) }))} /></Labeled>
        <Labeled text={t('link.uses')}><Select label={t('link.uses')} value={uses} onValueChange={setUses} options={USES.map((v) => ({ value: v, label: t(`link.uses.${v}`) }))} /></Labeled>
      </div>
      {role === 'editor' && <Notice tone="warn">{t('link.editorWarning')}</Notice>}
      <div><Button variant="primary" loading={busy} onClick={submit}>{t('link.create')}</Button></div>
    </>
  );
}

/** Rótulo visible; el selector ya lleva el mismo texto como nombre accesible. */
function Labeled({ text, children }: { readonly text: string; readonly children: ReactNode }) {
  return (
    <div>
      <span aria-hidden="true" className="mb-1 block text-xs font-medium text-fg-3">{text}</span>
      {children}
    </div>
  );
}

function CurrentLink({ link, hasUrl, busy, onRegenerate, onRevoke }: {
  readonly link: ShareLink; readonly hasUrl: boolean; readonly busy: boolean; readonly onRegenerate: () => void; readonly onRevoke: () => void;
}) {
  const t = getT('share');
  const c = getT('common');
  const uses = link.maxUses === null ? t('link.usesCount', { used: link.useCount }) : t('link.usesOf', { used: link.useCount, max: link.maxUses });
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-fg-2">
        <Badge tone={STATUS_TONE[link.status]}>{t(`link.status.${link.status}`)}</Badge>
        <span>{t('link.summary', { role: c(`roles.${link.role}`) })}</span>
        <span>{link.expiresAt ? t('link.expiresOn', { date: shortDate(link.expiresAt) }) : t('link.noExpiry')}</span>
        <span>{uses}</span>
      </div>
      {!hasUrl && <p className="text-xs leading-relaxed text-fg-3">{t('link.hidden')}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={onRegenerate} disabled={busy}>{t('link.regenerate')}</Button>
        <Button size="sm" variant="ghost" className="text-danger" onClick={onRevoke} disabled={busy}>{t('link.revoke')}</Button>
      </div>
    </>
  );
}
