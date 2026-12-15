/**
 * 統合ボードの iCal 同期（15分ごと）と、朝8:30の「本日のチェックイン」メール（Apps Script「minpaku-inbound」に追加するファイル）
 *
 * 1) 同期：GitHub Actions の定期実行（schedule）は混雑時に間引かれ、1日数回しか動かないことがあるため、
 *    Apps Script の時間トリガーから同期の口（/api/cron）を直接呼ぶ。GitHub の定期実行は予備として残す。
 *    ボード側で同時実行を防いでいるので、両方から呼ばれても予約は二重にならない（片方は「見送り」で返る）。
 * 3) 清掃のLINE：同じ時間帯に /api/line/morning を呼ぶ（平日・清掃が外注の部屋・二重送信の防止はボード側）。
 * 2) 朝のメール：同期のあと、日本時間で 8:30〜12:00 の間に、その日まだ送っていなければ
 *    「本日のチェックイン」（清掃不要の物件を除く・メモの本文つき）を MORNING_MAIL.TO に送る（毎日・土日も）。
 *    15分ごとのトリガーに乗せているので、届くのは 8:30〜8:45 ごろ。送った日はスクリプト プロパティに記録し二重に送らない。
 *
 * 設定（最初の1回だけ・PCで keitaro@ のアカウントで）：
 *   1. このファイルを minpaku-inbound に追加して保存する。
 *   2. エディタで setupIcalSyncTrigger を1回だけ実行する（初回は権限の承認が出る。メール送信の権限も含む）。
 *   3. runIcalSync を1回手で実行し、実行ログに「同期OK」と出ることを確かめる。
 *   4. testMorningMail を1回手で実行し、MORNING_MAIL.TO にメールが届くことを確かめる（件名の頭に【テスト】）。
 *   ※ 秘密鍵は コード.gs の INBOUND_SECRET を使うので、新しく設定するものは無い。
 */
const ICAL_SYNC = {
  BASE: "https://minpaku-board.vercel.app",
};
const MORNING_MAIL = {
  TO: "minpaku@fly-arts.com",
  FROM_HHMM: 830,   // この時刻（日本時間）以降の最初の実行で送る
  UNTIL_HHMM: 1200, // この時刻を過ぎたらその日は送らない（朝の連絡として遅すぎるため）
};

// 秘密鍵は既存の コード.gs の定数 INBOUND_SECRET をそのまま使う（ここでは再定義しない。ボードは CRON_SECRET と INBOUND_SECRET のどちらでも受け付ける）
function secret_() {
  if (typeof INBOUND_SECRET === "undefined" || !INBOUND_SECRET) throw new Error("コード.gs の定数 INBOUND_SECRET が見つかりません");
  return INBOUND_SECRET;
}

function runIcalSync() {
  let syncError = null;
  try {
    const res = UrlFetchApp.fetch(ICAL_SYNC.BASE + "/api/cron?secret=" + encodeURIComponent(secret_()), {
      method: "get",
      muteHttpExceptions: true,
    });
    const code = res.getResponseCode();
    const body = res.getContentText().slice(0, 500);
    if (code !== 200) syncError = new Error("同期の呼び出しに失敗 HTTP " + code + " " + body);
    else console.log("同期OK " + body);
  } catch (e) {
    syncError = e;
  }
  // 同期が失敗しても朝のメール・LINEは送る（ボードにある時点の内容で）
  let mailError = null;
  try { maybeSendMorningMail_(); } catch (e) { mailError = e; }
  maybeSendMorningLine_();
  if (syncError) throw syncError; // 失敗は実行履歴に「失敗」で残る
  if (mailError) throw mailError;
}

function maybeSendMorningMail_() {
  const now = new Date();
  const today = Utilities.formatDate(now, "Asia/Tokyo", "yyyy-MM-dd");
  const hhmm = Number(Utilities.formatDate(now, "Asia/Tokyo", "HHmm"));
  if (hhmm < MORNING_MAIL.FROM_HHMM || hhmm >= MORNING_MAIL.UNTIL_HHMM) return;
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty("MORNING_MAIL_SENT") === today) return;
  sendMorningMail_(today, "");
  props.setProperty("MORNING_MAIL_SENT", today);
}

function sendMorningMail_(date, subjectPrefix) {
  const res = UrlFetchApp.fetch(ICAL_SYNC.BASE + "/api/today?date=" + date + "&secret=" + encodeURIComponent(secret_()), {
    method: "get",
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new Error("本日のチェックインの取得に失敗 HTTP " + res.getResponseCode() + " " + res.getContentText().slice(0, 300));
  const data = JSON.parse(res.getContentText());
  MailApp.sendEmail({ to: MORNING_MAIL.TO, subject: subjectPrefix + data.mail.subject, body: data.mail.body });
  console.log("朝のメールを送信 " + data.mail.subject);
}

// 清掃のLINEグループへ（平日・清掃が外注の部屋だけ）。平日かどうか・二重送信の防止・0件の日は送らない、はボード側で判断する。
// 同じ時間帯（8:30〜12:00）に、その日まだ終わっていなければ呼ぶ。送れなかったら次の15分後にもう一度呼ぶ。
function maybeSendMorningLine_() {
  const now = new Date();
  const today = Utilities.formatDate(now, "Asia/Tokyo", "yyyy-MM-dd");
  const hhmm = Number(Utilities.formatDate(now, "Asia/Tokyo", "HHmm"));
  if (hhmm < MORNING_MAIL.FROM_HHMM || hhmm >= MORNING_MAIL.UNTIL_HHMM) return;
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty("MORNING_LINE_DONE") === today) return;
  const res = UrlFetchApp.fetch(ICAL_SYNC.BASE + "/api/line/morning?secret=" + encodeURIComponent(secret_()), {
    method: "get",
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  console.log("清掃LINE HTTP " + code + " " + res.getContentText().slice(0, 300));
  // 200＝送った／送る必要なし（土日・0件・送信済み）、409＝送り先のグループ未登録（LINEの設定前）。どちらもその日は終わり。
  if (code === 200 || code === 409) props.setProperty("MORNING_LINE_DONE", today);
}

// 設定確認用：今日の内容で【テスト】メールを1通送る（送信済みの記録は付けない）
function testMorningMail() {
  sendMorningMail_(Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy-MM-dd"), "【テスト】");
}

function setupIcalSyncTrigger() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === "runIcalSync")
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("runIcalSync").timeBased().everyMinutes(15).create();
}
