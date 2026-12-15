import { describe, expect, it } from 'vitest';
import { PriceBook, runEngine, valuePortfolio } from '../src/index.js';
import { d, flatFx, holding, ledger, price, txn } from './fixtures.js';

const adjusted = (date: string, symbol: string, p: string, asOf = '2026-01-20') => ({
  ...price(date, symbol, p, 'SGD', 'daily feed'),
  adjusted: true,
  adjustedAsOf: asOf,
});

describe('splits apply across accounts', () => {
  const l = ledger({
    holdings: [
      holding({ accountId: 'BRK-A', symbol: 'ACME', quoteCurrency: 'USD', openingQuantity: d(100), openingAvgCost: d(10) }),
      holding({ accountId: 'BRK-B', symbol: 'ACME', quoteCurrency: 'USD', openingQuantity: d(50), openingAvgCost: d(10) }),
    ],
    transactions: [
      txn('2026-01-07', 'BRK-A', 'SPLIT', { symbol: 'ACME', quantity: d(2) }),
      txn('2026-01-07', 'BRK-B', 'SPLIT', { symbol: 'ACME', quantity: d(2) }), // same split logged again: counted once
      txn('2026-01-07', 'BRK-B', 'BUY', { symbol: 'ACME', quantity: d(10), pricePerUnit: d(5) }), // ex-date trade is post-split
    ],
  });
  const v = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-07' });
  const q = (acct: string) => v.positions.find((p) => p.accountId === acct && p.symbol === 'ACME')!;

  it('one split row covers every account holding the symbol', () => {
    expect(q('BRK-A').quantity.toNumber()).toBe(200);
    expect(q('BRK-A').avgCost.toNumber()).toBe(5);
    expect(q('BRK-B').quantity.toNumber()).toBe(110); // 50 × 2 + 10 bought after the split
  });

  it('applies a split from the feed that the ledger is missing, with a warning', () => {
    const noRows = ledger({ ...l, transactions: [] });
    const r = valuePortfolio(noRows, { fx: flatFx, splits: [{ symbol: 'ACME', date: '2026-01-07', ratio: d(2), source: 'actions feed' }] }, { date: '2026-01-07' });
    expect(r.positions.find((p) => p.accountId === 'BRK-A')!.quantity.toNumber()).toBe(200);
    expect(r.issues).toContainEqual(expect.objectContaining({ message: expect.stringMatching(/not in the ledger; applied from the feed/) }));
  });
});

describe('split notices', () => {
  it('reports each account before and after, and flags a fractional leftover', () => {
    const l = ledger({
      holdings: [
        holding({ accountId: 'BRK-A', symbol: 'ACME', quoteCurrency: 'USD', openingQuantity: d(105), openingAvgCost: d(1) }),
        holding({ accountId: 'BRK-B', symbol: 'ACME', quoteCurrency: 'USD', openingQuantity: d(50), openingAvgCost: d(1) }),
      ],
      transactions: [txn('2026-01-07', 'BRK-A', 'SPLIT', { symbol: 'ACME', quantity: d('0.1') })], // 1-for-10 reverse split
    });
    const r = runEngine(l, { fx: flatFx }, { date: '2026-01-07' });
    const n = r.splitNotices[0]!;
    expect(n).toMatchObject({ symbol: 'ACME', date: '2026-01-07', fromFeed: false });
    expect(n.accounts.map((a) => [a.accountId, a.before.toNumber(), a.after.toNumber(), a.fraction.toNumber()])).toEqual([
      ['BRK-A', 105, 10.5, 0.5],
      ['BRK-B', 50, 5, 0],
    ]);
    expect(r.issues).toContainEqual(expect.objectContaining({ message: expect.stringMatching(/105 shares became 10\.5 in BRK-A.*log a SELL of 0\.5/) }));
  });
});

