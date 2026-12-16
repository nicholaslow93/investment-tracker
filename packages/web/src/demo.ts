// MADE-UP DATA for demo mode (?demo). No real holdings, accounts or people.
import type { DailyRow, DashboardData, PositionRow } from './types';

const AS_OF = '2026-01-30';

function position(p: Partial<PositionRow> & Pick<PositionRow, 'account_id' | 'symbol' | 'name' | 'quantity' | 'avg_cost' | 'price'>): PositionRow {
  const fx = p.cost_currency === 'SGD' ? 1 : 1.3;
  const cost = p.quantity * p.avg_cost;
  const value = p.price === null ? null : p.quantity * p.price;
  const open = value === null ? null : (value - cost) * fx;
  const realised = p.realised_sgd ?? 0;
  const dividends = p.dividends_sgd ?? 0;
  return {
    as_of: AS_OF,
    sleeve: 'Core',
    asset_class: 'Stock',
    role: 'Growth',
    leveraged: false,
    cost_currency: 'USD',
    price_currency: p.cost_currency ?? 'USD',
    price_date: p.price === null ? null : '2026-01-29',
    price_source: p.price === null ? 'No price on file yet' : 'Demo',
    total_cost: cost,
    total_cost_sgd: cost * fx,
    market_value: value,
    market_value_sgd: value === null ? null : value * fx,
    unrealised_sgd: open,
    realised_sgd: realised,
    dividends_sgd: dividends,
    opening_income_sgd: 0,
    total_gain_sgd: open === null ? null : open + realised + dividends,
    lending_value_sgd: value === null ? null : value * fx * 0.5,
    closed: false,
    ...p,
  };
}

const positions: PositionRow[] = [
  position({ account_id: 'BROKER-A', symbol: 'ACME', name: 'Acme Corp', quantity: 300, avg_cost: 40, price: 52, realised_sgd: 260 }),
  position({ account_id: 'BROKER-B', symbol: 'ACME', name: 'Acme Corp', quantity: 100, avg_cost: 48, price: 52 }),
  position({ account_id: 'BROKER-A', symbol: 'GLOBEX', name: 'Globex Holdings', quantity: 150, avg_cost: 90, price: 81.5 }),
  position({ account_id: 'BROKER-B', symbol: 'INITECH', name: 'Initech', quantity: 60, avg_cost: 120, price: 133, sleeve: 'Short term' }),
  position({ account_id: 'FUNDS', symbol: 'STEADY-INC', name: 'Steady Income Fund', asset_class: 'Unit trust', role: 'Income', leveraged: true, quantity: 5000, avg_cost: 10, price: 9.8, cost_currency: 'SGD', dividends_sgd: 410 }),
  position({ account_id: 'BROKER-A', symbol: 'UMBRELLA', name: 'Umbrella Labs', quantity: 0, avg_cost: 0, price: null, closed: true, realised_sgd: 845, total_gain_sgd: 845 }),
  position({ account_id: 'LOCAL', symbol: 'HARBOUR', name: 'Harbour REIT', quantity: 2000, avg_cost: 1.1, price: null, cost_currency: 'SGD' }),
];

function demoDaily(): DailyRow[] {
  const rows: DailyRow[] = [];
  let value = 50_000;
  let index = 1;
  const start = Date.UTC(2026, 0, 1);
  for (let i = 0; i < 30; i++) {
    const d = new Date(start + i * 86_400_000);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    const r = i === 0 ? 0 : Math.sin(i * 1.7) * 0.012 + 0.002;
    const inflow = i === 12 ? 6_000 : 0;
    value = value * (1 + r) + inflow;
    index *= 1 + r;
    rows.push({ series: 'total', date: d.toISOString().slice(0, 10), value_sgd: value, inflow_sgd: inflow, outflow_sgd: 0, daily_return: r, index_value: index });
  }
  return rows;
}

/** Scales the made-up history so it ends at the made-up portfolio's value. */
function scaledTo(end: number, rows: DailyRow[]): DailyRow[] {
  const k = end / rows[rows.length - 1]!.value_sgd;
  return rows.map((r) => ({ ...r, value_sgd: r.value_sgd * k, inflow_sgd: r.inflow_sgd * k }));
}

export function demoData(): DashboardData {
  const held = positions.filter((p) => !p.closed);
  const sum = (f: (p: PositionRow) => number | null, ps = positions) => ps.reduce((s, p) => s + (f(p) ?? 0), 0);
  const unrealised = sum((p) => p.unrealised_sgd, held);
  const realised = sum((p) => p.realised_sgd);
  const dividends = sum((p) => p.dividends_sgd);
  return {
    portfolio: {
      as_of: AS_OF,
      value_sgd: sum((p) => p.market_value_sgd, held),
      cost_sgd: sum((p) => p.total_cost_sgd, held),
      unrealised_sgd: unrealised,
      realised_sgd: realised,
      dividends_sgd: dividends,
      opening_income_sgd: 0,
      total_gain_sgd: unrealised + realised + dividends,
      lending_value_sgd: sum((p) => p.lending_value_sgd, held),
      leveraged_value_sgd: sum((p) => (p.leveraged ? p.market_value_sgd : 0), held),
    },
    positions,
    daily: scaledTo(sum((p) => p.market_value_sgd, held), demoDaily()),
    closedTrades: [
      { txn_row: 4, date: '2026-01-20', account_id: 'BROKER-A', symbol: 'UMBRELLA', sleeve: 'Core', quantity: 50, currency: 'USD', sale_price: 33, proceeds: 1650, avg_cost: 20, cost: 1000, realised: 650, realised_sgd: 845, realised_pct: 0.65 },
      { txn_row: 3, date: '2026-01-12', account_id: 'BROKER-A', symbol: 'ACME', sleeve: 'Core', quantity: 50, currency: 'USD', sale_price: 44, proceeds: 2200, avg_cost: 40, cost: 2000, realised: 200, realised_sgd: 260, realised_pct: 0.1 },
    ],
    lastSync: '2026-01-30T23:45:00Z',
  };
}
