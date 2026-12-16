# 固有用語集

共通用語は Engineering Governance の[共通用語集](../../engineering-governance/docs/glossary.md)を参照する。固有用語の適用先は[初回 MVP の要件](requirements.md)。製品仕様に由来する名称は同文書の公式資料を参照する。2026-12-14 に本プロジェクトでの用法を確認した。

| 推奨表記 | 英語または識別子 | 定義と適用文脈 | 旧称・表記揺れ |
| --- | --- | --- | --- |
| 許可リスト | allowlist | GAS が転送対象として認める送信元メールアドレスの設定。Gmail フィルタと併用する | 検出ルール TERM-11 |
| 送信待ち | pending | 転送候補を示す Gmail ラベル。送信失敗時はメールに残る | 登録なし |
| 送信済み | sent | Discord への投稿成功を確認したメールに付ける Gmail ラベル | 登録なし |
| 切り詰め | truncation | 上限を満たすよう本文の末尾を省き、投稿末尾に `Truncated...` を付ける処理 | 検出ルール TERM-12 |

## 検出ルール

| ルールID | 避ける表記 | 推奨表記 | 適用条件 |
| --- | --- | --- | --- |
| TERM-11 | ホワイトリスト | 許可リスト | 説明文の転送対象の設定 |
| TERM-12 | trancate、トランケート | 切り詰め | 説明文の投稿本文の処理 |

## 検査対象と除外

以下に列挙した Markdown の説明文・表記とローカルリンクを検査する。固有用語集は規則構造・リンクのみを検査する。インラインコード、引用、URL とリンク先、実行例の入力値は用語候補から除外する。用語とリンクの検査結果の読み方や、共通文書の参照範囲は[文書検証手順](validation.md)を参照する。

<!-- terminology-config:start -->
```json
{
  "targets": [
    "AGENTS.md",
    "docs/backlog.md",
    "docs/configuration.md",
    "docs/glossary.md",
    "docs/mvp-plan.md",
    "docs/requirements.md",
    "docs/runbooks/start-production.md",
    "docs/runbooks/verify-forwarding.md",
    "docs/task-009-doc-structure-review.md",
    "docs/validation.md"
  ],
  "allow": []
}
```
<!-- terminology-config:end -->
