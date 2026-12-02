import { describe, expect, it } from 'vitest';
import { addMonths } from '../src/dates.js';
import { periodStart, runEngine, type PeriodReturn } from '../src/index.js';
import { d, flatFx, holding, ledger, price, txn } from './fixtures.js';

const byPeriod = (rs: PeriodReturn[], p: PeriodReturn['period']) => rs.find((r) => r.period === p)!;

describe('time-weighted returns, assets only', () => {
  // ACME (SGD) 100 at 10. Up 10%, buy 100 more, up 9.09%, a 40 dividend, then sell 50.
  // Calendar: Wed 31 Dec, Fri 2 Jan, Mon 5, Tue 6, Wed 7, Thu 8.
  const trades = [
    txn('2026-01-05', 'BRK-B', 'BUY', { symbol: 'ACME', quantity: d(100), pricePerUnit: d(11), currency: 'SGD' }),
    txn('2026-01-07', 'BRK-B', 'DIVIDEND', { symbol: 'ACME', cashAmount: d(40), currency: 'SGD' }),
    txn('2026-01-08', 'BRK-B', 'SELL', { symbol: 'ACME', quantity: d(50), pricePerUnit: d(12), currency: 'SGD' }),
  ];
  const l = ledger({
    holdings: [holding({ accountId: 'BRK-B', symbol: 'ACME', quoteCurrency: 'SGD', openingQuantity: d(100), openingAvgCost: d(10) })],
    transactions: trades,
    prices: [
      price('2025-12-31', 'ACME', 10, 'SGD'),
      price('2026-01-02', 'ACME', 11, 'SGD'),
      price('2026-01-05', 'ACME', 11, 'SGD'),
      price('2026-01-06', 'ACME', 12, 'SGD'),
      price('2026-01-07', 'ACME', 12, 'SGD'),
      price('2026-01-08', 'ACME', 12, 'SGD'),
    ],
  });
  const r = runEngine(l, { fx: flatFx }, { date: '2026-01-08' });
  const day = (date: string) => r.history.find((p) => p.date === date)!;

  it('values the holdings every day from the cut-off', () => {
    expect(r.cutoff).toBe('2025-12-31');
    expect(r.history.map((p) => p.valueSgd.toNumber())).toEqual([1000, 1000, 1100, 1100, 1100, 2200, 2400, 2400, 1800]);
  });

  it('a buy is money in, not a gain', () => {
    expect(day('2026-01-05').inflowSgd.toNumber()).toBe(1100);
    expect(day('2026-01-05').dailyReturn.toNumber()).toBe(0); // 2200 ÷ (1100 + 1100) − 1
  });

  it('a dividend is a gain, then money out', () => {
    expect(day('2026-01-07').outflowSgd.toNumber()).toBe(40);
    expect(day('2026-01-07').dailyReturn.toDecimalPlaces(6).toNumber()).toBe(0.016667); // (2400 + 40) ÷ 2400 − 1
  });

  it('a sale is money out, not a loss', () => {
    expect(day('2026-01-08').outflowSgd.toNumber()).toBe(600);
    expect(day('2026-01-08').dailyReturn.toNumber()).toBe(0); // (1800 + 600) ÷ 2400 − 1
  });

  it('compounds daily returns; the gain ties back to P&L', () => {
    const all = byPeriod(r.returns, 'All');
    expect(all.twr.toDecimalPlaces(6).toNumber()).toBe(0.22); // 1.10 × (12 ÷ 11) × (2440 ÷ 2400) − 1
    expect(all.netFlowsSgd.toNumber()).toBe(460); // 1100 − 40 − 600
    expect(all.gainSgd.toNumber()).toBe(340); // 1800 − 1000 − 460
    // = unrealised 225 + realised 75 + dividends 40
    expect(r.valuation.summary.totalReturnSgd.toNumber()).toBe(340);
  });

  it('records the sale as a closed trade: proceeds, cost and gain', () => {
    expect(r.realisedTrades).toHaveLength(1);
    const s = r.realisedTrades[0]!;
    expect(s).toMatchObject({ date: '2026-01-08', symbol: 'ACME', closedPosition: false });
    // avg cost (1000 + 1100) ÷ 200 = 10.50; 50 sold at 12
    expect([s.quantity, s.salePrice, s.avgCost, s.proceeds, s.cost, s.realised].map(Number)).toEqual([50, 12, 10.5, 600, 525, 75]);
    expect(s.realisedPct!.toFixed(4)).toBe('0.1429');
  });

  it('reports each period, shortened to the cut-off where it reaches back further', () => {
    expect(byPeriod(r.returns, '1D')).toMatchObject({ from: '2026-01-07', fullPeriod: true });
    expect(byPeriod(r.returns, '1W')).toMatchObject({ from: '2026-01-01', fullPeriod: true });
    expect(byPeriod(r.returns, 'YTD')).toMatchObject({ from: '2025-12-31', fullPeriod: true });
    expect(byPeriod(r.returns, '1Y').fullPeriod).toBe(false);
    expect(r.returns.map((x) => x.period)).toEqual(['1D', '1W', '1M', 'YTD', '1Y', 'All']);
  });

  it('the size of a buy doesn’t change the percentage return', () => {
    const noIncome = (qty: number) =>
      runEngine(
        ledger({ ...l, transactions: [txn('2026-01-05', 'BRK-B', 'BUY', { symbol: 'ACME', quantity: d(qty), pricePerUnit: d(11), currency: 'SGD' })] }),
        { fx: flatFx },
        { date: '2026-01-08' },
      );
    const small = byPeriod(noIncome(100).returns, 'All').twr.toFixed(8);
    const big = byPeriod(noIncome(100_000).returns, 'All').twr.toFixed(8);
    expect(big).toBe(small);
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
