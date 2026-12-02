import { buildHistory, periodReturns, type HistoryPoint, type PeriodReturn } from './history.js';
import { computeDayChange, type DayChange, type DayChangeOptions } from './daychange.js';
import { dividendReport, type DividendReport } from './dividends.js';
import { Replay, type RealisedTrade, type SplitNotice } from './replay.js';
import { valueReplay, type Valuation } from './valuation.js';
import type { ISODate, Issue, Ledger, MarketData, Scope } from './types.js';

export * from './types.js';
export { parseLedger, parseNumber, parseDate, rowsFromValues, type RawLedger, type Row, type ParseResult } from './ledger.js';
export { FxTable, type FxQuote } from './fx.js';
export { PriceBook } from './prices.js';
export {
  Replay,
  matchTransfers,
  tradesEveryDay,
  isWholeValue,
  type PositionState,
  type Flow,
  type FlowKind,
  type IncomePayment,
  type SplitNotice,
  type RealisedTrade,
  type ValueAdjustment,
} from './replay.js';
export { dividendReport, type DividendReport, type HoldingIncome, type IncomeBucket, type IncomeRecord, type GroupIncome } from './dividends.js';
export { collectSplits, splitFactor, toTradedPrice, checkSplitHistory, type SplitSet } from './splits.js';
export { computeDayChange, type DayChange, type DayChangeBasis, type DayChangeOptions, type PositionDayChange } from './daychange.js';
export {
  valueReplay,
  aggregateBySymbol,
  type Valuation,
  type PositionReport,
  type SymbolTotal,
  type PortfolioSummary,
  type PriceUsed,
} from './valuation.js';
export { buildHistory, periodReturns, periodStart, PERIODS, type HistoryPoint, type PeriodReturn, type Period } from './history.js';

export interface EngineOptions extends Scope, Omit<DayChangeOptions, 'date' | 'accounts'> {
  /** Valuation date; history and returns run from the cut-off to here. */
  date: ISODate;
}

export interface EngineResult {
  cutoff: ISODate;
  valuation: Valuation;
  history: HistoryPoint[];
  /** 1D per holding and in total: last trading day for stocks and funds, 24 hours for crypto. */
  dayChange: DayChange;
  /** 1D comes from `dayChange`; 1W to All are time-weighted from the daily history. */
  returns: PeriodReturn[];
  /** Dividends and coupons by holding, month, year, Role and leverage. */
  dividends: DividendReport;
  /** Closed trades: every sale with its cost and realised gain, newest first. */
  realisedTrades: RealisedTrade[];
  /** Every split applied, with each account's quantity before and after. */
  splitNotices: SplitNotice[];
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
  const dayChange = computeDayChange(ledger, market, replay, options);
  const returns = periodReturns(history).map((r) =>
    r.period === '1D'
      ? {
          ...r,
          from: dayChange.from,
          fullPeriod: true,
          twr: dayChange.changePct ?? r.twr.mul(0),
          startValueSgd: dayChange.startValueSgd,
          gainSgd: dayChange.changeSgd,
          netFlowsSgd: r.endValueSgd.minus(dayChange.startValueSgd).minus(dayChange.changeSgd),
        }
      : r,
  );
  const dividends = dividendReport(replay, valuation.positions, options.date, options);
  const include = options.accounts ? new Set(options.accounts) : null;
  const splitNotices = replay.splitNotices
    .map((n) => ({ ...n, accounts: n.accounts.filter((a) => !include || include.has(a.accountId)) }))
    .filter((n) => n.accounts.length > 0 || n.fromFeed);
  const realisedTrades = replay.sales.filter((s) => !include || include.has(s.accountId)).reverse();
  return { cutoff: replay.cutoff, valuation, history, dayChange, returns, dividends, realisedTrades, splitNotices, issues: replay.issues };
}

/** Holdings and summary on a date, without the daily history. */
export function valuePortfolio(ledger: Ledger, market: MarketData, options: EngineOptions): Valuation & { issues: Issue[] } {
  const replay = new Replay(ledger, market);
  replay.advanceTo(options.date);
  return { ...valueReplay(replay, options.date, options), issues: replay.issues };
}

export { currentHoldingsRows, closedTradesRows, CURRENT_HOLDINGS_HEADERS, CLOSED_TRADES_HEADERS, type Cell } from './sheet-output.js';
