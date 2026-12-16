import type { SupabaseClient } from '@supabase/supabase-js';
import type { ClosedTradeRow, DailyRow, DashboardData, PortfolioRow, PositionRow } from './types';

/** Postgres numeric can arrive as a string; everything numeric is made a number here. */
function numbers<T extends object>(row: T): T {
  const out = { ...row } as Record<string, unknown>;
  for (const [k, v] of Object.entries(out)) {
    if (typeof v === 'string' && /^-?\d+(\.\d+)?(e-?\d+)?$/i.test(v) && !/(date|as_of|symbol|account_id|sleeve|series)$/.test(k)) out[k] = Number(v);
  }
  return out as T;
}

export class NoAccessError extends Error {}

/** Everything the dashboard shows, as of the latest run in the database. */
export async function loadDashboard(db: SupabaseClient): Promise<DashboardData> {
  const latest = await db.from('portfolio_snapshot').select('*').order('as_of', { ascending: false }).limit(1);
  if (latest.error) throw new Error(latest.error.message);
  const portfolio = latest.data?.[0] as PortfolioRow | undefined;
  // Row-level security returns no rows, not an error, to anyone not on app_user.
  if (!portfolio) throw new NoAccessError('No data visible to this account');

  const [positions, daily, closed, run] = await Promise.all([
    db.from('position_snapshot').select('*').eq('as_of', portfolio.as_of),
    db.from('daily_value').select('*').order('date').limit(20000),
    db.from('closed_trade').select('*').order('date', { ascending: false }),
    db.from('sync_run').select('run_at').order('run_at', { ascending: false }).limit(1),
  ]);
  for (const r of [positions, daily, closed, run]) if (r.error) throw new Error(r.error.message);
  return {
    portfolio: numbers(portfolio),
    positions: (positions.data as PositionRow[]).map(numbers),
    daily: (daily.data as DailyRow[]).map(numbers),
    closedTrades: (closed.data as ClosedTradeRow[]).map(numbers),
    lastSync: (run.data?.[0] as { run_at: string } | undefined)?.run_at ?? null,
  };
}

export type GroupBy = 'asset' | 'account' | 'sleeve' | 'class';

export interface Line {
  key: string;
  label: string;
  sublabel: string;
  quantity: number | null;
  avgCost: number | null;
  costCurrency: string;
  price: number | null;
  priceCurrency: string;
  priceDate: string | null;
  valueSgd: number | null;
  costSgd: number;
  openSgd: number | null;
  realisedSgd: number;
  incomeSgd: number;
  totalGainSgd: number | null;
  closed: boolean;
  unpriced: boolean;
}

export interface Group {
  key: string;
  label: string;
  lines: Line[];
  valueSgd: number;
  /** Cost of held positions that have a price, so open % compares like with like. */
  pricedCostSgd: number;
  openSgd: number;
  realisedSgd: number;
  incomeSgd: number;
  totalGainSgd: number;
}

const income = (p: PositionRow) => p.dividends_sgd + p.opening_income_sgd;

function lineOf(p: PositionRow): Line {
  return {
    key: `${p.account_id}|${p.symbol}|${p.sleeve}`,
    label: p.symbol,
    sublabel: p.name,
    quantity: p.quantity,
    avgCost: p.avg_cost,
    costCurrency: p.cost_currency,
    price: p.price,
    priceCurrency: p.price_currency,
    priceDate: p.price_date,
    valueSgd: p.market_value_sgd,
    costSgd: p.total_cost_sgd,
    openSgd: p.unrealised_sgd,
    realisedSgd: p.realised_sgd,
    incomeSgd: income(p),
    totalGainSgd: p.total_gain_sgd ?? (p.closed ? p.realised_sgd + income(p) : null),
    closed: p.closed,
    unpriced: !p.closed && p.price === null,
  };
}

/**
 * One line per symbol across every account and sleeve. Average cost is shown
 * only when all the lots share a cost currency, and is the combined cost over
 * the combined quantity, so it's the same rule as within one account.
 */