describe('history around a split', () => {
  // ACME in SGD, 100 at 10. 2-for-1 on Wed 7 Jan. The feed was backfilled on 20 Jan, so it is split-adjusted.
  const l = ledger({
    holdings: [holding({ accountId: 'BRK-B', symbol: 'ACME', quoteCurrency: 'SGD', openingQuantity: d(100), openingAvgCost: d(10) })],
    transactions: [txn('2026-01-07', 'BRK-B', 'SPLIT', { symbol: 'ACME', quantity: d(2) })],
  });
  const market = {
    fx: flatFx,
    prices: [adjusted('2025-12-31', 'ACME', '5'), adjusted('2026-01-06', 'ACME', '6'), adjusted('2026-01-07', 'ACME', '6.1')],
  };

  it('turns adjusted prices back into as-traded prices, so value is continuous', () => {
    const r = runEngine(l, market, { date: '2026-01-07' });
    const value = (date: string) => r.history.find((p) => p.date === date)!.valueSgd.toNumber();
    expect(value('2025-12-31')).toBe(1000); // 100 × 10, not 100 × 5
    expect(value('2026-01-06')).toBe(1200); // 100 × 12
    expect(value('2026-01-07')).toBe(1220); // 200 × 6.10
    const splitDay = r.history.find((p) => p.date === '2026-01-07')!;
    expect(splitDay.dailyReturn.toFixed(4)).toBe('0.0167'); // a real 1.67%, no fake −50%
    expect(r.issues.filter((i) => i.where.startsWith('Prices'))).toEqual([]);
  });

  it('day change across the split compares like with like', () => {
    const dc = runEngine(l, market, { date: '2026-01-07' }).dayChange.positions[0]!;
    expect(dc.startQuantity.toNumber()).toBe(100);
    expect(dc.endQuantity.toNumber()).toBe(200);
    expect(dc.changeSgd.toNumber()).toBe(20); // 1220 − 1200
  });

  it('gives a split-adjusted series for charts', () => {
    const book = new PriceBook([], market.prices, [{ symbol: 'ACME', date: '2026-01-07', ratio: d(2), source: 'test' }]);
    expect(book.series('ACME', '2025-12-31', '2026-01-07').map((p) => p.price.toNumber())).toEqual([10, 12, 6.1]);
    expect(book.series('ACME', '2025-12-31', '2026-01-07', { adjusted: true }).map((p) => p.price.toNumber())).toEqual([5, 6, 6.1]);
  });

  it('only adjusts for splits the feed already knew about', () => {
    // Fetched before the split: the price is as traded even though the source adjusts.
    const book = new PriceBook([], [adjusted('2026-01-06', 'ACME', '12', '2026-01-06')], [{ symbol: 'ACME', date: '2026-01-07', ratio: d(2), source: 'test' }]);
    expect(book.get('ACME', '2026-01-06')!.price.toNumber()).toBe(12);
  });
});

describe('checks on the price history', () => {
  const holdings = [holding({ accountId: 'BRK-B', symbol: 'ACME', quoteCurrency: 'SGD', openingQuantity: d(100), openingAvgCost: d(10) })];

  it('flags a price halving with no split on file', () => {
    const l = ledger({ holdings, prices: [price('2026-01-06', 'ACME', 10, 'SGD'), price('2026-01-07', 'ACME', '5.02', 'SGD')] });
    const r = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-07' });
    expect(r.issues).toContainEqual(expect.objectContaining({ message: expect.stringMatching(/close to a 2-for-1 split, but no split is on file/) }));
  });

  it('flags a split whose prices don’t jump (adjusted prices not marked adjusted)', () => {
    const l = ledger({
      holdings,
      transactions: [txn('2026-01-07', 'BRK-B', 'SPLIT', { symbol: 'ACME', quantity: d(2) })],
      prices: [price('2026-01-06', 'ACME', 5, 'SGD'), price('2026-01-07', 'ACME', '5.1', 'SGD')],
    });
    const r = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-07' });
    expect(r.issues).toContainEqual(expect.objectContaining({ message: expect.stringMatching(/mark them adjusted/) }));
  });

  it('rejects two different ratios for the same split', () => {
    const l = ledger({
      holdings,
      transactions: [
        txn('2026-01-07', 'BRK-B', 'SPLIT', { symbol: 'ACME', quantity: d(2) }),
        txn('2026-01-07', 'BRK-A', 'SPLIT', { symbol: 'ACME', quantity: d(3) }),
      ],
    });
    const r = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-07' });
    expect(r.positions[0]!.quantity.toNumber()).toBe(200);
    expect(r.issues).toContainEqual(expect.objectContaining({ severity: 'error', message: expect.stringMatching(/disagrees/) }));
  });
});
