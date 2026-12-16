# investment-tracker

Personal investment tracker: holdings, P&L and returns across brokers,
crypto, unit trusts and private holdings, with live prices on a web Desk, an
iPhone app with charts, and a home-screen widget. Built for one user first,
with room for a second. Later becomes the investments module of a net worth
calculator.

Status: **engine built and tested on made-up data.** The next step is the
database, Sheet sync and price jobs.

## How it fits together

```
 Google Sheet (the ledger)          Price jobs
 Accounts, Asset Listing,           - stocks/ETFs: IBKR > Webull > Alpha Vantage
 Transactions, Prices               - crypto: CoinGecko
        │                           - unit trusts: FSM (home PC), Yahoo backup
        ▼ sync                      - private: manual valuations
 ┌──────────────────────┐ ◄──────────────┘
 │ Database (Supabase)  │  prices, FX, computed holdings and history
 └─────────┬────────────┘
           ▼
 Engine: holdings, avg cost, P&L, dividends, FX to SGD, returns
           │
   Web Desk · iPhone app · iOS widget
```

The Sheet is the source of truth for everything typed in. The engine reads
it; the database is a synced copy plus everything fetched or computed.

## Ledger layout

| Tab | Columns |
|---|---|
| Accounts | Account ID, Platform, Owner, Base currency, Account type, Notes |
| Asset Listing | Account ID, Symbol, Name, Asset class, Exchange, Quote currency, Price source, Price ticker, ISIN, Opening quantity, Opening avg cost, Cost currency, Opening total cost, As-of date, Notes, Lending LTV, **Role**, **Leveraged**, **Income before cut-off**, **Sleeve** |
| Current Holdings | **Written by the tracker.** Account ID, Symbol, Sleeve, Name, Asset class, Role, Leveraged, Quantity, Avg cost, Cost currency, Total cost, Total cost (SGD), Price, Price currency, Price date, Price source, Market value (SGD), Unrealised P&L (SGD), Unrealised P&L %, Realised P&L (SGD), Dividends net (SGD), Income before cut-off (SGD), Total return (SGD), Lending value (SGD), As of. Then **live columns Z:AE**, Sheet formulas the sync never touches: Live price, Live as of (exchange time), Live value (price ccy), Live value (SGD), Change since close (SGD), Change since close % |
| Closed Trades | **Written by the tracker.** Date, Account ID, Symbol, Sleeve, Name, Quantity, Currency, Sale price, Proceeds, Cost currency, Avg cost, Cost, Realised P&L, Realised P&L (SGD), Realised %, Fees, Position closed, Transactions row |
| Check | Tally of Asset Listing against platform figures at the cut-off |
| Transactions | Date, Account ID, Type, Symbol, Quantity, Price per unit, Cash amount, Fees, Currency, Trade value, Notes, **Sleeve**, then two formula columns the engine doesn't read: Realised P&L, Realised P&L (SGD), each a lookup of the SELL's line on Closed Trades by row number |
| Prices | Date, Symbol, Price per unit, Currency, Source, Notes |
| FX | Date, Currency, Rate to SGD, Source, Notes. Columns H:I hold a live GOOGLEFINANCE block the tracker doesn't read |
| Run log | **Written by the tracker**, one row per run: Run at (SGT), As of, Mode, Result (Written, Dry run, Blocked, Failed), Holdings, Closed trades, No price, Errors, Warnings, Details. Counts and messages only, never amounts |
| Lists | Platforms, Account types, Asset classes, Price sources, Transaction types, Currencies, Owners, Roles, **Sleeves** |

**You type** what happened (Transactions), what an asset is (Asset Listing)
and prices that no feed covers (Prices). **The tracker writes** where you
stand (Current Holdings, Closed Trades), rebuilt from scratch on every
refresh; those two tabs warn if edited, and edits are overwritten.

Asset Listing has one row per asset per account and keeps it after the asset
is sold, so its labels stay with later dividends or a re-buy. Opening
quantity and average cost are fixed at the cut-off date (blank for anything
bought later); later changes come only from Transactions. A trade in a symbol
with no Asset Listing row still counts (Growth, not leveraged, the trade's
currency) and is flagged so the row can be added. The column headers of the
two written tabs live in `packages/engine/src/sheet-output.ts`; change them
there and here together.

