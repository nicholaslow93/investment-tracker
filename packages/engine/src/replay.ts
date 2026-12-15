import { addDays } from './dates.js';
import { FxTable } from './fx.js';
import { PriceBook } from './prices.js';
import { checkSplitHistory, collectSplits } from './splits.js';
import {
  BASE_CURRENCY,
  DEFAULT_ROLE,
  Decimal,
  type Currency,
  type Holding,
  type ISODate,
  type Issue,
  type Ledger,
  type MarketData,
  type Role,
  type Sleeve,
  type SplitEvent,
  type Transaction,
} from './types.js';

const ZERO = new Decimal(0);
const ONE = new Decimal(1);

/** Money added to or taken from a whole-value holding since its last valuation. */
export interface ValueAdjustment {
  date: ISODate;
  amount: Decimal;
  currency: Currency;
}

/** A holding in one account, as it stands after the transactions applied so far. */
export interface PositionState {
  accountId: string;
  symbol: string;
  name: string;
  assetClass: string;
  role: Role;
  leveraged: boolean;
  /** '' = Core. A sleeve keeps its own quantity, cost and P&L. */
  sleeve: Sleeve;
  quoteCurrency: Currency;
  costCurrency: Currency;
  lendingLtv: Decimal;
  /**
   * Valued as a whole (ILPs): quantity is 1 while held, the price is the
   * policy value you enter, and premiums or withdrawals since that
   * valuation are added or taken off until the next one.
   */
  wholeValue: boolean;
  adjustments: ValueAdjustment[];
  /** False when the position came from a BUY or TRANSFER IN with no Asset Listing row. */
  hasHoldingRow: boolean;
  quantity: Decimal;
  /** Total cost of what is still held, in costCurrency. Includes buy fees. */
  cost: Decimal;
  /** Same cost in SGD, each purchase converted at its own trade-date FX. */
  costSgd: Decimal;
  realised: Decimal;
  realisedSgd: Decimal;
  /** Dividends and coupons received, net of tax withheld. */
  dividendsNet: Decimal;
  dividendsNetSgd: Decimal;
  dividendTax: Decimal;
  dividendTaxSgd: Decimal;
  /** Income received before the cut-off (Asset Listing), net; SGD at the cut-off's FX. */
  openingIncome: Decimal;
  openingIncomeSgd: Decimal;
}

export type FlowKind = 'BUY' | 'SELL' | 'DIVIDEND' | 'INTEREST' | 'TRANSFER IN' | 'TRANSFER OUT';

/**
 * Money crossing the portfolio's edge. There is no cash inside the tracker,
 * so a BUY brings money in, and a SELL or a payout takes it out.
 * A transfer whose matching leg sits in another account carries that
 * account as `counterparty`, so it nets out when both are in view.
 */
export interface Flow {
  date: ISODate;
  row: number;
  accountId: string;
  symbol: string;
  sleeve: Sleeve;
  kind: FlowKind;
  /** + into the portfolio, − out of it. */
  amountSgd: Decimal;
  /** Same, in the row's currency. */
  amount: Decimal;
  currency: Currency;
  counterparty?: string;
}

/** One dividend or coupon, as received. */
export interface IncomePayment {
  date: ISODate;
  row: number;
  accountId: string;
  symbol: string;
  sleeve: Sleeve;
  kind: 'DIVIDEND' | 'INTEREST';
  currency: Currency;
  net: Decimal;
  tax: Decimal;
  gross: Decimal;
  netSgd: Decimal;
  taxSgd: Decimal;
  grossSgd: Decimal;
}

/** One sale (or ILP withdrawal/surrender): what was sold, what it cost and what it made. */
export interface RealisedTrade {
  date: ISODate;
  row: number;
  accountId: string;
  symbol: string;
  sleeve: Sleeve;
  /** Units sold; for an ILP, the fraction of the policy withdrawn (1 = surrendered). */
  quantity: Decimal;
  /** Sale price per unit (trade value ÷ quantity), in the row's currency. */
  salePrice: Decimal;
  /** Average cost per unit of what was sold, in costCurrency. */
  avgCost: Decimal;
  currency: Currency;
  costCurrency: Currency;
  /** Trade value less fees, in the row's currency. */
  proceeds: Decimal;
  /** Average cost of what was sold, in costCurrency. */
  cost: Decimal;
  realised: Decimal;
  proceedsSgd: Decimal;
  costSgd: Decimal;
  realisedSgd: Decimal;
  /** realisedSgd ÷ costSgd. */
  realisedPct: Decimal | null;
  fees: Decimal;
  /** Nothing of the holding is left in this account after the sale. */
  closedPosition: boolean;
}

