import { BASE_CURRENCY, Decimal, EngineError, type Currency, type FxRate, type ISODate } from './types.js';

/** The rate used for a conversion, with where it came from. */
export interface FxQuote {
  from: Currency;
  to: Currency;
  rate: Decimal;
  /** Date of the rate actually used (latest on or before the asked date). */
  date: ISODate;
  source: string;
}

interface Series {
  dates: ISODate[];
  rows: FxRate[];
}

/** Latest-on-or-before index into a sorted date list, or -1. */
export function indexOnOrBefore(dates: ISODate[], date: ISODate): number {
  let lo = 0;
  let hi = dates.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (dates[mid]! <= date) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/**
 * Dated FX rates. Uses the latest rate on or before the date. Tries the direct
 * pair, then its inverse, then a cross through SGD. Throws if none exists:
 * a missing rate is a data gap to fix, never a silent 1.0.
 */
export class FxTable {
  private series = new Map<string, Series>();

  constructor(rates: FxRate[]) {
    const grouped = new Map<string, FxRate[]>();
    for (const r of rates) {
      const key = `${r.base.toUpperCase()}/${r.quote.toUpperCase()}`;
      const list = grouped.get(key) ?? [];
      list.push(r);
      grouped.set(key, list);
    }
    for (const [key, list] of grouped) {
      list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      this.series.set(key, { dates: list.map((r) => r.date), rows: list });
    }
  }

  private direct(from: Currency, to: Currency, date: ISODate): FxQuote | undefined {
    const s = this.series.get(`${from}/${to}`);
    if (s) {
      const i = indexOnOrBefore(s.dates, date);
      if (i >= 0) {
        const r = s.rows[i]!;
        return { from, to, rate: r.rate, date: r.date, source: r.source };
      }
    }
    const inv = this.series.get(`${to}/${from}`);
    if (inv) {
      const i = indexOnOrBefore(inv.dates, date);
      if (i >= 0) {
        const r = inv.rows[i]!;
        return { from, to, rate: new Decimal(1).div(r.rate), date: r.date, source: `${r.source} (inverted)` };
      }
    }
    return undefined;
  }

  quote(fromRaw: Currency, toRaw: Currency, date: ISODate): FxQuote {
    const from = fromRaw.toUpperCase();
    const to = toRaw.toUpperCase();
    if (from === to) return { from, to, rate: new Decimal(1), date, source: 'identity' };
    const d = this.direct(from, to, date);
    if (d) return d;
    if (from !== BASE_CURRENCY && to !== BASE_CURRENCY) {
      const a = this.direct(from, BASE_CURRENCY, date);
      const b = this.direct(BASE_CURRENCY, to, date);
      if (a && b) {
        return {
          from,
          to,
          rate: a.rate.mul(b.rate),
          date: a.date < b.date ? a.date : b.date,
          source: `cross via ${BASE_CURRENCY}: ${a.source} × ${b.source}`,
        };
      }
    }
    throw new EngineError(`No FX rate ${from}→${to} on or before ${date}`);
  }

  convert(amount: Decimal, from: Currency, to: Currency, date: ISODate): Decimal {
    return amount.mul(this.quote(from, to, date).rate);
  }
}
