import { describe, expect, it } from 'vitest';
import { valuePortfolio, type PositionReport, type Valuation } from '../src/index.js';
import { d, flatFx, fxRate, holding, ledger, price, txn } from './fixtures.js';

const pos = (v: Valuation, accountId: string, symbol: string): PositionReport => {
  const p = v.positions.find((x) => x.accountId === accountId && x.symbol === symbol);
  if (!p) throw new Error(`no position ${accountId} ${symbol}`);
  return p;
};
const cash = (v: Valuation, accountId: string, currency: string) =>
  v.cash.find((c) => c.accountId === accountId && c.currency === currency);
const s = (x: { toString(): string }) => x.toString();

describe('average cost, realised and unrealised P&L', () => {
  // ACME 100 at 10.00, buy 50 at 13.00 (+1 fee), sell 30 at 15.00 (−1 fee).
  const l = ledger({
    holdings: [holding({ accountId: 'BRK-A', symbol: 'ACME', quoteCurrency: 'USD', openingQuantity: d(100), openingAvgCost: d(10), lendingLtv: d('0.5') })],
    transactions: [
      txn('2026-01-05', 'BRK-A', 'BUY', { symbol: 'ACME', quantity: d(50), pricePerUnit: d(13), fees: d(1) }),
      txn('2026-01-10', 'BRK-A', 'SELL', { symbol: 'ACME', quantity: d(30), pricePerUnit: d(15), fees: d(1) }),
      txn('2026-01-15', 'BRK-A', 'DIVIDEND', { symbol: 'ACME', cashAmount: d('8.50'), fees: d('1.50') }),
    ],
    prices: [price('2026-01-20', 'ACME', 16)],
  });
  const v = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-20' });
  const acme = pos(v, 'BRK-A', 'ACME');

  it('blends the buy into a weighted average, fees included', () => {
    // (1000 + 650 + 1) / 150 = 11.00667; a sale leaves the average unchanged
    expect(s(acme.quantity)).toBe('120');
    expect(acme.avgCost.toFixed(5)).toBe('11.00667');
    expect(s(acme.totalCost)).toBe('1320.8');
  });

  it('books realised P&L against average cost, net of fees', () => {
    // proceeds 450 − 1 = 449; cost out 1651 × 30/150 = 330.20
    expect(s(acme.realisedPnl)).toBe('118.8');
    expect(s(acme.realisedPnlSgd)).toBe('154.44');
  });

  it('values at the latest price and reports its date and source', () => {
    expect(s(acme.marketValue)).toBe('1920');
    expect(s(acme.unrealisedPnl)).toBe('599.2');
    expect(s(acme.marketValueSgd)).toBe('2496');
    expect(s(acme.unrealisedPnlSgd)).toBe('778.96');
    expect(acme.price).toMatchObject({ date: '2026-01-20', source: 'test feed', missing: false });
    expect(acme.fx).toMatchObject({ date: '2025-12-31', source: 'test FX' });
  });

  it('records dividends net, with tax withheld kept separately', () => {
    expect(s(acme.dividendsNet)).toBe('8.5');
    expect(s(acme.dividendTax)).toBe('1.5');
    expect(s(acme.dividendsNetSgd)).toBe('11.05');
  });

  it('computes lending value as market value × LTV', () => {
    expect(s(acme.lendingValueSgd)).toBe('1248');
  });

  it('moves cash for every trade; a negative balance shows as borrowing', () => {
    // −651 + 449 + 8.50 = −193.50 USD
    expect(s(cash(v, 'BRK-A', 'USD')!.amount)).toBe('-193.5');
    expect(s(v.summary.borrowingSgd)).toBe('251.55');
    expect(s(v.summary.totalValueSgd)).toBe(s(d(2496).minus('251.55')));
  });
});

