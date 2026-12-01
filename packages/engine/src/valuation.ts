import type { FxQuote } from './fx.js';
import type { CashState, Flow, PositionState, Replay } from './replay.js';
import { BASE_CURRENCY, Decimal, type Currency, type ISODate, type Scope } from './types.js';

const ZERO = new Decimal(0);

/** The price used for a valuation, with its own date and source. */
export interface PriceUsed {
  price: Decimal;
  currency: Currency;
  date: ISODate;
  source: string;
  /** True when no price exists on or before the date and average cost stood in. */
  missing: boolean;
}

export interface PositionReport {
  accountId: string;
  symbol: string;
  name: string;
  assetClass: string;
  quoteCurrency: Currency;
  costCurrency: Currency;
  quantity: Decimal;
  /** Per unit, in costCurrency. */
  avgCost: Decimal;
  totalCost: Decimal;
  totalCostSgd: Decimal;
  price: PriceUsed;
  /** quantity × price, in the price's currency. */
  marketValue: Decimal;
  marketValueSgd: Decimal;
  /** Rate used to take the market value to SGD. */
  fx: FxQuote;
  /** In costCurrency, market value converted at today's rate. */
  unrealisedPnl: Decimal;
  /** Market value in SGD today minus cost in SGD at trade dates. Includes FX moves. */
  unrealisedPnlSgd: Decimal;
  realisedPnl: Decimal;
  realisedPnlSgd: Decimal;
  dividendsNet: Decimal;
  dividendsNetSgd: Decimal;
  dividendTax: Decimal;
  dividendTaxSgd: Decimal;
  interest: Decimal;
  interestSgd: Decimal;
  fees: Decimal;
  feesSgd: Decimal;
  lendingLtv: Decimal;
  /** marketValueSgd × lendingLtv. */
  lendingValueSgd: Decimal;
  /** Quantity is zero; kept for its realised P&L and dividends. */
  closed: boolean;
  hasHoldingRow: boolean;
}

export interface CashReport {
  accountId: string;
  currency: Currency;
  amount: Decimal;
  amountSgd: Decimal;
  fx: FxQuote;
  lendingValueSgd: Decimal;
  incomeSgd: Decimal;
  feesSgd: Decimal;
}

/** One symbol summed across every account in view. */
export interface SymbolTotal {
  symbol: string;
  name: string;
  assetClass: string;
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
  lendingValueSgd: Decimal;
}

export interface PortfolioSummary {
  date: ISODate;
  holdingsValueSgd: Decimal;
  /** Net cash: positive balances less borrowing. */
  cashSgd: Decimal;
  /** Holdings plus net cash. */
  totalValueSgd: Decimal;
  costSgd: Decimal;
  unrealisedPnlSgd: Decimal;
  realisedPnlSgd: Decimal;
  dividendsNetSgd: Decimal;
  dividendTaxSgd: Decimal;
  interestSgd: Decimal;
  feesSgd: Decimal;
  lendingValueSgd: Decimal;
  /** Negative cash balances, as a positive number. */
  borrowingSgd: Decimal;
  /** Money in less money out since the cut-off (deposits, withdrawals, outside transfers). */
  netContributionsSgd: Decimal;
}

export interface Valuation {
  positions: PositionReport[];
  cash: CashReport[];
  totals: SymbolTotal[];
  summary: PortfolioSummary;
}

export function inScope(scope: Scope | undefined): (accountId: string) => boolean {
  if (!scope?.accounts) return () => true;
  const set = new Set(scope.accounts);
  return (id) => set.has(id);
}

/** A flow counts for a view unless its matching leg is also in the view. */
export function flowCounts(f: Flow, include: (id: string) => boolean): boolean {
  return include(f.accountId) && !(f.counterparty !== undefined && include(f.counterparty));
}

function priceFor(replay: Replay, p: PositionState, date: ISODate): PriceUsed {
  const found = replay.prices.get(p.symbol, date);
  if (found) return { price: found.price, currency: found.currency, date: found.date, source: found.source, missing: false };
  const avg = p.quantity.isZero() ? ZERO : p.cost.div(p.quantity);
  return { price: avg, currency: p.costCurrency, date, source: 'average cost (no price on file)', missing: true };
}

