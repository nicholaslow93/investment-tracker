import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * The browser client. It uses the publishable (anon) key, which is safe to
 * ship: row-level security lets a signed-in user read only if their email is
 * on app_user, and nobody can write. The secret key never comes near the app.
 */
export function makeClient(): SupabaseClient | null {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
  if (!url || !key) return null;
  if (key.startsWith('sb_secret_')) throw new Error('VITE_SUPABASE_PUBLISHABLE_KEY is a secret key. Use the publishable key: the secret key must never be in the app.');
  return createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
}
