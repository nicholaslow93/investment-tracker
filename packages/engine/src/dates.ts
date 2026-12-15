import type { ISODate } from './types.js';

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function isISODate(s: string): boolean {
  if (!ISO.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function toDate(d: ISODate): Date {
  return new Date(`${d}T00:00:00Z`);
}

function fromDate(d: Date): ISODate {
  return d.toISOString().slice(0, 10);
}

export function addDays(d: ISODate, n: number): ISODate {
  const x = toDate(d);
  x.setUTCDate(x.getUTCDate() + n);
  return fromDate(x);
}

/** Same day n months earlier/later, clamped to month end (31 Mar - 1M = 28/29 Feb). */
export function addMonths(d: ISODate, n: number): ISODate {
  const x = toDate(d);
  const day = x.getUTCDate();
  x.setUTCDate(1);
  x.setUTCMonth(x.getUTCMonth() + n);
  const lastDay = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate();
  x.setUTCDate(Math.min(day, lastDay));
  return fromDate(x);
}

export function daysBetween(from: ISODate, to: ISODate): number {
  return Math.round((toDate(to).getTime() - toDate(from).getTime()) / 86_400_000);
}

/** Every date from `from` to `to`, both included. */
export function dateRange(from: ISODate, to: ISODate): ISODate[] {
  const out: ISODate[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Saturday or Sunday. */
export function isWeekend(d: ISODate): boolean {
  const day = toDate(d).getUTCDay();
  return day === 0 || day === 6;
}

/** `d` itself if a weekday, else the Friday before. */
export function lastWeekday(d: ISODate): ISODate {
  let x = d;
  while (isWeekend(x)) x = addDays(x, -1);
  return x;
}
