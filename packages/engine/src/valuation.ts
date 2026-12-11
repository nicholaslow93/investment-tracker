import type { FxQuote } from './fx.js';
import type { Flow, PositionState, Replay } from './replay.js';
import { BASE_CURRENCY, Decimal, type Currency, type ISODate, type Role, type Scope, type Sleeve } from './types.js';

const ZERO = new Decimal(0);

/** The price used for a valuation, with its own date and source. */
export interface PriceUsed {
  price: Decimal;
  currency: Currency;
  date: ISODate;
  source: string;
  /** True when no price exists on or before the date and cost stood in. */
  missing: boolean;
}

export interface PositionReport {
  accountId: string;
  symbol: string;
  name: string;
  assetClass: string;
  role: Role;
  leveraged: boolean;
  /** '' = Core. */
  sleeve: Sleeve;
  /** Valued as a whole from the policy value you enter (ILPs). */
  wholeValue: boolean;
  quoteCurrency: Currency;
  costCurrency: Currency;
  quantity: Decimal;
  /** Per unit, in costCurrency. For a whole-value holding, the total cost. */
  avgCost: Decimal;
  totalCost: Decimal;
  totalCostSgd: Decimal;
  price: PriceUsed;
  /** In the price's currency. Whole-value: policy value ± premiums/withdrawals since it. */
  marketValue: Decimal;
  marketValueSgd: Decimal;
  fx: FxQuote;
  /** In costCurrency, market value converted at today's rate. */
  unrealisedPnl: Decimal;
  /** Market value in SGD today minus cost in SGD at trade dates. Includes FX moves. */
  unrealisedPnlSgd: Decimal;
  realisedPnl: Decimal;
  realisedPnlSgd: Decimal;
  /** Dividends and coupons received, net of tax withheld. */
  dividendsNet: Decimal;
  dividendsNetSgd: Decimal;
  dividendTax: Decimal;
  dividendTaxSgd: Decimal;
  /** Income received before the cut-off, net, in SGD at the cut-off's FX. */
  openingIncomeSgd: Decimal;
  /** Since purchase: unrealised + realised + dividends since the cut-off + income before it, in SGD. */
  totalReturnSgd: Decimal;
  lendingLtv: Decimal;
  /** marketValueSgd × lendingLtv. */
  lendingValueSgd: Decimal;
  /** Quantity is zero; kept for its realised P&L and dividends. */
  closed: boolean;
  hasHoldingRow: boolean;
}

/** One symbol summed across every account in view. */
export interface SymbolTotal {
  symbol: string;
  name: string;
  assetClass: string;
  role: Role;
  /** True if any account's holding is leveraged. */
  leveraged: boolean;
  accounts: string[];
  quantity: Decimal;
  /** Set only when every account holds it in the same cost currency. */
  costCurrency: Currency | null;
  avgCost: Decimal | null;
  totalCost: Decimal | null;
  totalCostSgd: Decimal;
  avgCostSgd: Decimal;
  marketValueSgd: Decimal;
  unrealisedPnlSgd: Decimal;
  realisedPnlSgd: Decimal;
  dividendsNetSgd: Decimal;
  dividendTaxSgd: Decimal;
  totalReturnSgd: Decimal;
  lendingValueSgd: Decimal;
}

export interface PortfolioSummary {
  date: ISODate;
  /** Market value of everything held. There is no cash in the tracker. */
  totalValueSgd: Decimal;
  costSgd: Decimal;
  unrealisedPnlSgd: Decimal;
  realisedPnlSgd: Decimal;
  dividendsNetSgd: Decimal;
  dividendTaxSgd: Decimal;
  /** Income received before the cut-off. */
  openingIncomeSgd: Decimal;
  /** Unrealised + realised + dividends + income before the cut-off. */
  totalReturnSgd: Decimal;
  /** Bought less sold since the cut-off (plus transfers from outside the view). */
  netInvestedSgd: Decimal;
  lendingValueSgd: Decimal;
  /** Market value of holdings flagged Leveraged. */
  leveragedValueSgd: Decimal;
  /** Market value by Role. */
  valueByRoleSgd: Record<Role, Decimal>;
}

