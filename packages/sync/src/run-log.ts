import type { SheetPort } from './sheets-api.js';
import type { SyncResult } from './sync.js';

/** The Run log tab: one row per run, newest at the bottom. Counts and messages only, never amounts. */
export const RUN_LOG_TAB = 'Run log';
export const RUN_LOG_HEADERS = [
  'Run at (SGT)',
  'As of',
  'Mode',
  'Result',
  'Holdings',
  'Closed trades',
  'No price',
  'Errors',
  'Warnings',
  'Details',
] as const;

export type RunOutcome = 'Written' | 'Dry run' | 'Blocked' | 'Failed';

const MAX_DETAILS = 500;

/** "2026-12-15 07:45" in Singapore time. */
export function singaporeTimestamp(now = new Date()): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Singapore',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

export function outcomeOf(result: SyncResult): RunOutcome {
  if (result.wrote) return 'Written';
  return result.blockedBy ? 'Blocked' : 'Dry run';
}

const clip = (s: string) => (s.length > MAX_DETAILS ? `${s.slice(0, MAX_DETAILS - 1)}…` : s);

/** One Run log row for a run that finished, written or not. */
export function runLogRow(result: SyncResult, opts: { now?: Date; dryRun: boolean; note?: string }): (string | number)[] {
  const errors = result.issues.filter((i) => i.severity === 'error');
  const warnings = result.issues.filter((i) => i.severity === 'warning');
  const details = [
    ...(opts.note ? [opts.note] : []),
    ...(result.blockedBy ? [result.blockedBy] : []),
    ...errors.map((i) => `${i.where}: ${i.message}`),
    ...warnings.map((i) => `${i.where}: ${i.message}`),
  ].join('; ');
  return [
    singaporeTimestamp(opts.now),
    result.date,
    opts.dryRun ? 'Dry run' : 'Write',
    outcomeOf(result),
    result.holdingsRows,
    result.closedTradeRows,
    result.unpriced.join(', '),
    errors.length,
    warnings.length,
    clip(details),
  ];
}

/** One Run log row for a run that stopped with an exception (auth, network, a bug). */
export function failedRunLogRow(error: unknown, opts: { now?: Date; dryRun: boolean; date: string }): (string | number)[] {
  const message = error instanceof Error ? error.message : String(error);
  return [singaporeTimestamp(opts.now), opts.date, opts.dryRun ? 'Dry run' : 'Write', 'Failed', '', '', '', '', '', clip(message)];
}

/** Appends a row to the Run log. A failure here is reported, never allowed to hide the run's own result. */
export async function appendRunLog(sheet: SheetPort, row: (string | number)[]): Promise<string | null> {
  try {
    await sheet.append(`'${RUN_LOG_TAB}'!A:J`, [row]);
    return null;
  } catch (e) {
    return `Couldn't add to the Run log tab: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/**
 * What the console shows. The repo is public, so its Actions logs are too:
 * counts only, never symbols, accounts, amounts or issue text. The detail
 * goes to the Run log tab in the private Sheet.
 */
export function publicSummary(r: SyncResult): string {
  const n = (k: 'error' | 'warning') => r.issues.filter((i) => i.severity === k).length;
  return (
    `As of ${r.date}: ${r.holdingsRows} holdings, ${r.closedTradeRows} closed trades, ` +
    `${r.unpriced.length} without a price, ${n('error')} errors, ${n('warning')} warnings. Details: Run log tab.`
  );
}
