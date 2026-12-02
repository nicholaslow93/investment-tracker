/**
 * Investment tracker: daily FX snapshot.
 *
 * The FX tab has a live block (columns H:I): the currencies held, and
 * GOOGLEFINANCE's live rate to SGD for each. Live formulas change all day and
 * keep no history, so once each weekday this copies them into the dated log
 * (columns A:E) as fixed values. The tracker reads only the log.
 *
 * Install once:
 *   1. In the Sheet: Extensions > Apps Script. Paste this file over the empty
 *      code, and save.
 *   2. Choose installDailyTrigger in the function list and press Run. Allow
 *      access when asked (it only touches this spreadsheet).
 * It then runs every day at about 7am Singapore time; weekends are skipped.
 * To take a snapshot straight away, run snapshotFx.
 */

const FX_SHEET = 'FX';
const TIME_ZONE = 'Asia/Singapore';
const LIVE_RANGE = 'H2:I40';
const SOURCE = 'GOOGLEFINANCE';

function snapshotFx() {
  const now = new Date();
  const weekday = Number(Utilities.formatDate(now, TIME_ZONE, 'u')); // 1 = Mon … 7 = Sun
  if (weekday >= 6) return;
  const today = Utilities.formatDate(now, TIME_ZONE, 'yyyy-MM-dd');

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(FX_SHEET);
  const live = sheet
    .getRange(LIVE_RANGE)
    .getValues()
    .filter(([ccy, rate]) => ccy && typeof rate === 'number' && rate > 0);

  // The log is columns A:E; find its last filled row and what today already has.
  const log = sheet.getRange('A2:B' + sheet.getMaxRows()).getValues();
  let filled = 0;
  const done = new Set();
  log.forEach(([date, ccy], i) => {
    if (date === '' && ccy === '') return;
    filled = i + 1;
    const d = date instanceof Date ? Utilities.formatDate(date, TIME_ZONE, 'yyyy-MM-dd') : String(date);
    if (d === today) done.add(String(ccy));
  });

  const rows = live
    .filter(([ccy]) => !done.has(String(ccy)))
    .map(([ccy, rate]) => [today, String(ccy), rate, SOURCE, 'Daily snapshot']);
  if (rows.length === 0) return;
  sheet.getRange(filled + 2, 1, rows.length, 5).setValues(rows);
}

function installDailyTrigger() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'snapshotFx')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('snapshotFx').timeBased().everyDays(1).atHour(7).inTimezone(TIME_ZONE).create();
  snapshotFx();
}
