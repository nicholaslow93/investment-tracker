# CLAUDE.md — investment-tracker

The owner's global rules (how to talk to them, numbers and data, market data
sources) live in their workspace repo's `CLAUDE.md` and `personal/CLAUDE.md`
and apply here too.

## Real financial data never goes in this repo

This repo may be shared (a second user, a hosting service). The real ledger
lives in the owner's Google Sheet; this repo holds only code, schemas and
docs.

- No real holdings, quantities, costs, balances, borrowing, account numbers,
  platform account names or names of people.
- No Sheet IDs, API keys or tokens. Config comes from environment variables;
  commit a `.env.example` with placeholders only.
- Tests and fixtures use made-up holdings and round numbers
  (e.g. "ACME 100 shares at 10.00").
- If a change would need real data to test, read it at runtime; never paste
  it into a file.

## Working rules

- The Sheet layout in `README.md` is the contract with the ledger. Change it
  in both places together.
- Every computed figure is reproducible from the ledger plus stored prices.
  Every stored price carries its date and source.
- Base currency is SGD. FX rates are stored with their date and source too.
- Commit messages: plain English, what changed and why.
