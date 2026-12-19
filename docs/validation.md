# 文書検証手順

## 対象と実行

リポジトリ直下から次を実行する。1行目は文書・コード・設定の変更時、2行目は文書検査の処理・設定形式を変更したときに実行する。

```sh
python3 -B scripts/check_docs.py
python3 -B -m unittest discover -s tests -v
```

[固有用語集](glossary.md#検査対象と除外)と[共通用語集](../../engineering-governance/docs/glossary.md)の登録規則を使う。1行目の検査には、列挙した自プロジェクトの文書の表記と、許可した自プロジェクト・Engineering Governance 内へのローカルリンクを含める。共通文書は `scripts/check_docs.py` の明示一覧だけを見出し照合のために読み取る。認証情報、実データ、ログ、任意のディレクトリの探索は検査対象外とする。

Engineering Governance の用語チェッカーを参照するため、`gmail-notifier` と `engineering-governance` を同じ親ディレクトリに配置する。確認済みの版は[作業ルール](../AGENTS.md#目的と適用範囲)を参照する。2026-12-14 に確認した Python の標準ライブラリと共通側の既存処理を使い、依存パッケージの追加を省く。 [Python の importlib](https://docs.python.org/3/library/importlib.html) · [共通側の検証手順](../../engineering-governance/docs/terminology-validation.md)

| 終了コード | 結果 |
| --- | --- |
| 0 | 検査範囲内に表記・リンクの指摘なし |
| 1 | 表記・リンクの指摘あり。ファイル名・行番号・コードから確認する |
| 2 | 文書や規則の読取り失敗・構文不備などによる検査不能 |

## 意味のレビューと記録

検査結果とは別に、確定した要件と提案の区別、課題と完了条件の対応、権限・秘密情報の扱い、および参照先の本文を確認する。外部 Web リンクや通常と異なる Markdown 構造の検証範囲は[共通側の制約](../../engineering-governance/docs/terminology-validation.md#制約と改善判断)を参照する。コード内の識別子や実データを自動照合する処理は含まれない。

日付・対象版・コマンド・結果・意味のレビュー・残課題を既存の案件記録へ残す。アプリケーションの検証項目と実環境での確認は[開発計画](mvp-plan.md#検証項目)を参照する。

同じ検査が繰り返し成功した場合は、完了記録に対象版と最終結果をまとめる。途中は失敗・未確認事項・判断の変更と、その根拠になった結果を記録する。対象版や検査範囲が変わり、その差が判断に必要な場合は途中でも記録する。

## 転送処理のローカル確認

リポジトリ直下で `node --test tests/forwarding.test.cjs` を実行する。架空メールと Gmail・Discord の模擬応答を使い、対象判定、文字数上限、送信状態、失敗時の挙動を確認する。実際の定期実行、投稿表示、閲覧権限を含む T1〜T4 の完了条件は[開発計画](mvp-plan.md#検証項目)に従う。

TASK-013 は `node --test tests/forwarding.test.cjs tests/relay.test.mjs` で、ntfy の通知内容と抑制・再試行、Worker の診断ヘッダーを模擬応答で確認する。 [ntfy 通知の試験](runbooks/verify-forwarding.md#ntfy-通知の試験)

同じコマンドでメールへの切替、宛先設定、再送間隔、通知メールの再転送防止を確認する。ローカルでは `MailApp` を模擬する。 [メールによる最終通知の試験](runbooks/verify-forwarding.md#メールによる最終通知の試験)

TASK-014 は `node --test tests/relay.test.mjs` で、Datadog のログ件数・内容と、送信失敗時の Worker の応答を模擬応答で確認する。 [Worker の Datadog ログの試験](runbooks/verify-forwarding.md#worker-の-datadog-ログの試験)

実サービスを使う手順は[試験環境で転送を検証する](runbooks/verify-forwarding.md)を参照する。