/** A split the engine applied, with what it did to each account. */
export interface SplitNotice {
  symbol: string;
  date: ISODate;
  ratio: Decimal;
  source: string;
  /** True when it came from a corporate-actions feed, not a SPLIT row. */
  fromFeed: boolean;
  accounts: { accountId: string; sleeve: Sleeve; before: Decimal; after: Decimal; fraction: Decimal }[];
}

export function positionKey(accountId: string, symbol: string, sleeve: Sleeve = ''): string {
  return `${accountId}|${symbol}|${sleeve}`;
}

export function isCashHolding(h: Holding): boolean {
  return h.assetClass.trim().toLowerCase() === 'cash';
}

/** Crypto trades every day; everything else on weekdays. */
export function tradesEveryDay(assetClass: string): boolean {
  return /crypto/i.test(assetClass);
}

/** ILPs are valued as a whole from the policy value you enter. */
export function isWholeValue(assetClass: string): boolean {
  return /\bilp\b|investment[- ]linked/i.test(assetClass);
}

const isTransfer = (t: Transaction) => t.type === 'TRANSFER IN' || t.type === 'TRANSFER OUT';

/**
 * Pairs each TRANSFER OUT with a TRANSFER IN on the same date, for the same
 * symbol and quantity, in a different account. Returns row → partner, both ways.
 */
export function matchTransfers(transactions: Transaction[]): Map<number, Transaction> {
  const keyOf = (t: Transaction) => `${t.date}|${t.symbol}|${t.quantity?.toString() ?? ''}`;
  const ins = new Map<string, Transaction[]>();
  for (const t of transactions) {
    if (t.type !== 'TRANSFER IN') continue;
    const list = ins.get(keyOf(t)) ?? [];
    list.push(t);
    ins.set(keyOf(t), list);
  }
  const out = new Map<number, Transaction>();
  for (const t of transactions) {
    if (t.type !== 'TRANSFER OUT') continue;
    const list = ins.get(keyOf(t));
    const idx = list?.findIndex((x) => x.accountId !== t.accountId && !out.has(x.row)) ?? -1;
    if (list && idx >= 0) {
      const partner = list[idx]!;
      out.set(t.row, partner);
      out.set(partner.row, t);
    }
  }
  return out;
}

/** Date order; within a day keep Sheet order, but a matched TRANSFER IN follows its TRANSFER OUT. */
function orderTransactions(transactions: Transaction[], partners: Map<number, Transaction>): Transaction[] {
  const sorted = [...transactions].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.row - b.row));
  const out: Transaction[] = [];
  const emitted = new Set<number>();
  const waiting = new Map<number, Transaction>();
  for (const t of sorted) {
    const partner = partners.get(t.row);
    if (t.type === 'TRANSFER IN' && partner && !emitted.has(partner.row)) {
      waiting.set(partner.row, t);
      continue;
    }
    out.push(t);
    emitted.add(t.row);
    const w = waiting.get(t.row);
    if (w) {
      out.push(w);
      emitted.add(w.row);
      waiting.delete(t.row);
    }
  }
  for (const w of waiting.values()) out.push(w);
  return out;
}

type QueueItem = { date: ISODate; split: SplitEvent; t?: undefined } | { date: ISODate; t: Transaction; split?: undefined };

/** A holding's value in its price currency on a date, and the price behind it. */
export interface LocalValue {
  value: Decimal;
  currency: Currency;
  price?: { price: Decimal; currency: Currency; date: ISODate; source: string };
}

/**
 * Applies the ledger day by day: opening positions at the cut-off, then each
 * later transaction in order. Call `advanceTo(date)` and read the state.
 */
export class Replay {
  readonly fx: FxTable;
  readonly prices: PriceBook;
  readonly cutoff: ISODate;
  readonly positions = new Map<string, PositionState>();
  readonly flows: Flow[] = [];
  readonly income: IncomePayment[] = [];
  readonly sales: RealisedTrade[] = [];
  readonly splits: SplitEvent[];
  readonly splitNotices: SplitNotice[] = [];
  readonly issues: Issue[] = [];

