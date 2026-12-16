import { useMemo, useState } from 'react';
import { groupPositions, openPct, seriesNames, seriesOf, type GroupBy, type Line } from './data';
import { date, pct, price, qty, seriesLabel, sgd, signedSgd, tone } from './format';
import type { DashboardData } from './types';
import { ValueChart } from './ValueChart';

const GROUPS: { id: GroupBy; label: string }[] = [
  { id: 'asset', label: 'Asset' },
  { id: 'account', label: 'Account' },
  { id: 'sleeve', label: 'Sleeve' },
  { id: 'class', label: 'Asset class' },
];

function Stat({ label, value, sub, className }: { label: string; value: string; sub?: string; className?: string }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className={`stat-value ${className ?? ''}`}>{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

function LineRow({ l }: { l: Line }) {
  return (
    <tr className={l.closed ? 'closed' : ''}>
      <td className="name">
        <div className="sym">
          {l.label}
          {l.closed && <span className="pill">Closed</span>}
          {l.unpriced && <span className="pill warn">No price</span>}
        </div>
        <div className="sub">{l.sublabel}</div>
      </td>
      <td className="num hide-sm">{l.closed ? '–' : qty(l.quantity)}</td>
      <td className="num hide-sm">{l.avgCost === null ? '–' : `${price(l.avgCost)} ${l.costCurrency}`}</td>
      <td className="num hide-sm">{l.closed || l.price === null ? '–' : `${price(l.price)} ${l.priceCurrency}`}</td>
      <td className="num">{l.closed ? '–' : sgd(l.valueSgd)}</td>
      <td className={`num ${tone(l.openSgd)}`}>
        {l.closed ? '–' : signedSgd(l.openSgd)}
        {!l.closed && l.openSgd !== null && l.costSgd > 0 && <div className="sub">{pct(l.openSgd / l.costSgd)}</div>}
      </td>
      <td className={`num hide-xs ${tone(l.realisedSgd)}`}>{l.realisedSgd ? signedSgd(l.realisedSgd) : '–'}</td>
      <td className={`num hide-sm ${tone(l.incomeSgd)}`}>{l.incomeSgd ? signedSgd(l.incomeSgd) : '–'}</td>
      <td className={`num ${tone(l.totalGainSgd)}`}>{signedSgd(l.totalGainSgd)}</td>
    </tr>
  );
}

export function Dashboard({ data, demo, onSignOut }: { data: DashboardData; demo: boolean; onSignOut?: () => void }) {
  const [by, setBy] = useState<GroupBy>('asset');
  const [series, setSeries] = useState('total');
  const [showClosed, setShowClosed] = useState(false);
  const p = data.portfolio;
  const groups = useMemo(() => groupPositions(data.positions, by), [data.positions, by]);
  const all = useMemo(() => groupPositions(data.positions, 'asset')[0]!, [data.positions]);
  const names = useMemo(() => seriesNames(data.daily), [data.daily]);
  const points = useMemo(() => seriesOf(data.daily, series), [data.daily, series]);
  const income = p.dividends_sgd + p.opening_income_sgd;
  const unpriced = data.positions.filter((x) => !x.closed && x.price === null).length;

  return (
    <div className="page">
      {demo && <div className="demo-banner">Demo mode: made-up figures, not your portfolio.</div>}
      <header className="top">
        <div>
          <h1>Portfolio</h1>
          <div className="muted">
            Closing prices as of {date(p.as_of)}
            {data.lastSync && <> · updated {new Date(data.lastSync).toLocaleString('en-SG', { dateStyle: 'medium', timeStyle: 'short' })}</>}
          </div>
        </div>
        {onSignOut && (
          <button className="ghost" onClick={onSignOut}>
            Sign out
          </button>
        )}
      </header>

      <section className="stats" aria-label="Totals in SGD">
        <Stat label="Market value" value={sgd(p.value_sgd)} sub={unpriced ? `${unpriced} holding${unpriced > 1 ? 's' : ''} without a price` : 'SGD'} />
        <Stat label="Open P&L" value={signedSgd(p.unrealised_sgd)} sub={`${pct(openPct(all))} on cost of held`} className={tone(p.unrealised_sgd)} />
        <Stat label="Realised P&L" value={signedSgd(p.realised_sgd)} sub="Sales since the cut-off" className={tone(p.realised_sgd)} />
        <Stat label="Income" value={signedSgd(income)} sub="Dividends + before cut-off" className={tone(income)} />
        <Stat label="Total gain" value={signedSgd(p.total_gain_sgd)} sub="Open + realised + income" className={tone(p.total_gain_sgd)} />
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Value over time</h2>
          {names.length > 1 && (
            <select value={series} onChange={(e) => setSeries(e.target.value)} aria-label="Series">
              {names.map((n) => (
                <option key={n} value={n}>
                  {seriesLabel(n)}
                </option>
              ))}
            </select>
          )}
        </div>
        <ValueChart points={points} label={seriesLabel(series)} />
        <p className="note">Market value at each close, in SGD. Dots mark days with buys, sales or payouts: those move the line without being gains or losses.</p>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Holdings</h2>
          <div className="tabs" role="tablist" aria-label="Group holdings by">
            <span className="tabs-label">Group by</span>
            {GROUPS.map((g) => (
              <button key={g.id} role="tab" aria-selected={by === g.id} className={by === g.id ? 'on' : ''} onClick={() => setBy(g.id)}>
                {g.label}
              </button>
            ))}
          </div>
        </div>
        <label className="check">
          <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> Show closed positions
        </label>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Holding</th>
                <th className="num hide-sm">Qty</th>
                <th className="num hide-sm">Avg cost</th>
                <th className="num hide-sm">Price</th>
                <th className="num">Value</th>
                <th className="num">Open P&amp;L</th>
                <th className="num hide-xs">Realised</th>
                <th className="num hide-sm">Income</th>
                <th className="num">Total gain</th>
              </tr>
            </thead>
            {groups.map((g) => {
              const lines = g.lines.filter((l) => showClosed || !l.closed);
              if (lines.length === 0) return null;
              return (
                <tbody key={g.key}>
                  {by !== 'asset' && (
                    <tr className="group">
                      <td>{g.label}</td>
                      <td className="hide-sm" colSpan={3} />
                      <td className="num">{sgd(g.valueSgd)}</td>
                      <td className={`num ${tone(g.openSgd)}`}>
                        {signedSgd(g.openSgd)}
                        <div className="sub">{pct(openPct(g))}</div>
                      </td>
                      <td className={`num hide-xs ${tone(g.realisedSgd)}`}>{g.realisedSgd ? signedSgd(g.realisedSgd) : '–'}</td>
                      <td className={`num hide-sm ${tone(g.incomeSgd)}`}>{g.incomeSgd ? signedSgd(g.incomeSgd) : '–'}</td>
                      <td className={`num ${tone(g.totalGainSgd)}`}>{signedSgd(g.totalGainSgd)}</td>
                    </tr>
                  )}
                  {lines.map((l) => (
                    <LineRow key={l.key} l={l} />
                  ))}
                </tbody>
              );
            })}
          </table>
        </div>
        <p className="note">
          All P&amp;L on average cost, in SGD. Open = value − average cost × held quantity. Realised = proceeds − average cost × quantity sold. Total gain = open + realised + income.
        </p>
      </section>

      <section className="card">
        <h2>Closed trades</h2>
        {data.closedTrades.length === 0 ? (
          <p className="muted">No sales since the cut-off.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Holding</th>
                  <th className="num hide-sm">Qty</th>
                  <th className="num hide-sm">Sale price</th>
                  <th className="num hide-sm">Avg cost</th>
                  <th className="num hide-sm">Realised</th>
                  <th className="num">Realised (SGD)</th>
                </tr>
              </thead>
              <tbody>
                {data.closedTrades.map((t) => (
                  <tr key={t.txn_row}>
                    <td className="date">{date(t.date)}</td>
                    <td className="name">
                      <div className="sym">{t.symbol}</div>
                      <div className="sub">
                        {t.account_id} · {t.sleeve}
                      </div>
                    </td>
                    <td className="num hide-sm">{qty(t.quantity)}</td>
                    <td className="num hide-sm">{price(t.sale_price)}</td>
                    <td className="num hide-sm">{price(t.avg_cost)}</td>
                    <td className={`num hide-sm ${tone(t.realised)}`}>
                      {signedSgd(t.realised)} {t.currency}
                    </td>
                    <td className={`num ${tone(t.realised_sgd)}`}>
                      {signedSgd(t.realised_sgd)}
                      <div className="sub">{pct(t.realised_pct)}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <footer className="muted foot">Figures come from the morning sync of your ledger Sheet. Live prices and period returns arrive in the next update.</footer>
    </div>
  );
}
