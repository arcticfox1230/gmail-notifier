# 試験環境で転送を検証する

## 適用範囲

GAS・Gmail・Discord を接続して、[承認済みの T1〜T4](../mvp-plan.md#検証項目) を確認する手順。後続の検証では短縮コミット ID と実行結果を該当課題に記録する。初回の結果は [TASK-002 の完了記録](../completed-tasks.md#task-002--架空メールで初回-mvp-を検証)を参照する。

ブラウザを使う本人の作業は、試験環境の準備、Google の認可、Webhook URL の直接登録、架空メールの送受信確認。試験を始めると、試験 Gmail のラベルが変わり、試験 Discord に架空メールの内容が投稿される。実 URL・アカウント情報・実メールの内容は共有せず、投稿数とラベルの状態を使って判定する。 [作業と権限](../../AGENTS.md#作業と権限)

## 試験環境の準備

1. 受信用 Gmail と、別のアドレスとして送信できる差出人 A・B を確認する。A を許可し、B は対象外返信に使う。B を用意できない場合は T1 の対象外返信の検証を保留し、準備と独立した項目を進める。
2. 受信用 Gmail に試験専用のカスタムラベル `GN-M3-送信待ち` と `GN-M3-送信済み` を作成する。Gmail の検索オプションで「From」に A、「件名」に今回の試験識別子（例 `GNM3Q2`）を入力し、ラベル `GN-M3-送信待ち` を付けるフィルタを作る。フィルタ作成時、既存の一致メールへの一括適用は選択しない。 [Gmail のフィルタ作成](https://support.google.com/mail/answer/6579?hl=ja)
3. Discord で本人だけが閲覧できる試験用テキストチャンネル `gmail-notifier-test` を用意する。サーバーオーナー・管理者権限を持つメンバーと、チャンネルの「チャンネルを見る」権限を確認する。サーバー設定の「連携サービス」→「ウェブフック」で試験用 Webhook を作成し、対象チャンネルを指定する。 [Discord のロールと権限](https://support.discord.com/hc/en-us/articles/214836687-Discord-Roles-and-Permissions) · [Discord の Webhook 作成](https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks)
4. 受信用 Gmail と同じ Google アカウントで Apps Script を開き、独立した `gmail-notifier-test` プロジェクトを作る。検証対象版の `src/Code.gs` を既定の `Code.gs` に、`src/Message.gs` を追加した `Message.gs` に貼り付ける。「プロジェクトの設定」でマニフェストを表示する項目を有効にし、`appsscript.json` を同じ版の `src/appsscript.json` の内容で置き換える。保存後にエディタの「サービス」に Gmail が表示されることを確認する。 [GAS のプロジェクト作成](https://developers.google.com/apps-script/guides/projects#create_a_standalone_project) · [マニフェストの表示](https://developers.google.com/apps-script/concepts/manifests)
5. 試験プロジェクトの「プロジェクトの設定」→「スクリプト プロパティ」で、`ALLOWED_SENDERS` に A、`PENDING_LABEL` と `SENT_LABEL` に手順2のラベル名、`DISCORD_WEBHOOK_URL` に手順3の URL を直接登録する。開始時刻とトリガーは T1 の順番で設定する。 [設定値の定義](../configuration.md#script-properties) · [Script Properties の設定](https://developers.google.com/apps-script/guides/properties#manage_script_properties_manually)

この段階の準備完了は、本人のみのチャンネル、Gmail のラベルとフィルタ、受信用アカウントの試験 GAS と Gmail サービスを確認できること。投稿先・アカウント・プロジェクトが想定と異なる場合は、その場で止めて症状を共有する。

## T1 対象判定と定期実行

1. トリガーがない状態で、A から受信用 Gmail に件名「試験識別子 T1-OLD」の架空メールを送る。「送信待ち」が付き、受信済みであることを確認する。
2. その受信より後の日本時間を `START_AT` に設定する。Mac のターミナルで現在時刻を下記の形式で取得できる。

```sh
TZ=Asia/Tokyo date '+%Y-%m-%dT%H:%M:%S+09:00'
```

3. エディタで `forwardPendingMail` を手動で1回実行し、認可が必要な場合は試験の受信用 Google アカウントで行う。この時点では T1-OLD のみなので、投稿0件と「送信待ち」の維持を確認する。認可に失敗した場合や投稿があった場合は、後続を止める。
4. A から件名「試験識別子 T1-OK」の新着を受信用 Gmail に送る。B を使える場合は B を CC に入れ、B で全員に返信する。受信用 Gmail で同じスレッドに入ること、B の返信に自動でラベルが付かないことを確認した後、B の返信1通だけに「送信待ち」を付ける。1通ずつ操作するときはスレッド表示を OFF にする。 [Gmail のスレッド表示](https://support.google.com/mail/answer/5900?hl=ja)
5. 試験 GAS の「トリガー」から、`forwardPendingMail`、時間主導型、分ベースのタイマー、15分間隔を指定して追加する。自動実行を1回確認するまで手動で実行しない。T1-OK は Discord に1件投稿され、Gmail に「送信済み」が付き「送信待ち」が外れることを確認する。T1-OLD と B の返信は投稿0件で「送信待ち」のまま残る。B を使えなかった場合の T1 は一部確認とする。 [トリガーの管理](https://developers.google.com/apps-script/guides/triggers/installable)
6. 自動実行の時刻と結果を記録する。T2・T3 を手動で観測する間は、今回追加した試験トリガーを外す。

## 整形エラーの切り分け

ログの `stage` が `message_format` の場合は、試験トリガーを外し、診断に使うコミットの `src/Code.gs` と `src/Message.gs` を同じ試験プロジェクトに両方反映する。現在のスクリプト プロパティとラベルを保ち、エディタで **`inspectPendingMail`** を1回実行する。対象メールは Gmail から読み、整形する。成功しても Discord 投稿や Gmail のラベル更新は行わない。

| 結果 | 判断と次の行動 |
| --- | --- |
| `event: format_inspection`、`prepared: 1`、`failed: 0` | 対象の1通を整形できた。試験チャンネルに既存の投稿がないことを確認し、試験トリガーで T1 の到達とラベル更新を確認する |
| `failed: 1` | `failures` の `stage` と `code` を共有して止める。`FORMATTER_NOT_LOADED` は反映したスクリプトの確認に使う。本文の `BODY_DATA_TYPE_UNSUPPORTED` は入力型、`BODY_BASE64_INVALID` は表記、`BODY_BASE64_DECODE_FAILED` はデコーダー、`BODY_CHARSET_UNREADABLE` は文字コード変換の異常を示す |
| `prepared: 0` または `status` がある | 対象メールの「送信待ち」、差出人、開始日時と実行状態を確認する。0件だけでは整形の成功にならない |

## 試験用 GAS に clasp で修正版を反映

OAuth 認可、試験プロジェクトの指定、反映は本人が行う。Google 公式パッケージ `@google/clasp` の版を指定して起動する。反映版に対応するソースとマニフェストを照合し、`Code.gs` の先頭行で試験用のプロジェクト名と短縮コミット ID を確認できるようにする。 [Google の clasp 手順](https://developers.google.com/apps-script/guides/clasp) · [公式 CLI のコマンド](https://github.com/google/clasp)

1. Mac のターミナルで Google 公式 CLI が `3.4.1` と表示されることを確認する。

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --version
```

2. 試験受信用 Google アカウントで [Apps Script のユーザー設定](https://script.google.com/home/usersettings) を開き、Google Apps Script API を有効にする。clasp の `--user` で試験用の名前 `gmail-notifier-test` を指定する。認可画面で試験受信用のアカウントを選び、ログイン完了時にそのアカウントが表示されたことを確認する。clasp は認証情報をホームディレクトリに保存する。`No credentials found.` が出た場合は試験用の名前を指定してログインし、取得から再開する。 [clasp 3.4.1 の複数アカウント設定](https://github.com/google/clasp/tree/v3.4.1#multiple-user-support)

```sh
umask 077
```

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user gmail-notifier-test login
```

3. 試験 GAS の歯車アイコン「プロジェクトの設定」でスクリプト ID を取得し、一時ディレクトリへそのプロジェクトのコードを取得する。以下の仮値だけを試験用の ID に置き換える。取得に失敗した場合は後続を止める。

```sh
cd "$(mktemp -d /private/tmp/gmail-notifier-clasp.XXXXXXXX)"
```

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user gmail-notifier-test clone-script '試験用のスクリプトID'
```

4. 取得したファイルが `Code.js`、本文整形のスクリプト、`appsscript.json` の3つであることを確認する。試験用の時間主導型トリガーを外してから、変更対象を取得済みのファイルへコピーする。本文整形のコピー例は `message.js` を取得した場合を示す。保存先には取得時の大文字・小文字を含めたファイル名を使う。元の GAS プロジェクトを同時に編集している場合は、反映前に止めて取得状態を照合する。

```sh
cp /Users/ykawamata/Development/gmail-notifier/src/Message.gs ./message.js
```

3ファイルを試験対象のコミットとそろえ、`Code.js` に識別コメントを付ける。`760dd8c` は例。別の版を反映するときは `gnm_release` にその短縮コミット ID を指定する。

```sh
gnm_release=760dd8c
{
  printf '// gmail-notifier-test | commit %s\n' "$gnm_release" &&
    git -C /Users/ykawamata/Development/gmail-notifier show "${gnm_release}:src/Code.gs"
} > Code.js.tmp && mv Code.js.tmp Code.js
```

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user gmail-notifier-test show-file-status
```

5. 対象が上記の3ファイルだけなら反映する。反映後、試験 GAS エディタのプロジェクト名と `Code.gs` の先頭の識別コメントを照合し、`inspectPendingMail` を実行する。失敗時は定型コードと件数を共有し、OAuth ファイルの内容、Webhook URL、エディタに表示された実データは共有しない。

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user gmail-notifier-test push
```

`User has not enabled the Apps Script API.` が出た場合は、clasp の認証に使った試験受信用 Google アカウントで [Apps Script のユーザー設定](https://script.google.com/home/usersettings) を開く。「Google Apps Script API」をオンにして保存する。設定は Google アカウントごとに確認する。数分待ち、`.clasp.json` のスクリプト ID が試験 GAS と一致し、準備したファイルがそろっていることを確認してから、同じディレクトリで `push` を再実行する。 [Apps Script API へのアクセスを許可する方法](https://developers.google.com/apps-script/api/how-tos/enable#grant-third-party-applications-access-to-your-script-projects)

## T2 投稿形式と文字数

1. 本人へのメンションを追加した版で元の T2 を確認する場合は、`DISCORD_MENTION_USER_ID` を空にする。A から、件名「試験識別子 T2-SHORT」、本文「架空の本文🙂 @everyone https://example.com/」で送る。
2. 長さ境界の件名と本文は、Mac のターミナルで下記を実行して作る。最初の引数を A のアドレスに、2番目を設定した識別子に変更する。出力された **件名** と **本文** を別々にコピーし、A から受信用 Gmail へ2通送る。メールの作成はプレーンテキストを使い、署名・引用文を含めない。境界の調整に使うのは架空本文の文字数と、表示する差出人の文字数だけ。

```sh
node - 'notice@example.test' 'GNM3Q2' <<'NODE'
const [address, prefix] = process.argv.slice(2);
if (!address || !/^[A-Z0-9]+$/.test(prefix || '')) {
  throw new Error('A のアドレスと英大文字・数字の試験識別子を指定してください。');
}
const sender = address.trim().replace(/@([^@]+)$/, (_, domain) => '@' + domain.toLowerCase())
  .replace(/[\\\x60*_~|>\[\]#]/g, '\\$&');
for (const [name, target] of [['EXACT', 2000], ['OVER', 2001]]) {
  const subject = prefix + ' T2-' + name;
  const heading = '件名: ' + subject + '\n差出人: ' + sender +
    '\n受信日時: 2026-01-01 00:00:00 JST\n\n本文:\n';
  const count = target - heading.length;
  const lines = Math.floor((count - 1) / 31);
  const body = ('あ'.repeat(30) + '\n').repeat(lines) + 'あ'.repeat(count - lines * 31 - 1) + '終';
  console.log('件名: ' + subject + '\n本文の先頭から「終」までをコピー\n' + body + '\n');
}
NODE
```

3. 試験 GAS で `forwardPendingMail` を手動実行する。3通とも件名・差出人・受信日時・本文が読め、SHORT は日本語と絵文字が表示され、メンション通知とリンクプレビューが発生しないことを確認する。EXACT は末尾に「終」が表示され、`Truncated...` は付かない。OVER の末尾は `Truncated...`。それぞれの投稿テキストだけを Discord からコピーできる場合は、下記で改行を正規化して文字数を数える。コマンドはコピー内容を表示せず、文字数だけを出す。

```sh
pbpaste | node -e 'let s="";process.stdin.setEncoding("utf8");process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>console.log(s.replace(/\r\n?/g,"\n").replace(/\n$/,"").length))'
```

EXACT の目安は2,000、OVER は末尾表示を含め2,000以下。差出人や件名の実際の表示が試験データと違う場合は境界の前提を確認し、その結果をそのまま合格にしない。

HTTP 429 が出た場合は、元の実行ログから `failures` 内の `code`、`httpStatus`、`rateLimit` を控える。`rate_limit_wait` の `retryUntilMs` を過ぎたら、Discord の投稿済み件数と Gmail の「送信待ち」を確認してから手動実行を1回行う。`rateLimit.scope` が `unknown`、または以前の版で記録されていない場合は、制限の種別を未確認とする。 [ログ項目の定義](../configuration.md#転送処理の判断と状態)

## T3 送信失敗後の復旧と再送

### 修正版の反映

試験 GAS の時間主導型トリガーを外し、実行中の処理がないことを確認する。本文デコード修正版以降を試験 GAS に反映済みで `Message.gs` と `appsscript.json` が対象版と一致する場合は、今回の変更を含む `Code.gs` を更新する。下記は Mac のターミナルでローカルの修正版をコピーするコマンド。試験 GAS エディタの `Code.gs` を置き換えて保存し、関数一覧に `resumeDiscordWebhook` が表示されることを確認する。実行ログを試験結果に使う際は、反映した短縮コミット ID を控える。 [clasp で反映する場合](#試験用-gas-に-clasp-で修正版を反映)

```sh
pbcopy < /Users/ykawamata/Development/gmail-notifier/src/Code.gs
```

### 復旧と再送の確認

1. 試験トリガーが外れていることを確認する。初回は A から件名「試験識別子 T3-RETRY」の架空メールを1通送り、「送信待ち」を確認する。失敗が記録済みの場合は、すでに届いている1通とそのログを使い、手順3から再開する。
2. 初回の失敗試験では、試験 GAS の `DISCORD_WEBHOOK_URL` を、`https://discord.com/api/webhooks/` の後ろに `0/TEST_INVALID` を連結した架空の宛先に変更する。`forwardPendingMail` を1回実行し、`WEBHOOK_BLOCKED` と HTTP 401・403・404、または `POST_NOT_CONFIRMED` と HTTP 400 を確認する。Discord の投稿は0件で、Gmail は「送信待ち」のまま。429 だった場合は受信した429を記録し、架空の宛先への試行を繰り返さず手順3へ進む。予定した4xx応答の観測は別に記録する。応答未取得や結果不明の場合は再実行前に試験チャンネルを確認する。
3. Discord の試験用 Webhook 画面から正しい URL を再コピーし、試験 GAS のプロパティへ直接戻す。Discord の該当投稿が0件、Gmail の対象メールが1通で「送信待ち」、ほかに転送条件を満たす送信待ちがないことを確認する。保存された待機期限を過ぎてから `forwardPendingMail` を1回実行する。`sent: 1`、`failed: 0`、Discord が1件、Gmail が「送信済み」に変われば復旧成功。`webhook_blocked` が出た場合は記録された HTTP 状態を見て設定を確認し、同じ URL の権限等を修正したときは `resumeDiscordWebhook` を実行して `unblocked` を確認する。新たな429の場合は `failures[].rateLimit` を控えて止める。
4. 待機中の場合は期限を過ぎてから、ラベルを変更せず `forwardPendingMail` を再度実行する。`sent: 0`、`failed: 0`、`postAttempts: 0` で Discord が1件のままなら、通常実行の重複防止を確認できる。
5. スレッド表示を OFF にして T3-RETRY の1通から「送信済み」を外し、「送信待ち」を付ける。`forwardPendingMail` を1回実行する。`sent: 1`、`failed: 0`、Discord で同じ件名が計2件になり、Gmail が「送信済み」に戻れば個別再送を確認できる。試験終了まで時間主導型トリガーを外した状態を保つ。 [ログ項目の定義](../configuration.md#問題発生時の実行ログ)

## T4 閲覧権限と秘密情報

- 試験チャンネルの閲覧者が本人だけで、Webhook の送信先がそのチャンネルになっていることを確認する。サーバーオーナー・管理者権限・チャンネルの表示権限を照合する。
- T1〜T3 の実行詳細で、件数、所要時間または実行時刻、処理段階・定型エラーの範囲だけが残ることを確認する。Webhook URL、差出人の実アドレス、本文・件名、任意の HTTP 応答本文が記録されていた場合は試験トリガーを止める。結果には有無だけを記す。
- Codex が検証対象コミットと予定差分に秘密情報が含まれないかを照合する。試験と本番の Webhook の実値は、本人が GAS の設定画面に直接登録する。

## 本人へのメンションを確認

本人へのメンションを追加した版を試験 GAS に反映した後、試験用トリガーを外し、`DISCORD_MENTION_USER_ID` に本人のユーザー ID を直接登録する。A から件名「試験識別子 MENTION」、本文 `架空の本文 @everyone @here` の新規メールを1通送る。転送対象がその1通であることを確認してから `forwardPendingMail` を手動実行する。成功判定は、試験 Discord に1件届き、先頭に本人のメンションが表示され、本文の `@everyone` と `@here` が通知を発生させず、Gmail の「送信済み」が付くこと。結果は投稿件数と表示・通知の有無を共有する。 [ユーザー ID の設定](../configuration.md#script-properties)

## T7 引用除外と TASK-008 空一覧の確認

試験用の `gmail-notifier-test`、受信用 Gmail、試験 Discord チャンネルを使い、本人が反映と試験メールの送信を行う。試験 GAS の15分トリガーを外し、実行中の処理が終わってから作業する。GAS の設定画面で試験用のスクリプト ID を確認する。

Mac のターミナルで試験用の作業ディレクトリを作成し、試験 GAS を取得する。以下の `試験GASのスクリプトID` と `案内された検証版の短縮ID` は作業時の値に置き換える。

```sh
cd "$(mktemp -d /private/tmp/gmail-notifier-t7.XXXXXXXX)"
```

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user gmail-notifier-test clone-script '試験GASのスクリプトID' --rootDir src
```

```sh
node -p 'require("./.clasp.json").scriptId'
```

表示した ID が試験 GAS の ID と一致したら、同じターミナルで次を実行する。

```sh
gnm_release='案内された検証版の短縮ID'
```

```sh
mv src initial-src
```

```sh
git -C /Users/ykawamata/Development/gmail-notifier archive --format=tar --output="$PWD/gmail-notifier-${gnm_release}.tar" "$gnm_release" src
```

```sh
tar -xf "gmail-notifier-${gnm_release}.tar"
```

```sh
{
  printf '// gmail-notifier-test | commit %s\n' "$gnm_release" &&
    git -C /Users/ykawamata/Development/gmail-notifier show "${gnm_release}:src/Code.gs"
} > src/Code.gs.tmp && mv src/Code.gs.tmp src/Code.gs
```

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user gmail-notifier-test show-file-status
```

対象が反映版の `src/` にあるファイルと一致したら反映する。TASK-013 を含む版は `Code.gs`、`Message.gs`、`Notification.gs`、`appsscript.json` の4ファイルで、それ以前の版は `Notification.gs` を除く3ファイル。

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user gmail-notifier-test push
```

`Pushed` のファイル数と試験用 `Code.gs` の先頭行の短縮コミット ID を照合する。試験側の `PENDING_LABEL`、`SENT_LABEL`、`ALLOWED_SENDERS`、`START_AT` と試験用 Webhook を確認してから、次の順に実行する。 [Script Properties](../configuration.md#script-properties)

1. **TASK-008**。試験用「送信待ち」が0件のときに `forwardPendingMail` を1回実行する。`sent: 0`、`skipped: 0`、`failed: 0`、`postAttempts: 0` で正常終了し、投稿とラベル更新が0件なら合格とする。
2. **T7 の返信**。試験受信用 Gmail から許可リストに登録した別の送信元へ、本文が `返信元だけの確認文` の架空メールを送る。送信元の Gmail で返信を開き、`今回の返信だけを表示` と追記して試験受信用 Gmail に返信する。元の引用は Gmail が作った状態で送る。
3. **T7 の転送**。同じ送信元の Gmail で、本文が `転送元の確認文` の別の短い架空メールを開き、「転送」で試験受信用 Gmail へ送る。本文の先頭には何も入力せず、署名が自動で付いた場合はこの試験では取り除く。
4. 受信した2通の対象 From と受信日時を確認し、試験用「送信待ち」を付ける。`inspectPendingMail` が `prepared: 2`、`failed: 0` なら、`forwardPendingMail` を実行する。試験チャンネルに各1件、GAS のログが `sent: 2`、`confirmedPosts: 2`、`failed: 0`、Gmail の2通が「送信済み」なら転送結果は合格。返信では追記だけが表示され、転送では元のヘッダーと本文が表示されることを確認する。ログの共有は短縮コミット ID、件数、合否、定型コードに絞る。

投稿結果に不一致があれば、Discord の投稿と Gmail のラベルを照合してから再実行を判断する。 [問題発生時の実行ログ](../configuration.md#問題発生時の実行ログ)


## ntfy 通知の試験

試験 GAS の15分トリガーを外し、実行中の処理がないことを確認する。試験用の Worker、GAS、Discord と、本人が購読する非公開の ntfy トピックを使う。通常の中継が動作する設定を確認し、`NTFY_TOPIC_URL` と `NTFY_ACCESS_TOKEN` を試験 GAS の Script Properties に追加する。`NTFY_ENVIRONMENT` は未設定または `test` とする。 [Script Properties](../configuration.md#script-properties)

1. 下記のコマンドで検証したコミットから `relay/worker.mjs` をコピーし、対象 Worker の **Edit code** で貼り付けて **Deploy** する。同じコミットの `src/` を試験 GAS へ反映し、`Pushed 4 files` と `Code.gs` の識別コメントを確認する。 [clasp でソースを反映](#t7-引用除外と-task-008-空一覧の確認)
2. 架空メール1通だけを試験用「送信待ち」にし、`inspectPendingMail` の `prepared: 1`、`failed: 0` を確認する。正しい中継トークンを復元できる状態で、GAS の `DISCORD_RELAY_TOKEN` を `openssl rand -hex 32` で生成した別の値に一時変更し、`forwardPendingMail` を1回実行する。
3. ntfy に1件届き、Discord 受信通知が届いていない可能性、`Worker auth`、`GAS RELAY_AUTH_REJECTED`、HTTP `401` が分かることを確認する。Discord の投稿は0件で、Gmail は「送信待ち」のまま。ntfy 本文にはメール内容やトークンを含まない。
4. 直後に `forwardPendingMail` をもう1回実行し、`webhook_blocked` と `postAttempts: 0` を確認する。ntfy が増えなければ、同じ状態の通知抑制を確認できた。
5. 試験 GAS の中継トークンを元に戻し、`resumeDiscordWebhook` を実行する。`unblocked` を確認してから `forwardPendingMail` を1回実行する。Discord に1件届き、`confirmedPosts: 1`、`sent: 1`、`failed: 0`、Gmail が「送信済み」なら復旧は合格。ntfy は増えない。 `502` などで結果不明の場合は再実行前に Discord と Gmail を照合する。

Discord と Cloudflare の数値コード、60分後の再通知、ntfy 送信失敗後の15分間隔はローカルの模擬応答と時刻で検証する。

```sh
gnm_release='検証する短縮コミットID'
git -C /Users/ykawamata/Development/gmail-notifier show "${gnm_release}:relay/worker.mjs" | pbcopy
```

## メールによる最終通知の試験

試験 Worker・試験 GAS・非公開の試験 ntfy トピックを使う。Worker は TASK-013 の診断ヘッダーを含む `c53a250` の `relay/worker.mjs` と同じコードを使う。試験 GAS の15分トリガーを外し、実行が終了していることを確認する。

1. 候補コミットの `src/` を試験 GAS に反映する。`clasp push` が4ファイルを転送し、試験 GAS の `Code.gs` 先頭の短縮コミット ID が一致すれば反映完了。試験 GAS のエディタで `inspectPendingMail` を手動実行し、メール送信の新しい権限を求められたらトリガーを所有する試験用 Google アカウントで承認する。 [clasp で候補コミットを反映](#t7-引用除外と-task-008-空一覧の確認) · [インストール型トリガーの実行アカウント](https://developers.google.com/apps-script/guides/triggers/installable#restrictions)
2. GAS の **プロジェクトの設定 → スクリプト プロパティ** で、`FALLBACK_EMAIL_TO` に監視対象とは別の試験用受信箱1件を登録する。試験 Gmail で「送信待ち」を付けるフィルタの **含む** に `-subject:GMAILNOTIFIERALERT` を追加する。既存条件とラベル設定を確認し、障害通知メールの送信元が `ALLOWED_SENDERS` に入っていないことを確認する。 [設定項目](../configuration.md#script-properties) · [Gmail の検索演算子](https://support.google.com/mail/answer/7190?hl=ja)
3. 架空メールを1通だけ試験用の「送信待ち」にし、正しい値を復元できる状態で `DISCORD_RELAY_TOKEN` と `NTFY_ACCESS_TOKEN` の**試験用 GAS 側の値だけ**を一時的に不一致にする。次のコマンドで別々の試験値を生成する。

```sh
openssl rand -hex 32
```

```sh
printf 'tk_%s\n' "$(openssl rand -hex 24)"
```

4. `forwardPendingMail` を1回実行する。GAS に `RELAY_AUTH_REJECTED`、`NTFY_POST_FAILED` と `FALLBACK_EMAIL_SENT` があり、指定した受信箱に件名 `[GMAILNOTIFIERALERT] Discord 転送障害` のメールが1通届けば切替は合格。メール本文に Worker の `auth`、HTTP `401` と ntfy の失敗が分かり、架空メールの件名・本文やトークンを含まないことを確認する。直後に再実行し、`webhook_blocked` と `postAttempts: 0` を確認する。新しい通知メールがなく、Discord の投稿0件と元の「送信待ち」が維持されれば抑制も合格。
5. 両方のトークンを正しい試験値へ戻し、`resumeDiscordWebhook` を実行する。`unblocked` の後に `forwardPendingMail` を実行し、架空メールが試験 Discord に1件だけ届き、Gmail が「送信済み」になれば復旧は合格。
6. 別の架空メール1通で、今度は `DISCORD_RELAY_TOKEN` だけを不一致にして `forwardPendingMail` を実行する。GAS に `NTFY_SENT` があり、試験 ntfy に1件届いてメールが増えなければ合格。正しい中継トークンを戻し、手順5で復旧する。

60分後のメール再通知、メール失敗後の15分間隔、通知メールの再転送防止はローカルの模擬応答で確認する。実機で確認が終わったら試験トリガーを再開する。実行の成否を共有する場合は件数と定型コードを使う。

## Worker の Datadog ログの試験

検証したコミットの `relay/worker.mjs` を試験 Worker に反映する。Worker の **Settings → Runtime variables and secrets** に `DD_API_KEY` を **Secret**、`APP_VERSION` を短縮コミット ID の通常変数として登録する。`DD_ENV` は未設定または `test` とする。Workers Logs ではカスタムログの保存を有効にし、Invocation Logs を無効にする。 [Datadog の設定](../configuration.md#worker-の-datadog-ログ設定)

下記のコマンドの URL を試験 Worker のルート URL に置き換えて1回実行し、HTTP `405` を確認する。

```sh
curl -sS -o /dev/null -w 'HTTP %{http_code}\n' 'https://試験Workerのホスト名/'
```

Datadog の Logs で `service:gmail-notifier-relay env:test` に `version` と実行時刻を加えて絞る。メソッド `GET`、HTTP `405`、`error.kind` が `method` のログが1件あり、Discord の投稿が増えなければ到達確認は合格。

中継を設定済みの試験 GAS で定期トリガーを外し、架空メール1通を「送信待ち」にする。現在の中継トークンを復元できることを確認し、GAS の `DISCORD_RELAY_TOKEN` を `openssl rand -hex 32` で生成した別の値に一時変更して `forwardPendingMail` を1回実行する。Datadog で `401`・`warn`・`auth` が1件あり、Discord の投稿は0件でメールが「送信待ち」のままなら合格。

正しい中継トークンを戻し、`resumeDiscordWebhook` の `unblocked` を確認してから `forwardPendingMail` を1回実行する。Datadog に `200`・`info`・`posted` が1件あり、Discord の投稿が1件で Gmail が「送信済み」になれば合格。両方のログにメール内容や認証情報が含まれていないことを確認する。Datadog に届かない場合は Cloudflare の Workers Logs で `datadog_log_delivery` を確認する。 [Datadog の Logs API](https://docs.datadoghq.com/api/latest/logs/)

## 結果の共有と中断

共有するのは試験識別子、対象コミット、実行時刻（日本時間）、T1〜T4 各項目の投稿件数・ラベルの確認結果・判定。失敗時は GAS の定型コードと、表示された場合は HTTP 状態を添える。Webhook URL、元メール、投稿本文、プロパティ一覧、実行ログ全体は共有しない。

意図しない投稿、権限の相違、本文や秘密情報のログ混入があれば、試験トリガーを外し、手動実行も止める。T3 で架空の URL を設定したまま中断した場合は、試験用 URL を GAS に直接復元するか、停止した状態で次の判断を待つ。発生事象と停止・復旧の結果は該当課題に記録する。
