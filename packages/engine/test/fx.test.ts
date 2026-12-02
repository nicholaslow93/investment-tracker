import { describe, expect, it } from 'vitest';
import { FxTable } from '../src/index.js';
import { d, fxRate } from './fixtures.js';

describe('FX tab', () => {
  it('reads dated rates with their source, and they win over fetched ones on the same date', async () => {
    const { parseLedger, rowsFromValues, valuePortfolio } = await import('../src/index.js');
    const { ledger: l, issues } = parseLedger({
      Accounts: rowsFromValues([['Account ID'], ['BRK-A']]),
      'Asset Listing': rowsFromValues([
        ['Account ID', 'Symbol', 'Quote currency', 'Opening quantity', 'Opening avg cost', 'As-of date'],
        ['BRK-A', 'ACME', 'USD', '100', '10', '2025-12-31'],
      ]),
      Transactions: [],
      Prices: rowsFromValues([['Date', 'Symbol', 'Price per unit', 'Currency', 'Source'], ['2025-12-31', 'ACME', '10', 'USD', 'test']]),
      FX: rowsFromValues([
        ['Date', 'Currency', 'Rate to SGD', 'Source', 'Notes'],
        ['2025-12-31', 'USD', '1.35', 'GOOGLEFINANCE', ''],
        ['2025-12-31', 'HKD', '0.17', '', 'no source'],
      ]),
    });
    expect(issues).toContainEqual(expect.objectContaining({ where: 'FX row 3', message: expect.stringMatching(/Missing Source/) }));
    // A fetched 1.30 on the same date loses to the FX tab's 1.35.
    const v = valuePortfolio(l, { fx: [fxRate('2025-12-31', 'USD', '1.30', 'SGD', 'feed')] }, { date: '2025-12-31' });
    expect(v.positions[0]!.marketValueSgd.toNumber()).toBe(1350);
    expect(v.positions[0]!.fx.source).toBe('GOOGLEFINANCE');
  });
});

describe('FxTable', () => {
  const fx = new FxTable([
    fxRate('2026-01-01', 'USD', '1.30'),
    fxRate('2026-01-10', 'USD', '1.35'),
    fxRate('2026-01-01', 'SGD', '5.80', 'HKD'),
  ]);

  it('uses the latest rate on or before the date, with its date and source', () => {
    const q = fx.quote('USD', 'SGD', '2026-01-09');
    expect(q.rate.toString()).toBe('1.3');
    expect(q.date).toBe('2026-01-01');
    expect(q.source).toBe('test FX');
    expect(fx.quote('USD', 'SGD', '2026-01-10').rate.toString()).toBe('1.35');
  });

  it('inverts a pair stored the other way round', () => {
    expect(fx.convert(d(130), 'SGD', 'USD', '2026-01-05').toString()).toBe('100');
    expect(fx.convert(d(58), 'HKD', 'SGD', '2026-01-05').toString()).toBe('10');
  });

  it('crosses through SGD', () => {
    // 1 USD = 1.30 SGD = 7.54 HKD
    expect(fx.quote('USD', 'HKD', '2026-01-05').rate.toString()).toBe('7.54');
  });

  it('throws rather than guessing when a rate is missing', () => {
    expect(() => fx.quote('USD', 'SGD', '2025-12-31')).toThrow(/No FX rate USD→SGD/);
    expect(() => fx.quote('SEK', 'SGD', '2026-01-05')).toThrow(/No FX rate SEK→SGD/);
  });
});
