// Made-up data only.
import { describe, expect, it } from 'vitest';
import { groupPositions, openPct, seriesNames, seriesOf } from '../src/data';
import { pct, sgd, signedSgd } from '../src/format';
import type { DailyRow, PositionRow } from '../src/types';

function pos(p: Partial<PositionRow> & Pick<PositionRow, 'account_id' | 'symbol'>): PositionRow {
  return {
    as_of: '2026-01-06', sleeve: 'Core', name: `${p.symbol} Corp`, asset_class: 'Stock', role: 'Growth', leveraged: false,
    quantity: 0, avg_cost: 0, cost_currency: 'SGD', total_cost: 0, total_cost_sgd: 0, price: null, price_currency: 'SGD',
    price_date: null, price_source: '', market_value: null, market_value_sgd: null, unrealised_sgd: null, realised_sgd: 0,
    dividends_sgd: 0, opening_income_sgd: 0, total_gain_sgd: null, lending_value_sgd: null, closed: false, ...p,
  };
}

// ACME in two accounts: A holds 150 at avg 11.50 (cost 1,725), price 12 → value 1,800, open +75, realised +125.
// B holds 50 at avg 10.00 (cost 500), value 600, open +100, dividend 30.
// GONE was sold out in A: realised +40, nothing held.
// LAND in B has no price: cost 200, no value.
const positions = [
  pos({ account_id: 'A', symbol: 'ACME', quantity: 150, avg_cost: 11.5, total_cost: 1725, total_cost_sgd: 1725, price: 12, market_value_sgd: 1800, unrealised_sgd: 75, realised_sgd: 125, total_gain_sgd: 200 }),
  pos({ account_id: 'B', symbol: 'ACME', sleeve: 'Lag7', quantity: 50, avg_cost: 10, total_cost: 500, total_cost_sgd: 500, price: 12, market_value_sgd: 600, unrealised_sgd: 100, dividends_sgd: 30, total_gain_sgd: 130 }),
  pos({ account_id: 'A', symbol: 'GONE', closed: true, realised_sgd: 40 }),
  pos({ account_id: 'B', symbol: 'LAND', quantity: 10, avg_cost: 20, total_cost: 200, total_cost_sgd: 200 }),
];

describe('holdings by asset', () => {
  const [all] = groupPositions(positions, 'asset');
  const acme = all!.lines.find((l) => l.label === 'ACME')!;

  it('combines a symbol across accounts, average cost = combined cost ÷ combined quantity', () => {
    expect(acme.quantity).toBe(200);
    expect(acme.avgCost).toBeCloseTo(11.125); // (1,725 + 500) ÷ 200
    expect(acme.valueSgd).toBe(2400);
    expect(acme.openSgd).toBe(175); // 75 + 100
    expect(acme.realisedSgd).toBe(125);
    expect(acme.incomeSgd).toBe(30);
    expect(acme.totalGainSgd).toBe(330); // 175 + 125 + 30
    expect(acme.sublabel).toMatch(/2 accounts/);
  });

  it('keeps a sold-out holding for its realised P&L, after the open ones', () => {
    const gone = all!.lines.find((l) => l.label === 'GONE')!;
    expect(gone.closed).toBe(true);
    expect(gone.totalGainSgd).toBe(40);
    expect(all!.lines.at(-1)!.label).toBe('GONE');
  });

  it("flags a holding with no price and leaves it out of value and open P&L", () => {
    const land = all!.lines.find((l) => l.label === 'LAND')!;
    expect(land.unpriced).toBe(true);
    expect(land.valueSgd).toBeNull();
    expect(all!.valueSgd).toBe(2400);
  });

  it('open % is on the cost of priced holdings only', () => {
    expect(all!.pricedCostSgd).toBe(2225); // 1,725 + 500, LAND excluded
    expect(openPct(all!)).toBeCloseTo(175 / 2225);
  });

  it('total gain = open + realised + income, all assets', () => {
    expect(all!.totalGainSgd).toBe(175 + 165 + 30); // realised 125 + 40
  });
});

describe('holdings by account and sleeve', () => {
  it('one group per account, largest first, with subtotals', () => {
    const g = groupPositions(positions, 'account');
    expect(g.map((x) => [x.key, x.valueSgd, x.realisedSgd])).toEqual([
      ['A', 1800, 165],
      ['B', 600, 0],
    ]);
  });

  it('one group per sleeve', () => {
    expect(groupPositions(positions, 'sleeve').map((x) => x.key)).toEqual(['Core', 'Lag7']);
  });
});

describe('daily series', () => {
  const d = (series: string, date: string): DailyRow => ({ series, date, value_sgd: 1, inflow_sgd: 0, outflow_sgd: 0, daily_return: 0, index_value: 1 });
  const rows = [d('sleeve:Lag7', '2026-01-02'), d('total', '2026-01-03'), d('account:B', '2026-01-02'), d('total', '2026-01-02'), d('account:A', '2026-01-02')];

  it('lists the whole portfolio first, then accounts, then sleeves', () => {
    expect(seriesNames(rows)).toEqual(['total', 'account:A', 'account:B', 'sleeve:Lag7']);
  });

  it('returns one series oldest first', () => {
    expect(seriesOf(rows, 'total').map((r) => r.date)).toEqual(['2026-01-02', '2026-01-03']);
  });
});

describe('formatting', () => {
  it('shows losses in parentheses and gains with a plus, so colour never carries the sign alone', () => {
    expect(signedSgd(1234.4)).toBe('+1,234');
    expect(signedSgd(-1234.4)).toBe('(1,234)');
    expect(sgd(-5)).toBe('(5)');
    expect(pct(-0.0123)).toBe('(1.23%)');
    expect(pct(0.05)).toBe('+5.00%');
  });
});
