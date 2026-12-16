/** Rows as the database returns them (see supabase/migrations/0001_tracker.sql). */

export interface PortfolioRow {
  as_of: string;
  value_sgd: number;
  cost_sgd: number;
  unrealised_sgd: number;
  realised_sgd: number;
  dividends_sgd: number;
  opening_income_sgd: number;
  total_gain_sgd: number;
  lending_value_sgd: number;
  leveraged_value_sgd: number;
}

export interface PositionRow {
  as_of: string;
  account_id: string;
  symbol: string;
  sleeve: string;
  name: string;
  asset_class: string;
  role: string;
  leveraged: boolean;
  quantity: number;
  avg_cost: number;
  cost_currency: string;
  total_cost: number;
  total_cost_sgd: number;
  price: number | null;
  price_currency: string;
  price_date: string | null;
  price_source: string;
  market_value: number | null;
  market_value_sgd: number | null;
  unrealised_sgd: number | null;
  realised_sgd: number;
  dividends_sgd: number;
  opening_income_sgd: number;
  total_gain_sgd: number | null;
  lending_value_sgd: number | null;
  closed: boolean;
}

export interface DailyRow {
  series: string;
  date: string;
  value_sgd: number;
  inflow_sgd: number;
  outflow_sgd: number;
  daily_return: number;
  index_value: number;
}

export interface ClosedTradeRow {
  txn_row: number;
  date: string;
  account_id: string;
  symbol: string;
  sleeve: string;
  quantity: number;
  currency: string;
  sale_price: number;
  proceeds: number;
  avg_cost: number;
  cost: number;
  realised: number;
  realised_sgd: number;
  realised_pct: number | null;
}

export interface DashboardData {
  portfolio: PortfolioRow;
  positions: PositionRow[];
  daily: DailyRow[];
  closedTrades: ClosedTradeRow[];
  lastSync: string | null;
}
