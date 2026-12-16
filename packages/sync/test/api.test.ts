// Fake HTTP only: nothing here talks to Google.
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SheetsApi, serviceAccountTokens, signedAssertion, SHEETS_SCOPE } from '../src/index.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const key = { client_email: 'sync@example-project.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };

type Call = { url: string; init: RequestInit };
function fakeFetch(respond: (call: Call) => unknown, status = 200) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    const call = { url: String(url), init };
    calls.push(call);
    const body = respond(call);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

describe('service account auth', () => {
  it('signs an RS256 assertion for the Sheets scope', () => {
    const jwt = signedAssertion(key, SHEETS_SCOPE, 1_000);
    const [h, c, s] = jwt.split('.');
    expect(JSON.parse(Buffer.from(h!, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(JSON.parse(Buffer.from(c!, 'base64url').toString())).toEqual({
      iss: key.client_email,
      scope: SHEETS_SCOPE,
      aud: 'https://oauth2.googleapis.com/token',
      iat: 1_000,
      exp: 4_600,
    });
    expect(createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, Buffer.from(s!, 'base64url'))).toBe(true);
  });

  it('exchanges it for a token and reuses the token until near expiry', async () => {
    let t = 0;
    const { fn, calls } = fakeFetch(() => ({ access_token: `tok${calls.length}`, expires_in: 3600 }));
    const token = serviceAccountTokens(key, SHEETS_SCOPE, fn, () => t);
    expect(await token()).toBe('tok1');
    t = 3_000_000; // 50 minutes on
    expect(await token()).toBe('tok1');
    t = 3_560_000; // under a minute left
    expect(await token()).toBe('tok2');
    const form = new URLSearchParams(String(calls[0]!.init.body));
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    expect(form.get('assertion')?.split('.')).toHaveLength(3);
  });

  it('reports a refused token request', async () => {
    const { fn } = fakeFetch(() => 'invalid_grant', 400);
    await expect(serviceAccountTokens(key, SHEETS_SCOPE, fn)()).rejects.toThrow(/400 invalid_grant/);
  });
});

describe('Sheets API client', () => {
  const token = async () => 'tok';

  it('reads formatted values for several ranges in one call', async () => {
    const { fn, calls } = fakeFetch(() => ({ valueRanges: [{ values: [['a']] }, {}] }));
    const api = new SheetsApi('SHEET', token, fn);
    expect(await api.read(['Prices!A:F', "'Asset Listing'!A:Z"])).toEqual([[['a']], []]);
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe('/v4/spreadsheets/SHEET/values:batchGet');
    expect(url.searchParams.getAll('ranges')).toEqual(['Prices!A:F', "'Asset Listing'!A:Z"]);
    expect(url.searchParams.get('valueRenderOption')).toBe('FORMATTED_VALUE');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer tok');
  });

  it('writes raw values so numbers stay numbers and text stays text', async () => {
    const { fn, calls } = fakeFetch(() => ({}));
    await new SheetsApi('SHEET', token, fn).write([{ range: 'X!A2:B2', values: [['700', 1.5]] }]);
    expect(calls[0]!.url).toMatch(/values:batchUpdate$/);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ valueInputOption: 'RAW', data: [{ range: 'X!A2:B2', values: [['700', 1.5]] }] });
  });

  it('appends raw rows after the table', async () => {
    const { fn, calls } = fakeFetch(() => ({}));
    await new SheetsApi('SHEET', token, fn).append("'Run log'!A:J", [['a', 1]]);
    const url = new URL(calls[0]!.url);
    expect(decodeURIComponent(url.pathname)).toBe("/v4/spreadsheets/SHEET/values/'Run log'!A:J:append");
    expect(url.searchParams.get('valueInputOption')).toBe('RAW');
    expect(url.searchParams.get('insertDataOption')).toBe('INSERT_ROWS');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ values: [['a', 1]] });
  });

  it('skips empty writes and clears, and surfaces API errors', async () => {
    const { fn, calls } = fakeFetch(() => 'PERMISSION_DENIED', 403);
    const api = new SheetsApi('SHEET', token, fn);
    await api.write([]);
    await api.clear([]);
    expect(calls).toHaveLength(0);
    await expect(api.clear(['X!A2:B'])).rejects.toThrow(/403 PERMISSION_DENIED/);
  });
});

describe('key loading', () => {
  it("doesn't echo any part of a malformed key", async () => {
    const { loadServiceAccountKey } = await import('../src/index.js');
    const raw = '{"private_key": "-----BEGIN PRIVATE KEY-----SECRETBITS';
    await expect(loadServiceAccountKey({ GOOGLE_SERVICE_ACCOUNT_JSON: raw })).rejects.toThrow(/^The service account key is not valid JSON/);
    await loadServiceAccountKey({ GOOGLE_SERVICE_ACCOUNT_JSON: raw }).catch((e: Error) => expect(e.message).not.toMatch(/SECRET|PRIVATE/));
  });
});
