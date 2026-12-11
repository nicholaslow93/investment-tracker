import { addDays, daysBetween } from './dates.js';
import { positionKey, Replay, tradesEveryDay } from './replay.js';
import { inScope } from './valuation.js';
import { Decimal, type ISODate, type Ledger, type MarketData, type Scope } from './types.js';

const ZERO = new Decimal(0);

export interface DayChangeOptions extends Scope {
  date: ISODate;
  /** A price older than this many days before `date` counts as stale: no day change. Default 5. */
  staleAfterDays?: number;
  /** Which holdings trade every day (default: asset class containing "crypto"). */
  tradesEveryDay?: (assetClass: string) => boolean;
}

export type DayChangeBasis =
  /** Stocks, ETFs, funds: the last trading day's move (Friday's, when viewed at the weekend). */
  | 'last trading day'
  /** Crypto: the last 24 hours, weekends included. */
  | '24 hours'
  /** Latest price is too old (e.g. a private holding's manual valuation). */
  | 'stale price'
  | 'no earlier price';

export interface PositionDayChange {
  accountId: string;
  symbol: string;
  sleeve: string;
  assetClass: string;
  basis: DayChangeBasis;
  /** Date of the starting price. */
  from: ISODate;
  /** Date of the ending price. */
  to: ISODate;
  startQuantity: Decimal;
  endQuantity: Decimal;
  startValueSgd: Decimal;
  endValueSgd: Decimal;
  /** Bought (+) or sold (−) during the window, in SGD. Dividends are not trades and stay out of 1D. */
  tradesSgd: Decimal;
  /** End value − start value − trades. */
  changeSgd: Decimal;
  /** changeSgd ÷ (start value + purchases); null when that is zero. */
  changePct: Decimal | null;
}

export interface DayChange {
  date: ISODate;
  positions: PositionDayChange[];
  startValueSgd: Decimal;
  changeSgd: Decimal;
  changePct: Decimal | null;
  /** Earliest starting price date across holdings. */
  from: ISODate;
}

interface Snapshot {
  qty: Map<string, Decimal>;
}

/**
 * 1D move, the way a broker app shows it. Each holding is measured over its
 * own window:
 * - stocks, ETFs and funds: from the trading day before their latest price
 *   to that latest price, so on a Sunday you see Friday's move, and an
 *   exchange holiday is skipped because no price is stored for it;
 * - crypto: the last 24 hours, every day of the week.
 * Holding change = end value − start value − money put in or taken out by
 * trades in the window. Quantities come from the ledger on each date, so a
 * split inside the window doesn't show up as a move. Dividends are income,
 * not price, so they stay out of 1D (they count in every longer period).
 *
 * `end` must already be advanced to `options.date`.
 */
export function computeDayChange(ledger: Ledger, market: MarketData, end: Replay, options: DayChangeOptions): DayChange {
  const date = options.date;
  const include = inScope(options);
  const staleAfter = options.staleAfterDays ?? 5;
  const everyDay = options.tradesEveryDay ?? tradesEveryDay;
  const { prices } = end;

  const snapshots = new Map<ISODate, Snapshot>();
  const snapshot = (d: ISODate): Snapshot => {
    const at = d < end.cutoff ? end.cutoff : d;
    let s = snapshots.get(at);
    if (!s) {
      const r = new Replay(ledger, market);
      r.advanceTo(at);
      s = { qty: new Map([...r.positions.values()].map((p) => [positionKey(p.accountId, p.symbol, p.sleeve), p.quantity])) };
      snapshots.set(at, s);
    }
    return s;
  };

  const positions: PositionDayChange[] = [];
  for (const p of end.positions.values()) {
    if (!include(p.accountId, p.sleeve)) continue;
    const key = positionKey(p.accountId, p.symbol, p.sleeve);
    const crypto = everyDay(p.assetClass);

    let basis: DayChangeBasis;
    let from: ISODate;
    let to: ISODate;
    let startPrice;
    let endPrice;
    if (crypto) {
      basis = '24 hours';
      from = addDays(date, -1);
      to = date;
      endPrice = prices.get(p.symbol, to);
      startPrice = prices.get(p.symbol, from);
    } else {
      basis = 'last trading day';
      endPrice = prices.find(p.symbol, date, { weekdaysOnly: true });
      to = endPrice?.date ?? date;
      startPrice = endPrice ? prices.find(p.symbol, endPrice.date, { strictlyBefore: true, weekdaysOnly: true }) : undefined;
      from = startPrice?.date ?? to;
      if (endPrice && daysBetween(endPrice.date, date) > staleAfter) basis = 'stale price';
    }
    if (!endPrice || !startPrice) basis = basis === 'stale price' ? basis : 'no earlier price';

    const endQuantity = p.quantity;
    const flat = basis === 'stale price' || basis === 'no earlier price';
    const startQuantity = flat ? endQuantity : (snapshot(from).qty.get(key) ?? ZERO);
    const tradesSgd = flat
      ? ZERO
      : end.flows
          .filter(
            (f) =>
              f.accountId === p.accountId &&
              f.symbol === p.symbol &&
              f.sleeve === p.sleeve &&
              f.kind !== 'DIVIDEND' &&
              f.kind !== 'INTEREST' &&
              f.date > from &&
              f.date <= date,
          )
          .reduce((a, f) => a.plus(f.amountSgd), ZERO);
    if (endQuantity.isZero() && startQuantity.isZero() && tradesSgd.isZero()) continue;

    // Regular holdings: quantity × the window's own prices. Whole-value (ILP): the policy value on each date.
    const valueAt = (d: ISODate, qty: Decimal, rec: typeof endPrice) =>
      p.wholeValue
        ? end.valueSgd(p, d, qty)
        : rec
          ? end.fx.convert(qty.mul(rec.price), rec.currency, 'SGD', d)
          : ZERO;
    const endValueSgd = valueAt(date, endQuantity, endPrice);
    const startValueSgd = flat ? endValueSgd : valueAt(from, startQuantity, startPrice);
    const changeSgd = flat ? ZERO : endValueSgd.minus(startValueSgd).minus(tradesSgd);
    const base = startValueSgd.plus(Decimal.max(tradesSgd, 0));
    positions.push({
      accountId: p.accountId,
      symbol: p.symbol,
      sleeve: p.sleeve,
      assetClass: p.assetClass,
      basis,
      from,
      to,
      startQuantity,
      endQuantity,
      startValueSgd,
      endValueSgd,
      tradesSgd,
      changeSgd,
      changePct: base.isZero() ? null : changeSgd.div(base),
    });
  }

  const startValueSgd = positions.reduce((a, p) => a.plus(p.startValueSgd), ZERO);
  const changeSgd = positions.reduce((a, p) => a.plus(p.changeSgd), ZERO);
  const froms = positions.filter((p) => p.basis === 'last trading day' || p.basis === '24 hours').map((p) => p.from);
  return {
    date,
    positions,
    startValueSgd,
    changeSgd,
    changePct: startValueSgd.gt(0) ? changeSgd.div(startValueSgd) : null,
    from: froms.sort()[0] ?? addDays(date, -1),
  };
}
