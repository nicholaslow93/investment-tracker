import { describe, expect, it } from 'vitest';
import { closedTradesRows, currentHoldingsRows, runEngine, valuePortfolio } from '../src/index.js';
import { d, flatFx, holding, ledger, price, txn } from './fixtures.js';

// Core: ACME 100 at 20.00 held long term. A short-term trade: buy 50 at 10.00, sell at 12.00.
const base = () =>
  ledger({
    holdings: [holding({ accountId: 'BRK-B', symbol: 'ACME', quoteCurrency: 'SGD', openingQuantity: d(100), openingAvgCost: d(20), role: 'Growth' })],
    transactions: [txn('2026-01-05', 'BRK-B', 'BUY', { symbol: 'ACME', quantity: d(50), pricePerUnit: d(10), currency: 'SGD', sleeve: 'Short term' })],
    prices: [price('2025-12-31', 'ACME', 20, 'SGD'), price('2026-01-05', 'ACME', 10, 'SGD'), price('2026-01-06', 'ACME', 12, 'SGD')],
  });
const pos = (v: { positions: { symbol: string; sleeve: string; quantity: { toNumber(): number }; avgCost: { toNumber(): number } }[] }, sleeve: string) =>
  v.positions.find((p) => p.symbol === 'ACME' && p.sleeve === sleeve)!;

describe('sleeves keep their own quantity and cost', () => {
  it('a short-term buy does not blend into the core average', () => {
    const v = valuePortfolio(base(), { fx: flatFx }, { date: '2026-01-05' });
    expect([pos(v, '').quantity.toNumber(), pos(v, '').avgCost.toNumber()]).toEqual([100, 20]);
    expect([pos(v, 'Short term').quantity.toNumber(), pos(v, 'Short term').avgCost.toNumber()]).toEqual([50, 10]);
  });

  it('a short-term sale books its own gain; blended it would have been a loss', () => {
    const l = base();
    l.transactions.push(txn('2026-01-06', 'BRK-B', 'SELL', { symbol: 'ACME', quantity: d(50), pricePerUnit: d(12), currency: 'SGD', sleeve: 'Short term' }));
    const r = runEngine(l, { fx: flatFx }, { date: '2026-01-06' });
    // 600 − 50 × 10.00 = +100. Blended, the average would be 16.67 and the same sale a −233 loss.
    expect(r.realisedTrades[0]).toMatchObject({ sleeve: 'Short term', closedPosition: true });
    expect(r.realisedTrades[0]!.realised.toNumber()).toBe(100);
    expect(pos(r.valuation, '').avgCost.toNumber()).toBe(20); // core untouched
    expect(closedTradesRows(r)[1]![3]).toBe('Short term');
    // Closed sleeve drops off Current Holdings; Core stays.
    expect(currentHoldingsRows(r).slice(1).map((x) => [x[1], x[2], x[7]])).toEqual([['ACME', 'Core', 100]]);
  });

  it('a sale with no sleeve comes out of Core only', () => {
    const l = base();
    l.transactions.push(txn('2026-01-06', 'BRK-B', 'SELL', { symbol: 'ACME', quantity: d(120), pricePerUnit: d(12), currency: 'SGD' }));
    const v = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-06' });
    expect(v.issues).toContainEqual(expect.objectContaining({ severity: 'error', message: expect.stringMatching(/only 100 held/) }));
  });

  it('a new sleeve takes its details from the Core row', () => {
    const l = ledger({
      holdings: [holding({ accountId: 'BRK-A', symbol: 'ACME', quoteCurrency: 'USD', openingQuantity: d(7), openingAvgCost: d(10), role: 'Growth', lendingLtv: d('0.5') })],
      transactions: [txn('2026-01-05', 'BRK-A', 'BUY', { symbol: 'ACME', quantity: d(57), pricePerUnit: d(15), sleeve: 'Lag7' })],
    });
    const v = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-05' });
    const lag = v.positions.find((p) => p.sleeve === 'Lag7')!;
    expect(lag).toMatchObject({ accountId: 'BRK-A', quoteCurrency: 'USD', hasHoldingRow: true });
    expect(lag.lendingLtv.toNumber()).toBe(0.5);
    expect(v.issues).toEqual([]);
  });

  it('a dividend with no sleeve is shared by units held', () => {
    const l = base();
    l.transactions.push(txn('2026-01-06', 'BRK-B', 'DIVIDEND', { symbol: 'ACME', cashAmount: d(30), currency: 'SGD' }));
    const v = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-06' });
    // 150 units: Core 100 → 20, Short term 50 → 10
    const core = v.positions.find((p) => p.sleeve === '')!;
    const st = v.positions.find((p) => p.sleeve === 'Short term')!;
    expect([core.dividendsNet.toNumber(), st.dividendsNet.toNumber()]).toEqual([20, 10]);
  });

  it('can show one sleeve on its own; the whole portfolio is unchanged', () => {
    const l = base();
    const all = runEngine(l, { fx: flatFx }, { date: '2026-01-06' });
    const st = runEngine(l, { fx: flatFx }, { date: '2026-01-06', sleeves: ['Short term'] });
    const core = runEngine(l, { fx: flatFx }, { date: '2026-01-06', sleeves: [''] });
    expect(st.valuation.summary.totalValueSgd.toNumber()).toBe(600); // 50 × 12
    expect(core.valuation.summary.totalValueSgd.toNumber()).toBe(1200); // 100 × 12
    expect(all.valuation.summary.totalValueSgd.toNumber()).toBe(1800);
    // Short term: bought at 10, now 12 → +20%
    expect(st.returns.find((r) => r.period === 'All')!.twr.toFixed(4)).toBe('0.2000');
  });
});
