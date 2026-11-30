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
 Accounts, Holdings,                - stocks/ETFs: IBKR > Webull > Alpha Vantage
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
| Holdings | Account ID, Symbol, Name, Asset class, Exchange, Quote currency, Price source, Price ticker, ISIN, Opening quantity, Opening avg cost, Cost currency, Opening total cost, As-of date, Notes, Lending LTV |
| Check | Tally of Holdings against platform figures at the cut-off |
| Transactions | Date, Account ID, Type, Symbol, Quantity, Price per unit, Cash amount, Fees, Currency, Trade value, Notes |
| Prices | Date, Symbol, Price per unit, Currency, Source, Notes |
| Lists | Platforms, Account types, Asset classes, Price sources, Transaction types, Currencies, Owners |

Holdings has one row per asset per account. Opening quantity and average cost
are fixed at the cut-off date; later changes come only from Transactions.

Transaction types: BUY, SELL, DIVIDEND, INTEREST, DEPOSIT, WITHDRAWAL, FEE,
TRANSFER IN, TRANSFER OUT, SPLIT, FX. Dividends are logged net of tax, with
tax withheld in Fees; reinvested payouts are a DIVIDEND plus a BUY.

### How each type is logged

Quantities and amounts are always positive; the type sets the direction.
Cash moves in the row's Currency. Only transactions dated **after** the
cut-off are applied; anything on or before it is already in the opening
figures and is skipped with a warning.

| Type | Fill in | Effect |
|---|---|---|
| BUY | Symbol, Quantity, Price per unit (or Trade value), Fees | Adds units; cost = trade value + fees. Cash down. |
| SELL | Symbol, Quantity, Price per unit (or Trade value), Fees | Realised P&L = proceeds − fees − average cost of units sold. Cash up. |
| DIVIDEND | Symbol, Cash amount (net), Fees (tax withheld) | Income on the holding. Cash up by the net amount. |
| INTEREST | Cash amount (net), Fees (tax withheld), Symbol if it's a bond's coupon | Income on the holding, or on the account if no Symbol. |
| DEPOSIT / WITHDRAWAL | Cash amount, Fees | Money in or out. Not counted as performance. |
| FEE | Cash amount (or Fees), Symbol if it belongs to a holding | Cash down. |
| TRANSFER OUT / IN | Securities: Symbol, Quantity. Cash: Cash amount, no Quantity | Log both legs **on the same date**. A matched pair carries cost across and isn't money in or out of the portfolio. An unmatched leg counts as money in or out at market value; an unmatched IN takes its cost from Price per unit. |
| SPLIT | Symbol, Quantity = new shares per old share (2 for 2-for-1, 0.1 for 1-for-10) | Quantity × ratio; total cost unchanged. |
| FX | Symbol = currency bought, Quantity = amount bought, Currency = currency sold, Cash amount = amount sold, Fees in the sold currency | Moves cash between currencies in one account. |

Cash: a Holdings row with Asset class **Cash** sets an account's opening
balance in that row's Quote currency. Cash then follows every transaction;
a negative balance is shown as borrowing. A BUY paid for from outside the
account needs a DEPOSIT first, or the account will show borrowing.

Prices on the Prices tab are as quoted on the day, not adjusted for later
splits. On the same symbol and date, a Prices-tab entry wins over a fetched
price. A holding with no price on or before the date is valued at average
cost and flagged.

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
| `prices.ts` | Latest price on or before a date, with its date and source |
| `replay.ts` | Opening positions, then each transaction in order: quantity, average cost, realised P&L, dividends, cash, transfers |
| `valuation.ts` | Market value, unrealised P&L (local and SGD), lending value, per-symbol totals across accounts, portfolio summary |
| `history.ts` | Daily value from the cut-off; time-weighted returns for 1D, 1W, 1M, YTD, 1Y, All |

How figures are worked out:

- **Average cost** is weighted average. Buy fees go into cost; a sale books
  realised P&L and leaves the average unchanged.
- **SGD**: cost converts at each trade date's FX, market value at the
  valuation date's FX. So SGD P&L includes currency moves, and the local P&L
  shows the price move alone.
- **Lending value** = market value in SGD × Lending LTV.
- **Returns** are time-weighted, daily, from the cut-off. Each day's flows
  count as arriving at the start of the day:
  `r = value today / (value yesterday + flows today) − 1`. Deposits,
  withdrawals and unmatched transfers are flows; internal transfers aren't.
  Looking at some accounts only (`accounts: [...]`), a transfer to an
  account outside the view becomes a flow.
- Periods: 1D = since yesterday, 1W = 7 days, 1M and 1Y = same day a month
  or year back, YTD = since 31 Dec. A period reaching back past the cut-off is
  shortened to it and marked `fullPeriod: false`.

```
npm install
npm test           # all tests, made-up data only
npm run typecheck
```

## Roadmap

| Phase | Deliverable | Status |
|---|---|---|
| 0 | Data-entry Sheet, opening positions loaded and tallied | Done |
| 1 | Engine: holdings, cost, P&L, dividends, FX, returns, tested on made-up data | Done |
| 2 | Database schema, Sheet sync, price jobs | Next |
| 3 | Web Desk: live prices, holdings, allocation, 1D to All charts | |
| 4 | iPhone app (installable web app first) | |
| 5 | Native iOS widget | |
| 6 | Recurring jobs: NAV refresh, trade logging, valuation prompts | |
| 7 | Net worth: cash, CPF, property, liabilities and leverage | |
