import { addDays, addMonths } from './dates.js';
import type { Replay } from './replay.js';
import { flowCounts, inScope, totalValueSgd } from './valuation.js';
import { Decimal, type ISODate, type Scope } from './types.js';

const ZERO = new Decimal(0);
const ONE = new Decimal(1);

export interface HistoryPoint {
  date: ISODate;
  /** Market value of the holdings in view, end of day, in SGD. */
  valueSgd: Decimal;
  /** Money in on this day (buys, transfers in), in SGD. */
  inflowSgd: Decimal;
  /** Money out on this day (sales, dividends, transfers out), in SGD, as a positive number. */
  outflowSgd: Decimal;
  /** inflowSgd − outflowSgd. */
  flowSgd: Decimal;
  /** Time-weighted return for the day. */
  dailyReturn: Decimal;
  /** Growth of 1 SGD from the cut-off, compounding daily returns. */
  index: Decimal;
}

/**
 * Daily value from the cut-off to `to`, and each day's return:
 *
 *   r = (value today + money out today) ÷ (value yesterday + money in today) − 1
 *
 * Money in counts from the start of the day: a buy is in the base it has to
 * earn on, so buying is never a gain. Money out counts at the end of the day:
 * a dividend or sale proceeds are added back to what the holdings produced, so
 * a 40 dividend on 2,400 is +1.67%, and selling is never a loss.
 * The replay is advanced in place; pass a fresh one.
 */
export function buildHistory(replay: Replay, to: ISODate, scope?: Scope): HistoryPoint[] {
  const include = inScope(scope);
  // Flows are recorded as the replay advances, so they are collected day by day.
  const inByDate = new Map<ISODate, Decimal>();
  const outByDate = new Map<ISODate, Decimal>();
  const points: HistoryPoint[] = [];
  let seenFlows = 0;
  let prev: HistoryPoint | undefined;
  for (let d = replay.cutoff; d <= to; d = addDays(d, 1)) {
    replay.advanceTo(d);
    for (; seenFlows < replay.flows.length; seenFlows++) {
      const f = replay.flows[seenFlows]!;
      if (!flowCounts(f, include)) continue;
      const map = f.amountSgd.isNeg() ? outByDate : inByDate;
      map.set(f.date, (map.get(f.date) ?? ZERO).plus(f.amountSgd.abs()));
    }
    const valueSgd = totalValueSgd(replay, d, scope);
    if (!prev) {
      prev = { date: d, valueSgd, inflowSgd: ZERO, outflowSgd: ZERO, flowSgd: ZERO, dailyReturn: ZERO, index: ONE };
    } else {
      const inflowSgd = inByDate.get(d) ?? ZERO;
      const outflowSgd = outByDate.get(d) ?? ZERO;
      const base = prev.valueSgd.plus(inflowSgd);
      const dailyReturn = base.gt(0) ? valueSgd.plus(outflowSgd).div(base).minus(1) : ZERO;
      prev = {
        date: d,
        valueSgd,
        inflowSgd,
        outflowSgd,
        flowSgd: inflowSgd.minus(outflowSgd),
        dailyReturn,
        index: prev.index.mul(ONE.plus(dailyReturn)),
      };
    }
    points.push(prev);
  }
  return points;
}

export const PERIODS = ['1D', '1W', '1M', 'YTD', '1Y', 'All'] as const;
export type Period = (typeof PERIODS)[number];

export interface PeriodReturn {
  period: Period;
  /** Start of the period (value at end of this day is the starting point). */
  from: ISODate;
  to: ISODate;
  /** False when the period reaches back before the cut-off and was shortened to it. */
  fullPeriod: boolean;
  /** Time-weighted return, e.g. 0.052 = 5.2%. */
  twr: Decimal;
  startValueSgd: Decimal;
  endValueSgd: Decimal;
  netFlowsSgd: Decimal;
  /** End value − start value − net flows: the money made, in SGD. */
  gainSgd: Decimal;
}

export function periodStart(period: Period, to: ISODate, cutoff: ISODate): ISODate {
  switch (period) {
    case '1D':
      return addDays(to, -1);
    case '1W':
      return addDays(to, -7);
    case '1M':
      return addMonths(to, -1);
    case 'YTD':
      return `${Number(to.slice(0, 4)) - 1}-12-31`;
    case '1Y':
      return addMonths(to, -12);
    case 'All':
      return cutoff;
  }
}

/** Returns over 1D, 1W, 1M, YTD, 1Y and All, ending on the last point of the history. */
export function periodReturns(history: HistoryPoint[]): PeriodReturn[] {
  const first = history[0];
  const last = history.at(-1);
  if (!first || !last) return [];
  const byDate = new Map(history.map((p, i) => [p.date, i]));
  return PERIODS.map((period) => {
    const wanted = periodStart(period, last.date, first.date);
    const from = wanted < first.date ? first.date : wanted;
    const i = byDate.get(from)!;
    const start = history[i]!;
    let netFlowsSgd = ZERO;
    for (let j = i + 1; j < history.length; j++) netFlowsSgd = netFlowsSgd.plus(history[j]!.flowSgd);
    return {
      period,
      from,
      to: last.date,
      fullPeriod: wanted >= first.date,
      twr: last.index.div(start.index).minus(1),
      startValueSgd: start.valueSgd,
      endValueSgd: last.valueSgd,
      netFlowsSgd,
      gainSgd: last.valueSgd.minus(start.valueSgd).minus(netFlowsSgd),
    };
  });
}
