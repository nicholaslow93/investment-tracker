import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useState } from 'react';
import { Dashboard } from './Dashboard';
import { loadDashboard, NoAccessError } from './data';
import { demoData } from './demo';
import { makeClient } from './supabase';
import type { DashboardData } from './types';

const isDemo = new URLSearchParams(window.location.search).has('demo');

function Login({ db }: { db: SupabaseClient }) {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [message, setMessage] = useState('');

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setState('sending');
    // shouldCreateUser: false — only people already added in Supabase can sign in.
    const { error } = await db.auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: false, emailRedirectTo: window.location.origin } });
    if (error) {
      setState('error');
      setMessage(/signups not allowed|not found|otp_disabled/i.test(error.message) ? "This email isn't set up for the tracker." : error.message);
    } else setState('sent');
  };

  return (
    <div className="center">
      <form className="login card" onSubmit={send}>
        <h1>Portfolio</h1>
        {state === 'sent' ? (
          <p>Check your email for a sign-in link. Open it on this device.</p>
        ) : (
          <>
            <label htmlFor="email">Email</label>
            <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            <button type="submit" disabled={state === 'sending'}>
              {state === 'sending' ? 'Sending…' : 'Email me a sign-in link'}
            </button>
            {state === 'error' && <p className="error">{message}</p>}
          </>
        )}
      </form>
    </div>
  );
}

function Signed({ db, session }: { db: SupabaseClient; session: Session }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    loadDashboard(db)
      .then(setData)
      .catch((e: unknown) =>
        setError(e instanceof NoAccessError ? `Signed in as ${session.user.email}, but this account can't see any portfolio data.` : e instanceof Error ? e.message : String(e)),
      );
  }, [db, session]);
  const signOut = () => void db.auth.signOut();
  if (error)
    return (
      <div className="center">
        <div className="card login">
          <p className="error">{error}</p>
          <button className="ghost" onClick={signOut}>
            Sign out
          </button>
        </div>
      </div>
    );
  if (!data) return <div className="center muted">Loading…</div>;
  return <Dashboard data={data} demo={false} onSignOut={signOut} />;
}

export function App() {
  const [db] = useState(() => (isDemo ? null : makeClient()));
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    if (!db) return;
    void db.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = db.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, [db]);

  if (isDemo) return <Dashboard data={demoData()} demo />;
  if (!db)
    return (
      <div className="center">
        <div className="card login">
          <p>The app isn't connected to a database yet: set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.</p>
          <p>
            <a href="?demo">See it with made-up data</a>
          </p>
        </div>
      </div>
    );
  if (session === undefined) return <div className="center muted">Loading…</div>;
  return session ? <Signed db={db} session={session} /> : <Login db={db} />;
}
