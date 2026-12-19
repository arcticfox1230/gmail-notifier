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

本人が各試験で指定したコミットの `src/` 一式を `gmail-notifier-test` に反映する。試験 GAS の15分トリガーを外し、実行中の処理とエディタでの同時編集がないことを確認する。途中で失敗した場合は、原因を確認してから再開する。 [Google の clasp 手順](https://developers.google.com/apps-script/guides/clasp) · [公式 CLI のコマンド](https://github.com/google/clasp)

1. Mac のターミナルで Google 公式 CLI が `3.4.1` と表示されることを確認する。

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --version
```

2. clasp の `--user gmail-notifier-test` に紐付く試験受信用 Google アカウントと、そのアカウントでの Apps Script API の有効化を確認する。設定済みなら手順3に進む。未設定なら [Apps Script のユーザー設定](https://script.google.com/home/usersettings) で有効化し、次のコマンドで試験受信用のアカウントを選ぶ。ログイン完了時のアカウント表示を確認する。`No credentials found.` が出た場合も同じ名前でログインし、手順3から再開する。 [clasp 3.4.1 の複数アカウント設定](https://github.com/google/clasp/tree/v3.4.1#multiple-user-support)

```sh
umask 077
```

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user gmail-notifier-test login
```

3. 試験 GAS の **プロジェクトの設定** でスクリプト ID を確認し、一時ディレクトリにコードを取得する。仮値を試験用の ID に置き換え、以下を同じターミナルで実行する。

```sh
cd "$(mktemp -d /private/tmp/gmail-notifier-clasp.XXXXXXXX)"
```

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user gmail-notifier-test clone-script '試験用のスクリプトID' --rootDir src
node -p 'require("./.clasp.json").scriptId'
```

4. 表示した ID が試験 GAS と一致したら、仮値を試験対象の短縮コミット ID に置き換える。対象コミットの `src/` を確認し、取得したコードを退避してから、そのコミットのソースとマニフェストを展開する。

```sh
gnm_release='試験対象の短縮コミットID'
git -C /Users/ykawamata/Development/gmail-notifier ls-tree --name-only "${gnm_release}:src"
```

```sh
git -C /Users/ykawamata/Development/gmail-notifier archive --format=tar --output="$PWD/gmail-notifier-${gnm_release}.tar" "$gnm_release" src &&
  mv src initial-src &&
  tar -xf "gmail-notifier-${gnm_release}.tar"
```

5. `Code.gs` の先頭に識別コメントを付け、反映対象が手順4で確認したファイルと一致するか確認する。例えば `254a3d5` は3ファイル、`39c6760` は `Notification.gs` を含む4ファイル。

```sh
{
  printf '// gmail-notifier-test | commit %s\n' "$gnm_release" &&
    git -C /Users/ykawamata/Development/gmail-notifier show "${gnm_release}:src/Code.gs"
} > src/Code.gs.tmp && mv src/Code.gs.tmp src/Code.gs
```

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user gmail-notifier-test show-file-status
```

6. 反映対象が一致したら `push` を実行する。`Pushed` のファイル数が手順4の一覧と一致し、試験 GAS エディタのプロジェクト名と `Code.gs` 先頭の短縮コミット ID を確認できれば反映完了。次に行う操作は各試験の手順に従う。

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user gmail-notifier-test push
```

`User has not enabled the Apps Script API.` が出た場合は、clasp の認証に使った試験受信用 Google アカウントで [Apps Script のユーザー設定](https://script.google.com/home/usersettings) を開く。「Google Apps Script API」をオンにして保存する。設定は Google アカウントごとに確認する。数分待ち、`.clasp.json` のスクリプト ID が試験 GAS と一致し、準備したファイルがそろっていることを確認してから、同じディレクトリで `push` を再実行する。 [Apps Script API へのアクセスを許可する方法](https://developers.google.com/apps-script/api/how-tos/enable#grant-third-party-applications-access-to-your-script-projects)

### 反映コマンドと設定診断

TASK-017 の試験では、Mac のターミナルで Node.js 20 以上、Git、npm と、既存の clasp 認証 `gmail-notifier-test` を使う。Apps Script API の有効化と試験用アカウントの認証は初回手順の手順2を参照する。試験 GAS の15分トリガーを外し、実行中の処理とエディタでの同時編集がないことを確かめる。試験 GAS の「プロジェクトの設定」でスクリプト ID を確認し、エディタの `Code.gs` 先頭から反映前の短縮コミット ID を控える。

リポジトリ直下で実行する。第1引数は `inspectScriptProperties` を含むコミット ID、第2引数は試験 GAS のスクリプト ID に置き換える。コマンドは現在の `Code.gs` に試験プロジェクト名と短縮コミット ID の識別コメントがあることを確認してから、マニフェストを含むコード一式を反映する。

```sh
node scripts/deploy-test-gas.mjs '候補コミットID' '試験GASのスクリプトID'
```

合格は終了コード0、`status: verified`、`project: gmail-notifier-test`、候補と一致する `revision`、反映前と一致する `previousRevision`。TASK-017 の候補では `fileCount: 4`。再読み込みした GAS エディタで、`Code.gs` 先頭の識別コメントと `inspectScriptProperties` が関数一覧にあることを確認する。

- `phase: prepare` または `preflight` で失敗した場合は、候補コミット、試験用認証と API 設定、スクリプト ID、現在の識別コメントを確認する。識別コメントが欠けている場合は、実際のプロジェクト名と直前の版を確認し、必要なら上の手動手順を使う。
- `phase: push` または `verify` で失敗した場合は、対象のエディタで現在の識別コメントとファイル構成を確認してから、再試行または切り戻しを判断する。切り戻す場合は、同じ試験 GAS に、反映前に控えたコミットを指定する。

試験 GAS の **プロジェクトの設定 → スクリプト プロパティ** は、既存の中継設定であれば[結合試験の設定一覧](#結合試験で使うスクリプト-プロパティ)と照合する。直接投稿で試す場合は、中継用の2キーに代わって試験用の `DISCORD_WEBHOOK_URL` を確認する。診断のための設定変更や試験メールは不要。

エディタで **`inspectScriptProperties`** を選んで1回実行する。合格はイベント `script_properties_inspection` の `status: ok`、中継なら `route: relay`、直接投稿なら `route: direct`、`missing: []` と `invalid: []`。未設定・形式不正があれば `issues_found` となり、各欄にキー名だけが出る。値、Gmail ラベルの実在、宛先との疎通、Worker とのトークン一致はこの診断結果から判定できない。

結果は反映版、反映日時、診断の状態とキー名だけを共有する。入っていた15分トリガーを戻す必要がある場合は、合格を確認して元の状態に戻す。 [実施記録](../mvp-plan.md#task-017--試験-gas-のコード反映と設定診断を定型化)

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

試験用の `gmail-notifier-test`、受信用 Gmail、試験 Discord チャンネルを使い、本人が反映と試験メールの送信を行う。[共通の clasp 手順](#試験用-gas-に-clasp-で修正版を反映)で指定版を反映する。試験側の `PENDING_LABEL`、`SENT_LABEL`、`ALLOWED_SENDERS`、`START_AT` と試験用 `DISCORD_WEBHOOK_URL` を確認してから、次の順に実行する。 [Script Properties](../configuration.md#script-properties)

1. **TASK-008**。試験用「送信待ち」が0件のときに `forwardPendingMail` を1回実行する。`sent: 0`、`skipped: 0`、`failed: 0`、`postAttempts: 0` で正常終了し、投稿とラベル更新が0件なら合格とする。
2. **T7 の返信**。試験受信用 Gmail から許可リストに登録した別の送信元へ、本文が `返信元だけの確認文` の架空メールを送る。送信元の Gmail で返信を開き、`今回の返信だけを表示` と追記して試験受信用 Gmail に返信する。元の引用は Gmail が作った状態で送る。
3. **T7 の転送**。同じ送信元の Gmail で、本文が `転送元の確認文` の別の短い架空メールを開き、「転送」で試験受信用 Gmail へ送る。本文の先頭には何も入力せず、署名が自動で付いた場合はこの試験では取り除く。
4. 受信した2通の対象 From と受信日時を確認し、試験用「送信待ち」を付ける。`inspectPendingMail` が `prepared: 2`、`failed: 0` なら、`forwardPendingMail` を実行する。試験チャンネルに各1件、GAS のログが `sent: 2`、`confirmedPosts: 2`、`failed: 0`、Gmail の2通が「送信済み」なら転送結果は合格。返信では追記だけが表示され、転送では元のヘッダーと本文が表示されることを確認する。ログの共有は短縮コミット ID、件数、合否、定型コードに絞る。

投稿結果に不一致があれば、Discord の投稿と Gmail のラベルを照合してから再実行を判断する。 [問題発生時の実行ログ](../configuration.md#問題発生時の実行ログ)


## ntfy 通知の試験

ntfy での受信と通知抑制は、[結合試験の設定と操作](#メールによる最終通知の試験)に従って確認する。[結合試験の再開条件](../mvp-plan.md#結合試験の対象版と再開条件)がそろうまで、試験操作は保留する。

Discord と Cloudflare の数値コード、60分後の再通知、ntfy 送信失敗後の15分間隔はローカルの模擬応答と時刻で検証する。

## メールによる最終通知の試験

TASK-013 と TASK-014 を同じ試験で確認する。試験 Worker `gmail-notifier-relay-test` は反映済みの `c53a250` を使う。試験 GAS `gmail-notifier-test` の候補は `39c6760` で、反映状況は未確認。[結合試験の再開条件](../mvp-plan.md#結合試験の対象版と再開条件)がすべてそろったら、本人が試験 Discord と閲覧制限を確認済みの試験 ntfy トピックを使って操作する。

### 結合試験で使うスクリプト プロパティ

試験 GAS の **プロジェクトの設定 → スクリプト プロパティ** で、下表の項目を照合する。中継の疎通は従来の試験で確認済み。試験 GAS の現在の設定は、結合試験の前に本人が照合する。`DISCORD_RETRY_UNTIL_MS` と `NTFY_FORWARDING_NOTICE` などの実行状態は GAS が管理する。 [設定値の定義](../configuration.md#script-properties)

| 設定名 | 要否 | 値の入手元と確認状況 |
| --- | --- | --- |
| `DISCORD_RELAY_URL` | 必須 | 反映済みの試験 Worker の HTTPS URL。試験 GAS の登録先を照合する。 |
| `DISCORD_RELAY_TOKEN` | 必須 | 試験 Worker に登録した同名の Secret と同じ値。本人が復元できることを確認する。 |
| `DISCORD_WEBHOOK_URL` | 中継時は登録不要 | 試験用 Webhook URL は Worker の Secret。試験 GAS からは外す。 |
| `ALLOWED_SENDERS` | 必須 | 架空メールを送る試験用の送信元。Gmail フィルタと照合する。 |
| `PENDING_LABEL`、`SENT_LABEL` | 必須 | 試験 Gmail に作成済みの「送信待ち」と「送信済み」。互いに別のラベルか確認する。 |
| `START_AT` | 必須 | 本人が決める試験の開始日時。試験メールの受信より前であることを確認する。 |
| `NTFY_TOPIC_URL` | ntfy 試験に必須 | 本人が把握している URL。送信・購読の許可範囲と試験 GAS への登録は未確認。 |
| `NTFY_ACCESS_TOKEN` | `39c6760` で ntfy を使う場合は必須 | 現状トークンなし。対応する試験版と認証条件の確定を待つ。 |
| `NTFY_ENVIRONMENT` | 任意 | 試験は `test`。未設定でも `test` になる。 |
| `FALLBACK_EMAIL_TO` | メール切替試験に必須 | 障害通知の宛先メールアドレス。監視対象の Gmail アカウントとは別のアカウントのアドレス1件を本人が登録する。登録は未確認。 |
| `DISCORD_MENTION_USER_ID` | 任意 | メンションを確認する場合は本人の Discord ユーザー ID。未設定でも結合試験は可能。 |

`[GMAILNOTIFIERALERT]` は、障害通知メールの固定件名マーカー。障害通知のコピーが監視対象の Gmail に届いても「送信待ち」を付けないよう、試験 Gmail のフィルタで除外する。GAS 自身もこのマーカーを含む件名を転送対象から外す。

### 結合試験の操作と合格条件

1. Worker の反映版が `c53a250` であることを照合し、[Datadog のログ設定](#worker-の-datadog-ログの試験)を確認する。試験 GAS の15分トリガーを外し、実行が終了してから、[共通の clasp 手順](#試験用-gas-に-clasp-で修正版を反映)で確定した GAS 候補を反映する。`39c6760` を使う場合は `Pushed 4 files` と `Code.gs` 先頭の `39c6760` を確認する。
2. 上の表に従ってスクリプト プロパティを照合する。試験 Gmail で「送信待ち」を付けるフィルタの **含む** に `-subject:GMAILNOTIFIERALERT` を追加し、既存の条件とラベル設定を確認する。障害通知メールの送信元は `ALLOWED_SENDERS` から外す。架空メール1通だけを試験用「送信待ち」にし、`inspectPendingMail` を手動実行する。メール送信権限 `script.send_mail` を求められたら、トリガーを所有する試験用 Google アカウントで承認する。`prepared: 1`、`failed: 0` を確認して次へ進む。 [Gmail の検索演算子](https://support.google.com/mail/answer/7190?hl=ja) · [トリガーの実行アカウント](https://developers.google.com/apps-script/guides/triggers/installable#restrictions)
3. 正しい値を復元できることを確認し、試験 GAS の `DISCORD_RELAY_TOKEN` を次のコマンドで生成した別の値に変える。ntfy は確定した試験条件で HTTP 送信が失敗する状態にする。トークンを使う試験で、試験トピックへの送信権限を持つ正しいトークンが確認できている場合に限り、2番目のコマンドで生成した値を試験 GAS の `NTFY_ACCESS_TOKEN` に一時設定する。URL のみの場合は、確定した再現条件に従う。

```sh
openssl rand -hex 32
```

```sh
printf 'tk_%s\n' "$(openssl rand -hex 24)"
```

4. **認証拒否とメール切替。** `forwardPendingMail` を1回実行し、実行時刻（JST）を控える。GAS の `RELAY_AUTH_REJECTED`、`NTFY_POST_FAILED`、`FALLBACK_EMAIL_SENT` と、宛先に件名 `[GMAILNOTIFIERALERT] Discord 転送障害` のメール1件を確認する。メールに Worker の `auth`、HTTP 401、ntfy の失敗コードがあり、架空メールの件名・本文やトークンが含まれないことを確認する。同じ実行時刻の Datadog に Worker の `POST`・HTTP 401・`warn`・`auth` が1件あり、Discord は0件で Gmail は「送信待ち」のままなら合格。`NTFY_INVALID_CONFIG` が出た場合は、設定不備として記録し、この試験を中断する。
5. **メールの重複抑制。** 直後に再実行し、`webhook_blocked`、`postAttempts: 0`、新規メール0件、Discord 投稿0件、元の「送信待ち」の維持を確認する。
6. **復旧と正常投稿。** 試験 GAS の中継トークンと ntfy 設定を元に戻す。対象の架空メールが Discord で未投稿であることを確認し、`resumeDiscordWebhook` で `unblocked` を確認してから `forwardPendingMail` を1回実行する。同じ実行時刻の Datadog に Worker の `POST`・HTTP 200・`info`・`posted` が1件あり、GAS で `sent: 1`、`confirmedPosts: 1`、`failed: 0`、Discord で投稿1件、Gmail で「送信済み」、新規の ntfy とメールが各0件なら復旧は合格。
7. **ntfy 成功時のメール抑制。** 別の架空メール1通だけを「送信待ち」にし、試験 GAS の `DISCORD_RELAY_TOKEN` だけを不一致にして `forwardPendingMail` を1回実行する。GAS の `NTFY_SENT`、試験 ntfy の受信1件、障害通知メール0件、Discord 投稿0件、元の「送信待ち」の維持を確認する。ntfy 通知には Discord に届いていない可能性、`Worker auth`、`GAS RELAY_AUTH_REJECTED`、HTTP 401 があり、メール内容やトークンを含まないことを確認する。直後の再実行で `webhook_blocked`、`postAttempts: 0`、新規の ntfy とメールが各0件なら同じ状態での抑制も合格。手順6で復旧する。

手順4で中断し、`RELAY_AUTH_REJECTED` が記録されている場合は、手順6で送信経路を復旧し、元の架空メールが「送信済み」になったことを確認する。停止解除だけでは通知の抑制状態は解消しない。設定不備を解消し、再開条件を満たした時点で、別の架空メール1通を用意して手順2から再試験する。

Datadog の Logs では `service:gmail-notifier-relay env:test version:c53a250` と各 GAS 実行時刻で絞る。401 は `@http.method:POST @http.status_code:401 status:warn @error.kind:auth`、200 は `@http.method:POST @http.status_code:200 status:info @relay.outcome:posted` で確認する。各ログにメール内容や認証情報が含まれないことを確認する。見つからない場合は Worker の版とタグを照合し、Cloudflare の Workers Logs で `datadog_log_delivery` を確認する。

60分後のメール再通知、メール失敗後の15分間隔、通知メールの再転送防止はローカルの模擬応答で確認する。投稿の成否が不明なら、再実行の前に Discord の投稿と Gmail のラベルを照合する。試験途中で中断した場合は試験用の値を復元し、未送信と停止の状態を確認するまでトリガーを停止したままにする。確認が終わったら試験トリガーを再開し、版・時刻・件数・定型コード・合否を案件記録に残す。

## Worker の Datadog ログの試験

試験 Worker 単体で、Worker 自身が送るログの到達を確認する手順。試験 Worker `c53a250` での単体確認は合格済み。結合試験で同じ版を使う場合は設定だけを照合する。Worker の **Settings → Runtime variables and secrets** で、`DD_API_KEY` が **Secret**、`APP_VERSION` が Worker の短縮コミット ID を値に持つ通常変数、`DD_ENV` が未設定または `test` であることを確認する。Workers Logs ではカスタムログの保存を有効にし、Invocation Logs を無効にする。 [Datadog の設定](../configuration.md#worker-の-datadog-ログ設定) · [Worker 単体の合格記録](../mvp-plan.md#障害調査用ログの実装と検証)

下記のコマンドの URL を試験 Worker のルート URL に置き換えて1回実行し、HTTP `405` を確認する。

```sh
curl -sS -o /dev/null -w 'HTTP %{http_code}\n' 'https://試験Workerのホスト名/'
```

Datadog の Logs で `service:gmail-notifier-relay env:test` に `version` と実行時刻を加えて絞る。メソッド `GET`、HTTP `405`、`error.kind` が `method` のログが1件あり、Discord の投稿が増えなければ到達確認は合格。

試験 GAS からの HTTP 401 と HTTP 200 のログは、[結合試験の操作と合格条件](#結合試験の操作と合格条件)に従って確認する。 [Datadog の Logs API](https://docs.datadoghq.com/api/latest/logs/)

## 結果の共有と中断

共有するのは試験識別子、対象コミット、実行時刻（日本時間）、投稿・通知の件数、ラベルの確認結果、合否。結合試験では Worker と GAS のコミットと、同じ実行時刻で照合した Datadog の件数・HTTP ステータスも添える。失敗時は取得できた定型コードを記す。Webhook URL、元メール、投稿本文、プロパティ一覧、実行ログ全体は共有しない。

意図しない投稿、権限の相違、本文や秘密情報のログ混入があれば、試験トリガーを外し、手動実行も止める。T3 で架空の URL を設定したまま中断した場合は、試験用 URL を GAS に直接復元するか、停止した状態で次の判断を待つ。発生事象と停止・復旧の結果は該当課題に記録する。
