import {
  CLOSED_TRADES_HEADERS,
  CURRENT_HOLDINGS_HEADERS,
  closedTradesRows,
  currentHoldingsRows,
  parseLedger,
  rowsFromValues,
  runEngine,
  type EngineResult,
  type FxRate,
  type ISODate,
  type Issue,
  type Ledger,
  type MarketData,
} from '@tracker/engine';
import type { SheetPort } from './sheets-api.js';

/**
 * What the sync reads. Only the ledger columns: the live GOOGLEFINANCE
 * blocks to the right of Prices (H:O) and FX (H:I), and the formula columns
 * on Transactions (M:N), are left out.
 */
export const LEDGER_RANGES = {
  Accounts: 'Accounts!A:Z',
  'Asset Listing': "'Asset Listing'!A:Z",
  Transactions: 'Transactions!A:L',
  Prices: 'Prices!A:F',
  FX: 'FX!A:E',
} as const;

/** The two tabs the sync writes. Their header rows must match the engine's, or nothing is written. */
export const OUTPUT_TABS = [
  { tab: 'Current Holdings', headers: CURRENT_HOLDINGS_HEADERS, lastColumn: 'Y' },
  { tab: 'Closed Trades', headers: CLOSED_TRADES_HEADERS, lastColumn: 'R' },
] as const;

export interface SyncOptions {
  /** Valuation date, normally today in Singapore. */
  date: ISODate;
  /** Compute and report, but write nothing. */
  dryRun?: boolean;
  /** Extra FX rates from a feed. The FX tab wins on the same date. */
  fx?: FxRate[];
}

export interface SyncResult {
  date: ISODate;
  /** True once both tabs were written. */
  wrote: boolean;
  /** Why nothing was written, if it wasn't (besides a dry run). */
  blockedBy: string | null;
  holdingsRows: number;
  closedTradeRows: number;
  /** Open positions with no price on file, as "ACCOUNT SYMBOL". */
  unpriced: string[];
  issues: Issue[];
  /** What the run computed, for the database. Not for logs: it holds real figures. */
  computed: { ledger: Ledger; market: MarketData; result: EngineResult };
}

const quoteTab = (tab: string) => (/^[A-Za-z0-9_]+$/.test(tab) ? tab : `'${tab}'`);

/** Today's date in Singapore, the base for "as of". */
export function todayInSingapore(now = new Date()): ISODate {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/**
 * Reads the ledger tabs, runs the engine and rewrites Current Holdings and
 * Closed Trades below their header rows. Rows left over from a longer
 * previous run are cleared. Formatting is never touched.
 *
 * Writes nothing if a header row has drifted from the contract or if any
 * error was found (a bad ledger row, a missing FX rate): the tabs then keep
 * the last good run rather than show partial figures.
 */
export async function syncSheet(sheet: SheetPort, options: SyncOptions): Promise<SyncResult> {
  const ledgerKeys = Object.keys(LEDGER_RANGES) as (keyof typeof LEDGER_RANGES)[];
  const headerRanges = OUTPUT_TABS.map((t) => `${quoteTab(t.tab)}!A1:${t.lastColumn}1`);
  const values = await sheet.read([...ledgerKeys.map((k) => LEDGER_RANGES[k]), ...headerRanges]);

  const tab = (k: keyof typeof LEDGER_RANGES) => rowsFromValues(values[ledgerKeys.indexOf(k)] ?? []);
  const { ledger, issues: parseIssues } = parseLedger({
    Accounts: tab('Accounts'),
    'Asset Listing': tab('Asset Listing'),
    Transactions: tab('Transactions'),
    Prices: tab('Prices'),
    FX: tab('FX'),
  });

  const market: MarketData = { fx: options.fx ?? [] };
  const result = runEngine(ledger, market, { date: options.date });
  const holdings = currentHoldingsRows(result).slice(1);
  const closed = closedTradesRows(result).slice(1);
  const issues = [...parseIssues, ...result.issues];
  const unpriced = result.valuation.positions
    .filter((p) => !p.closed && p.price.missing)
    .map((p) => `${p.accountId} ${p.symbol}`);
  const base = {
    date: options.date,
    holdingsRows: holdings.length,
    closedTradeRows: closed.length,
    unpriced,
    issues,
    computed: { ledger, market, result },
  };

  const drift = OUTPUT_TABS.flatMap((t, i) => {
    const found = (values[ledgerKeys.length + i]?.[0] ?? []).map((h) => String(h ?? '').trim());
    const expected: readonly string[] = t.headers;
    const same = found.length === expected.length && expected.every((h, j) => found[j] === h);
    return same ? [] : [`${t.tab} headers don't match the contract (expected: ${expected.join(', ')})`];
  });
  const errors = issues.filter((i) => i.severity === 'error');
  const blockedBy =
    drift.length > 0
      ? drift.join('; ')
      : errors.length > 0
        ? `${errors.length} error${errors.length === 1 ? '' : 's'} in the ledger or prices; fix them and run again`
        : null;
  if (blockedBy || options.dryRun) return { ...base, wrote: false, blockedBy };

  const out = [
    { t: OUTPUT_TABS[0], rows: holdings },
    { t: OUTPUT_TABS[1], rows: closed },
  ];
  await sheet.write(
    out.filter((o) => o.rows.length > 0).map((o) => ({ range: `${quoteTab(o.t.tab)}!A2:${o.t.lastColumn}${o.rows.length + 1}`, values: o.rows })),
  );
  await sheet.clear(out.map((o) => `${quoteTab(o.t.tab)}!A${o.rows.length + 2}:${o.t.lastColumn}`));
  return { ...base, wrote: true, blockedBy: null };
}
