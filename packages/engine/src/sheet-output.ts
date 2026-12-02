import type { EngineResult } from './index.js';
import type { Decimal } from './types.js';

/**
 * The two tabs the tracker writes back to the Sheet. Headers here are the
 * contract with those tabs (see README); change both together.
 */
export const CURRENT_HOLDINGS_HEADERS = [
  'Account ID',
  'Symbol',
  'Name',
  'Asset class',
  'Role',
  'Leveraged',
  'Quantity',
  'Avg cost',
  'Cost currency',
  'Total cost',
  'Total cost (SGD)',
  'Price',
  'Price currency',
  'Price date',
  'Price source',
  'Market value (SGD)',
  'Unrealised P&L (SGD)',
  'Unrealised P&L %',
  'Realised P&L (SGD)',
  'Dividends net (SGD)',
  'Total return (SGD)',
  'Lending value (SGD)',
  'As of',
] as const;

export const CLOSED_TRADES_HEADERS = [
  'Date',
  'Account ID',
  'Symbol',
  'Name',
  'Quantity',
  'Currency',
  'Sale price',
  'Proceeds',
  'Cost currency',
  'Avg cost',
  'Cost',
  'Realised P&L',
  'Realised P&L (SGD)',
  'Realised %',
  'Fees',
  'Position closed',
  'Transactions row',
] as const;

export type Cell = string | number;

const num = (d: Decimal, dp = 2): number => Number(d.toFixed(dp));
const pct = (d: Decimal | null): Cell => (d === null ? '' : Number(d.toFixed(6)));

/** Open positions only, largest first. A missing price is left blank, not shown as cost. */
export function currentHoldingsRows(result: EngineResult): Cell[][] {
  const date = result.valuation.summary.date;
  const rows = result.valuation.positions
    .filter((p) => !p.closed)
    .sort((a, b) => b.marketValueSgd.cmp(a.marketValueSgd))
    .map((p): Cell[] => [
      p.accountId,
      p.symbol,
      p.name,
      p.assetClass,
      p.role,
      p.leveraged ? 'Y' : '',
      num(p.quantity, 6),
      num(p.avgCost, 6),
      p.costCurrency,
      num(p.totalCost),
      num(p.totalCostSgd),
      p.price.missing ? '' : num(p.price.price, 6),
      p.price.missing ? '' : p.price.currency,
      p.price.missing ? '' : p.price.date,
      p.price.missing ? 'No price on file: valued at cost' : p.price.source,
      num(p.marketValueSgd),
      num(p.unrealisedPnlSgd),
      pct(p.totalCostSgd.isZero() ? null : p.unrealisedPnlSgd.div(p.totalCostSgd)),
      num(p.realisedPnlSgd),
      num(p.dividendsNetSgd),
      num(p.totalReturnSgd),
      num(p.lendingValueSgd),
      date,
    ]);
  return [[...CURRENT_HOLDINGS_HEADERS], ...rows];
}

/** Every sale, newest first. */
export function closedTradesRows(result: EngineResult): Cell[][] {
  const names = new Map(result.valuation.positions.map((p) => [`${p.accountId}|${p.symbol}`, p.name]));
  const rows = result.realisedTrades.map((s): Cell[] => [
    s.date,
    s.accountId,
    s.symbol,
    names.get(`${s.accountId}|${s.symbol}`) ?? '',
    num(s.quantity, 6),
    s.currency,
    num(s.salePrice, 6),
    num(s.proceeds),
    s.costCurrency,
    num(s.avgCost, 6),
    num(s.cost),
    num(s.realised),
    num(s.realisedSgd),
    pct(s.realisedPct),
    num(s.fees),
    s.closedPosition ? 'Y' : '',
    s.row,
  ]);
  return [[...CLOSED_TRADES_HEADERS], ...rows];
}
