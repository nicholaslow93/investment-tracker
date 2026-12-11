/**
 * Investment tracker: daily snapshot of FX rates and market prices.
 *
 * Two live blocks in the Sheet use GOOGLEFINANCE:
 *   - FX tab, columns H:I: each currency held and its live rate to SGD.
 *   - Prices tab, columns H:O: each Market or CoinGecko holding, its
 *     GOOGLEFINANCE code, live price, price currency and last trade time.
 * Live formulas change all day and keep no history, so once a day this copies
 * them into the dated logs (FX!A:E and Prices!A:F) as fixed values. The
 * tracker reads only the logs, so past figures never change.
 *
 * Prices are dated by their own last trade (exchange date), so a US close
 * read at 7am Singapore time is logged under the US trading day it belongs
 * to; crypto has no trade time and is logged under today's Singapore date.
 * A date and symbol already in the log is never written twice.
 *
 * Install (or re-install after pasting a new version):
 *   1. In the Sheet: Extensions > Apps Script. Select all the code in the
 *      editor and delete it, paste this file, and save.
 *   2. Choose installDailyTrigger in the function list and press Run. Allow
 *      access when asked (it only touches this spreadsheet).
 * It then runs every day at about 7am Singapore time. FX is skipped at
 * weekends; prices are checked every day (crypto trades at weekends).
 * To take a snapshot straight away, run dailySnapshot.
 */

const TIME_ZONE = 'Asia/Singapore';

function dailySnapshot() {
  snapshotFx();
  snapshotPrices();
}

function snapshotFx() {
  const now = new Date();
  const weekday = Number(Utilities.formatDate(now, TIME_ZONE, 'u')); // 1 = Mon … 7 = Sun
  if (weekday >= 6) return;
  const today = Utilities.formatDate(now, TIME_ZONE, 'yyyy-MM-dd');
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('FX');
  const live = sheet
    .getRange('H2:I40')
    .getValues()
    .filter(([ccy, rate]) => ccy && typeof rate === 'number' && rate > 0)
    .map(([ccy, rate]) => ({ date: today, key: String(ccy), row: [today, String(ccy), rate, 'GOOGLEFINANCE', 'Daily snapshot'] }));
  appendNew(sheet, live, 5);
}

function snapshotPrices() {
  const today = Utilities.formatDate(new Date(), TIME_ZONE, 'yyyy-MM-dd');
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('Prices');
  const sheetZone = ss.getSpreadsheetTimeZone(); // trade times show the exchange's clock in this zone
  // H symbol, I price ticker, J quote currency, K asset class, L code, M price, N currency, O last trade
  const live = [];
  sheet.getRange('H2:O200').getValues().forEach(([symbol, , quoteCcy, , code, price, ccy, traded]) => {
    if (!symbol || typeof price !== 'number' || price <= 0) return;
    let date = today;
    if (traded instanceof Date) date = Utilities.formatDate(traded, sheetZone, 'yyyy-MM-dd');
    else if (typeof traded === 'number' && traded > 0) date = serialToDate(traded);
    let currency = String(ccy || quoteCcy);
    let value = price;
    if (currency === 'GBX') { currency = 'GBP'; value = price / 100; } // London pence
    live.push({ date, key: String(symbol), row: [date, String(symbol), value, currency, 'GOOGLEFINANCE', 'Daily snapshot (' + code + ')'] });
  });
  appendNew(sheet, live, 6);
}

/** Writes rows whose date and key aren't in the log (columns A:B) yet, after its last filled row. */
function appendNew(sheet, items, width) {
  const log = sheet.getRange('A2:B' + sheet.getMaxRows()).getValues();
  let filled = 0;
  const seen = new Set();
  log.forEach(([date, key], i) => {
    if (date === '' && key === '') return;
    filled = i + 1;
    const d = date instanceof Date ? Utilities.formatDate(date, TIME_ZONE, 'yyyy-MM-dd') : String(date);
    seen.add(d + '|' + String(key));
  });
  const rows = items.filter((it) => !seen.has(it.date + '|' + it.key)).map((it) => it.row);
  if (rows.length === 0) return;
  sheet.getRange(filled + 2, 1, rows.length, width).setValues(rows);
}

/** Sheets date serial (days since 1899-12-30, local time of the exchange) to YYYY-MM-DD. */
function serialToDate(serial) {
  const ms = Math.floor(serial) * 86400000 + Date.UTC(1899, 11, 30);
  return Utilities.formatDate(new Date(ms), 'UTC', 'yyyy-MM-dd');
}

function installDailyTrigger() {
  ScriptApp.getProjectTriggers()
    .filter((t) => ['snapshotFx', 'snapshotPrices', 'dailySnapshot'].includes(t.getHandlerFunction()))
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('dailySnapshot').timeBased().everyDays(1).atHour(7).inTimezone(TIME_ZONE).create();
  dailySnapshot();
}
