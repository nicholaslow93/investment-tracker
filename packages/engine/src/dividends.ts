import { addDays, daysBetween } from './dates.js';
import { positionKey, type IncomePayment, type Replay } from './replay.js';
import { inScope, type PositionReport } from './valuation.js';
import { Decimal, type ISODate, type Role, type Scope } from './types.js';

const ZERO = new Decimal(0);

/** A payment with the holding's labels attached (labels as they stand today). */
export interface IncomeRecord extends IncomePayment {
  role: Role;
  leveraged: boolean;
}

export interface HoldingIncome {
  accountId: string;
  symbol: string;
  sleeve: string;
  name: string;
  role: Role;
  leveraged: boolean;
  payments: number;
  totalNetSgd: Decimal;
  totalTaxSgd: Decimal;
  totalGrossSgd: Decimal;
  /** Net received in the last 12 months. */
  ttmNetSgd: Decimal;
  /**
   * Expected over the next 12 months: last 12 months' income, scaled up when
   * the history since the cut-off (or since first bought) is shorter than a year.
   */
  forwardAnnualSgd: Decimal;
  /** True when forwardAnnualSgd was scaled up from less than a year of history. */
  annualised: boolean;
  /** forwardAnnualSgd ÷ today's market value. */
  yieldOnValue: Decimal | null;
  /** forwardAnnualSgd ÷ cost. */
  yieldOnCost: Decimal | null;
  lastPayment?: { date: ISODate; netSgd: Decimal };
}

export interface IncomeBucket {
  netSgd: Decimal;
  taxSgd: Decimal;
  grossSgd: Decimal;
  byRole: Record<Role, Decimal>;
}

export interface GroupIncome {
  totalNetSgd: Decimal;
  ttmNetSgd: Decimal;
  forwardAnnualSgd: Decimal;
  marketValueSgd: Decimal;
  yieldOnValue: Decimal | null;
}

export interface DividendReport {
  date: ISODate;
  /** Every dividend and coupon in view, oldest first. */
  payments: IncomeRecord[];
  byHolding: HoldingIncome[];
  /** "2026-01" → totals. */
  byMonth: Record<string, IncomeBucket>;
  /** "2026" → totals. */
  byYear: Record<string, IncomeBucket>;
  byRole: Record<Role, GroupIncome>;
  leveraged: GroupIncome;
  notLeveraged: GroupIncome;
  totalNetSgd: Decimal;
  totalTaxSgd: Decimal;
  ttmNetSgd: Decimal;
  forwardAnnualSgd: Decimal;
}

const div = (a: Decimal, b: Decimal) => (b.isZero() ? null : a.div(b));

function bucket(map: Record<string, IncomeBucket>, key: string, p: IncomeRecord): void {
  const b = (map[key] ??= { netSgd: ZERO, taxSgd: ZERO, grossSgd: ZERO, byRole: {} });
  b.netSgd = b.netSgd.plus(p.netSgd);
  b.taxSgd = b.taxSgd.plus(p.taxSgd);
  b.grossSgd = b.grossSgd.plus(p.grossSgd);
  b.byRole[p.role] = (b.byRole[p.role] ?? ZERO).plus(p.netSgd);
}

/**
 * Dividends and coupons broken down by holding, month, year, Role and
 * leverage. Where the money went afterwards isn't tracked: that is cash
 * management, in the net worth engine.
 */