- **Role**: what the asset is for, e.g. Income or Growth. Blank means
  Growth. It's a label for grouping (value and dividends by Role); changing
  it later regroups the reports without altering any figure.
- **Leveraged**: Y if the holding is funded by borrowing (e.g. an
  overdraft). The loan itself is tracked in the net worth engine.
- **Sleeve** (Asset Listing and Transactions): a strategy pot inside an
  account. Blank or "Core" is the long-term holding; others (Short term,
  Lag7) keep their own quantity, average cost and realised P&L, so a
  short-term lot never blends into the long-term average. A holding is
  identified by account + symbol + sleeve. A SELL comes out of the sleeve on
  its row (blank = Core). A new sleeve takes its details from the account's
  Core row for that symbol. A dividend with no sleeve on a holding split
  across sleeves is shared by units held. Pass `sleeves: [...]` (with `''`
  for Core) to view some sleeves only; the whole portfolio is unchanged.
- **Income before cut-off**: total dividends or distributions received on
  the holding before the cut-off, after tax, in its cost currency. It counts
  towards the holding's total return since purchase (so a distributing
  fund's NAV drop is offset by what it paid out), not towards returns since
  the cut-off, which only see income from Transactions.

### Assets only, no cash

The tracker follows assets, not cash. Cash, overdrafts and spending belong to
the net worth engine. So:

- a **BUY** is money into the portfolio (cost plus fees);
- a **SELL** is money out (proceeds less fees), with realised P&L booked;
- a **DIVIDEND** or coupon counts as return, then leaves the portfolio.
  Where it went afterwards isn't tracked.

Cash rows on Asset Listing and DEPOSIT, WITHDRAWAL, FX and FEE rows are skipped
with a warning. Fees on a trade go in that row's Fees column.

### How each type is logged

Quantities and amounts are always positive; the type sets the direction. Only
transactions dated **after** the cut-off are applied; anything on or before it
is already in the opening figures and is skipped with a warning.

Transaction types: BUY, SELL, DIVIDEND, INTEREST, TRANSFER IN, TRANSFER OUT,
SPLIT.

| Type | Fill in | Effect |
|---|---|---|
| BUY | Symbol, Quantity, Price per unit (or Trade value), Fees | Adds units; cost = trade value + fees. Money in. |
| SELL | Symbol, Quantity, Price per unit (or Trade value), Fees | Realised P&L = proceeds − fees − average cost of units sold. Money out. |
| DIVIDEND | Symbol, Cash amount (net), Fees (tax withheld) | Income on the holding. Reinvested = a DIVIDEND plus a BUY. |
| INTEREST | Symbol, Cash amount (net), Fees (tax withheld) | A bond's coupon; handled like a dividend. |
| TRANSFER OUT / IN | Symbol, Quantity | Log both legs **on the same date**. A matched pair carries cost across and isn't money in or out of the portfolio. An unmatched leg counts as money in or out at market value; an unmatched IN takes its cost from Price per unit. |
| SPLIT | Symbol, Quantity = new shares per old share (2 for 2-for-1, 0.1 for 1-for-10), Date = ex-date. Any one account | Applies to **every** account holding the symbol, at the start of the ex-date. Logging it again in another account is harmless. Total cost unchanged. |

### ILPs: valued as a whole

Assets whose Asset class is **ILP** are valued from the policy value you
enter, because their charges come out of the units and aren't worth logging
one by one.

- Asset Listing row: Opening quantity 1, Opening total cost = premiums paid to the
  cut-off.
- Prices tab: the total policy value on a date, Source "Manual".
- Premium paid: BUY with Trade value (no quantity). Partial withdrawal: SELL
  with Trade value. Full surrender: SELL with Quantity 1 and Trade value.
- Between your updates, the value is the last one entered plus premiums less
  withdrawals since. A premium is never shown as a gain, and the policy's
  charges show up as a lower return when you next enter its value.