  private queue: QueueItem[];
  private next = 0;
  private partners: Map<number, Transaction>;
  private carried = new Map<number, { cost: Decimal; currency: Currency; costSgd: Decimal }>();
  private appliedTo: ISODate;

  constructor(ledger: Ledger, market: MarketData) {
    const splitSet = collectSplits(ledger, market.splits);
    this.splits = splitSet.splits;
    this.issues.push(...splitSet.issues);
    // The FX tab wins over fetched rates for the same pair and date.
    const fromTab = new Set((ledger.fx ?? []).map((r) => `${r.base}/${r.quote}/${r.date}`));
    this.fx = new FxTable([...market.fx.filter((r) => !fromTab.has(`${r.base}/${r.quote}/${r.date}`)), ...(ledger.fx ?? [])]);
    this.prices = new PriceBook(ledger.prices, market.prices ?? [], this.splits);
    const notStocks = new Set(
      ledger.holdings.filter((h) => tradesEveryDay(h.assetClass) || isWholeValue(h.assetClass)).map((h) => h.symbol),
    );
    this.issues.push(...checkSplitHistory(this.prices.all(), this.splits, (s) => notStocks.has(s)));

    const asOfs = ledger.holdings.map((h) => h.asOfDate).sort();
    const firstTxn = [...ledger.transactions].map((t) => t.date).sort()[0];
    this.cutoff = asOfs.at(-1) ?? (firstTxn ? addDays(firstTxn, -1) : '1970-01-01');
    this.appliedTo = this.cutoff;

    for (const h of ledger.holdings) this.open(h);

    const live: Transaction[] = [];
    for (const t of ledger.transactions) {
      if (t.date <= this.cutoff) {
        this.warn(t, `Dated on or before the cut-off ${this.cutoff}; already in the opening figures, so skipped`);
      } else live.push(t);
    }
    const trades = live.filter((t) => t.type !== 'SPLIT'); // splits run as company events
    this.partners = matchTransfers(trades);
    for (const t of trades) {
      if (isTransfer(t) && !this.partners.has(t.row)) {
        this.warn(
          t,
          `${t.type} has no matching leg on the same date in another account; counted as money ${t.type === 'TRANSFER IN' ? 'in' : 'out'} of the portfolio`,
        );
      }
    }
    // Splits take effect at the start of their ex-date, before that day's trades.
    const items: QueueItem[] = [];
    const pending = this.splits.filter((s) => s.date > this.cutoff);
    let k = 0;
    for (const t of orderTransactions(trades, this.partners)) {
      while (k < pending.length && pending[k]!.date <= t.date) items.push({ date: pending[k]!.date, split: pending[k++]! });
      items.push({ date: t.date, t });
    }
    while (k < pending.length) items.push({ date: pending[k]!.date, split: pending[k++]! });
    this.queue = items;
  }

  /** Applies every transaction dated up to and including `date`. Dates must not go backwards. */
  advanceTo(date: ISODate): void {
    if (date < this.appliedTo) throw new Error(`Replay cannot go back from ${this.appliedTo} to ${date}`);
    while (this.next < this.queue.length && this.queue[this.next]!.date <= date) {
      const item = this.queue[this.next]!;
      if (item.split) this.applySplit(item.split);
      else this.apply(item.t);
      this.next++;
    }
    this.appliedTo = date;
  }

  get date(): ISODate {
    return this.appliedTo;
  }

  /**
   * Value in the price's currency on `date`, for `qty` units (default: held now).
   * Regular holdings: qty × latest price. Whole-value holdings: latest policy
   * value plus premiums less withdrawals since it. No price: at cost, flagged.
   */
  localValue(p: PositionState, date: ISODate, qty: Decimal = p.quantity): LocalValue {
    const found = this.prices.get(p.symbol, date);
    if (qty.isZero()) return { value: ZERO, currency: found?.currency ?? p.costCurrency, price: found };
    if (!found) {
      const cost = p.quantity.isZero() ? ZERO : p.cost.div(p.quantity).mul(qty);
      return { value: cost, currency: p.costCurrency };
    }
    if (!p.wholeValue) return { value: qty.mul(found.price), currency: found.currency, price: found };
    let value = found.price;
    for (const a of p.adjustments) {
      if (a.date > found.date && a.date <= date) value = value.plus(this.fx.convert(a.amount, a.currency, found.currency, a.date));
    }
    return { value, currency: found.currency, price: found };
  }

