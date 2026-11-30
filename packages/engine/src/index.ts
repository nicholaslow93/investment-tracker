import { buildHistory, periodReturns, type HistoryPoint, type PeriodReturn } from './history.js';
import { Replay } from './replay.js';
import { valueReplay, type Valuation } from './valuation.js';
import type { ISODate, Issue, Ledger, MarketData, Scope } from './types.js';

export * from './types.js';
export { parseLedger, parseNumber, parseDate, rowsFromValues, type RawLedger, type Row, type ParseResult } from './ledger.js';
export { FxTable, type FxQuote } from './fx.js';
export { PriceBook } from './prices.js';
export { Replay, matchTransfers, type PositionState, type CashState, type Flow } from './replay.js';
export {
  valueReplay,
  aggregateBySymbol,
  type Valuation,
  type PositionReport,
  type CashReport,
  type SymbolTotal,
  type PortfolioSummary,
  type PriceUsed,
} from './valuation.js';
export { buildHistory, periodReturns, periodStart, PERIODS, type HistoryPoint, type PeriodReturn, type Period } from './history.js';

export interface EngineOptions extends Scope {
  /** Valuation date; history and returns run from the cut-off to here. */
  date: ISODate;
}

export interface EngineResult {
  cutoff: ISODate;
  valuation: Valuation;
  history: HistoryPoint[];
  returns: PeriodReturn[];
  issues: Issue[];
}

/**
 * Everything for one view of the portfolio on one date: holdings, cash,
 * per-symbol totals, summary, daily history and period returns.
 * Pass `accounts` to look at some accounts only; transfers to accounts
 * outside the view then count as money in or out.
 */
export function runEngine(ledger: Ledger, market: MarketData, options: EngineOptions): EngineResult {
  const replay = new Replay(ledger, market);
  if (options.date < replay.cutoff) {
    throw new Error(`Valuation date ${options.date} is before the cut-off ${replay.cutoff}`);
  }
  const history = buildHistory(replay, options.date, options);
  const valuation = valueReplay(replay, options.date, options);
  return { cutoff: replay.cutoff, valuation, history, returns: periodReturns(history), issues: replay.issues };
}

/** Holdings and summary on a date, without the daily history. */
export function valuePortfolio(ledger: Ledger, market: MarketData, options: EngineOptions): Valuation & { issues: Issue[] } {
  const replay = new Replay(ledger, market);
  replay.advanceTo(options.date);
  return { ...valueReplay(replay, options.date, options), issues: replay.issues };
}