### FX

The FX tab is a dated log of rates to SGD: one row per currency per day,
with its source. The engine reads only this log (and, for gaps, rates passed
in from a feed; the tab wins on the same date). A live block beside it (H:I)
lists every non-SGD currency in Asset Listing with GOOGLEFINANCE's live rate.
`sheets/daily-snapshot.gs`, installed once in the Sheet's Apps Script, copies
the live block into the log as fixed values each weekday at about 7am
Singapore time. Live formulas are never read directly: they change all day,
so past figures wouldn't reproduce.

Google's historical currency series is rounded to two decimals, too coarse
for SGD conversion, so dates before the snapshot started are backfilled from
Alpha Vantage daily closes (Source "Alpha Vantage").

### Live prices (display only)

Current Holdings columns Z:AE are formulas, recalculated by Google while the
Sheet is open (GOOGLEFINANCE, up to about 20 minutes delayed). Nothing is
stored, so they never feed P&L, history or returns; those use the daily
closes in Prices.

- Live price: the Prices tab's live block (H:O), matched on Symbol. With no
  live quote (SGX, unit trusts, ILPs, private holdings) it falls back to the
  official Price, and "Live as of" says "Close <date>".
- Live value (price ccy) = Quantity × Live price.
- Live value (SGD) = that × the FX tab's live rate (H:I); 1 for SGD.
- Change since close = Live value (SGD) − Market value (SGD). It includes FX
  moves since the morning's rate, so a US stock can show a small change
  before the US opens.

Example: 100 ACME, close 10.00 USD at 1.30 → Market value 1,300. Live 10.50
at 1.31 → Live value 1,375.50, change +75.50 (price +65.50, FX +10.00).

### Prices

Market prices come from a live GOOGLEFINANCE block on the Prices tab
(columns H:O): every Market or CoinGecko holding in Asset Listing, its
GOOGLEFINANCE code (US tickers prefixed with their exchange, e.g. BATS:ARKK,
because an unprefixed code can match the wrong security; .HK → HKG:, .L →
LON:, .ST → STO:, crypto → CURRENCY:<symbol>USD), live price, currency and last
trade time. The same daily snapshot copies them into the price log (A:F,
Source "GOOGLEFINANCE"), dated by each price's own last-trade date, so a US
close read at 7am Singapore time is logged under its US trading day. This is
a stopgap until Phase 2's price job (IBKR, then Webull, then Alpha Vantage).
GOOGLEFINANCE doesn't cover SGX listings; those need another source.

Prices on the Prices tab are as traded on the day, not adjusted for later
splits. Fetched history that a source back-adjusts for splits is stored with
`adjusted` (and the fetch date); the engine turns it back into as-traded
prices using the known splits. On the same symbol and date, a Prices-tab
entry wins over a fetched price. A holding with no price on or before the
date is valued at cost and flagged.

Stock and fund prices are stored for trading days only. That is how the engine
finds "the last trading day" without an exchange calendar; weekend-dated
records are ignored for anything but crypto.

A trade's Date is the **exchange's trade date** (the contract note's trade
date), not the Singapore calendar date. Prices are dated by the exchange's
close, so the trade has to sit on the same calendar. Singapore is ahead of New
York, so a US fill at 02:00 SGT on 3 Dec is dated 2 Dec. Getting it wrong
moves return between days; realised P&L and the total gain don't change.

Dates can be ISO (2026-01-31) or day-first (31/01/2026). Percentages for
Lending LTV can be 50%, 0.5 or 50.

## Engine

`packages/engine` (TypeScript) turns the ledger plus prices and FX into every
figure the apps show. It only calculates: no network calls, no storage. So
the same code can run in Supabase functions, the web Desk and the phone app.

