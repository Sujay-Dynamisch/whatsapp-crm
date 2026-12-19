// When does a failing lead feed count as "down"? One rule for the admin
// alerts, the red banner and the daily summary. A short gap loses nothing
// (every run re-reads the last hour), so it is only called down after 15
// minutes of failing in a row.

export const FEED_ALERT_AFTER_MS = 15 * 60_000;

/** The failure part of lead_sync_sources.last_report. */
export interface FeedFailure {
  error: string;
  /** First failed run in a row. */
  failing_since: string;
  /** Failing long enough to be called down. */
  alerted: boolean;
}

/** The error to show admins, or null while the feed works or the gap is short. */
export function feedDownError(report: { error?: string; alerted?: boolean } | null | undefined): string | null {
  // Reports saved before this rule have no `alerted`; admins were told at once.
  return report?.error && report.alerted !== false ? report.error : null;
}

export function feedFailure(previous: Partial<FeedFailure> | null | undefined, error: string, now: Date): FeedFailure {
  const since = previous?.error && previous.failing_since ? previous.failing_since : now.toISOString();
  return {
    error,
    failing_since: since,
    alerted: feedDownError(previous) !== null || now.getTime() - Date.parse(since) >= FEED_ALERT_AFTER_MS,
  };
}
