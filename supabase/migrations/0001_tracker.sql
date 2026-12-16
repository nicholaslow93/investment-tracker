-- Investment tracker database (Supabase / Postgres).
--
-- Everything here is derived: the morning sync recomputes it from the ledger
-- Sheet and stored prices on every run, so nothing in the database is the
-- only copy of anything. The Sheet stays the source of truth.
--
-- Run once in Supabase: SQL Editor > New query > paste this file > Run.
-- Then add your login email:  insert into app_user (email) values ('you@example.com');
-- (Your real email goes in that statement in Supabase only, never in this repo.)

-- Who may read. Only the sync (secret key) writes.
create table if not exists app_user (
  email text primary key
);

-- One row per series per day, from the cut-off to the run date.
-- series: 'total', 'account:<Account ID>', 'sleeve:<Core|Short term|Lag7>'.
-- Recomputed in full on every run, so ledger corrections flow back through history.
create table if not exists daily_value (
  series       text    not null,
  date         date    not null,
  value_sgd    numeric not null,  -- market value at the day's close
  inflow_sgd   numeric not null,  -- buys and transfers in
  outflow_sgd  numeric not null,  -- sales, dividends, transfers out (positive)
  daily_return numeric not null,  -- (value + out) / (previous value + in) - 1
  index_value  numeric not null,  -- growth of 1 SGD since the cut-off
  primary key (series, date)
);

-- Portfolio totals as of each run date. Kept day by day from the first run.
create table if not exists portfolio_snapshot (
  as_of               date primary key,
  value_sgd           numeric not null,  -- current holdings at market
  cost_sgd            numeric not null,  -- average cost x held quantity
  unrealised_sgd      numeric not null,  -- open P&L: value - cost of held
  realised_sgd        numeric not null,  -- proceeds - average cost x quantity sold
  dividends_sgd       numeric not null,  -- since the cut-off, net
  opening_income_sgd  numeric not null,  -- income received before the cut-off
  total_gain_sgd      numeric not null,  -- unrealised + realised + dividends + opening income
  lending_value_sgd   numeric not null,
  leveraged_value_sgd numeric not null,
  synced_at           timestamptz not null default now()
);

-- Every position as of each run date, open and closed (closed ones keep their realised P&L).
create table if not exists position_snapshot (
  as_of              date    not null,
  account_id         text    not null,
  symbol             text    not null,
  sleeve             text    not null,  -- Core, Short term, Lag7
  name               text    not null,
  asset_class        text    not null,
  role               text    not null,
  leveraged          boolean not null,
  quantity           numeric not null,
  avg_cost           numeric not null,
  cost_currency      text    not null,
  total_cost         numeric not null,
  total_cost_sgd     numeric not null,
  price              numeric,            -- null when no price is on file
  price_currency     text    not null,
  price_date         date,
  price_source       text    not null,
  market_value       numeric,
  market_value_sgd   numeric,
  unrealised_sgd     numeric,
  realised_sgd       numeric not null,
  dividends_sgd      numeric not null,
  opening_income_sgd numeric not null,
  total_gain_sgd     numeric,
  lending_value_sgd  numeric,
  closed             boolean not null,
  primary key (as_of, account_id, symbol, sleeve)
);

-- Every sale since the cut-off. Replaced in full on every run.
create table if not exists closed_trade (
  txn_row        integer not null,  -- line on the Transactions tab
  date           date    not null,
  account_id     text    not null,
  symbol         text    not null,
  sleeve         text    not null,
  quantity       numeric not null,
  currency       text    not null,
  sale_price     numeric not null,
  proceeds       numeric not null,
  cost_currency  text    not null,
  avg_cost       numeric not null,
  cost           numeric not null,
  realised       numeric not null,
  realised_sgd   numeric not null,
  realised_pct   numeric,
  fees           numeric not null,
  closed_position boolean not null,
  primary key (txn_row)
);

-- One row per sync that reached the database.
create table if not exists sync_run (
  run_at        timestamptz not null default now(),
  as_of         date    not null,
  holdings      integer not null,
  closed_trades integer not null,
  errors        integer not null,
  warnings      integer not null,
  primary key (run_at)
);

-- Row-level security: signed-in users listed in app_user can read; nobody
-- else can read or write. The sync's secret key bypasses RLS.
-- app_user: each signed-in user sees only their own row (a policy that
-- looked itself up would recurse). The other tables check that row exists.
alter table app_user enable row level security;
drop policy if exists "see own row" on app_user;
create policy "see own row" on app_user for select to authenticated
  using (email = (auth.jwt() ->> 'email'));

do $$
declare t text;
begin
  foreach t in array array['daily_value','portfolio_snapshot','position_snapshot','closed_trade','sync_run'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "owner can read" on %I', t);
    execute format(
      'create policy "owner can read" on %I for select to authenticated using (exists (select 1 from app_user u where u.email = (auth.jwt() ->> ''email'')))',
      t);
  end loop;
end $$;

-- One run's results, written in a single transaction so the app never sees
-- half a run. Called by the sync with the secret key.
create or replace function publish_run(p jsonb) returns void
language plpgsql
set search_path = public
as $$
declare
  d date := (p ->> 'as_of')::date;
begin
  delete from daily_value where true;
  insert into daily_value select * from jsonb_populate_recordset(null::daily_value, p -> 'daily_value');

  delete from portfolio_snapshot where as_of = d;
  insert into portfolio_snapshot select * from jsonb_populate_record(null::portfolio_snapshot, p -> 'portfolio' || jsonb_build_object('as_of', d, 'synced_at', now()));

  delete from position_snapshot where as_of = d;
  insert into position_snapshot select * from jsonb_populate_recordset(null::position_snapshot, p -> 'positions');

  delete from closed_trade where true;
  insert into closed_trade select * from jsonb_populate_recordset(null::closed_trade, p -> 'closed_trades');

  insert into sync_run select * from jsonb_populate_record(null::sync_run, p -> 'run' || jsonb_build_object('run_at', now(), 'as_of', d));
end $$;

revoke all on function publish_run(jsonb) from public, anon, authenticated;
grant execute on function publish_run(jsonb) to service_role;
