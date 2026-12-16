import { useEffect, useMemo, useRef, useState } from 'react';
import { date, pct, sgd, shortDate, signedSgd } from './format';
import type { DailyRow } from './types';

const HEIGHT = 220;
const PAD = { top: 12, right: 12, bottom: 26, left: 56 };

function niceTicks(min: number, max: number, count = 4): number[] {
  const span = max - min || Math.abs(max) || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v <= max + step / 2; v += step) out.push(v);
  return out;
}

const compact = new Intl.NumberFormat('en-SG', { notation: 'compact', maximumFractionDigits: 1 });

/**
 * Market value at each day's close for one series, with a crosshair and a
 * tooltip. Buys and sales move the line without being gains or losses, so the
 * tooltip shows the day's money in and out and its time-weighted return.
 */
export function ValueChart({ points, label }: { points: DailyRow[]; label: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setWidth(Math.max(280, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const geo = useMemo(() => {
    const vals = points.map((p) => p.value_sgd);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const pad = (hi - lo || hi * 0.05 || 1) * 0.08;
    const ticks = niceTicks(lo - pad, hi + pad);
    const y0 = ticks[0]!;
    const y1 = ticks[ticks.length - 1]!;
    const iw = width - PAD.left - PAD.right;
    const ih = HEIGHT - PAD.top - PAD.bottom;
    const x = (i: number) => PAD.left + (points.length <= 1 ? iw / 2 : (i / (points.length - 1)) * iw);
    const y = (v: number) => PAD.top + ih - ((v - y0) / (y1 - y0 || 1)) * ih;
    const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value_sgd).toFixed(1)}`).join('');
    const labelEvery = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor(iw / 90))));
    return { ticks, x, y, path, labelEvery, iw };
  }, [points, width]);

  if (points.length === 0) return <p className="muted">No history yet.</p>;

  const onMove = (clientX: number) => {
    const rect = wrap.current?.getBoundingClientRect();
    if (!rect) return;
    const rel = (clientX - rect.left - PAD.left) / geo.iw;
    setHover(Math.max(0, Math.min(points.length - 1, Math.round(rel * (points.length - 1)))));
  };
  const h = hover === null ? null : points[hover];

  return (
    <div className="chart" ref={wrap}>
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        aria-label={`${label}: market value from ${date(points[0]!.date)} to ${date(points[points.length - 1]!.date)}`}
        onMouseMove={(e) => onMove(e.clientX)}
        onMouseLeave={() => setHover(null)}
        onTouchStart={(e) => e.touches[0] && onMove(e.touches[0].clientX)}
        onTouchMove={(e) => e.touches[0] && onMove(e.touches[0].clientX)}
      >
        {geo.ticks.map((t) => (
          <g key={t}>
            <line className="grid" x1={PAD.left} x2={width - PAD.right} y1={geo.y(t)} y2={geo.y(t)} />
            <text className="axis" x={PAD.left - 8} y={geo.y(t)} textAnchor="end" dominantBaseline="middle">
              {compact.format(t)}
            </text>
          </g>
        ))}
        {points.map((p, i) =>
          i % geo.labelEvery === 0 ? (
            <text key={p.date} className="axis" x={geo.x(i)} y={HEIGHT - 6} textAnchor="middle">
              {shortDate(p.date)}
            </text>
          ) : null,
        )}
        <path className="series-line" d={geo.path} />
        {points.map((p, i) =>
          p.inflow_sgd > 0 || p.outflow_sgd > 0 ? <circle key={`f${p.date}`} className="flow-dot" cx={geo.x(i)} cy={geo.y(p.value_sgd)} r={3} /> : null,
        )}
        {h && hover !== null && (
          <g>
            <line className="crosshair" x1={geo.x(hover)} x2={geo.x(hover)} y1={PAD.top} y2={HEIGHT - PAD.bottom} />
            <circle className="hover-dot" cx={geo.x(hover)} cy={geo.y(h.value_sgd)} r={5} />
          </g>
        )}
      </svg>
      {h && hover !== null && (
        <div className="tooltip" style={{ left: Math.min(Math.max(geo.x(hover) - 90, 0), width - 190) }}>
          <div className="tt-date">{date(h.date)}</div>
          <div className="tt-row"><span>Value</span><b>{sgd(h.value_sgd)}</b></div>
          <div className="tt-row"><span>Day return</span><b>{pct(h.daily_return)}</b></div>
          {h.inflow_sgd > 0 && <div className="tt-row"><span>Bought</span><b>{signedSgd(h.inflow_sgd)}</b></div>}
          {h.outflow_sgd > 0 && <div className="tt-row"><span>Sold / paid out</span><b>{signedSgd(-h.outflow_sgd)}</b></div>}
        </div>
      )}
    </div>
  );
}