export interface Valuation {
  positions: PositionReport[];
  totals: SymbolTotal[];
  summary: PortfolioSummary;
}

export type Include = (accountId: string, sleeve: Sleeve) => boolean;

export function inScope(scope: Scope | undefined): Include {
  const accounts = scope?.accounts ? new Set(scope.accounts) : null;
  const sleeves = scope?.sleeves ? new Set(scope.sleeves) : null;
  return (id, sleeve) => (!accounts || accounts.has(id)) && (!sleeves || sleeves.has(sleeve));
}

/** A flow counts for a view unless its matching leg is also in the view. */
export function flowCounts(f: Flow, include: Include): boolean {
  return include(f.accountId, f.sleeve) && !(f.counterparty !== undefined && include(f.counterparty, f.sleeve));
}

export function valuePosition(replay: Replay, p: PositionState, date: ISODate): PositionReport {
  const lv = replay.localValue(p, date);
  const price: PriceUsed = lv.price
    ? { ...lv.price, missing: false }
    : {
        price: p.quantity.isZero() ? ZERO : p.cost.div(p.quantity),
        currency: p.costCurrency,
        date,
        source: 'cost (no price on file)',
        missing: true,
      };
  const marketValue = lv.value;
  const fx = replay.fx.quote(lv.currency, BASE_CURRENCY, date);
  const marketValueSgd = marketValue.mul(fx.rate);
  const mvInCost = replay.fx.convert(marketValue, lv.currency, p.costCurrency, date);
  const unrealisedPnlSgd = marketValueSgd.minus(p.costSgd);
  return {
    accountId: p.accountId,
    symbol: p.symbol,
    name: p.name,
    assetClass: p.assetClass,
    role: p.role,
    leveraged: p.leveraged,
    sleeve: p.sleeve,
    wholeValue: p.wholeValue,
    quoteCurrency: p.quoteCurrency,
    costCurrency: p.costCurrency,
    quantity: p.quantity,
    avgCost: p.quantity.isZero() ? ZERO : p.cost.div(p.quantity),
    totalCost: p.cost,
    totalCostSgd: p.costSgd,
    price,
    marketValue,
    marketValueSgd,
    fx,
    unrealisedPnl: mvInCost.minus(p.cost),
    unrealisedPnlSgd,
    realisedPnl: p.realised,
    realisedPnlSgd: p.realisedSgd,
    dividendsNet: p.dividendsNet,
    dividendsNetSgd: p.dividendsNetSgd,
    dividendTax: p.dividendTax,
    dividendTaxSgd: p.dividendTaxSgd,
    openingIncomeSgd: p.openingIncomeSgd,
    totalReturnSgd: unrealisedPnlSgd.plus(p.realisedSgd).plus(p.dividendsNetSgd).plus(p.openingIncomeSgd),
    lendingLtv: p.lendingLtv,
    lendingValueSgd: marketValueSgd.mul(p.lendingLtv),
    closed: p.quantity.isZero(),
    hasHoldingRow: p.hasHoldingRow,
  };
}

function sum<T>(items: T[], f: (x: T) => Decimal): Decimal {
  return items.reduce((acc, x) => acc.plus(f(x)), ZERO);
}

