/**
 * npm run sync -w @tracker/sync [-- --dry-run] [-- --date 2026-12-31]
 *
 * Needs SHEET_ID and a service account key (see .env.example). Every run,
 * including a failed one, adds a row to the Run log tab, which has the detail.
 * The console prints counts only: the repo is public, so its Actions logs are
 * too, and they must never show symbols, accounts or amounts. Exits non-zero when
 * nothing was written for a reason other than a dry run, so a scheduled run
 * that didn't update the Sheet shows as failed.
 */
import { loadServiceAccountKey, serviceAccountTokens } from './google-auth.js';
import { publishPayload } from './db-payload.js';
import { appendRunLog, failedRunLogRow, publicSummary, runLogRow } from './run-log.js';
import { SheetsApi } from './sheets-api.js';
import { loadSupabaseConfig, publishRun } from './supabase.js';
import { syncSheet, todayInSingapore } from './sync.js';

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run') || process.env.SYNC_DRY_RUN === 'true';
  const dateArg = args.includes('--date') ? args[args.indexOf('--date') + 1] : process.env.SYNC_DATE || undefined;
  const date = dateArg ?? todayInSingapore();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Date must be YYYY-MM-DD, got ${date}`);

  const sheetId = process.env.SHEET_ID;
  if (!sheetId) throw new Error('Set SHEET_ID to the ledger Sheet ID');
  const sheet = new SheetsApi(sheetId, serviceAccountTokens(await loadServiceAccountKey()));
  const db = loadSupabaseConfig();

  try {
    const r = await syncSheet(sheet, { date, dryRun });
    console.log(publicSummary(r));

    // The database gets a run only once the Sheet has it, so the two never disagree.
    let note: string | undefined;
    let dbFailed = false;
    if (r.wrote && db) {
      try {
        const count = (k: 'error' | 'warning') => r.issues.filter((i) => i.severity === k).length;
        const { ledger, market, result } = r.computed;
        await publishRun(db, publishPayload(ledger, market, result, { errors: count('error'), warnings: count('warning') }));
        note = 'Database updated';
      } catch (e) {
        dbFailed = true;
        note = e instanceof Error ? e.message : String(e);
      }
    } else if (r.wrote) note = 'Database not set up: Sheet only';

    const logProblem = await appendRunLog(sheet, runLogRow(r, { dryRun, note }));
    if (logProblem) console.warn(PUBLIC_LOG_PROBLEM);
    if (r.wrote) {
      console.log('Wrote Current Holdings and Closed Trades.');
      console.log(dbFailed ? 'Database: update failed. The reason is in the Run log tab.' : db ? 'Database: updated.' : 'Database: not set up.');
      return dbFailed ? 1 : 0;
    }
    if (r.blockedBy) {
      console.error('Nothing written: blocked. The reason is in the Run log tab.');
      return 1;
    }
    console.log('Dry run: nothing written.');
    return 0;
  } catch (e) {
    const logProblem = await appendRunLog(sheet, failedRunLogRow(e, { dryRun, date }));
    if (logProblem) console.warn(PUBLIC_LOG_PROBLEM);
    throw new PublicError(logProblem ? 'Run failed, and the Run log tab could not be written either. Run it locally to see why.' : 'Run failed. The reason is in the Run log tab.');
  }
}

/** An error whose message is safe for a public log. */
class PublicError extends Error {}

const PUBLIC_LOG_PROBLEM = "Couldn't add this run to the Run log tab.";

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    // Setup errors (missing SHEET_ID or key) carry no ledger data; anything else is replaced by a PublicError above.
    console.error(e instanceof Error ? e.message : 'Run failed.');
    process.exitCode = 1;
  },
);
