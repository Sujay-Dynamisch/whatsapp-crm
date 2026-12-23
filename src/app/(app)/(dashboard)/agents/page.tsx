'use client';

import { PageGuide } from '@/components/guide/page-guide';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Bot, Settings2, BarChart3, Loader2 } from 'lucide-react';
import { SparkIcon } from '@/components/agents/spark-icon';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { AiPlayground, type PlaygroundAccessInfo } from '@/components/agents/ai-playground';
import { AiUsageCard } from '@/components/agents/ai-usage';
import { AiConfig } from '@/components/settings/ai-config';
import { BackupModelCard } from '@/components/agents/backup-model-card';
import { ModelStatusCard } from '@/components/agents/model-status-card';
import { WindowKeepaliveCard } from '@/components/agents/window-keepalive-card';
import { useAuth } from '@/hooks/use-auth';
import { canEditSettings } from '@/lib/auth/roles';

type Tab = 'playground' | 'setup' | 'usage';

export default function AgentsPage() {
  const t = useTranslations('Agents');
  const { accountRole, hasFeature } = useAuth();
  const canViewUsage = accountRole ? canEditSettings(accountRole) : false;
  const [tab, setTab] = useState<Tab>('playground');
  const [decided, setDecided] = useState(false);
  const [access, setAccess] = useState<PlaygroundAccessInfo | null>(null);
  // Callers only get the Playground (limited to their own leads, 10 a day).
  const callerOnly = access?.scope === 'caller';

  // Land first-time users on Setup, returning users on the Playground.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const info = await fetch('/api/ai/assistant')
          .then((r) => (r.ok ? (r.json() as Promise<PlaygroundAccessInfo>) : null))
          .catch(() => null);
        if (cancelled) return;
        setAccess(info);
        if (info?.scope === 'caller') {
          setTab('playground');
          return;
        }
        const res = await fetch('/api/ai/config');
        const data = await res.json().catch(() => ({}));
        if (!cancelled) setTab(data?.configured ? 'playground' : 'setup');
      } catch {
        if (!cancelled) setTab('setup');
      } finally {
        if (!cancelled) setDecided(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div>
      <div className="flex items-center gap-2">
        <Bot className="h-6 w-6 text-primary" />
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            {t('title')}
          </h1>
          <PageGuide module="agents" />
        </div>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        {t('description')}
      </p>

      {!decided ? (
        <div className="mt-6 space-y-6">
          {/* Skeleton Tabs List */}
          <div className="flex items-center gap-2 border-b border-border/40 pb-2">
            <div className="h-9 w-28 animate-pulse rounded-md bg-muted/60" />
            <div className="h-9 w-24 animate-pulse rounded-md bg-muted/40" />
            <div className="h-9 w-24 animate-pulse rounded-md bg-muted/40" />
          </div>

          {/* Loader Card */}
          <div className="flex min-h-[380px] flex-col items-center justify-center rounded-xl border border-border/60 bg-card/40 p-8 shadow-xs backdrop-blur-xs">
            <div className="relative flex items-center justify-center">
              <div className="absolute inset-0 rounded-full bg-primary/20 blur-xl animate-pulse" />
              <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 border border-primary/20 shadow-inner">
                <Loader2 className="h-7 w-7 animate-spin text-primary" />
              </div>
            </div>
            <h3 className="mt-4 text-base font-semibold text-foreground">
              Loading AI Agent...
            </h3>
            <p className="mt-1 text-xs text-muted-foreground animate-pulse">
              Checking agent status and configuration
            </p>
          </div>
        </div>
      ) : (
        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as Tab)}
          className="mt-6"
        >
          <TabsList>
            <TabsTrigger value="playground">
              <SparkIcon className="mr-1.5 h-4 w-4" /> {t('tabPlayground')}
            </TabsTrigger>
            {!callerOnly && (
              <TabsTrigger value="setup">
                <Settings2 className="mr-1.5 h-4 w-4" /> {t('tabSetup')}
              </TabsTrigger>
            )}
            {canViewUsage && !callerOnly && (
              <TabsTrigger value="usage">
                <BarChart3 className="mr-1.5 h-4 w-4" /> {t('tabUsage')}
              </TabsTrigger>
            )}
          </TabsList>

          <TabsContent value="playground" className="mt-4">
            <AiPlayground access={access} onGoToSetup={callerOnly ? undefined : () => setTab('setup')} />
          </TabsContent>

          {!callerOnly && (
          <TabsContent value="setup" className="mt-4">
            {canViewUsage && <ModelStatusCard />}
            <AiConfig />
            <BackupModelCard />
            {hasFeature('window_keepalive') && <WindowKeepaliveCard />}
          </TabsContent>
          )}

          {canViewUsage && !callerOnly && (
            <TabsContent value="usage" className="mt-4">
              <ModelStatusCard />
              <AiUsageCard />
            </TabsContent>
          )}
        </Tabs>
      )}
    </div>
  );
}
