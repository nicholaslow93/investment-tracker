# investment-tracker

Personal investment tracker: holdings, P&L and returns across brokers,
crypto, unit trusts and private holdings, with live prices on a web Desk, an
iPhone app with charts, and a home-screen widget. Built for one user first,
with room for a second. Later becomes the investments module of a net worth
calculator.

Status: **data loaded, app not started.** The next step is the engine.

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

## Roadmap

| Phase | Deliverable | Status |
|---|---|---|
| 0 | Data-entry Sheet, opening positions loaded and tallied | Done |
| 1 | Engine: holdings, cost, P&L, dividends, FX, returns, tested on made-up data | Next |
| 2 | Database schema, Sheet sync, price jobs | |
| 3 | Web Desk: live prices, holdings, allocation, 1D to All charts | |
| 4 | iPhone app (installable web app first) | |
| 5 | Native iOS widget | |
| 6 | Recurring jobs: NAV refresh, trade logging, valuation prompts | |
| 7 | Net worth: cash, CPF, property, liabilities and leverage | |

## Open design items

- **Strategy sleeves.** Some holdings belong to a separate strategy tracker
  (its own artifact with its own signals, positions and performance). Needs
  one data flow so a strategy trade is entered once and shows up in both:
  the full portfolio here and the strategy's own tracker. To work out: how a
  holding is tagged to a strategy (e.g. a Strategy column in Holdings and
  Transactions), which side is the source of truth, and how pending strategy
  signals (a rotation not yet executed) are shown.