  valueSgd(p: PositionState, date: ISODate, qty: Decimal = p.quantity): Decimal {
    const v = this.localValue(p, date, qty);
    return this.fx.convert(v.value, v.currency, BASE_CURRENCY, date);
  }

  private open(h: Holding): void {
    if (isCashHolding(h)) {
      this.issues.push({ severity: 'warning', where: `Asset Listing row ${h.row}`, message: 'Cash rows are not tracked (the tracker follows assets only); skipped' });
      return;
    }
    let costSgd: Decimal;
    try {
      costSgd = this.fx.convert(h.openingTotalCost, h.costCurrency, BASE_CURRENCY, h.asOfDate);
    } catch (e) {
      throw new Error(`Asset Listing row ${h.row}: ${(e as Error).message}`);
    }
    const wholeValue = isWholeValue(h.assetClass);
    this.positions.set(positionKey(h.accountId, h.symbol, h.sleeve ?? ''), {
      ...emptyPosition(h.accountId, h.symbol),
      sleeve: h.sleeve ?? '',
      name: h.name,
      assetClass: h.assetClass,
      role: h.role || DEFAULT_ROLE,
      leveraged: h.leveraged,
      quoteCurrency: h.quoteCurrency,
      costCurrency: h.costCurrency,
      lendingLtv: h.lendingLtv,
      wholeValue,
      hasHoldingRow: true,
      quantity: wholeValue ? (h.openingQuantity.isZero() && h.openingTotalCost.isZero() ? ZERO : ONE) : h.openingQuantity,
      cost: h.openingTotalCost,
      costSgd,
      openingIncome: h.openingIncome ?? ZERO,
      openingIncomeSgd: this.fx.convert(h.openingIncome ?? ZERO, h.costCurrency, BASE_CURRENCY, h.asOfDate),
    });
  }

  private existing(t: Transaction): PositionState | undefined {
    return t.symbol ? this.positions.get(positionKey(t.accountId, t.symbol, t.sleeve ?? '')) : undefined;
  }

  /** Every sleeve's position in this account and symbol. */
  private allSleeves(accountId: string, symbol: string): PositionState[] {
    return [...this.positions.values()].filter((p) => p.accountId === accountId && p.symbol === symbol);
  }

  private positionFor(t: Transaction): PositionState {
    const found = this.existing(t);
    if (found) return found;
    const sleeve = t.sleeve ?? '';
    const key = positionKey(t.accountId, t.symbol, sleeve);
    // A new sleeve takes its details (name, class, currency, role, leverage, LTV) from another
    // row for the same account and symbol, preferring Core.
    const sibling = this.allSleeves(t.accountId, t.symbol).sort((a, b) => (a.sleeve === '' ? -1 : b.sleeve === '' ? 1 : 0))[0];
    if (sibling) {
      const p: PositionState = {
        ...emptyPosition(t.accountId, t.symbol),
        name: sibling.name,
        assetClass: sibling.assetClass,
        role: sibling.role,
        leveraged: sibling.leveraged,
        quoteCurrency: sibling.quoteCurrency,
        costCurrency: sibling.costCurrency,
        lendingLtv: sibling.lendingLtv,
        wholeValue: sibling.wholeValue,
        hasHoldingRow: sibling.hasHoldingRow,
        sleeve,
      };
      this.positions.set(key, p);
      return p;
    }
    this.warn(t, `No Asset Listing row for ${t.symbol} in ${t.accountId}; treated as priced and costed in ${t.currency}, ${DEFAULT_ROLE}, not leveraged. Add an Asset Listing row to set its details.`);
    const p: PositionState = { ...emptyPosition(t.accountId, t.symbol), quoteCurrency: t.currency, costCurrency: t.currency, sleeve };
    this.positions.set(key, p);
    return p;
  }

  private err(t: Transaction, message: string): void {
    this.issues.push({ severity: 'error', where: `Transactions row ${t.row}`, message: `${message}; row skipped` });
  }

  private warn(t: Transaction, message: string): void {
    this.issues.push({ severity: 'warning', where: `Transactions row ${t.row}`, message });
  }

