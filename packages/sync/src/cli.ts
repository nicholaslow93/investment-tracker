/**
 * npm run sync -w @tracker/sync [-- --dry-run] [-- --date 2026-12-31]
 *
 * Needs SHEET_ID and a service account key (see .env.example). Every run,
 * including a failed one, adds a row to the Run log tab. Prints counts and
 * issues only, never amounts, so logs are safe to keep. Exits non-zero when
 * nothing was written for a reason other than a dry run, so a scheduled run
 * that didn't update the Sheet shows as failed.
 */
import { loadServiceAccountKey, serviceAccountTokens } from './google-auth.js';
import { appendRunLog, failedRunLogRow, runLogRow } from './run-log.js';
import { SheetsApi } from './sheets-api.js';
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

  try {
    const r = await syncSheet(sheet, { date, dryRun });
    console.log(`As of ${r.date}: ${r.holdingsRows} holdings, ${r.closedTradeRows} closed trades.`);
    if (r.unpriced.length) console.log(`No price on file: ${r.unpriced.join(', ')}`);
    for (const i of r.issues) console.log(`${i.severity.toUpperCase()} ${i.where}: ${i.message}`);
    const logProblem = await appendRunLog(sheet, runLogRow(r, { dryRun }));
    if (logProblem) console.warn(logProblem);
    if (r.wrote) console.log('Wrote Current Holdings and Closed Trades.');
    else if (r.blockedBy) {
      console.error(`Nothing written: ${r.blockedBy}`);
      return 1;
    } else console.log('Dry run: nothing written.');
    return 0;
  } catch (e) {
    const logProblem = await appendRunLog(sheet, failedRunLogRow(e, { dryRun, date }));
    if (logProblem) console.warn(logProblem);
    throw e;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  },
);
