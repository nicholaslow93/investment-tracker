import { isISODate } from './dates.js';
import {
  DEFAULT_ROLE,
  Decimal,
  IGNORED_TYPES,
  normaliseSleeve,
  TRANSACTION_TYPES,
  type Account,
  type Holding,
  type ISODate,
  type Issue,
  type Ledger,
  type FxRate,
  type PriceRecord,
  type Transaction,
  type TransactionType,
} from './types.js';

/** One Sheet row keyed by its header text. Values as the Sheets API returns them. */
export type Row = Record<string, unknown>;

export interface RawLedger {
  Accounts: Row[];
  /** The Asset Listing tab (called Holdings before Dec 2026; either key works). */
  'Asset Listing'?: Row[];
  Holdings?: Row[];
  Transactions: Row[];
  Prices: Row[];
  /** The FX tab: Date, Currency, Rate to SGD, Source, Notes. */
  FX?: Row[];
}

/** Key holding a row's line number in the Sheet, set by `rowsFromValues`. */
export const SHEET_ROW = '__sheetRow';

/**
 * Sheets API `values` (first row is the header) to keyed rows. Blank rows are
 * dropped, but each row keeps its real line number in the Sheet, so error
 * messages and the Closed Trades "Transactions row" still point at the right line.
 */
export function rowsFromValues(values: unknown[][]): Row[] {
  const [header, ...body] = values;
  if (!header) return [];
  const keys = header.map((h) => String(h ?? '').trim());
  const out: Row[] = [];
  for (const [n, line] of body.entries()) {
    if (!line.some((v) => String(v ?? '').trim() !== '')) continue;
    const row: Row = { [SHEET_ROW]: n + 2 };
    keys.forEach((k, i) => {
      if (k) row[k] = line[i];
    });
    out.push(row);
  }
  return out;
}

/** The row's line in the Sheet: kept by `rowsFromValues`, else its position under the header. */
const sheetRow = (r: Row, i: number): number => (typeof r[SHEET_ROW] === 'number' ? (r[SHEET_ROW] as number) : i + 2);

function text(row: Row, key: string): string {
  const v = row[key];
  return v === undefined || v === null ? '' : String(v).trim();
}

/** "1,234.50", "(12.00)", "50%", 0.5, "" → Decimal | null. */
export function parseNumber(v: unknown): Decimal | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? new Decimal(v) : null;
  let s = String(v).trim();
  if (s === '' || s === '-') return null;
  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1);
  }
  let percent = false;
  if (s.endsWith('%')) {
    percent = true;
    s = s.slice(0, -1);
  }
  s = s.replace(/[,\s]/g, '').replace(/^[A-Z]{3}(?=[-\d.])/, '');
  if (!/^-?\d*\.?\d+(e-?\d+)?$/i.test(s)) return null;
  let d = new Decimal(s);
  if (percent) d = d.div(100);
  return negative ? d.neg() : d;
}

/**
 * ISO "2025-12-31", day-first "31/12/2025" (Singapore style), or a Sheets
 * date serial number (days since 1899-12-30). Returns null if unreadable.
 */