  private flow(t: Transaction, kind: FlowKind, amount: Decimal, amountSgd?: Decimal, currency: Currency = t.currency, sleeve: Sleeve = t.sleeve ?? ''): void {
    this.flows.push({
      date: t.date,
      row: t.row,
      accountId: t.accountId,
      symbol: t.symbol,
      sleeve,
      kind,
      amount,
      currency,
      amountSgd: amountSgd ?? this.fx.convert(amount, currency, BASE_CURRENCY, t.date),
      counterparty: isTransfer(t) ? this.partners.get(t.row)?.accountId : undefined,
    });
  }

  private toCost(p: PositionState, amount: Decimal, currency: Currency, date: ISODate) {
    return {
      local: this.fx.convert(amount, currency, p.costCurrency, date),
      sgd: this.fx.convert(amount, currency, BASE_CURRENCY, date),
    };
  }

  /** Trade value from the row: Trade value, else quantity × price, else Cash amount. */
  private tradeValue(t: Transaction): Decimal | null {
    const q = t.quantity;
    const p = t.pricePerUnit;
    if (t.tradeValue !== null) {
      if (q && p) {
        const implied = q.mul(p);
        if (implied.minus(t.tradeValue).abs().gt(Decimal.max('0.01', t.tradeValue.mul('0.001')))) {
          this.warn(t, `Trade value ${t.tradeValue} differs from quantity × price ${implied}; using Trade value`);
        }
      }
      return t.tradeValue;
    }
    if (q && p) return q.mul(p);
    return t.cashAmount;
  }

  /** Applies a split to every account holding the symbol. Total cost is unchanged. */
  private applySplit(s: SplitEvent): void {
    const notice: SplitNotice = { symbol: s.symbol, date: s.date, ratio: s.ratio, source: s.source, fromFeed: !s.source.startsWith('ledger'), accounts: [] };
    for (const p of this.positions.values()) {
      if (p.symbol !== s.symbol || p.quantity.isZero() || p.wholeValue) continue;
      const before = p.quantity;
      p.quantity = before.mul(s.ratio);
      const fraction = p.quantity.minus(p.quantity.floor());
      notice.accounts.push({ accountId: p.accountId, sleeve: p.sleeve, before, after: p.quantity, fraction: before.isInteger() ? fraction : ZERO });
      if (before.isInteger() && !fraction.isZero()) {
        this.issues.push({
          severity: 'warning',
          where: `Split ${s.symbol} ${s.date}`,
          message: `${before} shares became ${p.quantity} in ${p.accountId}. Brokers usually pay cash for the ${fraction} share; log a SELL of ${fraction} at the cash paid so the count matches.`,
        });
      }
    }
    this.splitNotices.push(notice);
  }

  private apply(t: Transaction): void {
    try {
      this.applyUnsafe(t);
    } catch (e) {
      throw new Error(`Transactions row ${t.row}: ${(e as Error).message}`);
    }
  }

