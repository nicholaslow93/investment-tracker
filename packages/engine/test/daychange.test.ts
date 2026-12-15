import { describe, expect, it } from 'vitest';
import { runEngine } from '../src/index.js';
import { d, flatFx, holding, ledger, price, txn } from './fixtures.js';

// Calendar: Thu 8 Jan 2026, Fri 9, Sat 10, Sun 11, Mon 12, Tue 13.
const base = () =>
  ledger({
    holdings: [
      holding({ accountId: 'BRK-A', symbol: 'ACME', quoteCurrency: 'USD', openingQuantity: d(100), openingAvgCost: d(10) }),
      holding({ accountId: 'BRK-A', symbol: 'COINX', assetClass: 'Crypto', quoteCurrency: 'USD', openingQuantity: d(2), openingAvgCost: d(100) }),
      holding({ accountId: 'FUND-C', symbol: 'PRIVCO', assetClass: 'Private', quoteCurrency: 'SGD', openingQuantity: d(1), openingAvgCost: d(5000) }),
    ],
    prices: [
      price('2026-01-08', 'ACME', 10),
      price('2026-01-09', 'ACME', 11),
      price('2026-01-10', 'ACME', 11), // a carried-forward weekend record: ignored for a stock
      price('2026-01-10', 'COINX', 100),
      price('2026-01-11', 'COINX', 110),
      price('2026-01-12', 'COINX', 99),
      price('2025-12-31', 'PRIVCO', 5000, 'SGD', 'manual valuation'),
    ],
  });

const at = (l: ReturnType<typeof base>, date: string) => runEngine(l, { fx: flatFx }, { date }).dayChange;
const of = (dc: ReturnType<typeof at>, symbol: string) => dc.positions.find((p) => p.symbol === symbol)!;

describe('1D day change', () => {
  it('on a Sunday, a stock shows Friday’s move and crypto the last 24 hours', () => {
    const dc = at(base(), '2026-01-11');
    expect(of(dc, 'ACME')).toMatchObject({ basis: 'last trading day', from: '2026-01-08', to: '2026-01-09' });
    expect(of(dc, 'ACME').changeSgd.toNumber()).toBe(130); // 100 × (11 − 10) × 1.30
    expect(of(dc, 'COINX')).toMatchObject({ basis: '24 hours', from: '2026-01-10', to: '2026-01-11' });
    expect(of(dc, 'COINX').changeSgd.toNumber()).toBe(26); // 2 × (110 − 100) × 1.30
    expect(of(dc, 'COINX').changePct!.toNumber()).toBe(0.1);
  });

  it('on Monday before the stock price is in, the stock still shows Friday; crypto moves on', () => {
    const dc = at(base(), '2026-01-12');
    expect(of(dc, 'ACME').changeSgd.toNumber()).toBe(130);
    expect(of(dc, 'COINX').changeSgd.toNumber()).toBe(-28.6); // 2 × (99 − 110) × 1.30
  });

  it('skips a market holiday because no price is stored for it', () => {
    const l = base();
    l.prices.push(price('2026-01-13', 'ACME', 12)); // Monday 12 Jan had no trading
    expect(of(at(l, '2026-01-13'), 'ACME')).toMatchObject({ from: '2026-01-09', to: '2026-01-13' });
  });

  it('a stale valuation shows no day change', () => {
    const p = of(at(base(), '2026-01-11'), 'PRIVCO');
    expect(p.basis).toBe('stale price');
    expect(p.changeSgd.toNumber()).toBe(0);
  });

  it('a purchase in the window counts from its buy price, not as a gain', () => {
    const l = base();
    l.transactions.push(txn('2026-01-09', 'BRK-A', 'BUY', { symbol: 'ACME', quantity: d(50), pricePerUnit: d('10.5') }));
    const p = of(at(l, '2026-01-11'), 'ACME');
    expect(p.startQuantity.toNumber()).toBe(100);
    expect(p.endQuantity.toNumber()).toBe(150);
    // 130 on the old shares + 50 × 0.50 × 1.30 on the new ones
    expect(p.changeSgd.toNumber()).toBe(162.5);
  });

  it('totals the portfolio, and the 1D return uses it', () => {
    const r = runEngine(base(), { fx: flatFx }, { date: '2026-01-11' });
    // start: ACME 1300 + COINX 260 + PRIVCO 5000; change 130 + 26
    expect(r.dayChange.startValueSgd.toNumber()).toBe(6560);
    expect(r.dayChange.changeSgd.toNumber()).toBe(156);
    const oneD = r.returns.find((x) => x.period === '1D')!;
    expect(oneD.gainSgd.toNumber()).toBe(156);
    expect(oneD.twr.toFixed(6)).toBe((156 / 6560).toFixed(6));
  });
});