export function parseDate(v: unknown): ISODate | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number' || /^\d{5}(\.\d+)?$/.test(String(v).trim())) {
    const serial = Math.floor(Number(v));
    const d = new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000);
    return d.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  if (isISODate(s)) return s;
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) {
    const iso = `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
    return isISODate(iso) ? iso : null;
  }
  return null;
}

export interface ParseResult {
  ledger: Ledger;
  issues: Issue[];
}

/** Turns the four ledger tabs into checked records. Bad rows are skipped and reported. */
export function parseLedger(raw: RawLedger): ParseResult {
  const issues: Issue[] = [];
  const err = (where: string, message: string) => issues.push({ severity: 'error', where, message });
  const warn = (where: string, message: string) => issues.push({ severity: 'warning', where, message });

  const accounts: Account[] = [];
  raw.Accounts.forEach((r, i) => {
    const where = `Accounts row ${sheetRow(r, i)}`;
    const id = text(r, 'Account ID');
    if (!id) return err(where, 'Missing Account ID');
    accounts.push({
      id,
      platform: text(r, 'Platform'),
      owner: text(r, 'Owner'),
      baseCurrency: text(r, 'Base currency').toUpperCase(),
      accountType: text(r, 'Account type'),
      notes: text(r, 'Notes'),
    });
  });
  const accountIds = new Set(accounts.map((a) => a.id));

  const holdings: Holding[] = [];
  const seen = new Set<string>();
  (raw['Asset Listing'] ?? raw.Holdings ?? []).forEach((r, i) => {
    const row = sheetRow(r, i);
    const where = `Asset Listing row ${row}`;
    const accountId = text(r, 'Account ID');
    const symbol = text(r, 'Symbol');
    if (!accountId || !symbol) return err(where, 'Missing Account ID or Symbol');
    if (!accountIds.has(accountId)) err(where, `Account ID ${accountId} is not on the Accounts tab`);
    const sleeve = normaliseSleeve(text(r, 'Sleeve'));
    const key = `${accountId}|${symbol}|${sleeve}`;
    if (seen.has(key)) return err(where, `Duplicate Asset Listing row for ${symbol} in ${accountId}${sleeve ? ` (${sleeve})` : ''}`);
    seen.add(key);

    const asOfDate = parseDate(r['As-of date']);
    if (!asOfDate) return err(where, 'Missing or unreadable As-of date');
    const qty = parseNumber(r['Opening quantity']) ?? new Decimal(0);
    if (qty.isNeg()) return err(where, 'Opening quantity is negative');
    const avg = parseNumber(r['Opening avg cost']);
    const total = parseNumber(r['Opening total cost']);
    const isCash = text(r, 'Asset class').toLowerCase() === 'cash';
    let openingTotalCost: Decimal;
    if (total !== null) {
      openingTotalCost = total;
      if (avg !== null && !qty.isZero()) {
        const implied = qty.mul(avg);
        const gap = implied.minus(total).abs();
        if (gap.gt(total.abs().mul('0.001')) && gap.gt('0.01')) {
          warn(where, `Opening total cost ${total} differs from quantity × avg cost ${implied}; using total cost`);
        }
      }
    } else if (avg !== null) {
      openingTotalCost = qty.mul(avg);
    } else {
      openingTotalCost = isCash ? qty : new Decimal(0);
      if (!isCash && !qty.isZero()) warn(where, 'No opening cost; cost basis set to 0');
    }
    const quoteCurrency = text(r, 'Quote currency').toUpperCase();
    const costCurrency = text(r, 'Cost currency').toUpperCase() || quoteCurrency;
    if (!quoteCurrency) return err(where, 'Missing Quote currency');
    if (isCash) return warn(where, 'Cash rows are not tracked (the tracker follows assets only); skipped');
    const ltv = parseNumber(r['Lending LTV']) ?? new Decimal(0);
    const roleText = text(r, 'Role');
    const role = roleText ? roleText.charAt(0).toUpperCase() + roleText.slice(1).toLowerCase() : DEFAULT_ROLE;
    const leveraged = /^(y|yes|true|1)$/i.test(text(r, 'Leveraged'));
    const openingIncome = parseNumber(r['Income before cut-off']) ?? new Decimal(0);
    if (openingIncome.isNeg()) return err(where, 'Income before cut-off is negative');
    // Accept 50 as well as 50% / 0.5.
    const lendingLtv = ltv.gt(1) ? ltv.div(100) : ltv;

    holdings.push({
      row,
      accountId,
      symbol,
      name: text(r, 'Name'),
      assetClass: text(r, 'Asset class'),
      exchange: text(r, 'Exchange'),
      quoteCurrency,
      priceSource: text(r, 'Price source'),
      priceTicker: text(r, 'Price ticker'),
      isin: text(r, 'ISIN'),
      openingQuantity: qty,
      openingAvgCost: avg ?? (qty.isZero() ? new Decimal(0) : openingTotalCost.div(qty)),
      costCurrency,
      openingTotalCost,
      asOfDate,
      notes: text(r, 'Notes'),
      lendingLtv,
      role,
      leveraged,
      openingIncome,
      sleeve,
    });
  });

  const asOfs = new Set(holdings.map((h) => h.asOfDate));
  if (asOfs.size > 1) {
    warn('Asset Listing', `Rows have different As-of dates (${[...asOfs].sort().join(', ')}); history starts at the latest`);
  }

  const transactions: Transaction[] = [];
  raw.Transactions.forEach((r, i) => {
    const row = sheetRow(r, i);
    const where = `Transactions row ${row}`;
    const date = parseDate(r['Date']);
    if (!date) return err(where, 'Missing or unreadable Date');
    const accountId = text(r, 'Account ID');
    if (!accountIds.has(accountId)) return err(where, `Account ID "${accountId}" is not on the Accounts tab`);
    const type = text(r, 'Type').toUpperCase().replace(/_/g, ' ') as TransactionType;
    if ((IGNORED_TYPES as readonly string[]).includes(type)) {
      return warn(where, `${type} rows are not used (the tracker follows assets only, not cash); skipped`);
    }
    if (!TRANSACTION_TYPES.includes(type)) return err(where, `Unknown Type "${text(r, 'Type')}"`);
    const quantity = parseNumber(r['Quantity']);
    const pricePerUnit = parseNumber(r['Price per unit']);
    const cashAmount = parseNumber(r['Cash amount']);
    const fees = parseNumber(r['Fees']) ?? new Decimal(0);
    const tradeValue = parseNumber(r['Trade value']);
    for (const [name, v] of [
      ['Quantity', quantity],
      ['Price per unit', pricePerUnit],
      ['Cash amount', cashAmount],
      ['Fees', fees],
      ['Trade value', tradeValue],
    ] as const) {
      if (v && v.isNeg()) return err(where, `${name} is negative; amounts are always positive and the Type sets direction`);
    }
    const currency = text(r, 'Currency').toUpperCase();
    if (!currency) return err(where, 'Missing Currency');
    transactions.push({
      row,
      date,
      accountId,
      type,
      symbol: text(r, 'Symbol'),
      quantity,
      pricePerUnit,
      cashAmount,
      fees,
      currency,
      tradeValue,
      notes: text(r, 'Notes'),
      sleeve: normaliseSleeve(text(r, 'Sleeve')),
    });
  });

  const prices: PriceRecord[] = [];
  raw.Prices.forEach((r, i) => {
    const where = `Prices row ${sheetRow(r, i)}`;
    const date = parseDate(r['Date']);
    const symbol = text(r, 'Symbol');
    const price = parseNumber(r['Price per unit']);
    const currency = text(r, 'Currency').toUpperCase();
    const source = text(r, 'Source');
    if (!date || !symbol || price === null || !currency) return err(where, 'Needs Date, Symbol, Price per unit and Currency');
    if (!source) return err(where, 'Missing Source; every price carries its source');
    prices.push({ date, symbol, price, currency, source, notes: text(r, 'Notes') });
  });

  const fx: FxRate[] = [];
  (raw.FX ?? []).forEach((r, i) => {
    const where = `FX row ${sheetRow(r, i)}`;
    const date = parseDate(r['Date']);
    const currency = text(r, 'Currency').toUpperCase();
    const rate = parseNumber(r['Rate to SGD']);
    const source = text(r, 'Source');
    if (!date && !currency && rate === null) return; // blank row
    if (!date || !/^[A-Z]{3,4}$/.test(currency) || rate === null || !rate.isPos()) {
      return err(where, 'Needs Date, Currency (e.g. USD) and a positive Rate to SGD');
    }
    if (!source) return err(where, 'Missing Source; every FX rate carries its source');
    fx.push({ date, base: currency, quote: 'SGD', rate, source });
  });

  return { ledger: { accounts, holdings, transactions, prices, fx }, issues };
}
