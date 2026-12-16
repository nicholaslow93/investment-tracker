// Made-up data only. No real holdings, accounts or people.
import { describe, expect, it } from 'vitest';
import { CURRENT_HOLDINGS_HEADERS, CLOSED_TRADES_HEADERS } from '@tracker/engine';
import { appendRunLog, failedRunLogRow, publicSummary, RUN_LOG_HEADERS, runLogRow, singaporeTimestamp, syncSheet, todayInSingapore, type SheetPort } from '../src/index.js';

type Values = (string | number)[][];

const ASSET_HEADERS = [
  'Account ID', 'Symbol', 'Name', 'Asset class', 'Exchange', 'Quote currency', 'Price source', 'Price ticker', 'ISIN',
  'Opening quantity', 'Opening avg cost', 'Cost currency', 'Opening total cost', 'As-of date', 'Notes', 'Lending LTV',
  'Role', 'Leveraged', 'Income before cut-off', 'Sleeve',
];
const TXN_HEADERS = ['Date', 'Account ID', 'Type', 'Symbol', 'Quantity', 'Price per unit', 'Cash amount', 'Fees', 'Currency', 'Trade value', 'Notes', 'Sleeve'];

/**
 * ACME (USD) 100 at 10.00, sell 40 at 12.00 on Tue 6 Jan; USD at 1.30 SGD.
 * WIDGET (SGD) 50 at 2.00 with no price on file.
 */
function tabs(): Record<string, Values> {
  return {
    'Accounts!A:Z': [
      ['Account ID', 'Platform', 'Owner', 'Base currency', 'Account type', 'Notes'],
      ['BRK-A', 'Example Broker', 'Owner 1', 'USD', 'Brokerage', ''],
    ],
    "'Asset Listing'!A:Z": [
      ASSET_HEADERS,
      ['BRK-A', 'ACME', 'Acme Corp', 'Stock', 'NASDAQ', 'USD', 'Market', 'ACME', '', '100', '10.00', 'USD', '1,000.00', '2026-01-02', '', '50%'],
      ['BRK-A', 'WIDGET', 'Widget Trust', 'Stock', 'SGX', 'SGD', 'Market', 'WIDGET', '', '50', '2.00', 'SGD', '100.00', '2026-01-02', '', '0%'],
    ],
    'Transactions!A:L': [TXN_HEADERS, ['2026-01-06', 'BRK-A', 'SELL', 'ACME', '40', '12.00', '', '0.00', 'USD', '', '', '']],
    'Prices!A:F': [
      ['Date', 'Symbol', 'Price per unit', 'Currency', 'Source', 'Notes'],
      ['2026-01-02', 'ACME', '10.00', 'USD', 'Test feed'],
      ['2026-01-06', 'ACME', '12.00', 'USD', 'Test feed'],
    ],
    'FX!A:E': [
      ['Date', 'Currency', 'Rate to SGD', 'Source', 'Notes'],
      ['2026-01-02', 'USD', '1.30', 'Test feed'],
    ],
    "'Current Holdings'!A1:Y1": [[...CURRENT_HOLDINGS_HEADERS]],
    "'Closed Trades'!A1:R1": [[...CLOSED_TRADES_HEADERS]],
  };
}

class FakeSheet implements SheetPort {
  reads: string[] = [];
  writes: { range: string; values: Values }[] = [];
  clears: string[] = [];
  appends: { range: string; values: Values }[] = [];
  failAppend = false;
  constructor(private readonly data: Record<string, Values>) {}
  async read(ranges: string[]) {
    this.reads.push(...ranges);
    return ranges.map((r) => this.data[r] ?? []);
  }
  async write(data: { range: string; values: Values }[]) {
    this.writes.push(...data);
  }
  async clear(ranges: string[]) {
    this.clears.push(...ranges);
  }
  async append(range: string, values: Values) {
    if (this.failAppend) throw new Error('Unable to parse range');
    this.appends.push({ range, values });
  }
}

const col = (h: string) => (CURRENT_HOLDINGS_HEADERS as readonly string[]).indexOf(h);

