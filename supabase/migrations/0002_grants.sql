-- Newer Supabase projects don't grant table access to the API roles by
-- default. Run once after 0001 (SQL Editor > New query > paste > Run).

-- The sync publishes through publish_run only. Running it with the table
-- owner's rights means the sync's role needs no table privileges at all;
-- only service_role may execute it (set in 0001).
alter function publish_run(jsonb) security definer;

-- The app's signed-in reader may select; row-level security (0001) still
-- limits rows to emails on app_user. No insert, update or delete for anyone.
grant usage on schema public to authenticated;
grant select on app_user, daily_value, portfolio_snapshot, position_snapshot, closed_trade, sync_run to authenticated;
