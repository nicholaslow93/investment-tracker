import { Decimal } from 'decimal.js';

// Money and quantities are Decimal, never floating point, so sums reproduce exactly.
Decimal.set({ precision: 34, rounding: Decimal.ROUND_HALF_EVEN });

export { Decimal };

/** Calendar date as YYYY-MM-DD. Compares correctly as a string. */
export type ISODate = string;
/** ISO currency code, e.g. SGD, USD, HKD, SEK. */
export type Currency = string;

export const BASE_CURRENCY: Currency = 'SGD';

/**
 * The tracker follows assets only: no cash balances. Buys are money in,
 * sales and income are money out.
 */
export const TRANSACTION_TYPES = ['BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'TRANSFER IN', 'TRANSFER OUT', 'SPLIT'] as const;
export type TransactionType = (typeof TRANSACTION_TYPES)[number];

/** Cash-only types from the earlier design. Rows with these are skipped with a warning. */
export const IGNORED_TYPES = ['DEPOSIT', 'WITHDRAWAL', 'FX', 'FEE'] as const;

/** What an asset is for. Free text from the Lists tab; blank means Growth. */
export type Role = string;
export const DEFAULT_ROLE: Role = 'Growth';

/**
 * A strategy sleeve: a separate pot inside an account with its own
 * quantity, average cost and P&L (e.g. "Short term", "Lag7"). '' is Core,
 * the long-term holding. Blank or "Core" in the Sheet both mean Core.
 */
export type Sleeve = string;
export const CORE: Sleeve = '';

export function normaliseSleeve(s: string): Sleeve {
  const t = s.trim();
  return /^core$/i.test(t) ? CORE : t;
}

export function sleeveLabel(s: Sleeve): string {
  return s === CORE ? 'Core' : s;
}

/** Accounts tab. */
export interface Account {
  id: string;
  platform: string;
  owner: string;
  baseCurrency: Currency;
  accountType: string;
  notes: string;
}

/** Holdings tab: one row per asset per account, fixed at the cut-off. */
export interface Holding {
  row: number;
  accountId: string;
  symbol: string;
  name: string;
  /** "Cash" rows hold an opening cash balance in their quote currency. */
  assetClass: string;
  exchange: string;
  quoteCurrency: Currency;
  priceSource: string;
  priceTicker: string;
  isin: string;
  openingQuantity: Decimal;
  openingAvgCost: Decimal;
  costCurrency: Currency;
  /** Total cost at the cut-off, in costCurrency. */
  openingTotalCost: Decimal;
  asOfDate: ISODate;
  notes: string;
  /** Fraction 0..1 a lender will advance against this holding. */
  lendingLtv: Decimal;
  /** What the asset is for, e.g. Income or Growth. Blank in the Sheet → Growth. */
  role: Role;
  /** Strategy sleeve this opening position belongs to; '' = Core (long-term). */
  sleeve: Sleeve;
  /** Funded by borrowing (e.g. an overdraft). The loan itself lives in the net worth engine. */
  leveraged: boolean;
  /**
   * Dividends and distributions received before the cut-off, net, in
   * costCurrency. Counts towards the holding's total return since purchase,
   * not towards returns since the cut-off.
   */
  openingIncome: Decimal;
}

/** Transactions tab. Quantities and amounts are positive; the type sets direction. */
export interface Transaction {
  row: number;
  date: ISODate;
  accountId: string;
  type: TransactionType;
  symbol: string;
  quantity: Decimal | null;
  pricePerUnit: Decimal | null;
  cashAmount: Decimal | null;
  fees: Decimal;
  currency: Currency;
  tradeValue: Decimal | null;
  notes: string;
  /** Which sleeve the trade belongs to; '' = Core. */
  sleeve: Sleeve;
}

/** A price on a date, from the Prices tab or a price job. */
export interface PriceRecord {
  date: ISODate;
  symbol: string;
  price: Decimal;
  currency: Currency;
  source: string;
  notes?: string;
  /**
   * True when the source back-adjusts history for splits (most daily-history
   * feeds do). The engine turns it back into the price as traded on the day,
   * using the known splits after `date` up to `adjustedAsOf`.
   */
  adjusted?: boolean;
  /** When an adjusted price was fetched; splits after this aren't in it. Omit for "all known splits". */
  adjustedAsOf?: ISODate;
}

/** A stock split or reverse split, effective from the start of `date` (the ex-date). */
export interface SplitEvent {
  symbol: string;
  date: ISODate;
  /** New shares per old share: 2 for 2-for-1, 0.1 for 1-for-10. */
  ratio: Decimal;
  source: string;
}

/** 1 unit of `base` = `rate` units of `quote` on `date`. */
export interface FxRate {
  date: ISODate;
  base: Currency;
  quote: Currency;
  rate: Decimal;
  source: string;
}

export interface Ledger {
  accounts: Account[];
  holdings: Holding[];
  transactions: Transaction[];
  prices: PriceRecord[];
  /** The FX tab: rates to SGD, each with its date and source. Wins over fetched rates on the same date. */
  fx?: FxRate[];
}

/** Market data fetched outside the Sheet (price jobs, FX feed). */
export interface MarketData {
  fx: FxRate[];
  /** Fetched prices. On the same symbol and date, a Prices-tab entry wins. */
  prices?: PriceRecord[];
  /** Splits from a corporate-actions feed. A SPLIT row in the ledger wins on the same symbol and date. */
  splits?: SplitEvent[];
}

export interface Issue {
  severity: 'error' | 'warning';
  /** Where it came from, e.g. "Transactions row 14". */
  where: string;
  message: string;
}

/** Which accounts and sleeves to include. Omit either for all. Use '' for Core. */
export interface Scope {
  accounts?: string[];
  sleeves?: Sleeve[];
}

export class EngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EngineError';
  }
}