describe('sheet sync', () => {
  it('reads the ledger columns only, not the live price blocks or formula columns', async () => {
    const sheet = new FakeSheet(tabs());
    await syncSheet(sheet, { date: '2026-01-06', dryRun: true });
    expect(sheet.reads).toContain('Prices!A:F');
    expect(sheet.reads).toContain('FX!A:E');
    expect(sheet.reads).toContain('Transactions!A:L');
  });

  it('writes Current Holdings and Closed Trades below the headers and clears leftovers', async () => {
    const sheet = new FakeSheet(tabs());
    const r = await syncSheet(sheet, { date: '2026-01-06' });
    expect(r).toMatchObject({ wrote: true, blockedBy: null, holdingsRows: 2, closedTradeRows: 1, unpriced: ['BRK-A WIDGET'] });
    expect(sheet.writes.map((w) => w.range)).toEqual(["'Current Holdings'!A2:Y3", "'Closed Trades'!A2:R2"]);
    expect(sheet.clears).toEqual(["'Current Holdings'!A4:Y", "'Closed Trades'!A3:R"]);

    const [acme, widget] = sheet.writes[0]!.values;
    expect(acme![col('Symbol')]).toBe('ACME');
    expect(acme![col('Quantity')]).toBe(60); // 100 − 40
    expect(acme![col('Total cost (SGD)')]).toBe(780); // 60 × 10.00 × 1.30
    expect(acme![col('Market value (SGD)')]).toBe(936); // 60 × 12.00 × 1.30
    expect(acme![col('Unrealised P&L (SGD)')]).toBe(156); // 936 − 780
    expect(acme![col('Realised P&L (SGD)')]).toBe(104); // 40 × (12.00 − 10.00) × 1.30
    expect(acme![col('Lending value (SGD)')]).toBe(468); // 936 × 50%
    expect(acme![col('As of')]).toBe('2026-01-06');
    // No price: value columns stay blank rather than show cost as value.
    expect(widget![col('Symbol')]).toBe('WIDGET');
    expect(widget![col('Market value (SGD)')]).toBe('');

    const [sale] = sheet.writes[1]!.values;
    expect(sale!.slice(0, 3)).toEqual(['2026-01-06', 'BRK-A', 'ACME']);
    expect(sale![12]).toBe(80); // Realised P&L: 40 × 12.00 − 40 × 10.00
    expect(sale![13]).toBe(104); // in SGD at 1.30
  });

  it('with no closed trades, clears Closed Trades from row 2', async () => {
    const t = tabs();
    t['Transactions!A:L'] = [TXN_HEADERS];
    const sheet = new FakeSheet(t);
    await syncSheet(sheet, { date: '2026-01-06' });
    expect(sheet.writes.map((w) => w.range)).toEqual(["'Current Holdings'!A2:Y3"]);
    expect(sheet.clears).toContain("'Closed Trades'!A2:R");
  });

  it('a blank line in Transactions keeps each sale pointing at its real row', async () => {
    const t = tabs();
    t['Transactions!A:L'] = [TXN_HEADERS, [], t['Transactions!A:L']![1]!]; // the sale moves to row 3
    const sheet = new FakeSheet(t);
    await syncSheet(sheet, { date: '2026-01-06' });
    const [sale] = sheet.writes[1]!.values;
    expect(sale![17]).toBe(3); // Transactions row
  });

  it('a dry run writes nothing', async () => {
    const sheet = new FakeSheet(tabs());
    const r = await syncSheet(sheet, { date: '2026-01-06', dryRun: true });
    expect(r.wrote).toBe(false);
    expect(r.blockedBy).toBeNull();
    expect(sheet.writes).toEqual([]);
    expect(sheet.clears).toEqual([]);
  });

  it('writes nothing if an output header has drifted from the contract', async () => {
    const t = tabs();
    t["'Closed Trades'!A1:R1"] = [[...CLOSED_TRADES_HEADERS].reverse()];
    const sheet = new FakeSheet(t);
    const r = await syncSheet(sheet, { date: '2026-01-06' });
    expect(r.wrote).toBe(false);
    expect(r.blockedBy).toMatch(/Closed Trades headers/);
    expect(sheet.writes).toEqual([]);
  });

  it('writes nothing if the ledger has an error, so the tabs keep the last good run', async () => {
    const t = tabs();
    t['FX!A:E']!.push(['2026-01-05', 'USD', '1.31', '']); // no Source
    const sheet = new FakeSheet(t);
    const r = await syncSheet(sheet, { date: '2026-01-06' });
    expect(r.wrote).toBe(false);
    expect(r.blockedBy).toMatch(/1 error/);
    expect(r.issues.some((i) => i.severity === 'error' && /Source/.test(i.message))).toBe(true);
    expect(sheet.writes).toEqual([]);
  });

  it('dates "as of" by the Singapore calendar', () => {
    expect(todayInSingapore(new Date('2026-01-05T16:30:00Z'))).toBe('2026-01-06'); // 00:30 SGT
    expect(todayInSingapore(new Date('2026-01-05T15:30:00Z'))).toBe('2026-01-05'); // 23:30 SGT
  });
});

