import type { PublishPayload } from './db-payload.js';

/** Where the database is and the key the sync writes with. Both come from secrets, never the repo. */
export interface SupabaseConfig {
  url: string;
  secretKey: string;
}

/** Null when the database isn't set up yet: the sync then updates the Sheet only. */
export function loadSupabaseConfig(env: NodeJS.ProcessEnv = process.env): SupabaseConfig | null {
  const url = env.SUPABASE_URL?.trim();
  const secretKey = env.SUPABASE_SECRET_KEY?.trim();
  if (!url && !secretKey) return null;
  if (!url || !secretKey) throw new Error('Set both SUPABASE_URL and SUPABASE_SECRET_KEY, or neither');
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(url)) throw new Error('SUPABASE_URL should look like https://<project>.supabase.co');
  return { url: url.replace(/\/$/, ''), secretKey };
}

/** The sync's only database call: publish one run, in one transaction. */
export async function publishRun(config: SupabaseConfig, payload: PublishPayload, fetchFn: typeof fetch = fetch): Promise<void> {
  // New-style secret keys (sb_secret_...) go in apikey only; the older
  // service_role JWT goes in both headers.
  const headers: Record<string, string> = { apikey: config.secretKey, 'content-type': 'application/json' };
  if (!config.secretKey.startsWith('sb_')) headers.authorization = `Bearer ${config.secretKey}`;
  const res = await fetchFn(`${config.url}/rest/v1/rpc/publish_run`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ p: payload }),
  });
  if (!res.ok) throw new Error(`Database update failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
}
