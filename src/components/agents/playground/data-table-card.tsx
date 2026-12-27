'use client';

// A table the Assistant returned: preview rows, CSV / PDF download and a
// maximize view with search for long tables.

import { useMemo, useState } from 'react';
import { Download, FileText, Maximize2, Search, Table2 } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { SearchNote } from '@/components/search/search-note';
import { smartFilter } from '@/lib/search/smart';

export type Cell = string | number | null;
export interface DataTable {
  title: string;
  columns: { key: string; label: string }[];
  rows: Record<string, Cell>[];
  total: number;
  /** A reopened chat: rows in the saved file (only the first ones are here). */
  saved?: number;
}

const PREVIEW_ROWS = 8;

const fileName = (title: string, ext: string) =>
  `${title.replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'data'}-${new Date().toISOString().slice(0, 10)}.${ext}`;

/** RFC 4180 CSV; cells starting with = + - @ are prefixed so Excel won't run them as formulas. */
export function toCsv(t: DataTable): string {
  const esc = (v: Cell) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [t.columns.map((c) => esc(c.label)).join(','), ...t.rows.map((r) => t.columns.map((c) => esc(r[c.key])).join(','))].join('\r\n');
}

function downloadCsv(t: DataTable) {
  // BOM so Excel opens ₹ and other non-ASCII text correctly.
  const blob = new Blob(['\uFEFF' + toCsv(t)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName(t.title, 'csv');
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const html = (v: Cell) =>
  (v === null || v === undefined ? '' : String(v)).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Opens a print-ready page; the browser's "Save as PDF" makes the file. */
function downloadPdf(t: DataTable) {
  const w = window.open('', '_blank');
  if (!w) return;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${html(fileName(t.title, 'pdf'))}</title>
<style>body{font-family:system-ui,sans-serif;margin:24px;color:#111}h1{font-size:18px;margin:0 0 4px}p{color:#666;font-size:12px;margin:0 0 16px}
table{border-collapse:collapse;width:100%;font-size:11px}th,td{border:1px solid #ddd;padding:5px 7px;text-align:left}th{background:#f4f4f5}tr:nth-child(even) td{background:#fafafa}
@media print{@page{margin:12mm}}</style></head><body><h1>${html(t.title)}</h1><p>${t.rows.length} of ${t.total} rows · ${new Date().toLocaleString()}</p>
<table><thead><tr>${t.columns.map((c) => `<th>${html(c.label)}</th>`).join('')}</tr></thead><tbody>
${t.rows.map((r) => `<tr>${t.columns.map((c) => `<td>${html(r[c.key])}</td>`).join('')}</tr>`).join('')}
</tbody></table><script>window.onload=function(){window.print()}</script></body></html>`);
  w.document.close();
}

function Grid({ t, rows }: { t: DataTable; rows: Record<string, Cell>[] }) {
  return (
    <table className="w-full text-xs">
      <thead className="sticky top-0 z-10 bg-muted/90 text-left text-muted-foreground backdrop-blur">
        <tr>
          {t.columns.map((c) => (
            <th key={c.key} className="whitespace-nowrap px-3 py-2 font-medium">
              {c.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-border/60">
        {rows.map((r, i) => (
          <tr key={i} className="hover:bg-muted/40">
            {t.columns.map((c) => (
              <td key={c.key} className="whitespace-nowrap px-3 py-1.5 text-foreground">
                {r[c.key] ?? <span className="text-muted-foreground/50">—</span>}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function DataTableCard({ table: given, loadAll }: { table: DataTable; loadAll?: () => Promise<DataTable['rows']> }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState<DataTable['rows'] | null>(null);
  const [loadingAll, setLoadingAll] = useState(false);
  const table = useMemo(() => (all ? { ...given, rows: all } : given), [given, all]);
  const partial = !all && !!loadAll && (given.saved ?? 0) > given.rows.length;
  /** Every row, read from the saved file the first time it is needed. */
  const whole = async (then: (t: DataTable) => void) => {
    if (!partial) return then(table);
    setLoadingAll(true);
    try {
      const rows = await loadAll!();
      setAll(rows);
      then({ ...given, rows });
    } catch {
      toast.error('Could not load the full table. Try again.');
    } finally {
      setLoadingAll(false);
    }
  };
  const [q, setQ] = useState('');
  const { rows: filtered, note: searchNote } = useMemo(
    () =>
      smartFilter(table.rows, q, {
        text: (r) => table.columns.map((c) => String(r[c.key] ?? '')),
        phone: (r) => (r.phone ? String(r.phone) : null),
      }),
    [q, table]
  );
  const more = table.total > table.rows.length;

  const actions = (
    <div className="flex items-center gap-1">
      <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => void whole(downloadCsv)} disabled={!table.rows.length || loadingAll}>
        <Download className="mr-1 size-3.5" /> CSV
      </Button>
      <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => void whole(downloadPdf)} disabled={!table.rows.length || loadingAll}>
        <FileText className="mr-1 size-3.5" /> PDF
      </Button>
    </div>
  );

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
      <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
        <p className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
          <Table2 className="size-4 shrink-0 text-primary" />
          <span className="truncate">{table.title}</span>
          <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
            {table.total.toLocaleString('en-IN')} row{table.total === 1 ? '' : 's'}
          </span>
        </p>
        <div className="flex items-center gap-1">
          {actions}
          <Button variant="ghost" size="sm" className="h-7 w-7 p-0" disabled={loadingAll} onClick={() => void whole(() => setOpen(true))} aria-label="Maximize table">
            <Maximize2 className="size-3.5" />
          </Button>
        </div>
      </div>
      {table.rows.length === 0 ? (
        <p className="px-3 py-6 text-center text-xs text-muted-foreground">No matching records.</p>
      ) : (
        <div className="max-h-80 overflow-auto">
          <Grid t={table} rows={table.rows.slice(0, PREVIEW_ROWS)} />
        </div>
      )}
      {table.rows.length > PREVIEW_ROWS && (
        <button type="button" disabled={loadingAll} onClick={() => void whole(() => setOpen(true))} className="w-full border-t border-border/70 px-3 py-2 text-xs font-medium text-primary hover:bg-muted/40">
          {loadingAll ? 'Loading every row…' : `Show all ${(partial ? given.saved! : table.rows.length).toLocaleString('en-IN')} rows`}
        </button>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex h-[92dvh] max-w-[96vw] flex-col gap-3 p-4 sm:max-w-[96vw]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Table2 className="size-4 text-primary" /> {table.title}
            </DialogTitle>
            <DialogDescription>
              {filtered.length.toLocaleString('en-IN')} of {table.rows.length.toLocaleString('en-IN')} rows
              {more && ` · ${table.total.toLocaleString('en-IN')} matched in total (ask for a higher limit to get more)`}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search rows…" className="h-8 w-64 pl-8" />
              <SearchNote note={searchNote} className="mt-1" />
            </div>
            {actions}
          </div>
          <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border">
            <Grid t={table} rows={filtered} />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
