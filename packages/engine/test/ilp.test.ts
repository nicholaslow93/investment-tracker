import { describe, expect, it } from 'vitest';
import { runEngine } from '../src/index.js';
import { d, flatFx, holding, ledger, price, txn } from './fixtures.js';

// A made-up ILP: cost 50,000, valued at 52,000 at the cut-off. Values are entered by hand.
const ilp = holding({ accountId: 'FUND-C', symbol: 'POLICY1', assetClass: 'ILP', quoteCurrency: 'SGD', openingQuantity: d(1), openingTotalCost: d(50000) });
const values = [
  price('2025-12-31', 'POLICY1', 52000, 'SGD', 'manual'),
  price('2026-01-31', 'POLICY1', 53500, 'SGD', 'manual'),
];

describe('ILP valued as a whole', () => {
  const l = ledger({
    holdings: [ilp],
    transactions: [
      txn('2026-01-15', 'FUND-C', 'BUY', { symbol: 'POLICY1', tradeValue: d(1000), currency: 'SGD' }), // premium
      txn('2026-02-10', 'FUND-C', 'SELL', { symbol: 'POLICY1', tradeValue: d(5350), currency: 'SGD' }), // 10% withdrawal
    ],
    prices: values,
  });
  const r = runEngine(l, { fx: flatFx }, { date: '2026-02-10' });
  const day = (date: string) => r.history.find((p) => p.date === date)!;

  it('adds a premium to the last value until the next one is entered, so it is not a gain', () => {
    expect(day('2026-01-15').valueSgd.toNumber()).toBe(53000);
    expect(day('2026-01-15').dailyReturn.toNumber()).toBe(0);
  });

  it('a new value replaces the running estimate; the change is the return', () => {
    expect(day('2026-01-31').valueSgd.toNumber()).toBe(53500);
    expect(day('2026-01-31').dailyReturn.toDecimalPlaces(6).toNumber()).toBe(0.009434); // 53,500 ÷ 53,000 − 1
  });

  it('a partial withdrawal takes out its share of cost and books the gain on it', () => {
    expect(day('2026-02-10').valueSgd.toNumber()).toBe(48150);
    expect(day('2026-02-10').dailyReturn.toNumber()).toBe(0); // (48,150 + 5,350) ÷ 53,500 − 1
    const p = r.valuation.positions[0]!;
    expect(p.wholeValue).toBe(true);
    expect(p.totalCost.toNumber()).toBe(45900); // 51,000 × 90%
    expect(p.realisedPnl.toNumber()).toBe(250); // 5,350 − 5,100
  });

  it('Quantity 1 on a SELL surrenders the whole policy', () => {
    const out = runEngine(
      ledger({ holdings: [ilp], prices: values, transactions: [txn('2026-02-10', 'FUND-C', 'SELL', { symbol: 'POLICY1', quantity: d(1), tradeValue: d(53000), currency: 'SGD' })] }),
      { fx: flatFx },
      { date: '2026-02-10' },
    );
    const p = out.valuation.positions[0]!;
    expect(p.closed).toBe(true);
    expect(out.realisedTrades[0]).toMatchObject({ closedPosition: true });
    expect(out.realisedTrades[0]!.quantity.toNumber()).toBe(1);
    expect(p.realisedPnl.toNumber()).toBe(3000);
  });
});