| File | Does |
|---|---|
| `ledger.ts` | Sheet rows → checked records; bad rows reported with their row number |
| `fx.ts` | Dated FX: latest rate on or before the date, direct, inverse or via SGD; a missing rate is an error, never 1.0 |
| `prices.ts` | Latest price on or before a date, with its date and source; split-adjusted series for charts |
| `splits.ts` | Splits from the ledger and a corporate-actions feed (ledger wins); as-traded ↔ split-adjusted prices; checks for a price jump with no split on file, or a split with no jump |
| `replay.ts` | Opening positions, then each transaction in order: quantity, average cost, realised P&L, dividends, money in and out, splits (with a notice per split), and a closed-trade record per sale |
| `valuation.ts` | Market value, unrealised P&L (local and SGD), total return, lending value, Role and Leveraged, per-symbol totals across accounts |
| `history.ts` | Daily value from the cut-off; time-weighted returns for 1W, 1M, YTD, 1Y, All |
| `daychange.ts` | 1D per holding and in total, as a broker app shows it |
| `dividends.ts` | Every payment; by holding, month, year, Role and leverage; trailing and forward yield |

### How returns are worked out

Each day from the cut-off:

1. Apply that day's splits (start of the ex-date), then its transactions.
2. Value every holding: quantity × latest price on or before the day (ILPs:
   last policy value ± premiums and withdrawals since), converted to SGD at
   the day's FX.
3. Add up the day's money in (buys) and money out (sales, dividends).
4. Day's return = (value today + money out today) ÷ (value yesterday + money
   in today) − 1. Money in counts from the start of the day, so a buy is never
   a gain. Money out counts at the end of the day: sale proceeds and dividends
   are added back to what the holdings produced. So a 40 dividend on 2,400 is
   +1.67%, and a sale at an unchanged price is 0%.
5. Chain the days: growth of 1 SGD since the cut-off.

A period's return compares that chain at its two ends, so the size and timing
of buys don't distort it. A period's gain = end value − start value − money in
and out = unrealised + realised P&L + dividends.

On a stock's ex-dividend date its price drops, and the dividend only counts
when paid, so a daily chart dips on the ex-date and recovers on the pay date.
Any period covering both dates is right.

- **Average cost** is weighted average. Buy fees go into cost; a sale books
  realised P&L and leaves the average unchanged.
- **Closed trades**: each SELL (and ILP withdrawal or surrender) produces a
  record: quantity, sale price, average cost, proceeds, cost, realised gain
  in local currency and SGD, and whether the position is now closed. It's
  computed from the Transactions tab; nothing extra to enter.
- **SGD**: cost converts at each trade date's FX, market value at the
  valuation date's FX. So SGD P&L includes currency moves, and the local P&L
  shows the price move alone.
- **Lending value** = market value in SGD × Lending LTV.
- **1D** is measured per holding. Stocks, ETFs and funds: the last trading
  day's move (latest price against the trading day before it), so on a Sunday
  or before Monday's close you see Friday's move, and holidays drop out.
  Crypto: the last 24 hours, weekends included. A price more than 5 days old
  (manual valuations, ILPs between updates) shows no move. Dividends stay
  out of 1D. Quantities come from the ledger on each date, so a purchase
  counts from its buy price and a split isn't a move.
- **Splits**: quantities change on the ex-date; prices are kept as traded,
  so quantity × price is continuous through a split. Every split produces a
  notice listing each account's quantity before and after. A leftover
  fraction from whole shares (105 → 10.5 on a 1-for-10) is flagged, because
  brokers pay cash for it: log a SELL of the fraction at the cash paid.
- **Dividends**: each payment is kept with gross, tax and net, in its own
  currency and in SGD at the pay date. Forward income = last 12 months,
  scaled up to a year while there's less than a year of history.
- Periods: 1W = 7 days, 1M and 1Y = same day a month or year back, YTD = since
  31 Dec. A period reaching back past the cut-off is shortened to it and
  marked `fullPeriod: false`. Pass `accounts: [...]` to look at some
  accounts only; a transfer to an account outside the view then counts as
  money in or out.

```
npm install
npm test           # all tests, made-up data only
npm run typecheck
```

## Sync

`packages/sync` connects the engine to the Sheet. One run:

1. reads the ledger tabs (Accounts, Asset Listing, Transactions A:L,
   Prices A:F, FX A:E; the live GOOGLEFINANCE blocks and formula columns
   are not read);
