import type { ReactNode } from 'react';
import { api } from '../lib/api';
import { useAction, useSources } from '../lib/hooks';
import { useI18n } from '../i18n';
import { cx } from './ui';

/**
 * The heading of a source's block in Settings → Photo sources: its name, and the switch that turns
 * it on or off. A source that is off is not offered when creating a collection; its settings stay.
 */
export function SourceHeading({ id, children }: { id: string; children: ReactNode }) {
  const { t } = useI18n();
  const sources = useSources();
  const on = sources.data?.find((s) => s.id === id)?.enabled ?? true;
  const toggle = useAction((enabled: boolean) => api.put(`/api/settings/sources/${id}`, { enabled }), {
    invalidate: [['sources'], ['settings'], ['uploads-usage']],
  });
  return (
    <div className="flex items-start justify-between gap-3">
      <h2 className={cx('text-lg font-bold', !on && 'text-muted')}>{children}</h2>
      <label className="mt-0.5 flex shrink-0 items-center gap-2 text-[13px] font-semibold text-ink-2">
        {t(on ? 'settings.source_enabled' : 'sources.card_disabled')}
        <input type="checkbox" className="size-5 accent-[var(--ink)]" checked={on} disabled={sources.isLoading || toggle.isPending} onChange={(e) => toggle.mutate(e.target.checked)} />
      </label>
    </div>
  );
}
