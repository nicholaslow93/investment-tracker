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

## Concept checks before building further

The owner reviews logic through worked examples, not code. After any change
to how a figure is calculated (returns, P&L, cost, dividends, valuation,
splits, what counts as money in or out) or to the ledger layout:

1. Post a **concept check** in the chat before building anything on top of it:
   - the rule in one or two plain sentences;
   - a worked example with round, made-up numbers the owner can check by hand;
   - what changed from the previous rule, and why;
   - any older logic that assumed the previous rule.
2. Wait for the owner to confirm it matches their mental model.
3. Keep the same example in the tests, with the arithmetic in comments.

Passing tests aren't the check: they test the rule as written, not the rule
the owner expects.
