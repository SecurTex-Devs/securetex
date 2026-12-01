'use client';

import { Copy } from 'lucide-react';
import { getT } from '@/shared/i18n';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/field';
import { Notice } from '@/shared/ui/notice';
import { toast } from '@/shared/ui/toast';

/**
 * El enlace recién emitido, mostrado una sola vez. Solo se copia al
 * portapapeles a petición: nunca se guarda en almacenamiento del navegador.
 */
export function IssuedShareLink({ url }: { readonly url: string }) {
  const t = getT('share');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(t('link.copied'));
    } catch {
      toast.error(t('link.copyFailed'));
    }
  };
  return (
    <div className="grid gap-2">
      <div className="flex gap-2">
        <Input readOnly value={url} aria-label={t('link.url')} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
        <Button onClick={() => void copy()} leading={<Copy className="size-4" strokeWidth={1.75} aria-hidden="true" />}>{t('link.copy')}</Button>
      </div>
      <Notice tone="warn">{t('link.once')}</Notice>
    </div>
  );
}
