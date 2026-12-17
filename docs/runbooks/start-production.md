# 本番の Gmail 転送を開始する

メイン用は、個人用 Gmail に届く Newberry Sound のメールと、本人だけが閲覧できる Discord の専用チャンネルを対象とする。反映版は[メイン側の実施記録](../mvp-plan.md#task-003--検証済みの版を本番に反映)で確認する。汎用 Gmail の作業は[汎用 Gmail の初回追加と版更新](#汎用-gmail-の初回追加と版更新)を参照する。 [要件](../requirements.md)

## 本番専用の投稿先と Gmail を準備

1. Discord に本番専用の非公開テキストチャンネルを用意する。チャンネルの閲覧権限と、サーバーオーナー・管理者権限を照合し、本人だけが閲覧できることを確認する。サーバー設定の「連携サービス」で、このチャンネルを投稿先とする本番 Webhook を作成する。URL は後でスクリプト プロパティに直接登録する。 [Discord の権限](https://support.discord.com/hc/en-us/articles/214836687-Discord-Roles-and-Permissions) · [Discord の連携サービス](https://support.discord.com/hc/en-us/articles/360045093012-Server-Integrations-Page)
2. 本番の受信用 Gmail で、送信待ち用と送信済み用のラベルを作る。名前の例は `GN-送信待ち` と `GN-送信済み`。既に本番専用のラベルを用意している場合は、その名前を手順全体で使う。
3. Gmail の検索オプションの「From」に、本人が既存メールで確認した Newberry Sound の送信元アドレス1件を入れる。送信待ちラベルを付けるフィルタを作る。既存の一致メールへの一括適用は選択しない。受信箱の移動や削除などの操作は設定しない。 [Gmail のフィルタ作成](https://support.google.com/mail/answer/6579?hl=ja)

## コミットのソースを本番 GAS に反映

本番 Gmail と同じ Google アカウントで作業する。本番用 GAS を新規作成する手順。本番プロジェクトが既に運用中の場合は、先に停止して現在版・設定の参照先と切戻し先を確認する。試験用の15分トリガーは外した状態にする。clasp 3.4.1 の名前付き認証 `gmail-notifier-prod` を使い、同じ Google アカウントの [Apps Script のユーザー設定](https://script.google.com/home/usersettings) で Google Apps Script API を有効にする。 [clasp の複数アカウント設定](https://github.com/google/clasp/tree/v3.4.1#multiple-user-support) · [Apps Script API のアクセス設定](https://developers.google.com/apps-script/api/how-tos/enable#grant-third-party-applications-access-to-your-script-projects)

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user gmail-notifier-prod login
```

ログイン完了時のアカウントを確認してから、Mac のターミナルでローカルの作業ディレクトリを作る。以降はこのディレクトリで実行する。

```sh
gnm_prod_dir="$(mktemp -d /private/tmp/gmail-notifier-prod.XXXXXXXX)" && cd "$gnm_prod_dir"
```

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user gmail-notifier-prod create-script --type standalone --title gmail-notifier-prod --rootDir src
```

新規プロジェクトのリンクと `.clasp.json` が作られたことを確認する。リンクから本番用 `gmail-notifier-prod` を開き、本人のプロジェクトでトリガーが未登録であることを確認する。続く共通手順では `gnm_target` に `gmail-notifier-prod` を指定する。

### 共通のソース展開と反映

`create-script` または `clone-script` を `--rootDir src` で実行した専用の作業ディレクトリで行う。`gnm_target` には今回のプロジェクトと同名の clasp 認証名を指定する。下記はメイン用の例。汎用側は `gmail-notifier-general` を指定する。

```sh
gnm_target=gmail-notifier-prod
```

反映前に clasp の認証アカウントを確認する。

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user "$gnm_target" show-authorized-user
```

`.clasp.json` のスクリプト ID を、同じアカウントで開いた GAS のプロジェクト設定と照合する。

```sh
node -p 'require("./.clasp.json").scriptId'
```

対象が一致したら、取得した `src` を同じ一時ディレクトリに退避する。更新時は直前のソースを確認するために使う。

```sh
if [ -d src ]; then
  mv src initial-src
fi
```

コミットからソース3ファイルを取り出す。`gnm_release` に、今回反映する検証済みの短縮コミット ID を指定する。本人へのメンションを利用する場合は対応版を指定する。

```sh
gnm_release='反映対象の短縮コミットID'
```

```sh
git -C /Users/ykawamata/Development/gmail-notifier archive --format=tar --output="$PWD/gmail-notifier-${gnm_release}.tar" "$gnm_release" src
```

```sh
tar -xf "gmail-notifier-${gnm_release}.tar"
```

反映用の `src/Code.gs` の先頭に本番プロジェクト名と元の短縮コミット ID を付ける。両プロジェクトで同じコミットを反映し、先頭のコメントでどちらの GAS かを識別する。

```sh
{
  printf '// %s | commit %s\n' "$gnm_target" "$gnm_release" &&
    git -C /Users/ykawamata/Development/gmail-notifier show "${gnm_release}:src/Code.gs"
} > src/Code.gs.tmp && mv src/Code.gs.tmp src/Code.gs
```

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user "$gnm_target" show-file-status
```

対象が `src/Code.gs`、`src/Message.gs`、`src/appsscript.json` の3つであることを確認する。`push` は指定した GAS プロジェクトのファイル一式を更新する。マニフェストの上書きを求められた場合は、今回の反映先と対象3ファイルを照合してから承認する。 [clasp 3.4.1 の push](https://github.com/google/clasp/tree/v3.4.1#push)

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user "$gnm_target" push
```

成功判定は3ファイルのアップロード完了と、対象 GAS の `Code.gs` の先頭に `// プロジェクト名 | commit 短縮コミットID` が表示されること。プロジェクト名と版を照合し、関数一覧に `forwardPendingMail` と `resumeDiscordWebhook`、サービス欄に `Gmail` が表示されることを確認する。反映した短縮コミット ID を控える。

## 運用開始と初回到達の確認

1. Gmail フィルタが準備できたら、運用開始時刻に使う日本時間を取得する。

   ```sh
   TZ=Asia/Tokyo date '+%Y-%m-%dT%H:%M:%S+09:00'
   ```

2. 本番 GAS の「プロジェクトの設定」からスクリプト プロパティを本人が登録する。 [設定項目の詳細](../configuration.md#script-properties)

   | 名前 | 入力する値 |
   | --- | --- |
   | `ALLOWED_SENDERS` | Gmail フィルタと同じ Newberry Sound の送信元アドレス1件 |
   | `PENDING_LABEL` | 本番で作った送信待ちラベル名 |
   | `SENT_LABEL` | 本番で作った送信済みラベル名 |
   | `START_AT` | フィルタ準備後に控えた運用開始時刻 |
   | `DISCORD_WEBHOOK_URL` | 本番用の非公開チャンネルの Webhook URL |
   | `DISCORD_MENTION_USER_ID` | メンション対応版で設定する本人の Discord ユーザー ID。メンションを使わない場合は空欄 |

3. 本番トリガーが未登録の状態で `inspectPendingMail` を1回実行し、初回認可が求められたら受信用の Google アカウントで認可する。この関数は候補を整形し、Discord 投稿や Gmail のラベル更新を行わない。`failed: 0` を確認する。`prepared: 0` であれば対象メールの到着を待つ。失敗時は設定を確認してから進む。 [Gmail 拡張サービスの有効化](https://developers.google.com/apps-script/guides/services/advanced)
4. 「トリガー」から `forwardPendingMail`、時間主導型、分ベースのタイマー、15分間隔で1件だけ追加する。初回の対象メールを定期実行が処理したら、本人が Discord で意図したチャンネルへの1件の到達と、Gmail の「送信済み」への切り替わりを確認する。メンションを設定した場合は投稿の先頭で自分にメンションされていることも確認する。GAS の「実行数」で時刻と `sent`、`failed` を照合する。対象がまだ届いていない場合は初回到達を確認待ちとする。 [GAS のトリガー管理](https://developers.google.com/apps-script/guides/triggers/installable)

## 汎用 Gmail の初回追加と版更新

### 汎用側の初回追加

1. 本人が、認証コードやパスワード再設定メールなどを送ることがある送信元を汎用側の候補から外し、残りを Event Notifier の対象と照合する。汎用 Gmail に `GN-汎用-送信待ち` と `GN-汎用-送信済み` などのラベルを用意し、条件に合うメールに「送信待ち」を付けるフィルタを作る。既存の一致メールへの一括適用のチェックを外す。Discord に汎用側の専用 Webhook を用意し、投稿先の閲覧権限を確認する。 [汎用側の送信元の条件](../requirements.md#利用目的と対象)
2. 汎用 Gmail と同じ Google アカウントで [Apps Script のユーザー設定](https://script.google.com/home/usersettings) を開き、Apps Script API を有効にしてから clasp にログインする。

   ```sh
   npx --yes --package=@google/clasp@3.4.1 -- clasp --user gmail-notifier-general login
   ```

3. 認可画面で選んだアカウントを照合し、Mac のターミナルで汎用側の作業ディレクトリを作る。

   ```sh
   gnm_general_dir="$(mktemp -d /private/tmp/gmail-notifier-general.XXXXXXXX)" && cd "$gnm_general_dir"
   ```

4. 同じディレクトリで汎用 GAS を作り、表示されたリンクのプロジェクト名と所有アカウントを確認する。

   ```sh
   npx --yes --package=@google/clasp@3.4.1 -- clasp --user gmail-notifier-general create-script --type standalone --title gmail-notifier-general --rootDir src
   ```

5. [共通のソース展開と反映](#共通のソース展開と反映)に進む。`gnm_target` に `gmail-notifier-general`、`gnm_release` にメイン側とそろえる検証済みの短縮コミット ID を指定する。
6. [運用開始と初回到達の確認](#運用開始と初回到達の確認)に沿って、手順1で確認した From、汎用側の Webhook、ラベル、フィルタ準備後の `START_AT` と、必要に応じてメンション先を設定する。送信元が複数なら `ALLOWED_SENDERS` にカンマ区切りで指定し、フィルタの条件も対応させる。汎用アカウントで `inspectPendingMail` を実行してから、同じアカウントで15分トリガーを1本登録する。初回到達は[汎用追加時の確認項目](../mvp-plan.md#汎用追加時の確認項目)に従う。

### 両プロジェクトの版更新

1. 配布する検証済みの短縮コミット ID を1つ決め、各プロジェクトの更新前の ID を控える。片方ずつ更新し、対象側のトリガーを外して実行中の処理が終わったことを確認する。
2. 対象側ごとに新しい一時ディレクトリを作る。そのディレクトリで `gnm_target` に対象側の認証名を指定し、対象 GAS のプロジェクト設定で確認した ID で取得する。

   ```sh
   npx --yes --package=@google/clasp@3.4.1 -- clasp --user "$gnm_target" clone-script '対象GASのスクリプトID' --rootDir src
   ```

3. [共通のソース展開と反映](#共通のソース展開と反映)を同じ `gnm_release` で行い、GAS エディタの先頭行と `inspectPendingMail` の結果を確認する。各側の現在の設定とラベルを使ってトリガーを再開する。2つの識別コメントで同じ短縮コミット ID を照合する。
4. 異常があれば対象側を止め、[停止と復旧](#停止と復旧)に従う。切戻しのときは、その側の直前の確認済みコミットを指定する。反映先、短縮コミット ID、日本時間の反映日時、確認結果を[実施記録](../mvp-plan.md#task-004--汎用-gmail-を独立-gas-で追加)へ戻す。

## 停止と復旧

- 意図しない投稿、閲覧権限の相違、認証・設定の問題があれば、本番 GAS の時間主導型トリガーを外し、手動実行を止める。送信待ちの Gmail ラベルは回収のため維持する。
- 429 の場合は `retryUntilMs` が示す時刻まで待つ。401・403・404 の場合は、本人が本番 Webhook の設定とチャンネル権限を確認する。必要な場合は本番の非公開チャンネルで Webhook を再発行し、GAS に直接登録する。同じ URL の権限を直した場合は `resumeDiscordWebhook` を実行する。 [ログと再開条件](../configuration.md#問題発生時の実行ログ)
- 再実行前に、Discord の投稿件数と Gmail のラベルを照合する。Discord に投稿済みで Gmail に送信待ちが残っていると本人が確認できた場合は、その1通から「送信待ち」を外して「送信済み」を付ける。そのうえで未投稿の送信待ちを手動実行で回収する。ラベルを1通ずつ操作するときはスレッド表示を OFF にする。意図して個別再送する場合は対象の「送信済み」を外し、「送信待ち」を付ける。
- 以前の本番版の動作確認がある場合は、その短縮コミット ID の3ファイルを本番 GAS に戻す。先頭の識別コメントも切戻し先の ID に合わせ、既存の開始日時とラベルを照合してから再開する。初回反映で切戻し先がない場合は、トリガーを外した状態で修正を待つ。

共有する結果は短縮コミット ID、運用開始時刻（日本時間）、トリガーの有無、初回の Discord 投稿件数と Gmail ラベル状態。障害時は定型コードと HTTP 状態を添える。Webhook URL、送信元アドレス、メール内容、OAuth 認証情報は共有しない。
