'use client';

import { useTranslations } from 'next-intl';

import { cn } from '@/lib/utils';
import type { SearchNote as Note } from '@/lib/search/smart';

/** Says when a search shows a tag or close matches instead of exactly what was typed. */
export function SearchNote({ note, className }: { note: Note | undefined; className?: string }) {
  const t = useTranslations('SmartSearch');
  if (!note) return null;
  return (
    <p role="status" className={cn('text-xs text-muted-foreground', className)}>
      {note.kind === 'tag' ? t('tag', { tag: note.tag }) : t('similar')}
    </p>
  );
}