export function aggregateBySymbol(positions: PositionReport[]): SymbolTotal[] {
  const groups = new Map<string, PositionReport[]>();
  for (const p of positions) {
    const list = groups.get(p.symbol) ?? [];
    list.push(p);
    groups.set(p.symbol, list);
  }
  const out: SymbolTotal[] = [];
  for (const [symbol, list] of groups) {
    const quantity = sum(list, (p) => p.quantity);
    const ccys = new Set(list.map((p) => p.costCurrency));
    const costCurrency = ccys.size === 1 ? [...ccys][0]! : null;
    const totalCost = costCurrency ? sum(list, (p) => p.totalCost) : null;
    const totalCostSgd = sum(list, (p) => p.totalCostSgd);
    out.push({
      symbol,
      name: list.find((p) => p.name)?.name ?? '',
      assetClass: list.find((p) => p.assetClass)?.assetClass ?? '',
      role: list[0]!.role,
      leveraged: list.some((p) => p.leveraged),
      accounts: list.map((p) => p.accountId),
      quantity,
      costCurrency,
      totalCost,
      avgCost: totalCost && !quantity.isZero() ? totalCost.div(quantity) : null,
      totalCostSgd,
      avgCostSgd: quantity.isZero() ? ZERO : totalCostSgd.div(quantity),
      marketValueSgd: sum(list, (p) => p.marketValueSgd),
      unrealisedPnlSgd: sum(list, (p) => p.unrealisedPnlSgd),
      realisedPnlSgd: sum(list, (p) => p.realisedPnlSgd),
      dividendsNetSgd: sum(list, (p) => p.dividendsNetSgd),
      dividendTaxSgd: sum(list, (p) => p.dividendTaxSgd),
      totalReturnSgd: sum(list, (p) => p.totalReturnSgd),
      lendingValueSgd: sum(list, (p) => p.lendingValueSgd),
    });
  }
  return out.sort((a, b) => b.marketValueSgd.cmp(a.marketValueSgd));
}

/** Total value in SGD only; the cheap path used for each day of history. */
export function totalValueSgd(replay: Replay, date: ISODate, scope?: Scope): Decimal {
  const include = inScope(scope);
  let total = ZERO;
  for (const p of replay.positions.values()) {
    if (!include(p.accountId, p.sleeve) || p.quantity.isZero()) continue;
    total = total.plus(replay.valueSgd(p, date));
  }
  return total;
}

/** Full valuation of the replay's current state, priced on `date`. */
export function valueReplay(replay: Replay, date: ISODate, scope?: Scope): Valuation {
  const include = inScope(scope);
  const positions = [...replay.positions.values()]
    .filter((p) => include(p.accountId, p.sleeve))
    .map((p) => valuePosition(replay, p, date))
    .filter((p) => !p.closed || !p.realisedPnlSgd.isZero() || !p.dividendsNetSgd.isZero() || !p.openingIncomeSgd.isZero());
  const invested = replay.flows.filter(
    (f) => f.date <= date && f.kind !== 'DIVIDEND' && f.kind !== 'INTEREST' && flowCounts(f, include),
  );
  const valueByRoleSgd: Record<Role, Decimal> = {};
  for (const p of positions) valueByRoleSgd[p.role] = (valueByRoleSgd[p.role] ?? ZERO).plus(p.marketValueSgd);
  return {
    positions,
    totals: aggregateBySymbol(positions),
    summary: {
      date,
      totalValueSgd: sum(positions, (p) => p.marketValueSgd),
      costSgd: sum(positions, (p) => p.totalCostSgd),
      unrealisedPnlSgd: sum(positions, (p) => p.unrealisedPnlSgd),
      realisedPnlSgd: sum(positions, (p) => p.realisedPnlSgd),
      dividendsNetSgd: sum(positions, (p) => p.dividendsNetSgd),
      dividendTaxSgd: sum(positions, (p) => p.dividendTaxSgd),
      openingIncomeSgd: sum(positions, (p) => p.openingIncomeSgd),
      totalReturnSgd: sum(positions, (p) => p.totalReturnSgd),
      netInvestedSgd: sum(invested, (f) => f.amountSgd),
      lendingValueSgd: sum(positions, (p) => p.lendingValueSgd),
      leveragedValueSgd: sum(positions.filter((p) => p.leveraged), (p) => p.marketValueSgd),
      valueByRoleSgd,
    },
  };
}
