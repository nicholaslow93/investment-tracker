import { Decimal, type ISODate, type Issue, type Ledger, type PriceRecord, type SplitEvent } from './types.js';

const ONE = new Decimal(1);

export interface SplitSet {
  /** One event per symbol and date, sorted by date. */
  splits: SplitEvent[];
  issues: Issue[];
}

/**
 * Gathers splits from SPLIT rows in the ledger and from a corporate-actions
 * feed. A split is a company event, so one row covers every account that
 * holds the symbol; the same split logged in several accounts counts once.
 * On the same symbol and date the ledger wins over the feed.
 */
export function collectSplits(ledger: Ledger, feed: SplitEvent[] = []): SplitSet {
  const issues: Issue[] = [];
  const byKey = new Map<string, SplitEvent>();
  for (const t of ledger.transactions) {
    if (t.type !== 'SPLIT') continue;
    const where = `Transactions row ${t.row}`;
    if (!t.symbol || !t.quantity || t.quantity.isZero()) {
      issues.push({ severity: 'error', where, message: 'SPLIT needs a Symbol and Quantity = new shares per old share (2 for 2-for-1, 0.1 for 1-for-10); row skipped' });
      continue;
    }
    const key = `${t.symbol}|${t.date}`;
    const seen = byKey.get(key);
    if (seen) {
      if (!seen.ratio.eq(t.quantity)) {
        issues.push({ severity: 'error', where, message: `SPLIT ratio ${t.quantity} disagrees with ${seen.source} (${seen.ratio}) for ${t.symbol} on ${t.date}; using the first` });
      }
      continue;
    }
    byKey.set(key, { symbol: t.symbol, date: t.date, ratio: t.quantity, source: `ledger row ${t.row}` });
  }
  for (const s of feed) {
    const key = `${s.symbol}|${s.date}`;
    const seen = byKey.get(key);
    if (seen) {
      if (!seen.ratio.eq(s.ratio)) {
        issues.push({ severity: 'warning', where: `Split feed (${s.source})`, message: `${s.symbol} split on ${s.date}: feed says ${s.ratio}, ${seen.source} says ${seen.ratio}; using the ledger` });
      }
      continue;
    }
    issues.push({ severity: 'warning', where: `Split feed (${s.source})`, message: `${s.symbol} ${s.ratio}-for-1 split on ${s.date} is not in the ledger; applied from the feed` });
    byKey.set(key, s);
  }
  const splits = [...byKey.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { splits, issues };
}

/** Product of split ratios for `symbol` with after < split date <= upTo. */
export function splitFactor(splits: SplitEvent[], symbol: string, after: ISODate, upTo?: ISODate): Decimal {
  let f = ONE;
  for (const s of splits) {
    if (s.symbol === symbol && s.date > after && (upTo === undefined || s.date <= upTo)) f = f.mul(s.ratio);
  }
  return f;
}

/**
 * An adjusted price turned back into the price as traded on its date.
 * Adjusted = traded ÷ later split ratios, so traded = adjusted × ratios.
 */
export function toTradedPrice(p: PriceRecord, splits: SplitEvent[]): PriceRecord {
  if (!p.adjusted) return p;
  const f = splitFactor(splits, p.symbol, p.date, p.adjustedAsOf);
  return {
    ...p,
    price: p.price.mul(f),
    adjusted: false,
    source: f.eq(1) ? p.source : `${p.source} (split-adjusted, ×${f} to as-traded)`,
  };
}

/** The common split ratios a single-day move gets compared against. */
const COMMON_RATIOS = [2, 3, 4, 5, 8, 10, 15, 20, 25, 30, 50].flatMap((r) => [new Decimal(r), ONE.div(r)]);

/**
 * Checks the price history around splits. Flags:
 * - a price jump close to a common split ratio with no split on file;
 * - a recorded split where the prices don't jump, which usually means
 *   adjusted prices were stored without being marked `adjusted`.
 * `series` is each symbol's as-traded prices, sorted by date.
 */
export function checkSplitHistory(series: Map<string, PriceRecord[]>, splits: SplitEvent[], skip: (symbol: string) => boolean = () => false): Issue[] {
  const issues: Issue[] = [];
  for (const [symbol, rows] of series) {
    if (skip(symbol)) continue;
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1]!;
      const b = rows[i]!;
      if (a.price.isZero() || b.price.isZero()) continue;
      const move = a.price.div(b.price); // > 1 when the price fell
      const between = splits.filter((s) => s.symbol === symbol && s.date > a.date && s.date <= b.date);
      const where = `Prices for ${symbol}`;
      if (between.length) {
        const ratio = between.reduce((f, s) => f.mul(s.ratio), ONE);
        const unexplained = move.div(ratio);
        // After taking the split out, a move of 40% or more either way is suspicious.
        if (unexplained.lt(0.6) || unexplained.gt(1.6)) {
          issues.push({
            severity: 'warning',
            where,
            message: `Split ${ratio}-for-1 on ${between[0]!.date}, but the price went from ${a.price} (${a.date}) to ${b.price} (${b.date}). If these prices are already split-adjusted, mark them adjusted.`,
          });
        }
      } else {
        const near = COMMON_RATIOS.find((r) => move.div(r).minus(1).abs().lt(0.03));
        if (near && !near.eq(1)) {
          const label = near.gt(1) ? `${near}-for-1 split` : `1-for-${ONE.div(near).toDecimalPlaces(0)} reverse split`;
          issues.push({
            severity: 'warning',
            where,
            message: `Price went from ${a.price} (${a.date}) to ${b.price} (${b.date}), close to a ${label}, but no split is on file. Log a SPLIT row if there was one.`,
          });
        }
      }
    }
  }
  return issues;
}