describe('multi-currency', () => {
  it('splits SGD P&L into price and FX: cost at trade-date FX, value at today’s', () => {
    const l = ledger({
      holdings: [holding({ accountId: 'BRK-A', symbol: 'GLOBEX', quoteCurrency: 'USD' })],
      transactions: [
        txn('2026-01-05', 'BRK-A', 'BUY', { symbol: 'GLOBEX', quantity: d(100), pricePerUnit: d(10) }),
        txn('2026-01-25', 'BRK-A', 'SELL', { symbol: 'GLOBEX', quantity: d(50), pricePerUnit: d(11) }),
      ],
      prices: [price('2026-01-05', 'GLOBEX', 10), price('2026-01-25', 'GLOBEX', 11)],
    });
    const fx = [...flatFx, fxRate('2026-01-20', 'USD', '1.40')];

    const mid = pos(valuePortfolio(l, { fx }, { date: '2026-01-21' }), 'BRK-A', 'GLOBEX');
    expect(s(mid.totalCostSgd)).toBe('1300'); // 1000 USD at 1.30
    expect(s(mid.unrealisedPnl)).toBe('0'); // price unchanged in USD
    expect(s(mid.unrealisedPnlSgd)).toBe('100'); // all of it FX

    const end = pos(valuePortfolio(l, { fx }, { date: '2026-01-25' }), 'BRK-A', 'GLOBEX');
    expect(s(end.realisedPnl)).toBe('50'); // 550 − 500 USD
    expect(s(end.realisedPnlSgd)).toBe('120'); // 550 × 1.40 − 650
  });

  it('values HKD and SEK holdings in SGD', () => {
    const l = ledger({
      holdings: [
        holding({ accountId: 'BRK-B', symbol: 'INITECH', quoteCurrency: 'HKD', openingQuantity: d(1000), openingAvgCost: d(5) }),
        holding({ accountId: 'BRK-B', symbol: 'NORDCO', quoteCurrency: 'SEK', openingQuantity: d(10), openingAvgCost: d(100) }),
      ],
      prices: [price('2026-01-02', 'INITECH', 6, 'HKD'), price('2026-01-02', 'NORDCO', 120, 'SEK')],
    });
    const v = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-02' });
    expect(s(pos(v, 'BRK-B', 'INITECH').marketValueSgd)).toBe('1020'); // 6000 HKD × 0.17
    expect(s(pos(v, 'BRK-B', 'NORDCO').marketValueSgd)).toBe('144'); // 1200 SEK × 0.12
    expect(s(v.summary.totalValueSgd)).toBe('1164');
  });

  it('converts cash with an FX transaction', () => {
    const l = ledger({
      holdings: [holding({ accountId: 'BRK-A', symbol: 'SGD', assetClass: 'Cash', quoteCurrency: 'SGD', openingQuantity: d(1000) })],
      // Buy 700 USD for 910 SGD plus 2 SGD fee
      transactions: [txn('2026-01-05', 'BRK-A', 'FX', { symbol: 'USD', quantity: d(700), cashAmount: d(910), fees: d(2), currency: 'SGD' })],
    });
    const v = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-05' });
    expect(s(cash(v, 'BRK-A', 'USD')!.amount)).toBe('700');
    expect(s(cash(v, 'BRK-A', 'SGD')!.amount)).toBe('88');
    expect(s(v.summary.totalValueSgd)).toBe('998');
  });
});

describe('splits, reinvested dividends and income', () => {
  it('a 2-for-1 split doubles quantity and halves average cost', () => {
    const l = ledger({
      holdings: [holding({ accountId: 'BRK-A', symbol: 'ACME', quoteCurrency: 'USD', openingQuantity: d(100), openingAvgCost: d(10) })],
      transactions: [txn('2026-01-05', 'BRK-A', 'SPLIT', { symbol: 'ACME', quantity: d(2) })],
    });
    const acme = pos(valuePortfolio(l, { fx: flatFx }, { date: '2026-01-05' }), 'BRK-A', 'ACME');
    expect(s(acme.quantity)).toBe('200');
    expect(s(acme.avgCost)).toBe('5');
    expect(s(acme.totalCost)).toBe('1000');
  });

  it('a reinvested dividend is a DIVIDEND plus a BUY and leaves cash flat', () => {
    const l = ledger({
      holdings: [holding({ accountId: 'FUND-C', symbol: 'DEMOFUND', quoteCurrency: 'SGD', openingQuantity: d(100), openingAvgCost: d(10) })],
      transactions: [
        txn('2026-01-05', 'FUND-C', 'DIVIDEND', { symbol: 'DEMOFUND', cashAmount: d(50), currency: 'SGD' }),
        txn('2026-01-05', 'FUND-C', 'BUY', { symbol: 'DEMOFUND', quantity: d(5), pricePerUnit: d(10), currency: 'SGD' }),
      ],
    });
    const v = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-05' });
    const f = pos(v, 'FUND-C', 'DEMOFUND');
    expect(s(f.quantity)).toBe('105');
    expect(s(f.dividendsNet)).toBe('50');
    expect(cash(v, 'FUND-C', 'SGD')).toBeUndefined(); // nets to zero, so not listed
  });

  it('INTEREST and FEE without a holding land on the account’s cash', () => {
    const l = ledger({
      transactions: [
        txn('2026-01-05', 'BRK-B', 'INTEREST', { cashAmount: d(10), currency: 'SGD' }),
        txn('2026-01-06', 'BRK-B', 'FEE', { cashAmount: d(3), currency: 'SGD' }),
      ],
    });
    const v = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-06' });
    expect(s(cash(v, 'BRK-B', 'SGD')!.amount)).toBe('7');
    expect(s(v.summary.interestSgd)).toBe('10');
    expect(s(v.summary.feesSgd)).toBe('3');
  });
});

