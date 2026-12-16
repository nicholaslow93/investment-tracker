import { describe, expect, it } from 'vitest';
import { runEngine } from '../src/index.js';
import { d, flatFx, holding, ledger, price, txn } from './fixtures.js';

// Concept check (owner, Dec 2026): open P&L is on what you hold, at its
// average cost; realised P&L is on what you sold, at the average cost of the
// units sold. Buying moves the average cost; selling doesn't.
//
// ACME (SGD): hold 100 at 10.00. Buy 100 at 13.00. Sell 50 at 14.00. Close at 12.00.
describe('open vs realised P&L on average cost', () => {
  const l = ledger({
    holdings: [holding({ accountId: 'BRK-B', symbol: 'ACME', quoteCurrency: 'SGD', openingQuantity: d(100), openingAvgCost: d(10) })],
    transactions: [
      txn('2026-01-05', 'BRK-B', 'BUY', { symbol: 'ACME', quantity: d(100), pricePerUnit: d(13), currency: 'SGD' }),
      txn('2026-01-06', 'BRK-B', 'SELL', { symbol: 'ACME', quantity: d(50), pricePerUnit: d(14), currency: 'SGD' }),
    ],
    prices: [price('2025-12-31', 'ACME', 10, 'SGD'), price('2026-01-07', 'ACME', 12, 'SGD')],
  });
  const r = runEngine(l, { fx: flatFx }, { date: '2026-01-07' });
  const acme = r.valuation.positions.find((p) => p.symbol === 'ACME')!;

  it('a buy moves the average cost', () => {
    expect(acme.avgCost.toNumber()).toBe(11.5); // (1,000 + 1,300) ÷ 200
  });

  it('a sale takes out average cost × quantity sold, and leaves the average alone', () => {
    const sale = r.realisedTrades[0]!;
    expect(sale.avgCost.toNumber()).toBe(11.5);
    expect(sale.realised.toNumber()).toBe(125); // 50 × (14.00 − 11.50)
    expect(acme.quantity.toNumber()).toBe(150);
    expect(acme.totalCost.toNumber()).toBe(1725); // 150 × 11.50
  });

  it('open P&L is on what you hold, against its cost', () => {
    expect(acme.marketValue.toNumber()).toBe(1800); // 150 × 12.00
    expect(acme.unrealisedPnlSgd.toNumber()).toBe(75); // 1,800 − 1,725
  });

  it('total gain = open + realised, and ties back to cash in and out', () => {
    expect(acme.totalReturnSgd.toNumber()).toBe(200); // 75 + 125
    // Bought 2,300 in all, got 700 back, holding 1,800: 1,800 + 700 − 2,300 = 200
  });
});
