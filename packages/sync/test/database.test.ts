// Runs the real migration on an in-process Postgres (PGlite) with made-up data.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseLedger, rowsFromValues, runEngine, type MarketData } from '@tracker/engine';
import { publishPayload, publishRun, loadSupabaseConfig, type PublishPayload } from '../src/index.js';

const MIGRATIONS = ['0001_tracker.sql', '0002_grants.sql'].map((f) =>
  readFileSync(new URL(`../../../supabase/migrations/${f}`, import.meta.url), 'utf8'),
);

// The bits of Supabase the migration relies on: roles and auth.jwt().
const SUPABASE_STUB = `
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth;
  create function auth.jwt() returns jsonb language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  grant usage on schema auth to authenticated;
`;

/**
 * ACME (USD) 100 at 10.00 in BRK-A, sell 40 at 12.00 on Tue 6 Jan; USD at 1.30.
 * WIDGET (SGD) 50 at 2.00 in BRK-B, Lag7 sleeve, no price on file.
 */
function made_up_payload(): PublishPayload {
  const { ledger } = parseLedger({
    Accounts: rowsFromValues([['Account ID'], ['BRK-A'], ['BRK-B']]),
    'Asset Listing': rowsFromValues([
      ['Account ID', 'Symbol', 'Name', 'Asset class', 'Quote currency', 'Opening quantity', 'Opening avg cost', 'Cost currency', 'As-of date', 'Lending LTV', 'Sleeve'],
      ['BRK-A', 'ACME', 'Acme Corp', 'Stock', 'USD', '100', '10.00', 'USD', '2026-01-02', '50%', ''],
      ['BRK-B', 'WIDGET', 'Widget Trust', 'Stock', 'SGD', '50', '2.00', 'SGD', '2026-01-02', '0%', 'Lag7'],
    ]),
    Transactions: rowsFromValues([
      ['Date', 'Account ID', 'Type', 'Symbol', 'Quantity', 'Price per unit', 'Fees', 'Currency'],
      ['2026-01-06', 'BRK-A', 'SELL', 'ACME', '40', '12.00', '0', 'USD'],
    ]),
    Prices: rowsFromValues([
      ['Date', 'Symbol', 'Price per unit', 'Currency', 'Source'],
      ['2026-01-02', 'ACME', '10.00', 'USD', 'Test feed'],
      ['2026-01-06', 'ACME', '12.00', 'USD', 'Test feed'],
    ]),
    FX: rowsFromValues([['Date', 'Currency', 'Rate to SGD', 'Source'], ['2026-01-02', 'USD', '1.30', 'Test feed']]),
  });
  const market: MarketData = { fx: [] };
  return publishPayload(ledger, market, runEngine(ledger, market, { date: '2026-01-06' }), { errors: 0, warnings: 0 });
}