  private applyUnsafe(t: Transaction): void {
    switch (t.type) {
      case 'BUY': {
        if (!t.symbol) return this.err(t, 'BUY needs a Symbol');
        const p = this.positionFor(t);
        if (!p.wholeValue && (!t.quantity || t.quantity.isZero())) return this.err(t, 'BUY needs a Quantity');
        const tv = this.tradeValue(t);
        if (tv === null) return this.err(t, 'BUY needs Trade value or Price per unit');
        const gross = tv.plus(t.fees);
        const c = this.toCost(p, gross, t.currency, t.date);
        if (p.wholeValue) {
          p.quantity = ONE;
          p.adjustments.push({ date: t.date, amount: gross, currency: t.currency });
        } else {
          p.quantity = p.quantity.plus(t.quantity!);
        }
        p.cost = p.cost.plus(c.local);
        p.costSgd = p.costSgd.plus(c.sgd);
        this.flow(t, 'BUY', gross, c.sgd);
        return;
      }

      case 'SELL': {
        if (!t.symbol) return this.err(t, 'SELL needs a Symbol');
        const p = this.existing(t);
        if (!p || p.quantity.isZero()) return this.err(t, `Sells ${t.symbol} but none is held in ${t.accountId}`);
        const tv = this.tradeValue(t);
        if (tv === null) return this.err(t, 'SELL needs Trade value or Price per unit');
        let fraction: Decimal;
        if (p.wholeValue) {
          // Quantity 1 = the whole policy; otherwise a partial withdrawal of Trade value.
          const before = this.localValue(p, t.date);
          const beforeTxn = this.fx.convert(before.value, before.currency, t.currency, t.date);
          if (t.quantity?.eq(1)) fraction = ONE;
          else if (beforeTxn.lte(0)) return this.err(t, `Cannot withdraw from ${t.symbol}: no value on file`);
          else fraction = Decimal.min(ONE, tv.div(beforeTxn));
        } else {
          if (!t.quantity || t.quantity.isZero()) return this.err(t, 'SELL needs a Quantity');
          if (p.quantity.lt(t.quantity)) return this.err(t, `Sells ${t.quantity} ${t.symbol} but only ${p.quantity} held in ${t.accountId}`);
          fraction = t.quantity.div(p.quantity);
        }
        const proceeds = tv.minus(t.fees);
        const soldQty = p.wholeValue ? fraction : t.quantity!;
        const avgBefore = p.quantity.isZero() ? ZERO : p.cost.div(p.wholeValue ? ONE : p.quantity);
        const { cost, costSgd } = this.removeFraction(p, fraction);
        if (p.wholeValue) {
          if (fraction.eq(1)) p.adjustments = [];
          else p.adjustments.push({ date: t.date, amount: tv.neg(), currency: t.currency });
        }
        const c = this.toCost(p, proceeds, t.currency, t.date);
        p.realised = p.realised.plus(c.local.minus(cost));
        p.realisedSgd = p.realisedSgd.plus(c.sgd.minus(costSgd));
        this.sales.push({
          date: t.date,
          row: t.row,
          accountId: t.accountId,
          symbol: t.symbol,
          sleeve: p.sleeve,
          quantity: soldQty,
          salePrice: tv.div(soldQty),
          avgCost: avgBefore,
          currency: t.currency,
          costCurrency: p.costCurrency,
          proceeds,
          cost,
          realised: c.local.minus(cost),
          proceedsSgd: c.sgd,
          costSgd,
          realisedSgd: c.sgd.minus(costSgd),
          realisedPct: costSgd.isZero() ? null : c.sgd.minus(costSgd).div(costSgd),
          fees: t.fees,
          closedPosition: p.quantity.isZero(),
        });
        this.flow(t, 'SELL', proceeds.neg(), c.sgd.neg());
        return;
      }

      case 'DIVIDEND':
      case 'INTEREST': {
        const net = t.cashAmount ?? t.tradeValue;
        if (net === null) return this.err(t, `${t.type} needs a Cash amount (net of tax)`);
        if (!t.symbol) return this.err(t, `${t.type} needs the Symbol it was paid on`);
        // A row naming a sleeve goes to that sleeve. A row with no sleeve on a holding split
        // across sleeves is shared by units held; otherwise it goes to Core.
        let shares: { p: PositionState; share: Decimal }[];
        if (t.sleeve) {
          const p = this.existing(t);
          if (!p) return this.err(t, `${t.type} on ${t.symbol} (${t.sleeve}), which has never been held in ${t.accountId}`);
          shares = [{ p, share: ONE }];
        } else {
          const all = this.allSleeves(t.accountId, t.symbol);
          if (all.length === 0) return this.err(t, `${t.type} on ${t.symbol}, which has never been held in ${t.accountId}`);
          const held = all.filter((p) => !p.quantity.isZero());
          const totalQty = held.reduce((a, p) => a.plus(p.quantity), ZERO);
          if (held.length > 1) {
            shares = held.map((p) => ({ p, share: p.quantity.div(totalQty) }));
          } else {
            const p = held[0] ?? all.find((x) => x.sleeve === '') ?? all[0]!;
            shares = [{ p, share: ONE }];
          }
        }
        for (const { p, share } of shares) {
          const pNet = net.mul(share);
          const pTax = t.fees.mul(share);
          const n = this.toCost(p, pNet, t.currency, t.date);
          const x = this.toCost(p, pTax, t.currency, t.date);
          p.dividendsNet = p.dividendsNet.plus(n.local);
          p.dividendsNetSgd = p.dividendsNetSgd.plus(n.sgd);
          p.dividendTax = p.dividendTax.plus(x.local);
          p.dividendTaxSgd = p.dividendTaxSgd.plus(x.sgd);
          this.income.push({
            date: t.date,
            row: t.row,
            accountId: t.accountId,
            symbol: t.symbol,
            sleeve: p.sleeve,
            kind: t.type,
            currency: t.currency,
            net: pNet,
            tax: pTax,
            gross: pNet.plus(pTax),
            netSgd: n.sgd,
            taxSgd: x.sgd,
            grossSgd: n.sgd.plus(x.sgd),
          });
          // Income is paid out of the tracker: it counts as return, then leaves.
          this.flow(t, t.type, pNet.neg(), n.sgd.neg(), t.currency, p.sleeve);
        }
        return;
      }

      case 'TRANSFER OUT':
      case 'TRANSFER IN':
        return this.transfer(t);

      case 'SPLIT':
        return; // applied as a company event in applySplit
    }
  }

