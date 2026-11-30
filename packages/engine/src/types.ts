import { Decimal } from 'decimal.js';

// Money and quantities are Decimal, never floating point, so sums reproduce exactly.
Decimal.set({ precision: 34, rounding: Decimal.ROUND_HALF_EVEN });

export { Decimal };

/** Calendar date as YYYY-MM-DD. Compares correctly as a string. */
export type ISODate = string;
/** ISO currency code, e.g. SGD, USD, HKD, SEK. */
export type Currency = string;

export const BASE_CURRENCY: Currency = 'SGD';

export const TRANSACTION_TYPES = [
  'BUY',
  'SELL',
  'DIVIDEND',
  'INTEREST',
  'DEPOSIT',
  'WITHDRAWAL',
  'FEE',
  'TRANSFER IN',
  'TRANSFER OUT',
  'SPLIT',
  'FX',
] as const;
export type TransactionType = (typeof TRANSACTION_TYPES)[number];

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
}

/** A price on a date, from the Prices tab or a price job. */
export interface PriceRecord {
  date: ISODate;
  symbol: string;
  price: Decimal;
  currency: Currency;
  source: string;
  notes?: string;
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
}

/** Market data fetched outside the Sheet (price jobs, FX feed). */
export interface MarketData {
  fx: FxRate[];
  /** Fetched prices. On the same symbol and date, a Prices-tab entry wins. */
  prices?: PriceRecord[];
}

export interface Issue {
  severity: 'error' | 'warning';
  /** Where it came from, e.g. "Transactions row 14". */
  where: string;
  message: string;
}

/** Which accounts to include. Omit for the whole portfolio. */
export interface Scope {
  accounts?: string[];
}

export class EngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EngineError';
  }
}