describe('database', () => {
  const db = new PGlite();
  const payload = made_up_payload();

  beforeAll(async () => {
    await db.exec(SUPABASE_STUB);
    for (const m of MIGRATIONS) await db.exec(m);
    await publishAsSync();
  });

  // As on Supabase: the sync's role has no table privileges of its own.
  async function publishAsSync() {
    await db.exec('set role service_role');
    try {
      await db.query('select publish_run($1::jsonb)', [JSON.stringify(payload)]);
    } finally {
      await db.exec('reset role');
    }
  }

  const one = async (sql: string) => (await db.query<Record<string, unknown>>(sql)).rows[0]!;

  it('stores the portfolio totals: open, realised and total gain', async () => {
    const p = await one('select * from portfolio_snapshot');
    expect(p.as_of).toEqual(new Date('2026-01-06'));
    expect(Number(p.value_sgd)).toBe(936 + 100); // ACME 60 × 12 × 1.30, WIDGET at cost (no price)
    expect(Number(p.realised_sgd)).toBe(104); // 40 × (12 − 10) × 1.30
  });

  it('stores open and closed positions with sleeves by name', async () => {
    const rows = (await db.query<Record<string, unknown>>('select symbol, sleeve, quantity, unrealised_sgd, price from position_snapshot order by symbol')).rows;
    expect(rows.map((r) => [r.symbol, r.sleeve, Number(r.quantity)])).toEqual([
      ['ACME', 'Core', 60],
      ['WIDGET', 'Lag7', 50],
    ]);
    expect(Number(rows[0]!.unrealised_sgd)).toBe(156); // 936 − 60 × 10 × 1.30
    expect(rows[1]!.price).toBeNull(); // no price: value columns stay empty
  });

  it('stores daily series for the portfolio, each account and each sleeve', async () => {
    const series = (await db.query<{ series: string; n: number }>('select series, count(*)::int as n from daily_value group by series order by series')).rows;
    expect(series.map((s) => s.series)).toEqual(['account:BRK-A', 'account:BRK-B', 'sleeve:Core', 'sleeve:Lag7', 'total']);
    expect(series.every((s) => s.n === 5)).toBe(true); // 2 Jan to 6 Jan
    const sale = await one("select outflow_sgd, daily_return from daily_value where series = 'total' and date = '2026-01-06'");
    expect(Number(sale.outflow_sgd)).toBe(624); // 40 × 12 × 1.30
  });

  it('stores closed trades and the run', async () => {
    const t = await one('select txn_row, realised, realised_sgd from closed_trade');
    expect([t.txn_row, Number(t.realised), Number(t.realised_sgd)]).toEqual([2, 80, 104]);
    const r = await one('select holdings, closed_trades from sync_run');
    expect([r.holdings, r.closed_trades]).toEqual([2, 1]);
  });

  it('a second run the same day replaces that day, and keeps one row per series and date', async () => {
    await publishAsSync();
    expect(Number((await one('select count(*) as n from position_snapshot')).n)).toBe(2);
    expect(Number((await one('select count(*) as n from daily_value')).n)).toBe(25);
    expect(Number((await one('select count(*) as n from closed_trade')).n)).toBe(1);
    expect(Number((await one('select count(*) as n from sync_run')).n)).toBe(2);
  });

  it('a signed-in reader sees data only if their email is on app_user', async () => {
    await db.exec(`insert into app_user (email) values ('owner@example.com')`);
    const asUser = async (email: string) => {
      await db.exec(`set role authenticated; set request.jwt.claims = '{"email":"${email}"}'`);
      const n = Number((await one('select count(*) as n from position_snapshot')).n);
      await db.exec('reset role; reset request.jwt.claims');
      return n;
    };
    expect(await asUser('owner@example.com')).toBe(2);
    expect(await asUser('stranger@example.com')).toBe(0);
  });

  it('the sync role can publish but not touch tables directly', async () => {
    await db.exec('set role service_role');
    await expect(db.query('delete from closed_trade where true')).rejects.toThrow(/permission denied/);
    await db.exec('reset role');
  });

  it('a signed-in reader cannot write', async () => {
    await db.exec(`set role authenticated; set request.jwt.claims = '{"email":"owner@example.com"}'`);
    await expect(db.query('delete from closed_trade where true')).rejects.toThrow(/permission denied/);
    await db.exec('reset role; reset request.jwt.claims');
  });

  it('only the sync role may publish', async () => {
    await db.exec('set role authenticated');
    await expect(db.query('select publish_run($1::jsonb)', [JSON.stringify(payload)])).rejects.toThrow(/permission denied/);
    await db.exec('reset role');
  });
});

describe('Supabase client', () => {
  it('reads its settings from both secrets, or treats the database as not set up', () => {
    expect(loadSupabaseConfig({})).toBeNull();
    expect(loadSupabaseConfig({ SUPABASE_URL: 'https://abcd.supabase.co/', SUPABASE_SECRET_KEY: 'sb_secret_x' })).toEqual({ url: 'https://abcd.supabase.co', secretKey: 'sb_secret_x' });
    expect(() => loadSupabaseConfig({ SUPABASE_URL: 'https://abcd.supabase.co' })).toThrow(/both/);
    expect(() => loadSupabaseConfig({ SUPABASE_URL: 'http://example.com', SUPABASE_SECRET_KEY: 'k' })).toThrow(/supabase.co/);
  });

  it('calls publish_run with the key in the right header', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const payload = { as_of: '2026-01-06' } as PublishPayload;
    await publishRun({ url: 'https://abcd.supabase.co', secretKey: 'sb_secret_x' }, payload, fetchFn);
    await publishRun({ url: 'https://abcd.supabase.co', secretKey: 'eyJ.legacy.jwt' }, payload, fetchFn);
    expect(calls[0]!.url).toBe('https://abcd.supabase.co/rest/v1/rpc/publish_run');
    expect(calls[0]!.init.headers).toEqual({ apikey: 'sb_secret_x', 'content-type': 'application/json' });
    expect((calls[1]!.init.headers as Record<string, string>).authorization).toBe('Bearer eyJ.legacy.jwt');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ p: payload });
  });

  it('surfaces a refused update', async () => {
    const fetchFn = (async () => new Response('permission denied for function publish_run', { status: 401 })) as unknown as typeof fetch;
    await expect(publishRun({ url: 'https://abcd.supabase.co', secretKey: 'k' }, { as_of: 'x' } as PublishPayload, fetchFn)).rejects.toThrow(/401 permission denied/);
  });
});
