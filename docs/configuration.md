# 転送処理の構成と設定

## GAS プロジェクト

`src/Code.gs` と `src/Message.gs` を同じ GAS プロジェクトのスクリプトに置き、`src/appsscript.json` のマニフェストを使う。マニフェストは Gmail 拡張サービスを有効にし、メールの読取り・ラベル更新に `gmail.modify`、Discord への HTTP リクエストに `script.external_request` を指定する。メール単位でラベルを照合・更新できるため、Gmail 拡張サービスを採用した。 [Gmail 拡張サービス](https://developers.google.com/apps-script/advanced/gmail) · [Gmail API のメッセージ単位のラベル変更](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/modify) · [URL Fetch の権限](https://developers.google.com/apps-script/reference/url-fetch/url-fetch-app)

手動実行の関数と15分間隔の時間主導型トリガーには、同じ `forwardPendingMail` を指定する。トリガーの設定は試験環境と本番環境でそれぞれ行う。 [GAS のインストール型トリガー](https://developers.google.com/apps-script/guides/triggers/installable)

試験時の `inspectPendingMail` は、対象メールを投稿形式に整形して結果の件数と定型コードを記録する。診断では Discord 投稿と Gmail のラベル更新を行わない。 [整形エラーの切り分け](runbooks/verify-forwarding.md#整形エラーの切り分け)

## Script Properties

表の値は説明用。本人が GAS のプロジェクト設定へ実値を登録する。

| 設定名 | 内容 | 例 |
| --- | --- | --- |
| `DISCORD_WEBHOOK_URL` | 指定先の Discord Webhook URL。`discord.com` の HTTPS を使用 | `https://discord.com/api/webhooks/<ID>/<TOKEN>` |
| `ALLOWED_SENDERS` | 対象とする送信元の許可リスト。複数のアドレスはカンマ区切りを使う | `notice@example.test` |
| `START_AT` | 対象期間の開始日時。秒まで、タイムゾーンのオフセットか `Z` を付ける | `2026-12-15T09:00:00+09:00` |
| `PENDING_LABEL` | 「送信待ち」として使う既存の Gmail カスタムラベル名 | `送信待ち` |
| `SENT_LABEL` | 「送信済み」として使う別の既存の Gmail カスタムラベル名 | `送信済み` |

Gmail フィルタが付けるラベルと差出人条件を、`PENDING_LABEL` と `ALLOWED_SENDERS` に合わせる。M3 では試験専用のラベル・送信元・Webhook を用意し、受信側の Gmail と別のメールアカウントから架空メールを送る。作業権限と秘密情報の扱いは[作業ルール](../AGENTS.md#作業と権限)を参照する。 [GAS の Properties Service](https://developers.google.com/apps-script/guides/properties)

## 転送処理の判断と状態

- Gmail が受け付けた受信日時 `internalDate` と、メール単位のラベルで照合する。差出人は `From` の単独メールアドレスを使い、ローカル部は完全一致、ドメインは大文字小文字を区別せずに照合・表示する。下書き、送信メール、迷惑メール、ごみ箱は対象外とする。 [Gmail API のメッセージ](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages)
- テキスト本文を優先し、HTML 本文しかない場合は本文のテキストを抽出する。Gmail API の Base64URL は標準 Base64 に正規化してデコードする。本文データがバイト列で渡された場合は、バイト値を検査して使用する。投稿上限は UTF-16 のコード単位で保守的に数え、絵文字のサロゲートペアを途中で切らない。極端に長い件名は、ほかの表示項目と本文の容量を確保するため短縮する。 [Gmail API の MIME パート本文](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages.attachments)
- Discord に `wait=true` で投稿し、HTTP 200 と投稿 ID を確認してから Gmail のラベルを更新する。HTTP 429 を受けた実行は中断し、再開可能時刻を内部設定 `DISCORD_RETRY_UNTIL_MS` に保持する。実行ログには件数と処理段階・定型エラー・取得できた HTTP 状態を記録する。 [Discord Webhook](https://docs.discord.com/developers/resources/webhook#execute-webhook) · [Discord のレート制限](https://docs.discord.com/developers/topics/rate-limits)
- 429 の `failures[].rateLimit` には `scope`（`user`・`global`・`shared`・`unknown`）、`retryAfterSeconds`（有効な応答値がなければ `null`）、`retryUntilMs`（計算した再開時刻）を記録する。待機中の `rate_limit_wait` には保存済みの `retryUntilMs` を出す。記録対象はこの定型情報に限る。

運用時の合意事項は[初回 MVP の要件](requirements.md)、試験と運用開始の条件は[開発計画](mvp-plan.md)を参照する。
