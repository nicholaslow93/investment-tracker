/** The three Sheet operations the sync needs. Tests use an in-memory version. */
export interface SheetPort {
  /** Values for each range, as displayed in the Sheet (formatted strings). Trailing blanks are trimmed. */
  read(ranges: string[]): Promise<unknown[][][]>;
  /** Writes values as-is (numbers stay numbers, text stays text). Formatting is untouched. */
  write(data: { range: string; values: (string | number)[][] }[]): Promise<void>;
  clear(ranges: string[]): Promise<void>;
  /** Adds rows after the last row of the table at `range` (raw values). */
  append(range: string, values: (string | number)[][]): Promise<void>;
}

const BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

/** Google Sheets REST API v4, values endpoints only. */
export class SheetsApi implements SheetPort {
  constructor(
    private readonly spreadsheetId: string,
    private readonly token: () => Promise<string>,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  private async call(path: string, init: { method: string; body?: unknown }): Promise<unknown> {
    const res = await this.fetchFn(`${BASE}/${encodeURIComponent(this.spreadsheetId)}${path}`, {
      method: init.method,
      headers: { authorization: `Bearer ${await this.token()}`, 'content-type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    if (!res.ok) throw new Error(`Sheets API ${init.method} ${path.split('?')[0]} failed: ${res.status} ${await res.text()}`);
    return res.json();
  }

  async read(ranges: string[]): Promise<unknown[][][]> {
    const q = new URLSearchParams({ valueRenderOption: 'FORMATTED_VALUE', majorDimension: 'ROWS' });
    for (const r of ranges) q.append('ranges', r);
    const body = (await this.call(`/values:batchGet?${q}`, { method: 'GET' })) as { valueRanges?: { values?: unknown[][] }[] };
    const got = body.valueRanges ?? [];
    if (got.length !== ranges.length) throw new Error(`Asked for ${ranges.length} ranges, got ${got.length}`);
    return got.map((v) => v.values ?? []);
  }

  async write(data: { range: string; values: (string | number)[][] }[]): Promise<void> {
    if (data.length === 0) return;
    await this.call('/values:batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW', data } });
  }

  async clear(ranges: string[]): Promise<void> {
    if (ranges.length === 0) return;
    await this.call('/values:batchClear', { method: 'POST', body: { ranges } });
  }

  async append(range: string, values: (string | number)[][]): Promise<void> {
    if (values.length === 0) return;
    const q = new URLSearchParams({ valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
    await this.call(`/values/${encodeURIComponent(range)}:append?${q}`, { method: 'POST', body: { values } });
  }
}
