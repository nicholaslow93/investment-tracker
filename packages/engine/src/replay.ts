import { addDays } from './dates.js';
import { FxTable } from './fx.js';
import { PriceBook } from './prices.js';
import { checkSplitHistory, collectSplits } from './splits.js';
import {
  BASE_CURRENCY,
  Decimal,
  type Currency,
  type Holding,
  type ISODate,
  type Issue,
  type Ledger,
  type MarketData,
  type SplitEvent,
  type Transaction,
} from './types.js';

const ZERO = new Decimal(0);

/** A security held in one account, as it stands after the transactions applied so far. */
export interface PositionState {
  accountId: string;
  symbol: string;
  name: string;
  assetClass: string;
  quoteCurrency: Currency;
  costCurrency: Currency;
  lendingLtv: Decimal;
  /** False when the position came from a BUY or TRANSFER IN with no Holdings row. */
  hasHoldingRow: boolean;
  quantity: Decimal;
  /** Total cost of the units still held, in costCurrency. Includes buy fees. */
  cost: Decimal;
  /** Same cost in SGD, each lot converted at its own trade-date FX. */
  costSgd: Decimal;
  realised: Decimal;
  realisedSgd: Decimal;
  /** Dividends received, net of tax withheld. */
  dividendsNet: Decimal;
  dividendsNetSgd: Decimal;
  /** Tax withheld on dividends (the Fees column of DIVIDEND rows). */
  dividendTax: Decimal;
  dividendTaxSgd: Decimal;
  interest: Decimal;
  interestSgd: Decimal;
  /** Standalone FEE rows charged against this holding. */
  fees: Decimal;
  feesSgd: Decimal;
}

/** Cash in one currency in one account. Negative means borrowing. */
export interface CashState {
  accountId: string;
  currency: Currency;
  amount: Decimal;
  lendingLtv: Decimal;
  /** Interest and other income not tied to a holding, net, in SGD. */
  incomeSgd: Decimal;
  /** FEE rows not tied to a holding, in SGD. */
  feesSgd: Decimal;
}

/**
 * Money or securities crossing an account's boundary, in SGD at the day's
 * rates. DEPOSIT and WITHDRAWAL always; TRANSFER IN/OUT valued at market.
 * A transfer whose matching leg sits in another account carries that
 * account as `counterparty`, so it nets out when both accounts are in view.
 */
export interface Flow {
  date: ISODate;
  row: number;
  accountId: string;
  amountSgd: Decimal;
  kind: 'DEPOSIT' | 'WITHDRAWAL' | 'TRANSFER IN' | 'TRANSFER OUT';
  counterparty?: string;
}

/** Money into (+) or out of (−) one position from a trade or transfer, in SGD. */
export interface PositionTrade {
  date: ISODate;
  accountId: string;
  symbol: string;
  amountSgd: Decimal;
}

type QueueItem = { date: ISODate; split: SplitEvent; t?: undefined } | { date: ISODate; t: Transaction; split?: undefined };

/** Crypto trades every day; everything else on weekdays. */
export function tradesEveryDay(assetClass: string): boolean {
  return /crypto/i.test(assetClass);
}

export function positionKey(accountId: string, symbol: string): string {
  return `${accountId}|${symbol}`;
}

function cashKey(accountId: string, currency: Currency): string {
  return `${accountId}|${currency}`;
}

export function isCashHolding(h: Holding): boolean {
  return h.assetClass.trim().toLowerCase() === 'cash';
}

const isTransfer = (t: Transaction) => t.type === 'TRANSFER IN' || t.type === 'TRANSFER OUT';
const isCashTransfer = (t: Transaction) => t.quantity === null && t.cashAmount !== null;

/**
 * Pairs each TRANSFER OUT with a TRANSFER IN on the same date, for the same
 * symbol (or currency, for cash) and amount, in a different account.
 * Returns row → partner row, both ways.
 */