  /** Takes a fraction of a position out at average cost; returns the cost removed. */
  private removeFraction(p: PositionState, fraction: Decimal): { cost: Decimal; costSgd: Decimal } {
    if (fraction.gte(1)) {
      const out = { cost: p.cost, costSgd: p.costSgd };
      p.quantity = ZERO;
      p.cost = ZERO;
      p.costSgd = ZERO;
      return out;
    }
    const out = { cost: p.cost.mul(fraction), costSgd: p.costSgd.mul(fraction) };
    if (!p.wholeValue) p.quantity = p.quantity.minus(p.quantity.mul(fraction));
    p.cost = p.cost.minus(out.cost);
    p.costSgd = p.costSgd.minus(out.costSgd);
    return out;
  }

  private transfer(t: Transaction): void {
    if (!t.symbol || !t.quantity || t.quantity.isZero()) {
      return this.warn(t, `${t.type} without a Symbol and Quantity (a cash transfer?) is not tracked; skipped`);
    }
    const partner = this.partners.get(t.row);

    if (t.type === 'TRANSFER OUT') {
      const p = this.existing(t);
      if (!p || p.quantity.lt(t.quantity)) {
        return this.err(t, `Transfers out ${t.quantity} ${t.symbol} but only ${p?.quantity ?? 0} held in ${t.accountId}`);
      }
      const valueSgd = this.valueSgd(p, t.date, t.quantity);
      const removed = this.removeFraction(p, t.quantity.div(p.quantity));
      if (partner) this.carried.set(partner.row, { cost: removed.cost, currency: p.costCurrency, costSgd: removed.costSgd });
      this.flow(t, 'TRANSFER OUT', valueSgd.neg(), valueSgd.neg(), BASE_CURRENCY);
      return;
    }

    const p = this.positionFor(t);
    const carried = this.carried.get(t.row);
    let cost: Decimal;
    let costSgd: Decimal;
    if (carried) {
      cost = this.fx.convert(carried.cost, carried.currency, p.costCurrency, t.date);
      costSgd = carried.costSgd;
      this.carried.delete(t.row);
    } else if (t.pricePerUnit || t.tradeValue) {
      ({ local: cost, sgd: costSgd } = this.toCost(p, this.tradeValue(t)!, t.currency, t.date));
    } else {
      costSgd = this.valueSgd(p, t.date, t.quantity);
      cost = this.fx.convert(costSgd, BASE_CURRENCY, p.costCurrency, t.date);
      this.warn(t, 'TRANSFER IN with no matching TRANSFER OUT and no Price per unit; cost basis set to market value on the day');
    }
    p.quantity = p.quantity.plus(t.quantity);
    p.cost = p.cost.plus(cost);
    p.costSgd = p.costSgd.plus(costSgd);
    const valueSgd = this.valueSgd(p, t.date, t.quantity);
    this.flow(t, 'TRANSFER IN', valueSgd, valueSgd, BASE_CURRENCY);
  }
}

function emptyPosition(accountId: string, symbol: string): PositionState {
  return {
    accountId,
    symbol,
    name: '',
    assetClass: '',
    role: DEFAULT_ROLE,
    leveraged: false,
    sleeve: '',
    quoteCurrency: '',
    costCurrency: '',
    lendingLtv: ZERO,
    wholeValue: false,
    adjustments: [],
    hasHoldingRow: false,
    quantity: ZERO,
    cost: ZERO,
    costSgd: ZERO,
    realised: ZERO,
    realisedSgd: ZERO,
    dividendsNet: ZERO,
    dividendsNetSgd: ZERO,
    dividendTax: ZERO,
    dividendTaxSgd: ZERO,
    openingIncome: ZERO,
    openingIncomeSgd: ZERO,
  };
}
