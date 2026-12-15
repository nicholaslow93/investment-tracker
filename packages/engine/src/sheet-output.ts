import type { EngineResult } from './index.js';
import { sleeveLabel, type Decimal } from './types.js';

/**
 * The two tabs the tracker writes back to the Sheet. Headers here are the
 * contract with those tabs (see README); change both together.
 */
export const CURRENT_HOLDINGS_HEADERS = [
  'Account ID',
  'Symbol',
  'Sleeve',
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
  'Income before cut-off (SGD)',
  'Total return (SGD)',
  'Lending value (SGD)',
  'As of',
] as const;

export const CLOSED_TRADES_HEADERS = [
  'Date',
  'Account ID',
  'Symbol',
  'Sleeve',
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

/**
 * Open positions only, largest first. With no price on file, value-based
 * columns are left blank rather than showing cost: cost converted at today's
 * FX would show a currency move as if it were P&L.
 */
export function currentHoldingsRows(result: EngineResult): Cell[][] {
  const date = result.valuation.summary.date;
  const rows = result.valuation.positions
    .filter((p) => !p.closed)
    .sort((a, b) => Number(a.price.missing) - Number(b.price.missing) || b.marketValueSgd.cmp(a.marketValueSgd))
    .map((p): Cell[] => {
      const v = (cell: Cell): Cell => (p.price.missing ? '' : cell);
      return [
      p.accountId,
      p.symbol,
      sleeveLabel(p.sleeve),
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
      p.price.missing ? 'No price on file yet' : p.price.source,
      v(num(p.marketValueSgd)),
      v(num(p.unrealisedPnlSgd)),
      v(pct(p.totalCostSgd.isZero() ? null : p.unrealisedPnlSgd.div(p.totalCostSgd))),
      num(p.realisedPnlSgd),
      num(p.dividendsNetSgd),
      num(p.openingIncomeSgd),
      v(num(p.totalReturnSgd)),
      v(num(p.lendingValueSgd)),
      date,
    ];
    });
  return [[...CURRENT_HOLDINGS_HEADERS], ...rows];
}

/** Every sale, newest first. */
export function closedTradesRows(result: EngineResult): Cell[][] {
  const names = new Map(result.valuation.positions.map((p) => [`${p.accountId}|${p.symbol}`, p.name]));
  const rows = result.realisedTrades.map((s): Cell[] => [
    s.date,
    s.accountId,
    s.symbol,
    sleeveLabel(s.sleeve),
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
