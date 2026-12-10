// Made-up data only. No real holdings, accounts or people.
import { Decimal, type Account, type FxRate, type Holding, type Ledger, type PriceRecord, type Transaction, type TransactionType } from '../src/index.js';

export const d = (v: Decimal.Value) => new Decimal(v);

export const CUTOFF = '2025-12-31';

export const accounts: Account[] = [
  { id: 'BRK-A', platform: 'Example Broker', owner: 'Owner 1', baseCurrency: 'USD', accountType: 'Cash', notes: '' },
  { id: 'BRK-B', platform: 'Sample Broker', owner: 'Owner 1', baseCurrency: 'SGD', accountType: 'Margin', notes: '' },
  { id: 'FUND-C', platform: 'Demo Funds', owner: 'Owner 1', baseCurrency: 'SGD', accountType: 'Cash', notes: '' },
];

let holdingRow = 2;
export function holding(h: Partial<Holding> & Pick<Holding, 'accountId' | 'symbol' | 'quoteCurrency'>): Holding {
  const qty = h.openingQuantity ?? d(0);
  const avg = h.openingAvgCost ?? d(0);
  return {
    row: holdingRow++,
    name: `${h.symbol} Corp`,
    assetClass: 'Stock',
    exchange: '',
    priceSource: 'Prices tab',
    priceTicker: h.symbol,
    isin: '',
    openingQuantity: qty,
    openingAvgCost: avg,
    costCurrency: h.quoteCurrency,
    openingTotalCost: h.openingTotalCost ?? qty.mul(avg),
    asOfDate: CUTOFF,
    notes: '',
    lendingLtv: d(0),
    ...h,
    role: h.role ?? 'Growth',
    leveraged: h.leveraged ?? false,
    openingIncome: h.openingIncome ?? d(0),
    sleeve: h.sleeve ?? '',
  };
}

let txnRow = 2;
export function txn(
  date: string,
  accountId: string,
  type: TransactionType,
  fields: Partial<Omit<Transaction, 'row' | 'date' | 'accountId' | 'type'>> = {},
): Transaction {
  return {
    row: txnRow++,
    date,
    accountId,
    type,
    symbol: '',
    quantity: null,
    pricePerUnit: null,
    cashAmount: null,
    fees: d(0),
    currency: 'USD',
    tradeValue: null,
    notes: '',
    ...fields,
    sleeve: fields.sleeve ?? '',
  };
}

export const price = (date: string, symbol: string, p: Decimal.Value, currency = 'USD', source = 'test feed'): PriceRecord => ({
  date,
  symbol,
  price: d(p),
  currency,
  source,
});

export const fxRate = (date: string, base: string, rate: Decimal.Value, quote = 'SGD', source = 'test FX'): FxRate => ({
  date,
  base,
  quote,
  rate: d(rate),
  source,
});

/** Flat rates for the whole test window unless a test adds more. */
export const flatFx: FxRate[] = [
  fxRate(CUTOFF, 'USD', '1.30'),
  fxRate(CUTOFF, 'HKD', '0.17'),
  fxRate(CUTOFF, 'SEK', '0.12'),
];

export function ledger(parts: Partial<Ledger>): Ledger {
  return { accounts, holdings: [], transactions: [], prices: [], ...parts };
}
