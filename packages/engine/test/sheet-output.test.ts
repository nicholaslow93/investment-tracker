import { describe, expect, it } from 'vitest';
import { closedTradesRows, currentHoldingsRows, runEngine } from '../src/index.js';
import { d, holding, ledger, price, txn } from './fixtures.js';

// The worked example from the Asset Listing / Current Holdings design.
const l = ledger({
  holdings: [
    holding({ accountId: 'BRK-B', symbol: 'ACME', quoteCurrency: 'SGD', openingQuantity: d(100), openingAvgCost: d(10) }),
    holding({ accountId: 'BRK-B', symbol: 'GLOBEX', quoteCurrency: 'SGD', openingQuantity: d(50), openingAvgCost: d(20) }),
  ],
  transactions: [
    txn('2026-01-05', 'BRK-B', 'SELL', { symbol: 'ACME', quantity: d(20), pricePerUnit: d(15), currency: 'SGD' }),
    txn('2026-01-06', 'BRK-B', 'SELL', { symbol: 'GLOBEX', quantity: d(50), pricePerUnit: d(18), currency: 'SGD' }),
    txn('2026-01-07', 'BRK-B', 'BUY', { symbol: 'NEWCO', quantity: d(10), pricePerUnit: d(5), currency: 'SGD' }),
  ],
  prices: [price('2026-01-07', 'ACME', 15, 'SGD')],
});
const r = runEngine(l, { fx: [] }, { date: '2026-01-07' });

describe('Current Holdings tab', () => {
  const rows = currentHoldingsRows(r);
  it('lists what is held now: sold-out positions drop off, new buys appear', () => {
    expect(rows[0]![0]).toBe('Account ID');
    expect(rows.slice(1).map((x) => [x[1], x[7]])).toEqual([
      ['ACME', 80],
      ['NEWCO', 10],
    ]);
  });
  it('with no price on file, leaves value and P&L blank instead of showing cost', () => {
    const newco = rows.find((x) => x[1] === 'NEWCO')!;
    expect(newco[15]).toBe('No price on file yet');
    // price, market value, unrealised P&L and %, total return, lending value
    expect([12, 16, 17, 18, 22, 23].map((i) => newco[i])).toEqual(['', '', '', '', '', '']);
    expect(newco[10]).toBe(50); // cost is still shown
  });
});

describe('Closed Trades tab', () => {
  const rows = closedTradesRows(r);
  it('has one row per sale, newest first, with realised P&L', () => {
    expect(rows.slice(1).map((x) => [x[0], x[2], x[5], x[12], x[16]])).toEqual([
      ['2026-01-06', 'GLOBEX', 50, -100, 'Y'],
      ['2026-01-05', 'ACME', 20, 100, ''],
    ]);
  });
});
