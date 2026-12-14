/**
 * 統合ボードの iCal 同期を15分ごとに呼ぶ（Apps Script「minpaku-inbound」に追加するファイル）
 *
 * 目的：GitHub Actions の定期実行（schedule）は混雑時に間引かれ、1日数回しか動かないことがあるため、
 *       Apps Script の時間トリガーから同期の口（/api/cron）を直接呼ぶ。GitHub の定期実行は予備として残す。
 *       ボード側で同時実行を防いでいるので、両方から呼ばれても予約は二重にならない（片方は「見送り」で返る）。
 *
 * 設定（最初の1回だけ・PCで keitaro@ のアカウントで）：
 *   1. このファイルを minpaku-inbound に追加して保存する。
 *   2. 「プロジェクトの設定」→「スクリプト プロパティ」に CRON_SECRET を追加する
 *      （値は Vercel の環境変数 CRON_SECRET と同じ。コードには書かない）。
 *   3. エディタで setupIcalSyncTrigger を1回だけ実行する（初回は権限の承認が出る）。
 *   4. runIcalSync を1回手で実行し、実行ログに「同期OK」と出ることを確かめる。
 */
const ICAL_SYNC = {
  URL: "https://minpaku-board.vercel.app/api/cron",
};

function runIcalSync() {
  const secret = PropertiesService.getScriptProperties().getProperty("CRON_SECRET");
  if (!secret) throw new Error("スクリプト プロパティ CRON_SECRET が未設定です");
  const res = UrlFetchApp.fetch(ICAL_SYNC.URL + "?secret=" + encodeURIComponent(secret), {
    method: "get",
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  const body = res.getContentText().slice(0, 500);
  if (code !== 200) throw new Error("同期の呼び出しに失敗 HTTP " + code + " " + body); // 失敗は実行履歴に「失敗」で残る
  console.log("同期OK " + body);
}

function setupIcalSyncTrigger() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === "runIcalSync")
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("runIcalSync").timeBased().everyMinutes(15).create();
}
