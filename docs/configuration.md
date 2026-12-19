# 転送処理の構成と設定

## GAS プロジェクト

反映するコミットの `src/` にあるスクリプトを同じ GAS プロジェクトに置き、`src/appsscript.json` のマニフェストを使う。TASK-013 を含む版のスクリプトは `Code.gs`、`Message.gs`、`Notification.gs`。マニフェストは Gmail 拡張サービスを有効にし、メールの読取り・ラベル更新に `gmail.modify`、外部サービスへの HTTP リクエストに `script.external_request` を指定する。 [Gmail 拡張サービス](https://developers.google.com/apps-script/advanced/gmail) · [Gmail API のメッセージ単位のラベル変更](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/modify) · [URL Fetch の権限](https://developers.google.com/apps-script/reference/url-fetch/url-fetch-app)

手動実行の関数と15分間隔の時間主導型トリガーには、同じ `forwardPendingMail` を指定する。トリガーの設定は試験環境と本番環境でそれぞれ行う。 [GAS のインストール型トリガー](https://developers.google.com/apps-script/guides/triggers/installable)

メールによる最終通知には `MailApp` を使う。マニフェストに追加した送信権限 `script.send_mail` は、反映後にトリガーの作成者が GAS エディタから手動実行して承認する。 [MailApp の送信と権限](https://developers.google.com/apps-script/reference/mail/mail-app)

試験時の `inspectPendingMail` は、対象メールを投稿形式に整形して結果の件数と定型コードを記録する。診断では Discord 投稿と Gmail のラベル更新を行わない。 [整形エラーの切り分け](runbooks/verify-forwarding.md#整形エラーの切り分け)

## Script Properties

表の値は説明用。本人が GAS のプロジェクト設定へ実値を登録する。

| 設定名 | 内容 | 例 |
| --- | --- | --- |
| `DISCORD_WEBHOOK_URL` | 直接投稿時に必須。指定先の Discord Webhook URL。`discord.com` の HTTPS を使用 | `https://discord.com/api/webhooks/<ID>/<TOKEN>` |
| `DISCORD_RELAY_URL` | 中継試験で使用する Worker の HTTPS URL。パス・クエリなしで登録 | `https://gmail-notifier-relay-test.<SUBDOMAIN>.workers.dev` |
| `DISCORD_RELAY_TOKEN` | 中継試験で Worker と共有する認証トークン。`openssl rand -hex 32` で生成した小文字16進数64桁 | Worker の同名 Secret と同じ値 |
| `NTFY_TOPIC_URL` | 中継試験で転送失敗を通知する非公開 ntfy トピックの HTTPS URL。サーバーのルートにトピック名を付ける | `https://ntfy.example.test/relay-trial` |
| `NTFY_ACCESS_TOKEN` | `39c6760` の中継経路で ntfy 通知を有効にする場合に必須。上記トピックに送信できるアクセストークン | 本人が試験 GAS へ直接入力 |
| `NTFY_ENVIRONMENT` | 通知に表示する環境。任意で、未設定なら `test` | `test`、`main`、`general` |
| `FALLBACK_EMAIL_TO` | 障害通知の宛先メールアドレス。監視対象の Gmail アカウントとは別のアカウントのアドレスを1件設定。空欄ではメール通知は無効 | 本人が試験 GAS へ直接入力 |
| `DISCORD_MENTION_USER_ID` | 任意。投稿の先頭でメンションする本人1人の Discord ユーザー ID。アカウント名やメンション記号を含めず、数字の ID を入力する | `123456789012345678`（架空値） |
| `ALLOWED_SENDERS` | 対象とする送信元の許可リスト。複数のアドレスはカンマ区切りを使う | `notice@example.test` |
| `START_AT` | 対象期間の開始日時。秒まで、タイムゾーンのオフセットか `Z` を付ける | `2026-12-15T09:00:00+09:00` |
| `PENDING_LABEL` | 「送信待ち」として使う既存の Gmail カスタムラベル名 | `送信待ち` |
| `SENT_LABEL` | 「送信済み」として使う別の既存の Gmail カスタムラベル名 | `送信済み` |

Gmail フィルタが付けるラベルと差出人条件を、`PENDING_LABEL` と `ALLOWED_SENDERS` に合わせる。M3 では試験専用のラベル・送信元・Webhook を用意し、受信側の Gmail と別のメールアカウントから架空メールを送る。作業権限と秘密情報の扱いは[作業ルール](../AGENTS.md#作業と権限)を参照する。 [GAS の Properties Service](https://developers.google.com/apps-script/guides/properties)

中継試験では `DISCORD_RELAY_URL` と `DISCORD_RELAY_TOKEN` を両方設定し、Webhook URL は Worker の Secret `DISCORD_WEBHOOK_URL` に置く。片方のみの登録や形式不一致は `INVALID_DISCORD_RELAY_CONFIG` で停止する。中継設定がある場合の送信先は Worker のみ。両方を外すと `DISCORD_WEBHOOK_URL` への直接投稿に戻る。

中継経路の `39c6760` では、ntfy 通知に `NTFY_TOPIC_URL` と `NTFY_ACCESS_TOKEN` が必要。URL だけを設定した状態で対象の転送障害を検知すると、`NTFY_INVALID_CONFIG` を記録し、ntfy に HTTP リクエストを送らずメールへの切替判定に進む。両方とも未設定の場合は ntfy とメールの障害通知を無効にする。通知の再送時刻と障害情報は GAS が `NTFY_FORWARDING_NOTICE` に保存する。 [結合試験の対象版と再開条件](mvp-plan.md#結合試験の対象版と再開条件) · [ntfy の認証](https://docs.ntfy.sh/publish/#authentication)

メールの最終通知では、GAS の実行ログに `fallback_email` と `FALLBACK_EMAIL_SENT`、`FALLBACK_EMAIL_FAILED`、`FALLBACK_EMAIL_INVALID_CONFIG` のいずれかを記録する。宛先は実行ログや通知状態に保存しない。`[GMAILNOTIFIERALERT]` は障害通知メールの固定件名マーカーで、GAS は件名にこのマーカーがあるメールを転送対象から除外する。 [メールによる最終通知の試験](runbooks/verify-forwarding.md#メールによる最終通知の試験)

ユーザー ID は Discord の「ユーザー設定」→「詳細設定」で開発者モードを有効にした後、自分のユーザーを右クリックして「ユーザー ID をコピー」で取得する。設定が空の場合はメンションなしで投稿し、不正な形式の場合は `INVALID_DISCORD_MENTION_USER_ID` で処理を止める。受け取る通知の種類は Discord と端末の通知設定に従う。 [Discord のユーザー ID の取得](https://support.discord.com/hc/en-us/articles/206346498-Where-can-I-find-my-User-Server-Message-ID) · [Discord のメンション許可設定](https://docs.discord.com/developers/resources/message#allowed-mentions-object)

## Worker の Datadog ログ設定

Worker の **Settings → Runtime variables and secrets** に、`DD_API_KEY` を **Secret** で登録すると Datadog US1 へログを送る。`DD_ENV` は通常変数で、試験は未設定または `test`、本番は `prod` を登録する。通常変数 `APP_VERSION` に反映した短縮コミット ID を入力する。`APP_VERSION` が空か小文字16進数7〜40桁の形式外の場合、ログの `version` を省略する。Datadog では `service:gmail-notifier-relay` と `env`、`version` で対象を絞り込む。 [Datadog の Logs API](https://docs.datadoghq.com/api/latest/logs/) · [Worker の Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

Datadog への送信に失敗した場合、Cloudflare の Workers Logs で `datadog_log_delivery` を確認する。試験 Worker ではカスタムログの保存を有効にし、リクエスト情報を含む Invocation Logs を無効にする。`relay/wrangler.toml` では `observability.logs` にこの設定を置く。 [ログ項目](mvp-plan.md#障害調査用ログの設計) · [Cloudflare Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)

## 転送処理の判断と状態

- 「送信待ち」の一覧は、Gmail API の `after:` に `START_AT` の1秒前を Unix 時刻の秒で渡して絞り込む。開始日時の境界に近い候補は、取得後の受信日時で判定する。検索の下限が Unix エポック以前の場合はラベルで一覧を取得する。 [Gmail API の日時検索](https://developers.google.com/workspace/gmail/api/guides/filtering)
- Gmail が受け付けた受信日時 `internalDate` と、メール単位のラベルで照合する。差出人は `From` の単独メールアドレスを使い、ローカル部は完全一致、ドメインは大文字小文字を区別せずに照合・表示する。下書き、送信メール、迷惑メール、ごみ箱は対象外とする。 [Gmail API のメッセージ](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages)
- テキスト本文を優先し、HTML 本文しかない場合は本文のテキストを抽出する。Gmail API の Base64URL は標準 Base64 に正規化してデコードする。本文データがバイト列で渡された場合は、バイト値を検査して使用する。投稿上限は UTF-16 のコード単位で保守的に数え、絵文字のサロゲートペアを途中で切らない。極端に長い件名は、ほかの表示項目と本文の容量を確保するため短縮する。 [Gmail API の MIME パート本文](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages.attachments)
- Discord に `wait=true` で投稿し、HTTP 200 と投稿 ID を確認してから Gmail のラベルを更新する。成功応答の `X-RateLimit-Remaining` が0の場合は、そのメールを送信済みにしたうえで、`X-RateLimit-Reset-After` に従って残りを保留する。HTTP 429 の場合は `Retry-After`、なければ JSON の `retry_after` を使って実行を中断する。いずれの待機も、適用できる秒数が取得できない場合は15分とし、再開可能時刻を `DISCORD_RETRY_UNTIL_MS` に保持する。既存の待機時刻も有効期間中は引き継ぐ。 [Discord Webhook](https://docs.discord.com/developers/resources/webhook#execute-webhook) · [Discord のレート制限](https://docs.discord.com/developers/topics/rate-limits)
- HTTP 401・403・404 を受けた Webhook は、同じ宛先への定期・手動の転送を停止し、対象メールを送信待ちに残す。停止状態は URL から内部で計算した識別子を使って保持する。正しい試験用または本番用 Webhook に戻す場合は対象のプロジェクトで URL を設定する。同じ URL の権限を修正した場合は、本人が GAS エディタで `resumeDiscordWebhook` を手動実行する。解除は対象の停止状態だけに作用し、投稿や待機期限の変更を行わない。

### 問題発生時の実行ログ

`skipped` は一覧取得後の条件判定で除外した件数。日時などの一覧検索条件で除外されたメールは集計の対象外とする。

`postAttempts` は Discord への送信試行数、`confirmedPosts` は Discord の投稿 ID を確認した数、`sent` は Gmail のラベル更新まで完了した数。`elapsedMs` は実行時間で、`failures` には処理段階・定型コード・HTTP 状態・件数を記録する。`confirmedPosts` が `sent` より多ければ、再実行前に Discord の投稿と Gmail のラベルを照合する。

| ログ | 判断と確認先 |
| --- | --- |
| `failures[].code` が `RATE_LIMITED` | 429 を受信した。`failures[].rateLimit` で `scope`、`responseFormat`、残り枠 `remaining`、`retrySource`、`retryAfterSeconds`、`retryUntilMs`、保存結果 `persisted` を確認する。情報を取得できない制限種別は `unknown`、秒数と残り枠は `null`。 |
| `status` が `discord_bucket_exhausted` | 最後の投稿が許可枠を使い切った。`rateLimit` で再開時刻、`confirmedPosts` と `sent` で投稿・ラベルの結果を見る。 |
| `status` が `rate_limit_wait` | `waitReason` は `http_429`、`bucket_exhausted`、または旧版から引き継いだ `unrecorded`。`retryInMs` は実行開始時点の残り時間。 |
| `WEBHOOK_BLOCKED` または `status` が `webhook_blocked` | 記録された HTTP 401・403・404 を確認し、試験用または本番用 Webhook の設定を直す。 |
| `RATE_LIMIT_STATE_FAILED` または `WEBHOOK_BLOCK_STATE_FAILED` | 保存に失敗した。該当プロジェクトのトリガーを外し、Discord の投稿と Gmail のラベルを照合してから復旧する。既に投稿を確認した件数は `confirmedPosts` に残る。 |

ログには定型情報を記録する。Webhook URL、内部識別子、差出人、件名、本文、HTTP 応答本文や生ヘッダーは記録しない。

運用時の合意事項は[要件](requirements.md)、試験と運用開始の条件は[開発計画](mvp-plan.md)を参照する。
