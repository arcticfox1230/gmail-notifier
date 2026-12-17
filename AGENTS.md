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
- Codex が所見を正本と照合して採否を決め、採用分を修正します。レビュー用ファイルは作らず、採否を既存の課題の記録に1〜2行で残します。

| 種類 | 見る点 |
| --- | --- |
| 文書 | 手順の実行可能性、古い記述、重複 |
| 仕様 | 矛盾、抜け、未決事項 |
| コード | 不具合、仕様とのずれ、情報漏れ、テスト不足。関係する仕様を照合先に加える |

プロジェクト直下で次のコマンドを実行します。モデルと思考量は省略しません。

```sh
claude -p "<依頼文>" \
  --model opus --effort high \
  --tools "Read" --add-dir ../engineering-governance --strict-mcp-config \
  --no-session-persistence --max-budget-usd 2 < /dev/null
```

依頼文には、種類、対象、照合先、見る点、気になる点を書き、「CLAUDE.md の役割に従い、結果だけを返してください。」で結びます。対象と照合先はファイルのパスと見出しで示します。変更分をレビューするときは `< /dev/null` を外し、先頭に `git diff <基準の版> -- <対象> |` を付けます。未追跡の新規ファイルは差分に出ないため、依頼文にパスを書きます。