export function dividendReport(replay: Replay, positions: PositionReport[], date: ISODate, scope?: Scope): DividendReport {
  const include = inScope(scope);
  const labels = new Map(positions.map((p) => [positionKey(p.accountId, p.symbol, p.sleeve), p]));
  const payments: IncomeRecord[] = replay.income
    .filter((p) => p.date <= date && include(p.accountId, p.sleeve))
    .map((p) => {
      const state = replay.positions.get(positionKey(p.accountId, p.symbol, p.sleeve));
      return { ...p, role: state?.role ?? 'Growth', leveraged: state?.leveraged ?? false };
    });

  const ttmStart = addDays(date, -365); // window is (ttmStart, date]
  const inTtm = (d: ISODate) => d > ttmStart;
  const historyStart = (firstHeld: ISODate) => [ttmStart, replay.cutoff, firstHeld].sort().at(-1)!;

  // First date each holding was held: the cut-off if opened then, else its first buy.
  const firstHeld = new Map<string, ISODate>();
  for (const f of replay.flows) {
    const key = positionKey(f.accountId, f.symbol, f.sleeve);
    if ((f.kind === 'BUY' || f.kind === 'TRANSFER IN') && !firstHeld.has(key)) firstHeld.set(key, f.date);
  }

  const byHolding: HoldingIncome[] = [];
  const keys = new Set([...payments.map((p) => positionKey(p.accountId, p.symbol, p.sleeve))]);
  for (const key of keys) {
    const mine = payments.filter((p) => positionKey(p.accountId, p.symbol, p.sleeve) === key);
    const first = mine[0]!;
    const report = labels.get(key);
    const state = replay.positions.get(key);
    const openedAtCutoff = state?.hasHoldingRow && !firstHeld.has(key);
    const start = historyStart(openedAtCutoff ? replay.cutoff : (firstHeld.get(key) ?? replay.cutoff));
    const days = Math.max(1, daysBetween(start, date));
    const ttmNetSgd = mine.filter((p) => inTtm(p.date)).reduce((a, p) => a.plus(p.netSgd), ZERO);
    const annualised = days < 365;
    const forwardAnnualSgd = report && !report.closed ? (annualised ? ttmNetSgd.mul(365).div(days) : ttmNetSgd) : ZERO;
    const last = mine.at(-1)!;
    byHolding.push({
      accountId: first.accountId,
      symbol: first.symbol,
      sleeve: first.sleeve,
      name: report?.name ?? state?.name ?? '',
      role: first.role,
      leveraged: first.leveraged,
      payments: mine.length,
      totalNetSgd: mine.reduce((a, p) => a.plus(p.netSgd), ZERO),
      totalTaxSgd: mine.reduce((a, p) => a.plus(p.taxSgd), ZERO),
      totalGrossSgd: mine.reduce((a, p) => a.plus(p.grossSgd), ZERO),
      ttmNetSgd,
      forwardAnnualSgd,
      annualised,
      yieldOnValue: report ? div(forwardAnnualSgd, report.marketValueSgd) : null,
      yieldOnCost: report ? div(forwardAnnualSgd, report.totalCostSgd) : null,
      lastPayment: { date: last.date, netSgd: last.netSgd },
    });
  }
  byHolding.sort((a, b) => b.ttmNetSgd.cmp(a.ttmNetSgd));

  const byMonth: Record<string, IncomeBucket> = {};
  const byYear: Record<string, IncomeBucket> = {};
  for (const p of payments) {
    bucket(byMonth, p.date.slice(0, 7), p);
    bucket(byYear, p.date.slice(0, 4), p);
  }

  const group = (pick: (h: { role: Role; leveraged: boolean }) => boolean): GroupIncome => {
    const hs = byHolding.filter(pick);
    const mv = positions.filter(pick).reduce((a, p) => a.plus(p.marketValueSgd), ZERO);
    const forward = hs.reduce((a, h) => a.plus(h.forwardAnnualSgd), ZERO);
    return {
      totalNetSgd: hs.reduce((a, h) => a.plus(h.totalNetSgd), ZERO),
      ttmNetSgd: hs.reduce((a, h) => a.plus(h.ttmNetSgd), ZERO),
      forwardAnnualSgd: forward,
      marketValueSgd: mv,
      yieldOnValue: div(forward, mv),
    };
  };
  const roles = new Set([...positions.map((p) => p.role), ...byHolding.map((h) => h.role)]);
  const byRole: Record<Role, GroupIncome> = {};
  for (const r of roles) byRole[r] = group((h) => h.role === r);

  return {
    date,
    payments,
    byHolding,
    byMonth,
    byYear,
    byRole,
    leveraged: group((h) => h.leveraged),
    notLeveraged: group((h) => !h.leveraged),
    totalNetSgd: byHolding.reduce((a, h) => a.plus(h.totalNetSgd), ZERO),
    totalTaxSgd: byHolding.reduce((a, h) => a.plus(h.totalTaxSgd), ZERO),
    ttmNetSgd: byHolding.reduce((a, h) => a.plus(h.ttmNetSgd), ZERO),
    forwardAnnualSgd: byHolding.reduce((a, h) => a.plus(h.forwardAnnualSgd), ZERO),
  };
}
