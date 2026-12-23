# 統合ボード × Claude（MCP）田村さんの作業手順（R-20261209-3 ③）

ブランチ `claude/R-20261209-3-mcp` を main に入れる**前に** 1〜2、入れた**後に** 3〜4 を行います。

## 1. Google Cloud：OAuth クライアントを作る（10分）
1. https://console.cloud.google.com/ で taft.co.jp の組織のプロジェクトを選ぶ（無ければ新規作成）。
2. 「API とサービス」→「OAuth 同意画面」：ユーザーの種類は **内部**（taft.co.jp だけが使える）。アプリ名「民泊ボード（Claude接続）」、スコープは `openid` と `email` だけ。
3. 「認証情報」→「認証情報を作成」→「OAuth クライアント ID」→ 種類 **ウェブ アプリケーション**。
4. 承認済みのリダイレクト URI：
   - `https://minpaku-board.vercel.app/api/oauth/google/callback`
   - （プレビューで試すとき）`https://<プレビューのURL>/api/oauth/google/callback`
5. 出てきた **クライアント ID** と **クライアント シークレット** を控える（シークレットはチャット・依頼箱に貼らない）。

## 2. Vercel：環境変数を入れる（5分）
Project → Settings → Environment Variables（Production と Preview の両方）：

| 名前 | 値 |
|---|---|
| GOOGLE_CLIENT_ID | 1 のクライアント ID |
| GOOGLE_CLIENT_SECRET | 1 のクライアント シークレット |
| MCP_ALLOWED_EMAIL | tamura@taft.co.jp |
| MCP_TOKEN_SECRET | 32文字以上のランダムな文字列（例：PCで `openssl rand -hex 32`） |
| MCP_BASE_URL（本番だけ・必須） | https://minpaku-board.vercel.app |

- MCP_BASE_URL は本番（Production）では必須。無いと本番の /api/mcp は 401、ログインの口は「まだ設定されていません」になる（Host の書き換えで別のURLを名乗らせないため）。
- MCP_ALLOWED_HD は入れなくてよい（既定で taft.co.jp を必須にしている）。
- 4つのどれかが無いと /api/mcp は 401、ログインの口は「まだ設定されていません」を返す（ボードの他の画面には影響しない）。

## 3. プレビューで確かめる（main に入れる前・完了条件3）
`BASE_URL=https://<プレビューのURL> bash scripts/check.sh` で A1〜A3・A7 を実URLで確認（統合ボードのチャットで実行役が行える）。
※ Vercel のプレビューに「Deployment Protection」が掛かっていると 401 が Vercel から返るので、そのときは本番の後で確認する。

## 4. Claude にコネクタを足す（main に入れた後・④）
1. claude.ai → 設定 →「コネクタ」→「カスタムコネクタを追加」。
2. URL：`https://minpaku-board.vercel.app/api/mcp`、名前「民泊ボード」。OAuth の欄は空のまま（自動登録）。
3. 「接続」→ Google のログイン画面で **tamura@taft.co.jp** を選ぶ → 接続済みになる。
4. 新しいチャットで「来週の予約一覧を見せて」「今週の駐車場は？」と聞き、4つの道具（予約一覧・駐車場・清掃とチェックイン・ダブルブッキング）が呼べることを確認。
5. 別のアカウント（個人の Gmail など）で接続すると「このアカウントでは接続できません」で止まることを確認。
6. スマホの Claude アプリでも、同じコネクタが使えるか確認（web で足したコネクタはスマホにも出る見込み。未確認）。

## 止め方
- すぐ止めたいとき：Vercel の環境変数 `MCP_ALLOWED_EMAIL` を消して再デプロイ → /api/mcp は全部 401。
- 発行済みのトークンを全部無効にしたいとき：`MCP_TOKEN_SECRET` を変えて再デプロイ（保存しているハッシュが合わなくなる）。
