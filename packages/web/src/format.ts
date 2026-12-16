const money0 = new Intl.NumberFormat('en-SG', { maximumFractionDigits: 0 });
const money2 = new Intl.NumberFormat('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qtyFmt = new Intl.NumberFormat('en-SG', { maximumFractionDigits: 6 });
const priceFmt = new Intl.NumberFormat('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

/** 1,234 — no decimals, for SGD totals. Negative in parentheses, the way the Sheet shows it. */
export function sgd(v: number | null | undefined, dp: 0 | 2 = 0): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '–';
  const s = (dp === 2 ? money2 : money0).format(Math.abs(v));
  return v < 0 && Math.round(Math.abs(v) * (dp === 2 ? 100 : 1)) !== 0 ? `(${s})` : s;
}

/** +1,234 / (1,234): for gains, with an explicit sign so colour never carries it alone. */
export function signedSgd(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '–';
  if (Math.round(v) === 0) return '0';
  return v > 0 ? `+${money0.format(v)}` : `(${money0.format(-v)})`;
}

export function pct(v: number | null | undefined, signed = true): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '–';
  const s = `${(Math.abs(v) * 100).toFixed(2)}%`;
  if (Math.abs(v) < 0.00005) return '0.00%';
  return v < 0 ? `(${s})` : signed ? `+${s}` : s;
}

export const qty = (v: number | null) => (v === null ? '–' : qtyFmt.format(v));
export const price = (v: number | null) => (v === null ? '–' : priceFmt.format(v));

/** "Gain" or "loss" class for a figure, for colour alongside the sign. */
export const tone = (v: number | null | undefined) => (v === null || v === undefined || Math.round(v) === 0 ? '' : v > 0 ? 'gain' : 'loss');

const dateFmt = new Intl.DateTimeFormat('en-SG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const shortFmt = new Intl.DateTimeFormat('en-SG', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export const date = (iso: string | null) => (iso ? dateFmt.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`)) : '–');
export const shortDate = (iso: string) => shortFmt.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));

export function seriesLabel(s: string): string {
  if (s === 'total') return 'Whole portfolio';
  const [kind, name] = s.split(':', 2);
  return kind === 'sleeve' ? `${name} sleeve` : (name ?? s);
}
