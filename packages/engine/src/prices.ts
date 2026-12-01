import { isWeekend } from './dates.js';
import { indexOnOrBefore } from './fx.js';
import { splitFactor, toTradedPrice } from './splits.js';
import type { ISODate, PriceRecord, SplitEvent } from './types.js';

export interface FindOptions {
  /** Only a date strictly before the one given. */
  strictlyBefore?: boolean;
  /** Ignore weekend-dated records (stocks and funds don't trade then). */
  weekdaysOnly?: boolean;
}

/**
 * Prices by symbol, held as traded on the day. Adjusted prices from a feed
 * are converted back using the known splits, so quantity × price is right
 * on either side of a split.
 *
 * `get` returns the latest price on or before a date, so a monthly NAV or a
 * manual valuation carries forward until the next one. Callers see the
 * price's own date and source and can flag stale ones.
 */
export class PriceBook {
  private bySymbol = new Map<string, { dates: ISODate[]; rows: PriceRecord[] }>();
  readonly splits: SplitEvent[];

  /** `preferred` (the Prices tab) wins over `fetched` on the same symbol and date. */
  constructor(preferred: PriceRecord[], fetched: PriceRecord[] = [], splits: SplitEvent[] = []) {
    this.splits = splits;
    const merged = new Map<string, PriceRecord>();
    for (const p of fetched) merged.set(`${p.symbol}|${p.date}`, p);
    for (const p of preferred) merged.set(`${p.symbol}|${p.date}`, p);
    const grouped = new Map<string, PriceRecord[]>();
    for (const p of merged.values()) {
      const list = grouped.get(p.symbol) ?? [];
      list.push(toTradedPrice(p, splits));
      grouped.set(p.symbol, list);
    }
    for (const [sym, list] of grouped) {
      list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      this.bySymbol.set(sym, { dates: list.map((p) => p.date), rows: list });
    }
  }

  get(symbol: string, date: ISODate): PriceRecord | undefined {
    const s = this.bySymbol.get(symbol);
    if (!s) return undefined;
    const i = indexOnOrBefore(s.dates, date);
    return i >= 0 ? s.rows[i] : undefined;
  }

  /** Latest record on (or strictly before) `date`, optionally skipping weekend-dated ones. */
  find(symbol: string, date: ISODate, opts: FindOptions = {}): PriceRecord | undefined {
    const s = this.bySymbol.get(symbol);
    if (!s) return undefined;
    for (let i = indexOnOrBefore(s.dates, date); i >= 0; i--) {
      const r = s.rows[i]!;
      if (opts.strictlyBefore && r.date >= date) continue;
      if (opts.weekdaysOnly && isWeekend(r.date)) continue;
      return r;
    }
    return undefined;
  }

  /** Every as-traded record for each symbol, sorted by date. */
  all(): Map<string, PriceRecord[]> {
    return new Map([...this.bySymbol].map(([k, v]) => [k, v.rows]));
  }

  /**
   * Price history for a chart. `adjusted: true` restates earlier prices in
   * today's share terms (divided by later splits up to `to`), so the line
   * doesn't drop off a cliff on a split. As-traded otherwise.
   */
  series(symbol: string, from: ISODate, to: ISODate, opts: { adjusted?: boolean } = {}): PriceRecord[] {
    const rows = this.bySymbol.get(symbol)?.rows ?? [];
    return rows
      .filter((r) => r.date >= from && r.date <= to)
      .map((r) => {
        if (!opts.adjusted) return r;
        const f = splitFactor(this.splits, symbol, r.date, to);
        return f.eq(1) ? r : { ...r, price: r.price.div(f), adjusted: true, adjustedAsOf: to };
      });
  }
}
