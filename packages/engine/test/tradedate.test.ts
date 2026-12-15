import { describe, expect, it } from 'vitest';
import { runEngine } from '../src/index.js';
import { d, flatFx, holding, ledger, price, txn } from './fixtures.js';

// Concept check: a trade is dated by the exchange's trade date.
// ACME (SGD) 100 at 10. Closes: Fri 2 Jan 10, Mon 5 Jan 11, Tue 6 Jan 12.50.
// Sell 40 at 12, filled on the exchange on Mon 5 Jan (02:00 SGT Tue 6 Jan).
function run(sellDate: string) {
  const l = ledger({
    holdings: [holding({ accountId: 'BRK-B', symbol: 'ACME', quoteCurrency: 'SGD', openingQuantity: d(100), openingAvgCost: d(10) })],
    transactions: [txn(sellDate, 'BRK-B', 'SELL', { symbol: 'ACME', quantity: d(40), pricePerUnit: d(12), currency: 'SGD' })],
    prices: [
      price('2025-12-31', 'ACME', 10, 'SGD'),
      price('2026-01-02', 'ACME', 10, 'SGD'),
      price('2026-01-05', 'ACME', 11, 'SGD'),
      price('2026-01-06', 'ACME', 12.5, 'SGD'),
    ],
  });
  const r = runEngine(l, { fx: flatFx }, { date: '2026-01-06' });
  const day = (date: string) => r.history.find((p) => p.date === date)!.dailyReturn.toDecimalPlaces(6).toNumber();
  return { r, day };
}

describe('trade date', () => {
  it('dated on the exchange date, each day shows what happened that day', () => {
    const { day } = run('2026-01-05');
    expect(day('2026-01-05')).toBe(0.14); // (60 × 11 + 480) ÷ 1000 − 1
    expect(day('2026-01-06')).toBe(0.136364); // 60 × 12.50 ÷ 660 − 1
  });

  it('dated a day late (Singapore date), the gain shifts between days', () => {
    const { day } = run('2026-01-06');
    expect(day('2026-01-05')).toBe(0.1); // 100 × 11 ÷ 1000 − 1
    expect(day('2026-01-06')).toBe(0.118182); // (60 × 12.50 + 480) ÷ 1100 − 1
  });

  it('realised P&L and the money gain are the same either way', () => {
    for (const date of ['2026-01-05', '2026-01-06']) {
      const { r } = run(date);
      expect(r.realisedTrades[0]!.proceedsSgd.minus(r.realisedTrades[0]!.costSgd).toNumber()).toBe(80); // 40 × (12 − 10)
      expect(r.valuation.summary.totalReturnSgd.toNumber()).toBe(230); // 750 + 480 − 1000
    }
  });
});
