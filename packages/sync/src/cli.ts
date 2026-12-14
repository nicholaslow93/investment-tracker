/**
 * npm run sync -w @tracker/sync [-- --dry-run] [-- --date 2026-12-31]
 *
 * Needs SHEET_ID and a service account key (see .env.example). Prints counts
 * and issues only, never amounts, so logs are safe to keep.
 */
import { loadServiceAccountKey, serviceAccountTokens } from './google-auth.js';
import { SheetsApi } from './sheets-api.js';
import { syncSheet, todayInSingapore } from './sync.js';

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const dateArg = args[args.indexOf('--date') + 1];
  const date = args.includes('--date') ? dateArg : todayInSingapore();
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`--date needs YYYY-MM-DD, got ${dateArg ?? 'nothing'}`);

  const sheetId = process.env.SHEET_ID;
  if (!sheetId) throw new Error('Set SHEET_ID to the ledger Sheet ID');
  const sheet = new SheetsApi(sheetId, serviceAccountTokens(await loadServiceAccountKey()));

  const r = await syncSheet(sheet, { date, dryRun });
  console.log(`As of ${r.date}: ${r.holdingsRows} holdings, ${r.closedTradeRows} closed trades.`);
  if (r.unpriced.length) console.log(`No price on file: ${r.unpriced.join(', ')}`);
  for (const i of r.issues) console.log(`${i.severity.toUpperCase()} ${i.where}: ${i.message}`);
  if (r.wrote) console.log('Wrote Current Holdings and Closed Trades.');
  else if (r.blockedBy) {
    console.error(`Nothing written: ${r.blockedBy}`);
    process.exitCode = 1;
  } else console.log('Dry run: nothing written.');
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
