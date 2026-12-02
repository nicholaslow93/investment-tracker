import { describe, expect, it } from 'vitest';
import { parseDate, parseLedger, parseNumber, rowsFromValues } from '../src/index.js';

describe('parseNumber', () => {
  it('reads Sheet-style numbers', () => {
    expect(parseNumber('1,234.50')!.toString()).toBe('1234.5');
    expect(parseNumber('(12.00)')!.toString()).toBe('-12');
    expect(parseNumber('50%')!.toString()).toBe('0.5');
    expect(parseNumber(0.25)!.toString()).toBe('0.25');
    expect(parseNumber('USD10.00')!.toString()).toBe('10');
    expect(parseNumber('')).toBeNull();
    expect(parseNumber('n/a')).toBeNull();
  });
});

describe('parseDate', () => {
  it('reads ISO, day-first and Sheets serial dates', () => {
    expect(parseDate('2025-12-31')).toBe('2025-12-31');
    expect(parseDate('31/12/2025')).toBe('2025-12-31');
    expect(parseDate('1/2/2026')).toBe('2026-02-01');
    expect(parseDate(46022)).toBe('2025-12-31');
    expect(parseDate('31/02/2026')).toBeNull();
    expect(parseDate('')).toBeNull();
  });
});

describe('parseLedger', () => {
  const Accounts = rowsFromValues([
    ['Account ID', 'Platform', 'Owner', 'Base currency', 'Account type', 'Notes'],
    ['BRK-A', 'Example Broker', 'Owner 1', 'USD', 'Cash', ''],
    ['', '', '', '', '', ''],
  ]);

  const Holdings = rowsFromValues([
    ['Account ID', 'Symbol', 'Name', 'Asset class', 'Exchange', 'Quote currency', 'Price source', 'Price ticker', 'ISIN', 'Opening quantity', 'Opening avg cost', 'Cost currency', 'Opening total cost', 'As-of date', 'Notes', 'Lending LTV', 'Role', 'Leveraged'],
    ['BRK-A', 'ACME', 'Acme Corp', 'Stock', 'NYSE', 'USD', 'Prices tab', 'ACME', '', '100', '10.00', 'USD', '1,000.00', '31/12/2025', '', '50%', '', ''],
    ['BRK-A', 'USD', 'US dollars', 'Cash', '', 'USD', '', '', '', '500', '', '', '', '2025-12-31', '', '', '', ''],
    ['BRK-A', 'ACME', 'dup', 'Stock', '', 'USD', '', '', '', '1', '1', 'USD', '1', '2025-12-31', '', '', '', ''],
    ['BRK-A', 'INCFUND', 'Income Fund', 'Unit Trust', '', 'SGD', '', '', '', '1000', '1', 'SGD', '', '2025-12-31', '', '60%', 'income', 'Y'],
  ]);

  const Transactions = rowsFromValues([
    ['Date', 'Account ID', 'Type', 'Symbol', 'Quantity', 'Price per unit', 'Cash amount', 'Fees', 'Currency', 'Trade value', 'Notes'],
    ['2026-01-05', 'BRK-A', 'BUY', 'ACME', '10', '12.00', '', '1.00', 'USD', '120.00', ''],
    ['2026-01-06', 'BRK-A', 'buy', 'ACME', '-5', '12', '', '', 'USD', '', 'negative'],
    ['2026-01-07', 'NOPE', 'BUY', 'ACME', '1', '12', '', '', 'USD', '', 'unknown account'],
    ['2026-01-08', 'BRK-A', 'GIFT', 'ACME', '1', '', '', '', 'USD', '', 'unknown type'],
    ['2026-01-09', 'BRK-A', 'transfer in', 'ACME', '1', '10', '', '', 'USD', '', 'lower case type'],
    ['2026-01-10', 'BRK-A', 'DEPOSIT', '', '', '', '500', '', 'USD', '', 'cash: not tracked'],
  ]);

  const Prices = rowsFromValues([
    ['Date', 'Symbol', 'Price per unit', 'Currency', 'Source', 'Notes'],
    ['2026-01-05', 'ACME', '12.50', 'USD', 'Manual', ''],
    ['2026-01-06', 'ACME', '12.60', 'USD', '', 'no source'],
  ]);

  const { ledger, issues } = parseLedger({ Accounts, 'Asset Listing': Holdings, Transactions, Prices });

  it('reads good rows and skips blank ones', () => {
    expect(ledger.accounts).toHaveLength(1);
    expect(ledger.holdings.map((h) => h.symbol)).toEqual(['ACME', 'INCFUND']);
    const acme = ledger.holdings[0]!;
    expect(acme.openingTotalCost.toString()).toBe('1000');
    expect(acme.asOfDate).toBe('2025-12-31');
    expect(acme.lendingLtv.toString()).toBe('0.5');
  });

  it('reads Role (blank = Growth) and Leveraged', () => {
    expect(ledger.holdings[0]).toMatchObject({ role: 'Growth', leveraged: false });
    expect(ledger.holdings[1]).toMatchObject({ role: 'Income', leveraged: true });
  });

  it('skips cash rows and cash-only transaction types with a warning', () => {
    expect(issues).toContainEqual(expect.objectContaining({ severity: 'warning', where: 'Asset Listing row 3', message: expect.stringMatching(/Cash rows are not tracked/) }));
    expect(issues).toContainEqual(expect.objectContaining({ severity: 'warning', where: 'Transactions row 7', message: expect.stringMatching(/DEPOSIT rows are not used/) }));
  });

  it('accepts types in any case', () => {
    expect(ledger.transactions.map((t) => t.type)).toEqual(['BUY', 'TRANSFER IN']);
  });

  it('reports every bad row with where it is', () => {
    const msgs = issues.map((i) => `${i.where}: ${i.message}`);
    expect(msgs).toContainEqual(expect.stringMatching(/Asset Listing row 4: Duplicate/));
    expect(msgs).toContainEqual(expect.stringMatching(/Transactions row 3: Quantity is negative/));
    expect(msgs).toContainEqual(expect.stringMatching(/Transactions row 4: Account ID "NOPE"/));
    expect(msgs).toContainEqual(expect.stringMatching(/Transactions row 5: Unknown Type/));
    expect(msgs).toContainEqual(expect.stringMatching(/Prices row 3: Missing Source/));
    expect(ledger.prices).toHaveLength(1);
  });
});
