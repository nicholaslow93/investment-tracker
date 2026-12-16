import { createSign } from 'node:crypto';

/** The fields we use from a Google service account key file. */
export interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

const b64url = (s: string | Buffer) => Buffer.from(s).toString('base64url');

/** A signed JWT asking Google for an access token (service account flow, RS256). */
export function signedAssertion(key: ServiceAccountKey, scope: string, nowSeconds: number): string {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(
    JSON.stringify({
      iss: key.client_email,
      scope,
      aud: key.token_uri ?? DEFAULT_TOKEN_URI,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    }),
  );
  const signature = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(key.private_key);
  return `${header}.${claims}.${b64url(signature)}`;
}

/**
 * Returns a function that hands out an access token, fetching a new one when
 * the last is within a minute of expiring. The key never leaves this process
 * except as a signed assertion to Google's token endpoint.
 */
export function serviceAccountTokens(
  key: ServiceAccountKey,
  scope = SHEETS_SCOPE,
  fetchFn: typeof fetch = fetch,
  now: () => number = () => Date.now(),
): () => Promise<string> {
  let cached: { token: string; expiresAt: number } | null = null;
  return async () => {
    if (cached && cached.expiresAt - 60_000 > now()) return cached.token;
    const assertion = signedAssertion(key, scope, Math.floor(now() / 1000));
    const res = await fetchFn(key.token_uri ?? DEFAULT_TOKEN_URI, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    });
    if (!res.ok) throw new Error(`Google token request failed: ${res.status} ${await res.text()}`);
    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new Error('Google token response had no access_token');
    cached = { token: body.access_token, expiresAt: now() + (body.expires_in ?? 3600) * 1000 };
    return cached.token;
  };
}

/** Reads the key from GOOGLE_SERVICE_ACCOUNT_JSON (the JSON itself) or a file path in GOOGLE_APPLICATION_CREDENTIALS. */
export async function loadServiceAccountKey(env: NodeJS.ProcessEnv = process.env): Promise<ServiceAccountKey> {
  let raw = env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw && env.GOOGLE_APPLICATION_CREDENTIALS) {
    const { readFile } = await import('node:fs/promises');
    raw = await readFile(env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8');
  }
  if (!raw) throw new Error('Set GOOGLE_SERVICE_ACCOUNT_JSON (the key JSON) or GOOGLE_APPLICATION_CREDENTIALS (a path to it)');
  let key: Partial<ServiceAccountKey>;
  try {
    key = JSON.parse(raw) as Partial<ServiceAccountKey>;
  } catch {
    // Never echo the parser's message: it quotes part of the key.
    throw new Error('The service account key is not valid JSON. Paste the whole key file, braces included.');
  }
  if (!key.client_email || !key.private_key) throw new Error('Service account key is missing client_email or private_key');
  return { client_email: key.client_email, private_key: key.private_key, token_uri: key.token_uri };
}
