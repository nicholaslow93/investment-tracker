import { describe, expect, it } from 'vitest';
import { runEngine } from '../src/index.js';
import { d, flatFx, holding, ledger, price, txn } from './fixtures.js';

// INCFUND: Income, leveraged unit trust paying 50 a month. ACME: Growth, one dividend.
const months = ['2026-01-30', '2026-02-27', '2026-03-31', '2026-04-30', '2026-05-29', '2026-06-30'];
const l = ledger({
  holdings: [
    holding({ accountId: 'FUND-C', symbol: 'INCFUND', assetClass: 'Unit Trust', quoteCurrency: 'SGD', openingQuantity: d(1000), openingAvgCost: d(10), role: 'Income', leveraged: true }),
    holding({ accountId: 'BRK-B', symbol: 'ACME', quoteCurrency: 'SGD', openingQuantity: d(100), openingAvgCost: d(20) }),
  ],
  transactions: [
    ...months.map((m) => txn(m, 'FUND-C', 'DIVIDEND', { symbol: 'INCFUND', cashAmount: d(50), currency: 'SGD' })),
    txn('2026-03-16', 'BRK-B', 'DIVIDEND', { symbol: 'ACME', cashAmount: d(21), fees: d(9), currency: 'SGD' }),
  ],
  prices: [price('2025-12-31', 'INCFUND', 10, 'SGD'), price('2025-12-31', 'ACME', 20, 'SGD')],
});
const r = runEngine(l, { fx: flatFx }, { date: '2026-06-30' }).dividends;

describe('income received before the cut-off', () => {
  // A fund bought at 10.00 now at 9.00, having paid 1.50 a unit before the cut-off.
  const fund = ledger({
    holdings: [holding({ accountId: 'FUND-C', symbol: 'DISTFUND', assetClass: 'Unit Trust', quoteCurrency: 'SGD', openingQuantity: d(1000), openingAvgCost: d(10), openingIncome: d(1500), role: 'Income' })],
    transactions: [txn('2026-01-30', 'FUND-C', 'DIVIDEND', { symbol: 'DISTFUND', cashAmount: d(50), currency: 'SGD' })],
    prices: [price('2025-12-31', 'DISTFUND', 9, 'SGD'), price('2026-01-30', 'DISTFUND', 9, 'SGD')],
  });
  const out = runEngine(fund, { fx: flatFx }, { date: '2026-01-30' });
  const p = out.valuation.positions[0]!;

  it('counts towards total return since purchase', () => {
    expect(p.unrealisedPnlSgd.toNumber()).toBe(-1000); // 9,000 − 10,000
    expect(p.openingIncomeSgd.toNumber()).toBe(1500);
    expect(p.dividendsNetSgd.toNumber()).toBe(50); // since the cut-off
    expect(p.totalReturnSgd.toNumber()).toBe(550); // −1,000 + 1,500 + 50
  });

  it('does not count towards returns since the cut-off', () => {
    // 9,000 flat, 50 paid: (9,000 + 50) ÷ 9,000 − 1
    expect(out.returns.find((r) => r.period === 'All')!.twr.toFixed(6)).toBe('0.005556');
    expect(out.dividends.totalNetSgd.toNumber()).toBe(50);
  });
});

describe('dividend breakdown', () => {
  it('keeps every payment with gross, tax and net', () => {
    expect(r.payments).toHaveLength(7);
    const acme = r.payments.find((p) => p.symbol === 'ACME')!;
    expect([acme.gross, acme.tax, acme.net].map(Number)).toEqual([30, 9, 21]);
  });

  it('breaks down by month and year, split by Role', () => {
    const march = r.byMonth['2026-03']!;
    expect(march.netSgd.toNumber()).toBe(71);
    expect(march.byRole['Income']!.toNumber()).toBe(50);
    expect(march.byRole['Growth']!.toNumber()).toBe(21);
    expect(r.byYear['2026']!.netSgd.toNumber()).toBe(321);
    expect(r.byYear['2026']!.taxSgd.toNumber()).toBe(9);
  });

  it('gives each holding its yield, scaled up to a year when history is shorter', () => {
    const inc = r.byHolding.find((h) => h.symbol === 'INCFUND')!;
    expect(inc).toMatchObject({ role: 'Income', leveraged: true, payments: 6, annualised: true });
    expect(inc.ttmNetSgd.toNumber()).toBe(300);
    // 300 over 181 days since the cut-off → 605 a year → 6.05% on 10,000
    expect(inc.forwardAnnualSgd.toFixed(2)).toBe('604.97');
    expect(inc.yieldOnValue!.toFixed(4)).toBe('0.0605');
    expect(inc.yieldOnCost!.toFixed(4)).toBe('0.0605');
  });

  it('splits income by Role and by leverage for the net worth engine', () => {
    expect(r.byRole['Income']!.ttmNetSgd.toNumber()).toBe(300);
    expect(r.byRole['Growth']!.ttmNetSgd.toNumber()).toBe(21);
    expect(r.leveraged.ttmNetSgd.toNumber()).toBe(300);
    expect(r.notLeveraged.ttmNetSgd.toNumber()).toBe(21);
    expect(r.totalNetSgd.toNumber()).toBe(321);
  });
});
