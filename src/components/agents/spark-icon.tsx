// The AI Agent mark (public/ai-agent-logo.png, the coral starburst).
// Sized by className like a lucide icon (size-4, size-6, h-4 w-4 …).

/* eslint-disable @next/next/no-img-element -- tiny static icon; next/image adds nothing here */
import { cn } from '@/lib/utils';

export function SparkIcon({ className }: { className?: string }) {
  return <img src="/ai-agent-logo.png" alt="" aria-hidden draggable={false} className={cn('size-4 shrink-0 select-none object-contain', className)} />;
}
