# gmail-notifier の作業ルール

## 目的と適用範囲

`gmail-notifier` は、個人用 Gmail の指定条件に合うメールを Google Apps Script（GAS）から Discord の Webhook に転送するアプリケーションプロジェクトです。本書はこのプロジェクト配下の作業に適用します。

共通ルールは同じ親ディレクトリにある [Engineering Governance](../engineering-governance/README.md) を正本とします。2026-12-12 に適用を確認したコミットは `5296dea48465a16710b66477f406b29d928de5f3` です。

## 作業開始時に読む本文

- 本書、[用語管理ポリシー](../engineering-governance/policies/terminology.md)、[共通用語集](../engineering-governance/docs/glossary.md)、[責任分界](../engineering-governance/collaboration.md#責任分界)、[セキュリティの必須事項](../engineering-governance/policies/security.md#必須事項)を読みます。
- 本プロジェクトの[用語集](docs/glossary.md)、[課題一覧](docs/backlog.md)、対象の[要件](docs/requirements.md)・[完了条件](docs/mvp-plan.md#マイルストーン)・[検証手順](docs/validation.md)を確認します。未整備または参照不能の場合は、対象と理由を報告して適用を未確認とします。
- 同じチャットでは、本文を確認済みで変更のない範囲を再利用できます。再利用の可否は[本文の再利用と再読判定](../engineering-governance/docs/chat-management.md#本文の再利用と再読判定)に沿って判断します。

## 作業に応じて読む本文

| 作業 | 参照先 |
| --- | --- |
| 要件・設計・技術選定 | [共通設計原則](../engineering-governance/principles.md)、[MVP の範囲管理](../engineering-governance/decision-framework.md#mvpの範囲管理)、[公式情報を起点とする検討](../engineering-governance/decision-framework.md#公式情報を起点とする検討)、[ADR を残す条件](../engineering-governance/decision-framework.md#adrを残す条件) |
| テストの計画・実行・診断 | [個人利用の品質](../engineering-governance/policies/service-quality.md)、[テスト範囲の項目別合意](../engineering-governance/policies/service-quality.md#テスト範囲の項目別合意) |
| 文書・README・runbook の追加・変更 | [文書管理の共通ルール](../engineering-governance/docs/document-management.md)の該当節 |
| 課題の登録・更新・所属変更・完了移動 | [課題一覧の書式と判断材料](../engineering-governance/collaboration.md#課題一覧の書式と判断材料)、[タスクの所属と親子関係](../engineering-governance/collaboration.md#タスクの所属と親子関係) |
| 実環境の設定・復旧・共有基盤に関わる変更 | [セキュリティ](../engineering-governance/policies/security.md)、[バックアップと復旧](../engineering-governance/policies/backup-and-recovery.md)、該当する場合は[共有基盤変更](../engineering-governance/policies/shared-infrastructure.md) |
| Git・GitHub 操作 | [Git・GitHub の学習ルール](../engineering-governance/AGENTS.md#gitgithubの学習ルール)と、初回設定等では[学習手順](../engineering-governance/docs/git-learning.md) |
| 他プロジェクトとの相談・変更要求 | [他領域への変更要求](../engineering-governance/collaboration.md#他領域への変更要求)、[正本参照を使うチャット間連携](../engineering-governance/docs/chat-management.md#正本参照を使うチャット間連携) |

## 作業と権限

- 初回開発と機能追加ごとに、目的・最小範囲・対象外・完了条件を決めます。実装の検証は、ユーザーと項目ごとに合意した範囲で行います。
- Gmail・GAS・Discord の実環境の設定変更、実メールの取得・外部送信、他プロジェクトの変更は、依頼で許可された対象と操作に限ります。試験には架空メールと用途を分けた試験用の設定を使います。
- Discord の Webhook URL は秘密情報として扱い、エージェントは実値を読み取りません。Git・文書・ログ・チャットには、実値や実メールの内容を記録せず、設定名や参照先で案内します。
- 共通ルールの解釈・適用や責任分界の調整が必要な場合の相談先は `Governance | Project Coordination` です。相談の下書きと送信の権限は個別に確認します。

## 共用スキル

[共用スキル選択表の書式](../engineering-governance/docs/document-management.md#共用スキル選択表の書式)に従います。正本は `/Users/ykawamata/Development/engineering-governance/skills/<スキル名>/SKILL.md` です。参照できない場合は対象と理由を報告し、適用を未確認とします。

| 作業条件 | スキル名 |
| --- | --- |
| 変更した文書の既定検査・意味のレビューを行い、結果と未確認事項を記録する | `doc-change-validation` |
| テストの範囲を整理し、合意した項目を実行・診断・記録する | `test-workflow` |
| ユーザーが実行する作業手順を作成・修正・レビューする | `user-run-instructions` |
| チャット間の相談・依頼・結果報告の下書きを作る。送信は明示された依頼の範囲に限る | `chat-handoff` |
| 初期化済みのリポジトリで日常の差分確認・対象限定のコミット・push を案内する。代行は許可範囲に限る | `git-daily` |

## 文書・課題・版の管理

- 要件、開発文書、プロジェクト・課題管理の正本は `docs/` に置き、再利用する運用手順は `docs/runbooks/` に置きます。課題一覧では親プロジェクトを `gmail-notifier` とし、所属・状態・次の行動・詳細の参照先を管理します。
- コードと文書は Git で管理し、本プロジェクトの版および GAS に反映した版の識別には短縮コミット ID を使います。Engineering Governance の適用版は完全なコミット ID と確認日を記録します。Git の代行は依頼で許可された操作に限ります。
- 文書変更後は用語チェック・参照リンクの確認・意味のレビューを行います。本プロジェクトの固有用語・検出ルールは[用語集](docs/glossary.md)、検査の範囲と実行方法は[文書検証手順](docs/validation.md)で管理します。プロジェクト直下から `python3 -B scripts/check_docs.py` を実行します。既定検査の未導入・未実施・検査不能は区別して報告し、検証結果と残作業は既存の案件記録へ戻します。

## Claude CLI レビュー

- Claude のレビューは原則行わず、ユーザーが依頼したときだけ、指定された範囲を1回実行します。修正後の再確認も、依頼があるときだけ行います。
- 送信先・認証・再送の仕組みを大きく変えるときは、最終報告でレビューを1行で提案します。自動では実行しません。
- ユーザーは種類（文書・仕様・コード）と範囲を指定します。範囲が不明なら、実行前に確認します。
- Codex が所見を正本と照合して採否を決め、採用分を修正します。結果は対象の既存の案件記録に短く残します。

| 種類 | 見る点 |
| --- | --- |
| 文書 | 手順の実行可能性、古い記述、重複 |
| 仕様 | 矛盾、抜け、未決事項 |
| コード | 不具合、仕様とのずれ、情報漏れ、テスト不足。関係する仕様を照合先に加える |

### 入力を確認して実行する

1. Codex の通常確認で分かった所見を先に控えます。依頼文には種類、対象の版、見る点と、`CLAUDE.md` の「Claude の役割」の該当内容を明示します。
2. 渡す資料は、許可されたレビュー対象と照合先の必要箇所に絞ります。各資料にパスと版または見出しを添え、実メール・Webhook URL・認証情報などが混入していないことを外部送信の前に確認します。
3. 差分レビューでは、対象パスを明示した `git diff --no-ext-diff --no-textconv <基準の版> -- <対象>` を先に別操作で実行します。終了コードが0で、意図した対象と一致する差分を確認できた場合だけ、その確認済みの差分を入力に加えます。取得失敗は中断し、空の差分は「差分なし」とします。未追跡ファイルは差分に出ないため、レビューが許可されたものだけ個別の資料として確認します。渡せる資料がなければ Claude を起動しません。

確認済みの資料をアクセス権限0600の一時ファイルにまとめ、そのパスを `review_input` に設定します。下記の実行後は一時ファイルを削除し、案件記録には資料本文や応答全文を保存せず、判定と必要な参照を残します。

```sh
time claude -p "<依頼文>" \
  --model opus --effort high --safe-mode \
  --tools "" --strict-mcp-config --disallowedTools "mcp__*" \
  --no-session-persistence --max-budget-usd 2 --output-format json \
  < "${review_input:?確認済みの入力ファイルを指定してください}"
```

`--safe-mode` では通常の `CLAUDE.md` の自動読込みを止めるため、役割は依頼文で渡します。ローカルファイルを読むツールは与えず、指定した入力でレビューします。コマンドが失敗した場合や JSON の `is_error` が真の場合は、レビュー結果として採用せず、失敗として記録します。[Claude Code CLI リファレンス](https://code.claude.com/docs/en/cli-reference)（2026-12-18 確認）

### 次回のレビュー結果を記録する

次にユーザーの依頼でレビューした案件の既存記録に、対象版と結果に加え、通常確認で見つかっていなかった有効な指摘の件数・要旨と採否、準備から所見照合までの所要時間（CLI の実行時間も記録）、取得できた費用を残します。`total_cost_usd` を使う場合は CLI の推定額と明記し、取得できない時間や費用は未取得とします。[Claude Code の JSON 出力](https://code.claude.com/docs/en/headless#get-structured-output)（2026-12-18 確認）
