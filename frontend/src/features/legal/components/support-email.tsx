'use client';

import { useMounted } from '@/shared/hooks/use-mounted';
import { getT } from '@/shared/i18n';

export function SupportEmail({ email, href }: { readonly email: string; readonly href: string }) {
  const mounted = useMounted();
  const label = getT('legal')('contact.label');

  // Cloudflare reescribe los mailto del HTML y añade un script sin el nonce de la CSP.
  return (
    <>
      <span className="font-medium text-fg">{label}: </span>
      {mounted ? (
        <a href={href} className="rounded-sm text-brand underline underline-offset-4">{email}</a>
      ) : (
        <noscript>
          <input readOnly aria-label={label} value={email} size={email.length} className="max-w-full rounded-sm border border-line bg-bg px-1 text-fg" />
        </noscript>
      )}
    </>
  );
}