function bySymbol(positions: PositionRow[]): Line[] {
  const groups = new Map<string, PositionRow[]>();
  for (const p of positions) groups.set(p.symbol, [...(groups.get(p.symbol) ?? []), p]);
  return [...groups.entries()].map(([symbol, ps]) => {
    const held = ps.filter((p) => !p.closed);
    const qty = held.reduce((s, p) => s + p.quantity, 0);
    const oneCcy = new Set(held.map((p) => p.cost_currency)).size === 1;
    const cost = held.reduce((s, p) => s + p.total_cost, 0);
    const priced = held.filter((p) => p.price !== null);
    const sum = (f: (p: PositionRow) => number | null, rows = ps) => rows.reduce((s, p) => s + (f(p) ?? 0), 0);
    const first = held[0] ?? ps[0]!;
    const value = priced.length ? sum((p) => p.market_value_sgd, priced) : null;
    const open = priced.length ? sum((p) => p.unrealised_sgd, priced) : null;
    const realised = sum((p) => p.realised_sgd);
    const inc = sum(income);
    const accounts = [...new Set(ps.map((p) => p.account_id))];
    return {
      key: symbol,
      label: symbol,
      sublabel: `${first.name} · ${accounts.length === 1 ? accounts[0] : `${accounts.length} accounts`}`,
      quantity: held.length ? qty : null,
      avgCost: held.length && oneCcy && qty > 0 ? cost / qty : null,
      costCurrency: first.cost_currency,
      price: first.price,
      priceCurrency: first.price_currency,
      priceDate: first.price_date,
      valueSgd: held.length ? value : null,
      costSgd: sum((p) => p.total_cost_sgd, held),
      openSgd: open,
      realisedSgd: realised,
      incomeSgd: inc,
      // Nothing priced, sold or paid yet: no gain to show, rather than a misleading 0.
      totalGainSgd: open === null && realised === 0 && inc === 0 ? null : (open ?? 0) + realised + inc,
      closed: held.length === 0,
      unpriced: held.length > 0 && priced.length < held.length,
    };
  });
}

function groupOf(key: string, label: string, lines: Line[]): Group {
  const held = lines.filter((l) => !l.closed);
  const sum = (f: (l: Line) => number | null, ls = lines) => ls.reduce((s, l) => s + (f(l) ?? 0), 0);
  return {
    key,
    label,
    lines: [...lines].sort((a, b) => Number(a.closed) - Number(b.closed) || (b.valueSgd ?? -1) - (a.valueSgd ?? -1) || b.realisedSgd - a.realisedSgd),
    valueSgd: sum((l) => l.valueSgd, held),
    pricedCostSgd: sum((l) => (l.valueSgd === null ? 0 : l.costSgd), held),
    openSgd: sum((l) => l.openSgd, held),
    realisedSgd: sum((l) => l.realisedSgd),
    incomeSgd: sum((l) => l.incomeSgd),
    totalGainSgd: sum((l) => l.openSgd, held) + sum((l) => l.realisedSgd) + sum((l) => l.incomeSgd),
  };
}

/** Holdings as the dashboard lists them: one group for "asset", else one group per account, sleeve or asset class. */
export function groupPositions(positions: PositionRow[], by: GroupBy): Group[] {
  if (by === 'asset') return [groupOf('all', 'All holdings', bySymbol(positions))];
  const field = { account: 'account_id', sleeve: 'sleeve', class: 'asset_class' } as const;
  const groups = new Map<string, PositionRow[]>();
  for (const p of positions) {
    const k = String(p[field[by]]);
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  return [...groups.entries()]
    .map(([k, ps]) => groupOf(k, k, ps.map(lineOf)))
    .sort((a, b) => b.valueSgd - a.valueSgd);
}

/** Open P&L as a share of what the priced holdings cost. Null when nothing is priced. */
export const openPct = (g: Pick<Group, 'openSgd' | 'pricedCostSgd'>) => (g.pricedCostSgd > 0 ? g.openSgd / g.pricedCostSgd : null);

/** Daily points for one series, oldest first. */
export const seriesOf = (daily: DailyRow[], series: string) => daily.filter((d) => d.series === series).sort((a, b) => a.date.localeCompare(b.date));

/** The series names available, as tabs: total first, then accounts, then sleeves. */
export function seriesNames(daily: DailyRow[]): string[] {
  const names = [...new Set(daily.map((d) => d.series))];
  const rank = (s: string) => (s === 'total' ? 0 : s.startsWith('account:') ? 1 : 2);
  return names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}