export function valuePosition(replay: Replay, p: PositionState, date: ISODate): PositionReport {
  const price = priceFor(replay, p, date);
  const marketValue = p.quantity.mul(price.price);
  const fx = replay.fx.quote(price.currency, BASE_CURRENCY, date);
  const marketValueSgd = marketValue.mul(fx.rate);
  const mvInCost = replay.fx.convert(marketValue, price.currency, p.costCurrency, date);
  return {
    accountId: p.accountId,
    symbol: p.symbol,
    name: p.name,
    assetClass: p.assetClass,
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
    unrealisedPnlSgd: marketValueSgd.minus(p.costSgd),
    realisedPnl: p.realised,
    realisedPnlSgd: p.realisedSgd,
    dividendsNet: p.dividendsNet,
    dividendsNetSgd: p.dividendsNetSgd,
    dividendTax: p.dividendTax,
    dividendTaxSgd: p.dividendTaxSgd,
    interest: p.interest,
    interestSgd: p.interestSgd,
    fees: p.fees,
    feesSgd: p.feesSgd,
    lendingLtv: p.lendingLtv,
    lendingValueSgd: marketValueSgd.mul(p.lendingLtv),
    closed: p.quantity.isZero(),
    hasHoldingRow: p.hasHoldingRow,
  };
}

function valueCash(replay: Replay, c: CashState, date: ISODate): CashReport {
  const fx = replay.fx.quote(c.currency, BASE_CURRENCY, date);
  const amountSgd = c.amount.mul(fx.rate);
  return {
    accountId: c.accountId,
    currency: c.currency,
    amount: c.amount,
    amountSgd,
    fx,
    lendingValueSgd: amountSgd.isPos() ? amountSgd.mul(c.lendingLtv) : ZERO,
    incomeSgd: c.incomeSgd,
    feesSgd: c.feesSgd,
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
    if (!include(p.accountId) || p.quantity.isZero()) continue;
    const price = priceFor(replay, p, date);
    total = total.plus(replay.fx.convert(p.quantity.mul(price.price), price.currency, BASE_CURRENCY, date));
  }
  for (const c of replay.cash.values()) {
    if (!include(c.accountId) || c.amount.isZero()) continue;
    total = total.plus(replay.fx.convert(c.amount, c.currency, BASE_CURRENCY, date));
  }
  return total;
}

/** Full valuation of the replay's current state, priced on `date`. */
export function valueReplay(replay: Replay, date: ISODate, scope?: Scope): Valuation {
  const include = inScope(scope);
  const positions = [...replay.positions.values()]
    .filter((p) => include(p.accountId))
    .map((p) => valuePosition(replay, p, date))
    .filter((p) => !p.closed || !p.realisedPnlSgd.isZero() || !p.dividendsNetSgd.isZero() || !p.interestSgd.isZero());
  const cash = [...replay.cash.values()]
    .filter((c) => include(c.accountId))
    .map((c) => valueCash(replay, c, date))
    .filter((c) => !c.amount.isZero() || !c.incomeSgd.isZero() || !c.feesSgd.isZero());
  const holdingsValueSgd = sum(positions, (p) => p.marketValueSgd);
  const cashSgd = sum(cash, (c) => c.amountSgd);
  const flows = replay.flows.filter((f) => f.date <= date && flowCounts(f, include));
  return {
    positions,
    cash,
    totals: aggregateBySymbol(positions),
    summary: {
      date,
      holdingsValueSgd,
      cashSgd,
      totalValueSgd: holdingsValueSgd.plus(cashSgd),
      costSgd: sum(positions, (p) => p.totalCostSgd),
      unrealisedPnlSgd: sum(positions, (p) => p.unrealisedPnlSgd),
      realisedPnlSgd: sum(positions, (p) => p.realisedPnlSgd),
      dividendsNetSgd: sum(positions, (p) => p.dividendsNetSgd),
      dividendTaxSgd: sum(positions, (p) => p.dividendTaxSgd),
      interestSgd: sum(positions, (p) => p.interestSgd).plus(sum(cash, (c) => c.incomeSgd)),
      feesSgd: sum(positions, (p) => p.feesSgd).plus(sum(cash, (c) => c.feesSgd)),
      lendingValueSgd: sum(positions, (p) => p.lendingValueSgd).plus(sum(cash, (c) => c.lendingValueSgd)),
      borrowingSgd: sum(cash, (c) => (c.amountSgd.isNeg() ? c.amountSgd.neg() : ZERO)),
      netContributionsSgd: sum(flows, (f) => f.amountSgd),
    },
  };
}