2. runs the engine as of today in Singapore;
3. rewrites Current Holdings and Closed Trades below their header rows and
   clears any rows left over from a longer previous run. Values only:
   formatting, widths and filters are never touched.

It writes nothing, and the tabs keep the last good run, when:

- a header row on either output tab no longer matches the engine's columns
  (the contract above), or
- any error was found: a bad ledger row, a price or FX rate without a
  source, a missing FX rate.

Warnings and holdings with no price are reported but don't block the write.
The console prints counts only, never symbols, accounts or amounts; the
detail is in the Run log tab.

Every run, including one that failed or was blocked, adds a line to the
**Run log** tab, so that tab is the place to check that the morning ran.

### The morning run

`.github/workflows/morning-sync.yml` runs the sync on GitHub (GitHub can
start a few minutes late):

| SGT | What runs | Where |
|---|---|---|
| 06:37 Tue–Sat | IBKR task: SGX closes into Prices, US closes cross-checked | Claude scheduled task (cloud) |
| 07:00 daily | Apps Script: FX and GOOGLEFINANCE snapshot | Google |
| **07:45 daily** | **Sync**: overnight US, HK and SGX closes | GitHub |
| 10:13 weekdays | FSM task: unit trust NAVs into Prices | Claude scheduled task (owner's computer) |
| **10:43 weekdays** | **Sync** again, with the new NAVs | GitHub |

The repo is public, so the GitHub run logs are too. They print counts
only; symbols, accounts, issue text and amounts go only to the Run log tab
in the Sheet. A run that didn't update the
Sheet (blocked or failed) shows as failed on GitHub, and GitHub emails you.

It needs two repository secrets (Settings > Secrets and variables > Actions):
`SHEET_ID` and `GOOGLE_SERVICE_ACCOUNT_JSON` (the key file's contents, pasted
whole). Scheduled runs only start from the default branch (`main`).

To run it by hand: Actions > Morning sync > Run workflow. "Dry run" is ticked
by default, which computes and logs but leaves the two tabs alone.

Locally:

```
npm run sync -w @tracker/sync -- --dry-run          # compute and report, write nothing
npm run sync -w @tracker/sync                       # write the two tabs
npm run sync -w @tracker/sync -- --date 2026-12-31  # value as of another date
```

### One-off Google setup

1. In Google Cloud, create a project and enable the **Google Sheets API**.
2. Create a **service account** (no roles needed) and add a **JSON key**.
   The key is a password: keep it out of the repo, chat and email.
3. Share the Sheet with the service account's email as **Editor**. It can
   then reach that Sheet and nothing else of yours.
4. Set `SHEET_ID` and the key as in `.env.example`: locally in `.env`, or as
   GitHub Actions secrets for the scheduled run.

## Database

`supabase/migrations/0001_tracker.sql` sets up a Supabase (Postgres)
database for the app. Everything in it is derived: each written sync
recomputes it from the Sheet and stored prices and publishes it in one
transaction, after the Sheet is written. The Sheet stays the source of truth.

| Table | One row per | Kept |
|---|---|---|
| daily_value | series × day since the cut-off. Series: `total`, `account:<id>`, `sleeve:<name>`. Value, money in and out, daily return, growth of 1 SGD | Recomputed in full each run, so ledger fixes flow back through history |
| portfolio_snapshot | run date: value, cost of held, open P&L, realised P&L, dividends, income before cut-off, total gain, lending and leveraged value | Day by day from the first run |
| position_snapshot | position × run date, open and closed, with the same split | Day by day from the first run |
| closed_trade | sale since the cut-off | Replaced each run |
| sync_run | run that reached the database: counts only | Kept |
| app_user | email allowed to read | Set by hand in Supabase |

**Gains, as the app shows them** (all on average cost, in SGD):

- **Open P&L** on current holdings = market value − average cost × held
  quantity. Buying moves the average cost; selling doesn't.
- **Realised P&L** = proceeds − average cost × quantity sold, per asset and
  in total.
- **Income** = dividends since the cut-off + income before it.
- **Total portfolio gain** = open + realised + income.
- **1D to 12M and All** are time-weighted returns chained from daily_value.

Example: hold 100 at 10.00, buy 100 at 13.00 (average 11.50), sell 50 at
14.00 (realised 50 × 2.50 = +125), now 12.00: open = 1,800 − 1,725 = +75;
total = +200, which is 1,800 + 700 back − 2,300 bought.

**Access:** row-level security lets a signed-in user read only if their email
is on `app_user`; nobody can write through the app. The sync writes with the
secret key, which lives only in GitHub secrets.

### One-off database setup

1. Sign up at **supabase.com** with Google and create a project
   (region: Singapore; save the database password in your password manager).
2. **SQL Editor > New query**: paste `supabase/migrations/0001_tracker.sql`
   and click **Run**. Then the same with `0002_grants.sql` (newer Supabase
   projects don't give the API roles table access by default).
3. New query: `insert into app_user (email) values ('<your login email>');`
   and **Run**. (Your email goes in Supabase only, never in this repo.)
4. **Project Settings > Data API**: copy the Project URL. **Project Settings >
   API Keys**: create or reveal a **secret key** and copy it.
5. In GitHub: Settings > Secrets and variables > Actions, add
   `SUPABASE_URL` and `SUPABASE_SECRET_KEY`. The next run fills the database;
   the Run log's Details says "Database updated".

## App

`packages/web` is the app: a sign-in page, then the portfolio from the
database. It reads only; the Sheet stays where trades are entered.

- **Totals:** market value, open P&L (with % on the cost of what's held),
  realised P&L, income and total gain, as defined under Database.
- **Value over time** for the whole portfolio, an account or a sleeve, with a
  hover read-out of the day's value, return, buys and sales.
- **Holdings** grouped by asset (one line per symbol across accounts),
  account, sleeve or asset class, with subtotals; closed positions on request.
- **Closed trades.**

Live prices and 1D to 12M returns come next (3c), with their own concept check.

**Sign-in:** an emailed link, for emails already added in Supabase only (no
sign-ups). Row-level security then shows data only to emails on `app_user`.
The app holds the publishable key, which is safe in a browser; it refuses to
start if given the secret key.

`npm run dev -w @tracker/web`, then open `/?demo` to see it with made-up data.

### One-off app setup

1. **Supabase > Authentication > Sign In / Providers > Email:** enabled, and
   turn **off** "Allow new users to sign up".
2. **Supabase > Authentication > Users > Add user > Create new user:** your
   email (the one on `app_user`), tick auto-confirm.
3. **Supabase > Project Settings > API Keys:** copy the **publishable** key
   (`sb_publishable_...`, or `anon` on the older layout).
4. **vercel.com:** sign up with GitHub, **Add New > Project**, import this
   repo, set **Root Directory** to `packages/web`, add environment variables
   `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`, **Deploy**.
5. **Supabase > Authentication > URL Configuration:** set **Site URL** to the
   Vercel address (`https://<name>.vercel.app`) and add it under Redirect URLs.

## Roadmap

| Phase | Deliverable | Status |
|---|---|---|
| 0 | Data-entry Sheet, opening positions loaded and tallied | Done |
| 1 | Engine: holdings, cost, P&L, dividends, FX, returns, tested on made-up data | Done |
| 2 | Sheet sync, morning job and Run log (2a, 2b done); price cross-check by the IBKR task; database moved to Phase 3 | In progress |
| 3 | Database (3a), app with sign-in and dashboard (3b), then live prices and 1D to 12M returns (3c) | In progress |
| 4 | iPhone app (installable web app first) | |
| 5 | Native iOS widget | |
| 6 | Recurring jobs: NAV refresh, trade logging, valuation prompts | |
| 7 | Net worth: cash, CPF, property, liabilities and leverage | |

## Open design items

- **Strategy sleeves.** Done for the tracker: the Sleeve column (Core,
  Short term, Lag7) keeps each strategy's lots apart. Still open: one data
  flow with the separate Lag7 Tracker, so a Lag7 trade is entered once and
  shows in both, and how pending strategy signals are shown.
