import { buildHistory, Replay, sleeveLabel, type Decimal, type EngineResult, type HistoryPoint, type Ledger, type MarketData } from '@tracker/engine';

/**
 * What one run sends to the database's publish_run function. Numbers go as
 * strings so Postgres `numeric` keeps every digit. Column names match
 * supabase/migrations/0001_tracker.sql.
 */
export interface PublishPayload {
  as_of: string;
  daily_value: Record<string, string>[];
  portfolio: Record<string, string>;
  positions: Record<string, string | boolean | null>[];
  closed_trades: Record<string, string | number | boolean | null>[];
  run: Record<string, number>;
}

const s = (d: Decimal) => d.toString();

function series(name: string, points: HistoryPoint[]): Record<string, string>[] {
  return points.map((p) => ({
    series: name,
    date: p.date,
    value_sgd: s(p.valueSgd),
    inflow_sgd: s(p.inflowSgd),
    outflow_sgd: s(p.outflowSgd),
    daily_return: s(p.dailyReturn),
    index_value: s(p.index),
  }));
}

/**
 * Daily series for the whole portfolio, each account and each sleeve, from
 * the cut-off to the run date. Each one is a separate replay of the ledger,
 * so an account's returns treat transfers in and out as its own money in and out.
 */
export function dailySeries(ledger: Ledger, market: MarketData, result: EngineResult): Record<string, string>[] {
  const date = result.valuation.summary.date;
  const accounts = [...new Set(result.valuation.positions.map((p) => p.accountId))].sort();
  const sleeves = [...new Set(result.valuation.positions.map((p) => p.sleeve))].sort();
  return [
    ...series('total', result.history),
    ...accounts.flatMap((a) => series(`account:${a}`, buildHistory(new Replay(ledger, market), date, { accounts: [a] }))),
    ...sleeves.flatMap((sl) => series(`sleeve:${sleeveLabel(sl)}`, buildHistory(new Replay(ledger, market), date, { sleeves: [sl] }))),
  ];
}

export function publishPayload(
  ledger: Ledger,
  market: MarketData,
  result: EngineResult,
  counts: { errors: number; warnings: number },
): PublishPayload {
  const sum = result.valuation.summary;
  const positions = result.valuation.positions.map((p) => {
    const priced = !p.price.missing;
    const v = (d: Decimal) => (priced ? s(d) : null);
    return {
      as_of: sum.date,
      account_id: p.accountId,
      symbol: p.symbol,
      sleeve: sleeveLabel(p.sleeve),
      name: p.name,
      asset_class: p.assetClass,
      role: p.role,
      leveraged: p.leveraged,
      quantity: s(p.quantity),
      avg_cost: s(p.avgCost),
      cost_currency: p.costCurrency,
      total_cost: s(p.totalCost),
      total_cost_sgd: s(p.totalCostSgd),
      price: priced ? s(p.price.price) : null,
      price_currency: priced ? p.price.currency : p.quoteCurrency,
      price_date: priced ? p.price.date : null,
      price_source: priced ? p.price.source : 'No price on file yet',
      market_value: v(p.marketValue),
      market_value_sgd: v(p.marketValueSgd),
      unrealised_sgd: v(p.unrealisedPnlSgd),
      realised_sgd: s(p.realisedPnlSgd),
      dividends_sgd: s(p.dividendsNetSgd),
      opening_income_sgd: s(p.openingIncomeSgd),
      total_gain_sgd: v(p.totalReturnSgd),
      lending_value_sgd: v(p.lendingValueSgd),
      closed: p.closed,
    };
  });
  const closedTrades = result.realisedTrades.map((t) => ({
    txn_row: t.row,
    date: t.date,
    account_id: t.accountId,
    symbol: t.symbol,
    sleeve: sleeveLabel(t.sleeve),
    quantity: s(t.quantity),
    currency: t.currency,
    sale_price: s(t.salePrice),
    proceeds: s(t.proceeds),
    cost_currency: t.costCurrency,
    avg_cost: s(t.avgCost),
    cost: s(t.cost),
    realised: s(t.realised),
    realised_sgd: s(t.realisedSgd),
    realised_pct: t.realisedPct === null ? null : s(t.realisedPct),
    fees: s(t.fees),
    closed_position: t.closedPosition,
  }));
  return {
    as_of: sum.date,
    daily_value: dailySeries(ledger, market, result),
    portfolio: {
      value_sgd: s(sum.totalValueSgd),
      cost_sgd: s(sum.costSgd),
      unrealised_sgd: s(sum.unrealisedPnlSgd),
      realised_sgd: s(sum.realisedPnlSgd),
      dividends_sgd: s(sum.dividendsNetSgd),
      opening_income_sgd: s(sum.openingIncomeSgd),
      total_gain_sgd: s(sum.totalReturnSgd),
      lending_value_sgd: s(sum.lendingValueSgd),
      leveraged_value_sgd: s(sum.leveragedValueSgd),
    },
    positions,
    closed_trades: closedTrades,
    run: {
      holdings: result.valuation.positions.filter((p) => !p.closed).length,
      closed_trades: closedTrades.length,
      errors: counts.errors,
      warnings: counts.warnings,
    },
  };
}
