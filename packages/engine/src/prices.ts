import { indexOnOrBefore } from './fx.js';
import type { ISODate, PriceRecord } from './types.js';

/**
 * Prices by symbol. Returns the latest price on or before a date, so a
 * monthly NAV or a manual valuation carries forward until the next one.
 * Callers see the price's own date and source and can flag stale ones.
 */
export class PriceBook {
  private bySymbol = new Map<string, { dates: ISODate[]; rows: PriceRecord[] }>();

  /** `preferred` (the Prices tab) wins over `fetched` on the same symbol and date. */
  constructor(preferred: PriceRecord[], fetched: PriceRecord[] = []) {
    const merged = new Map<string, PriceRecord>();
    for (const p of fetched) merged.set(`${p.symbol}|${p.date}`, p);
    for (const p of preferred) merged.set(`${p.symbol}|${p.date}`, p);
    const grouped = new Map<string, PriceRecord[]>();
    for (const p of merged.values()) {
      const list = grouped.get(p.symbol) ?? [];
      list.push(p);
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
}