const logCol = (h: (typeof RUN_LOG_HEADERS)[number]) => RUN_LOG_HEADERS.indexOf(h);
const at = new Date('2026-01-05T23:45:00Z'); // 07:45 SGT on 6 Jan

describe('run log', () => {
  it('records a written run: counts, no amounts', async () => {
    const sheet = new FakeSheet(tabs());
    const r = await syncSheet(sheet, { date: '2026-01-06' });
    const row = runLogRow(r, { now: at, dryRun: false });
    expect(row).toEqual(['2026-01-06 07:45', '2026-01-06', 'Write', 'Written', 2, 1, 'BRK-A WIDGET', 0, 0, '']);
    expect(await appendRunLog(sheet, row)).toBeNull();
    expect(sheet.appends).toEqual([{ range: "'Run log'!A:J", values: [row] }]);
  });

  it('records a blocked run with the reason first', async () => {
    const t = tabs();
    t['FX!A:E']!.push(['2026-01-05', 'USD', '1.31', '']);
    const r = await syncSheet(new FakeSheet(t), { date: '2026-01-06' });
    const row = runLogRow(r, { now: at, dryRun: false });
    expect(row[logCol('Result')]).toBe('Blocked');
    expect(row[logCol('Errors')]).toBe(1);
    expect(String(row[logCol('Details')])).toMatch(/^1 error in the ledger.*; FX row 3: Missing Source/);
  });

  it('records a dry run as such', async () => {
    const r = await syncSheet(new FakeSheet(tabs()), { date: '2026-01-06', dryRun: true });
    const row = runLogRow(r, { now: at, dryRun: true });
    expect(row.slice(2, 4)).toEqual(['Dry run', 'Dry run']);
  });

  it('records a run that crashed, with the message', () => {
    const row = failedRunLogRow(new Error('Sheets API GET /values:batchGet failed: 403 PERMISSION_DENIED'), { now: at, dryRun: false, date: '2026-01-06' });
    expect(row[logCol('Result')]).toBe('Failed');
    expect(row[logCol('Details')]).toMatch(/403 PERMISSION_DENIED/);
  });

  it('keeps Details short', () => {
    const row = failedRunLogRow(new Error('x'.repeat(2000)), { now: at, dryRun: false, date: '2026-01-06' });
    expect(String(row[logCol('Details')]).length).toBe(500);
  });

  it("a Run log problem is reported, not thrown", async () => {
    const sheet = new FakeSheet(tabs());
    sheet.failAppend = true;
    expect(await appendRunLog(sheet, ['x'])).toMatch(/Run log tab: Unable to parse range/);
  });

  it('stamps runs in Singapore time', () => {
    expect(singaporeTimestamp(new Date('2026-01-05T16:05:00Z'))).toBe('2026-01-06 00:05');
  });
});

describe('public log line', () => {
  it('shows counts only: no symbols, accounts or issue text', async () => {
    const t = tabs();
    t['FX!A:E']!.push(['2026-01-05', 'USD', '1.31', '']);
    const r = await syncSheet(new FakeSheet(t), { date: '2026-01-06' });
    const line = publicSummary(r);
    expect(line).toBe('As of 2026-01-06: 2 holdings, 1 closed trades, 1 without a price, 1 errors, 0 warnings. Details: Run log tab.');
    expect(line).not.toMatch(/WIDGET|ACME|BRK-A|Source/);
  });
});