export function matchTransfers(transactions: Transaction[]): Map<number, Transaction> {
  const keyOf = (t: Transaction) =>
    isCashTransfer(t)
      ? `${t.date}|cash|${t.currency}|${t.cashAmount!.toString()}`
      : `${t.date}|${t.symbol}|${t.quantity?.toString() ?? ''}`;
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
  const waiting = new Map<number, Transaction>(); // OUT row → IN waiting for it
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
  for (const w of waiting.values()) out.push(w); // partner skipped: still apply
  return out;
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
  readonly cash = new Map<string, CashState>();
  readonly flows: Flow[] = [];
  readonly trades: PositionTrade[] = [];
  readonly splits: SplitEvent[];
  readonly issues: Issue[] = [];

  private queue: QueueItem[];
  private next = 0;
  private partners: Map<number, Transaction>;
  /** Cost carried from a TRANSFER OUT to its TRANSFER IN, keyed by the IN row. */
  private carried = new Map<number, { cost: Decimal; currency: Currency; costSgd: Decimal }>();
  private appliedTo: ISODate;

  constructor(ledger: Ledger, market: MarketData) {
    const splitSet = collectSplits(ledger, market.splits);
    this.splits = splitSet.splits;
    this.issues.push(...splitSet.issues);
    this.fx = new FxTable(market.fx);
    this.prices = new PriceBook(ledger.prices, market.prices ?? [], this.splits);
    const everyDay = new Set(ledger.holdings.filter((h) => tradesEveryDay(h.assetClass)).map((h) => h.symbol));
    this.issues.push(...checkSplitHistory(this.prices.all(), this.splits, (s) => everyDay.has(s)));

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
    const trades = live.filter((t) => t.type !== 'SPLIT'); // splits run as company events, below
    this.partners = matchTransfers(trades);
    for (const t of trades) {
      if (isTransfer(t) && !this.partners.has(t.row)) {
        this.issues.push({
          severity: 'warning',
          where: `Transactions row ${t.row}`,
          message: `${t.type} has no matching leg on the same date in another account; counted as money ${t.type === 'TRANSFER IN' ? 'in' : 'out'} of the portfolio`,
        });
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

  private open(h: Holding): void {
    if (isCashHolding(h)) {
      const c = this.cashFor(h.accountId, h.quoteCurrency);
      c.amount = c.amount.plus(h.openingQuantity);
      c.lendingLtv = h.lendingLtv;
      return;
    }
    const costSgd = this.safeConvert(h.openingTotalCost, h.costCurrency, BASE_CURRENCY, h.asOfDate, `Holdings row ${h.row}`);
    this.positions.set(positionKey(h.accountId, h.symbol), {
      ...emptyPosition(h.accountId, h.symbol),
      name: h.name,
      assetClass: h.assetClass,
      quoteCurrency: h.quoteCurrency,
      costCurrency: h.costCurrency,
      lendingLtv: h.lendingLtv,
      hasHoldingRow: true,
      quantity: h.openingQuantity,
      cost: h.openingTotalCost,
      costSgd,
    });
  }

  private safeConvert(amount: Decimal, from: Currency, to: Currency, date: ISODate, where: string): Decimal {
    try {
      return this.fx.convert(amount, from, to, date);
    } catch (e) {
      throw new Error(`${where}: ${(e as Error).message}`);
    }
  }

  private cashFor(accountId: string, currency: Currency): CashState {
    const key = cashKey(accountId, currency);
    let c = this.cash.get(key);
    if (!c) {
      c = { accountId, currency, amount: ZERO, lendingLtv: ZERO, incomeSgd: ZERO, feesSgd: ZERO };
      this.cash.set(key, c);
    }
    return c;
  }

  private moveCash(accountId: string, currency: Currency, delta: Decimal): void {
    const c = this.cashFor(accountId, currency);
    c.amount = c.amount.plus(delta);
  }

  private existing(t: Transaction): PositionState | undefined {
    return t.symbol ? this.positions.get(positionKey(t.accountId, t.symbol)) : undefined;
  }

  private positionFor(t: Transaction): PositionState {
    const found = this.existing(t);
    if (found) return found;
    this.warn(t, `No Holdings row for ${t.symbol} in ${t.accountId}; created one priced and costed in ${t.currency} with no lending value. Add a Holdings row to set its details.`);
    const p: PositionState = {
      ...emptyPosition(t.accountId, t.symbol),
      quoteCurrency: t.currency,
      costCurrency: t.currency,
    };
    this.positions.set(positionKey(t.accountId, t.symbol), p);
    return p;
  }

  private err(t: Transaction, message: string): void {
    this.issues.push({ severity: 'error', where: `Transactions row ${t.row}`, message: `${message}; row skipped` });
  }

  private warn(t: Transaction, message: string): void {
    this.issues.push({ severity: 'warning', where: `Transactions row ${t.row}`, message });
  }

  private toCost(p: PositionState, amount: Decimal, currency: Currency, date: ISODate) {
    return {
      local: this.fx.convert(amount, currency, p.costCurrency, date),
      sgd: this.fx.convert(amount, currency, BASE_CURRENCY, date),
    };
  }

  /** Trade value from the row: Trade value, else quantity × price. */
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
    return q && p ? q.mul(p) : null;
  }

  /** Market value of `qty` units in SGD on `date`, at the latest price (or average cost if none). */
  marketValueSgd(p: PositionState, qty: Decimal, date: ISODate): Decimal {
    const price = this.prices.get(p.symbol, date);
    if (price) return this.fx.convert(qty.mul(price.price), price.currency, BASE_CURRENCY, date);
    if (p.quantity.isZero()) return ZERO;
    return p.costSgd.div(p.quantity).mul(qty);
  }

  /** Applies a split to every account holding the symbol. Total cost is unchanged. */
  private applySplit(s: SplitEvent): void {
    for (const p of this.positions.values()) {
      if (p.symbol === s.symbol && !p.quantity.isZero()) p.quantity = p.quantity.mul(s.ratio);
    }
  }

  private trade(t: Transaction, amountSgd: Decimal): void {
    this.trades.push({ date: t.date, accountId: t.accountId, symbol: t.symbol, amountSgd });
  }

  private apply(t: Transaction): void {
    try {
      this.applyUnsafe(t);
    } catch (e) {
      throw new Error(`Transactions row ${t.row}: ${(e as Error).message}`);
    }
  }

  private applyUnsafe(t: Transaction): void {
    const sgd = (amount: Decimal, currency: Currency = t.currency) =>
      this.fx.convert(amount, currency, BASE_CURRENCY, t.date);

    switch (t.type) {
      case 'BUY': {
        if (!t.symbol || !t.quantity || t.quantity.isZero()) return this.err(t, 'BUY needs a Symbol and Quantity');
        const tv = this.tradeValue(t);
        if (tv === null) return this.err(t, 'BUY needs Trade value or Price per unit');
        const p = this.positionFor(t);
        const gross = tv.plus(t.fees);
        const c = this.toCost(p, gross, t.currency, t.date);
        p.quantity = p.quantity.plus(t.quantity);
        p.cost = p.cost.plus(c.local);
        p.costSgd = p.costSgd.plus(c.sgd);
        this.moveCash(t.accountId, t.currency, gross.neg());
        this.trade(t, c.sgd);
        return;
      }

      case 'SELL': {
        if (!t.symbol || !t.quantity || t.quantity.isZero()) return this.err(t, 'SELL needs a Symbol and Quantity');
        const p = this.existing(t);
        if (!p || p.quantity.lt(t.quantity)) {
          return this.err(t, `Sells ${t.quantity} ${t.symbol} but only ${p?.quantity ?? 0} held in ${t.accountId}`);
        }
        const tv = this.tradeValue(t);
        if (tv === null) return this.err(t, 'SELL needs Trade value or Price per unit');
        const proceeds = tv.minus(t.fees);
        const { cost, costSgd } = this.removeUnits(p, t.quantity);
        const c = this.toCost(p, proceeds, t.currency, t.date);
        p.realised = p.realised.plus(c.local.minus(cost));
        p.realisedSgd = p.realisedSgd.plus(c.sgd.minus(costSgd));
        this.moveCash(t.accountId, t.currency, proceeds);
        this.trade(t, c.sgd.neg());
        return;
      }

      case 'DIVIDEND':
      case 'INTEREST': {
        const net = t.cashAmount ?? t.tradeValue;
        if (net === null) return this.err(t, `${t.type} needs a Cash amount (net of tax)`);
        const tax = t.fees;
        this.moveCash(t.accountId, t.currency, net);
        const p = this.existing(t);
        if (p) {
          const n = this.toCost(p, net, t.currency, t.date);
          if (t.type === 'DIVIDEND') {
            const x = this.toCost(p, tax, t.currency, t.date);
            p.dividendsNet = p.dividendsNet.plus(n.local);
            p.dividendsNetSgd = p.dividendsNetSgd.plus(n.sgd);
            p.dividendTax = p.dividendTax.plus(x.local);
            p.dividendTaxSgd = p.dividendTaxSgd.plus(x.sgd);
          } else {
            p.interest = p.interest.plus(n.local);
            p.interestSgd = p.interestSgd.plus(n.sgd);
          }
        } else {
          if (t.type === 'DIVIDEND') this.warn(t, `Dividend on ${t.symbol || '(no symbol)'}, which is not held in ${t.accountId}; counted as account income`);
          const c = this.cashFor(t.accountId, t.currency);
          c.incomeSgd = c.incomeSgd.plus(sgd(net));
        }
        return;
      }

      case 'DEPOSIT':
      case 'WITHDRAWAL': {
        const amount = t.cashAmount;
        if (amount === null) return this.err(t, `${t.type} needs a Cash amount`);
        const sign = t.type === 'DEPOSIT' ? 1 : -1;
        this.moveCash(t.accountId, t.currency, amount.mul(sign).minus(t.fees));
        this.flows.push({ date: t.date, row: t.row, accountId: t.accountId, amountSgd: sgd(amount).mul(sign), kind: t.type });
        return;
      }

      case 'FEE': {
        const amount = (t.cashAmount ?? ZERO).plus(t.fees);
        if (amount.isZero()) return this.err(t, 'FEE needs a Cash amount or Fees');
        this.moveCash(t.accountId, t.currency, amount.neg());
        const p = this.existing(t);
        if (p) {
          p.fees = p.fees.plus(this.fx.convert(amount, t.currency, p.costCurrency, t.date));
          p.feesSgd = p.feesSgd.plus(sgd(amount));
        } else {
          const c = this.cashFor(t.accountId, t.currency);
          c.feesSgd = c.feesSgd.plus(sgd(amount));
        }
        return;
      }

      case 'TRANSFER OUT':
      case 'TRANSFER IN':
        return isCashTransfer(t) ? this.cashTransfer(t) : this.securityTransfer(t);

      case 'SPLIT':
        return; // applied as a company event in applySplit

      case 'FX': {
        const bought = t.symbol.toUpperCase();
        if (!/^[A-Z]{3}$/.test(bought)) return this.err(t, 'FX needs Symbol = currency bought (e.g. USD)');
        if (!t.quantity) return this.err(t, 'FX needs Quantity = amount of the currency bought');
        const sold = t.cashAmount ?? (t.pricePerUnit ? t.quantity.mul(t.pricePerUnit) : null);
        if (sold === null) return this.err(t, 'FX needs Cash amount = amount of Currency sold (or Price per unit)');
        this.moveCash(t.accountId, bought, t.quantity);
        this.moveCash(t.accountId, t.currency, sold.plus(t.fees).neg());
        return;
      }
    }
  }

  /** Takes units out of a position at average cost; returns the cost removed. */
  private removeUnits(p: PositionState, qty: Decimal): { cost: Decimal; costSgd: Decimal } {
    if (qty.eq(p.quantity)) {
      const out = { cost: p.cost, costSgd: p.costSgd };
      p.quantity = ZERO;
      p.cost = ZERO;
      p.costSgd = ZERO;
      return out;
    }
    const f = qty.div(p.quantity);
    const out = { cost: p.cost.mul(f), costSgd: p.costSgd.mul(f) };
    p.quantity = p.quantity.minus(qty);
    p.cost = p.cost.minus(out.cost);
    p.costSgd = p.costSgd.minus(out.costSgd);
    return out;
  }

  private cashTransfer(t: Transaction): void {
    const amount = t.cashAmount!;
    const out = t.type === 'TRANSFER OUT';
    this.moveCash(t.accountId, t.currency, out ? amount.plus(t.fees).neg() : amount.minus(t.fees));
    const amountSgd = this.fx.convert(amount, t.currency, BASE_CURRENCY, t.date);
    this.flows.push({
      date: t.date,
      row: t.row,
      accountId: t.accountId,
      amountSgd: out ? amountSgd.neg() : amountSgd,
      kind: t.type as Flow['kind'],
      counterparty: this.partners.get(t.row)?.accountId,
    });
  }

  private securityTransfer(t: Transaction): void {
    if (!t.symbol || !t.quantity || t.quantity.isZero()) return this.err(t, `${t.type} needs a Symbol and Quantity (or a Cash amount for cash)`);
    const partner = this.partners.get(t.row);

    if (t.type === 'TRANSFER OUT') {
      const p = this.existing(t);
      if (!p || p.quantity.lt(t.quantity)) {
        return this.err(t, `Transfers out ${t.quantity} ${t.symbol} but only ${p?.quantity ?? 0} held in ${t.accountId}`);
      }
      const valueSgd = this.marketValueSgd(p, t.quantity, t.date);
      const removed = this.removeUnits(p, t.quantity);
      if (partner) this.carried.set(partner.row, { cost: removed.cost, currency: p.costCurrency, costSgd: removed.costSgd });
      if (!t.fees.isZero()) this.moveCash(t.accountId, t.currency, t.fees.neg());
      this.flows.push({ date: t.date, row: t.row, accountId: t.accountId, amountSgd: valueSgd.neg(), kind: 'TRANSFER OUT', counterparty: partner?.accountId });
      this.trade(t, valueSgd.neg());
      return;
    }

    // TRANSFER IN
    const p = this.positionFor(t);
    const carried = this.carried.get(t.row);
    let cost: Decimal;
    let costSgd: Decimal;
    if (carried) {
      cost = this.fx.convert(carried.cost, carried.currency, p.costCurrency, t.date);
      costSgd = carried.costSgd;
      this.carried.delete(t.row);
    } else if (t.pricePerUnit || t.tradeValue) {
      const tv = this.tradeValue(t)!;
      ({ local: cost, sgd: costSgd } = this.toCost(p, tv, t.currency, t.date));
    } else {
      costSgd = this.marketValueSgd(p, t.quantity, t.date);
      cost = this.fx.convert(costSgd, BASE_CURRENCY, p.costCurrency, t.date);
      this.warn(t, 'TRANSFER IN with no matching TRANSFER OUT and no Price per unit; cost basis set to market value on the day');
    }
    p.quantity = p.quantity.plus(t.quantity);
    p.cost = p.cost.plus(cost);
    p.costSgd = p.costSgd.plus(costSgd);
    if (!t.fees.isZero()) this.moveCash(t.accountId, t.currency, t.fees.neg());
    const valueSgd = this.marketValueSgd(p, t.quantity, t.date);
    this.flows.push({ date: t.date, row: t.row, accountId: t.accountId, amountSgd: valueSgd, kind: 'TRANSFER IN', counterparty: partner?.accountId });
    this.trade(t, valueSgd);
  }
}

function emptyPosition(accountId: string, symbol: string): PositionState {
  return {
    accountId,
    symbol,
    name: '',
    assetClass: '',
    quoteCurrency: '',
    costCurrency: '',
    lendingLtv: ZERO,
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
    interest: ZERO,
    interestSgd: ZERO,
    fees: ZERO,
    feesSgd: ZERO,
  };
}
