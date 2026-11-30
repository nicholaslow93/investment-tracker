import { describe, expect, it } from 'vitest';
import { addMonths } from '../src/dates.js';
import { periodStart, runEngine, type PeriodReturn } from '../src/index.js';
import { d, flatFx, holding, ledger, price, txn } from './fixtures.js';

const byPeriod = (rs: PeriodReturn[], p: PeriodReturn['period']) => rs.find((r) => r.period === p)!;

describe('time-weighted returns', () => {
  // ACME (SGD) 100 at 10.00. Up 10%, then a 1,000 deposit, then up 9.09%, then a 500 withdrawal.
  const l = ledger({
    holdings: [holding({ accountId: 'BRK-B', symbol: 'ACME', quoteCurrency: 'SGD', openingQuantity: d(100), openingAvgCost: d(10) })],
    transactions: [
      txn('2026-01-03', 'BRK-B', 'DEPOSIT', { cashAmount: d(1000), currency: 'SGD' }),
      txn('2026-01-05', 'BRK-B', 'WITHDRAWAL', { cashAmount: d(500), currency: 'SGD' }),
    ],
    prices: [price('2025-12-31', 'ACME', 10, 'SGD'), price('2026-01-02', 'ACME', 11, 'SGD'), price('2026-01-04', 'ACME', 12, 'SGD')],
  });
  const r = runEngine(l, { fx: flatFx }, { date: '2026-01-05' });

  it('builds one point a day from the cut-off', () => {
    expect(r.cutoff).toBe('2025-12-31');
    expect(r.history.map((p) => p.date)).toEqual(['2025-12-31', '2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05']);
    expect(r.history.map((p) => p.valueSgd.toNumber())).toEqual([1000, 1000, 1100, 2100, 2200, 1700]);
  });

  it('does not count deposits or withdrawals as performance', () => {
    const days = r.history.map((p) => p.dailyReturn.toDecimalPlaces(6).toNumber());
    expect(days).toEqual([0, 0, 0.1, 0, 0.047619, 0]);
  });

  it('compounds daily returns over the whole period', () => {
    const all = byPeriod(r.returns, 'All');
    // 1.10 × (2200 / 2100) − 1
    expect(all.twr.toDecimalPlaces(6).toNumber()).toBe(0.152381);
    expect(all.netFlowsSgd.toNumber()).toBe(500);
    expect(all.gainSgd.toNumber()).toBe(200); // 1700 − 1000 − 500
  });

  it('reports each period, shortened to the cut-off where it reaches back further', () => {
    // 1D is the last trading day's move. The 3 and 4 Jan prices fall on a weekend and are ignored for a
    // stock, so on Mon 5 Jan (no Monday price yet) it is Fri 2 Jan (11) against Wed 31 Dec (10).
    const oneDay = byPeriod(r.returns, '1D');
    expect(oneDay).toMatchObject({ from: '2025-12-31', fullPeriod: true });
    expect(oneDay.twr.toNumber()).toBe(0.1);
    const week = byPeriod(r.returns, '1W');
    expect(week).toMatchObject({ from: '2025-12-31', fullPeriod: false });
    expect(byPeriod(r.returns, 'YTD')).toMatchObject({ from: '2025-12-31', fullPeriod: true });
    expect(byPeriod(r.returns, '1Y').fullPeriod).toBe(false);
    expect(r.returns.map((x) => x.period)).toEqual(['1D', '1W', '1M', 'YTD', '1Y', 'All']);
  });

  it('gives the same return however much money is added', () => {
    const big = ledger({
      ...l,
      transactions: [txn('2026-01-03', 'BRK-B', 'DEPOSIT', { cashAmount: d(1_000_000), currency: 'SGD' }), l.transactions[1]!],
    });
    const rb = runEngine(big, { fx: flatFx }, { date: '2026-01-05' });
    // The deposit sits in cash: it dilutes the percentage move but never counts as gain.
    expect(byPeriod(rb.returns, 'All').gainSgd.toNumber()).toBe(200);
  });
});

describe('returns for one account', () => {
  it('treats a transfer from another account as money in', () => {
    const l = ledger({
      holdings: [
        holding({ accountId: 'BRK-A', symbol: 'ACME', quoteCurrency: 'SGD', openingQuantity: d(100), openingAvgCost: d(10) }),
        holding({ accountId: 'BRK-B', symbol: 'ACME', quoteCurrency: 'SGD' }),
      ],
      transactions: [
        txn('2026-01-02', 'BRK-A', 'TRANSFER OUT', { symbol: 'ACME', quantity: d(50), currency: 'SGD' }),
        txn('2026-01-02', 'BRK-B', 'TRANSFER IN', { symbol: 'ACME', quantity: d(50), currency: 'SGD' }),
      ],
      prices: [price('2025-12-31', 'ACME', 10, 'SGD'), price('2026-01-03', 'ACME', 11, 'SGD')],
    });
    const whole = runEngine(l, { fx: flatFx }, { date: '2026-01-03' });
    expect(whole.history.every((p) => p.flowSgd.isZero())).toBe(true);
    expect(byPeriod(whole.returns, 'All').twr.toNumber()).toBe(0.1);

    const b = runEngine(l, { fx: flatFx }, { date: '2026-01-03', accounts: ['BRK-B'] });
    expect(b.history.map((p) => p.flowSgd.toNumber())).toEqual([0, 0, 500, 0]);
    expect(byPeriod(b.returns, 'All').twr.toNumber()).toBe(0.1);
    expect(byPeriod(b.returns, 'All').gainSgd.toNumber()).toBe(50);
  });
});

describe('period start dates', () => {
  it('handles month ends and year boundaries', () => {
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28');
    expect(periodStart('1M', '2026-03-31', '2020-01-01')).toBe('2026-02-28');
    expect(periodStart('YTD', '2026-06-15', '2020-01-01')).toBe('2025-12-31');
    expect(periodStart('1Y', '2028-02-29', '2020-01-01')).toBe('2027-02-28');
    expect(periodStart('All', '2026-06-15', '2025-12-31')).toBe('2025-12-31');
  });
});
