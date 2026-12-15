// 定時の呼び出し（GitHub Actions・Apps Script）用の秘密鍵の確認。
// CRON_SECRET（GitHub Actions）と INBOUND_SECRET（Apps Script「minpaku-inbound」が既に持っている定数）のどちらでも通す。
export function okJobSecret(s) {
  if (!s) return false;
  const keys = [process.env.CRON_SECRET, process.env.INBOUND_SECRET].filter(Boolean);
  return keys.includes(s);
}