describe('same asset in several accounts', () => {
  const l = ledger({
    holdings: [
      holding({ accountId: 'BRK-A', symbol: 'ACME', quoteCurrency: 'USD', openingQuantity: d(100), openingAvgCost: d(10) }),
      holding({ accountId: 'BRK-B', symbol: 'ACME', quoteCurrency: 'USD', openingQuantity: d(50), openingAvgCost: d(16) }),
    ],
    transactions: [
      txn('2026-01-05', 'BRK-A', 'TRANSFER OUT', { symbol: 'ACME', quantity: d(40) }),
      txn('2026-01-05', 'BRK-B', 'TRANSFER IN', { symbol: 'ACME', quantity: d(40) }),
    ],
    prices: [price('2026-01-05', 'ACME', 12)],
  });
  const v = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-05' });

  it('a matched transfer carries cost across at the sending account’s average', () => {
    expect(s(pos(v, 'BRK-A', 'ACME').quantity)).toBe('60');
    expect(s(pos(v, 'BRK-A', 'ACME').totalCost)).toBe('600');
    const b = pos(v, 'BRK-B', 'ACME');
    expect(s(b.quantity)).toBe('90');
    expect(s(b.totalCost)).toBe('1200'); // 800 + 400 carried
    expect(s(b.realisedPnl)).toBe('0');
  });

  it('totals aggregate across accounts', () => {
    const t = v.totals.find((x) => x.symbol === 'ACME')!;
    expect(t.accounts.sort()).toEqual(['BRK-A', 'BRK-B']);
    expect(s(t.quantity)).toBe('150');
    expect(s(t.totalCost!)).toBe('1800');
    expect(s(t.avgCost!)).toBe('12');
    expect(s(t.marketValueSgd)).toBe('2340'); // 150 × 12 × 1.30
  });

  it('an internal transfer is not money in or out for the whole portfolio, but is for one account', () => {
    expect(s(v.summary.netContributionsSgd)).toBe('0');
    const onlyB = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-05', accounts: ['BRK-B'] });
    expect(s(onlyB.summary.netContributionsSgd)).toBe('624'); // 40 × 12 × 1.30
    expect(onlyB.positions.every((p) => p.accountId === 'BRK-B')).toBe(true);
  });
});

describe('ledger problems are reported, not hidden', () => {
  it('skips a sale of more than is held, as an error', () => {
    const l = ledger({
      holdings: [holding({ accountId: 'BRK-A', symbol: 'ACME', quoteCurrency: 'USD', openingQuantity: d(10), openingAvgCost: d(10) })],
      transactions: [txn('2026-01-05', 'BRK-A', 'SELL', { symbol: 'ACME', quantity: d(20), pricePerUnit: d(10) })],
    });
    const v = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-05' });
    expect(s(pos(v, 'BRK-A', 'ACME').quantity)).toBe('10');
    expect(v.issues).toContainEqual(expect.objectContaining({ severity: 'error', message: expect.stringMatching(/only 10 held/) }));
  });

  it('skips transactions on or before the cut-off, which the opening figures already include', () => {
    const l = ledger({
      holdings: [holding({ accountId: 'BRK-A', symbol: 'ACME', quoteCurrency: 'USD', openingQuantity: d(10), openingAvgCost: d(10) })],
      transactions: [txn('2025-12-31', 'BRK-A', 'BUY', { symbol: 'ACME', quantity: d(5), pricePerUnit: d(10) })],
    });
    const v = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-05' });
    expect(s(pos(v, 'BRK-A', 'ACME').quantity)).toBe('10');
    expect(v.issues[0]!.message).toMatch(/cut-off/);
  });

  it('a BUY with no Holdings row still counts, with a warning', () => {
    const l = ledger({
      holdings: [holding({ accountId: 'BRK-A', symbol: 'ACME', quoteCurrency: 'USD', openingQuantity: d(1), openingAvgCost: d(10) })],
      transactions: [txn('2026-01-05', 'BRK-A', 'BUY', { symbol: 'NEWCO', quantity: d(5), pricePerUnit: d(20) })],
    });
    const v = valuePortfolio(l, { fx: flatFx }, { date: '2026-01-05' });
    const n = pos(v, 'BRK-A', 'NEWCO');
    expect(s(n.quantity)).toBe('5');
    expect(n.hasHoldingRow).toBe(false);
    expect(n.price.missing).toBe(true); // no price yet: valued at cost and flagged
    expect(v.issues).toContainEqual(expect.objectContaining({ severity: 'warning', message: expect.stringMatching(/No Holdings row for NEWCO/) }));
  });

  it('names the row when an FX rate is missing', () => {
    const l = ledger({
      holdings: [holding({ accountId: 'BRK-A', symbol: 'ACME', quoteCurrency: 'USD', openingQuantity: d(1), openingAvgCost: d(10) })],
      transactions: [txn('2026-01-05', 'BRK-A', 'BUY', { symbol: 'NORDCO', quantity: d(1), pricePerUnit: d(100), currency: 'SEK' })],
    });
    expect(() => valuePortfolio(l, { fx: [fxRate('2025-12-31', 'USD', '1.3')] }, { date: '2026-01-05' })).toThrow(
      /Transactions row \d+: No FX rate SEK→SGD/,
    );
  });
});
