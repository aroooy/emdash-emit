# Backlog Proposal: リモート過去リビジョン一覧取得 & オフロード救済（Remote Revision Rescue）

- **Status**: Backlog / Future Proposal（未実装・バージョン未定）
- **Date**: 2026-12-06
- **Context**: `v0.3.5` リリース後の議論（非 Git ワークスペース運用時のロールバック救済）

---

## 1. 背景と目的

- ワークスペースを **Git 管理していないユーザー**が「◯◯時点（以前プッシュした時点）の内容に戻してほしい」と AI エージェントに依頼した場合、現状の Emit では過去バージョンの記事データを参照・救出する手段がない。
- 一方、Emit 自身の `.emit/cache.db` に世代履歴を二重保持する設計は、キャッシュ肥大化・同期状態機械の複雑化・ローカルで `pull`/`push` していない中間版の欠落を招くため**採用しない**。
- 代わりに、**EmDash サーバー側が保持しているリビジョン履歴をオンデマンドで照会・オフロードする**ことで、Emit を軽量に保ったまま過去データの救出を可能にする。

---

## 2. 事前調査で判明した EmDash API の現状（2026-12-06 `aroooy.net` 実査）

1. **REST API（`/_emdash/api/openapi.json` / OpenAPI 3.1.0, 全 109 パス）**:
   - 過去リビジョン一覧や任意 `revisionId` を取得する REST エンドポイントは存在しない。
   - `/_emdash/api/content/{collection}/{id}/compare` は **live と現在の draft の 2 点比較**のみ。
   - `/_emdash/api/content/{collection}/{id}/restore` は **ゴミ箱（trash）からの復元**であり、過去リビジョン復元ではない。
2. **EmDash 組み込み MCP（`/_emdash/api/mcp` / JSON-RPC over Bearer Auth）**:
   - Emit がすでに `byline_list`（`src/sync/bylines.ts`）で利用しているのと同じエンドポイント・同じ Bearer トークン経路に、以下の 2 ツールが公開されている。
     - **`revision_list`**（`readOnlyHint: true`）: `collection`, `id` (ID/slug), `limit` (1〜50, 既定 20) を受け取り、公開・更新時に作成されたリビジョン履歴を新しい順で返す（対象コレクションが `revisions` をサポートしている必要あり）。
     - **`revision_restore`**: `revisionId`, `overrideLock?` を受け取り、指定リビジョンのデータでサーバー上の **現在の draft** を置き換える（自動公開はしない）。
   - ※ **`revision_get`（指定 `revisionId` の本文だけを非破壊で単体取得するツール）は MCP 側にも公開されていない**。

---

## 3. 着手前の確認事項（Open Question）

- **`revision_list` のレスポンスに記事スナップショット本体（`data` / `content`）が含まれるか？**
  - **Pattern A（`data` を含む場合）**:
    - `revision_list` 1 回の読み取りだけで、サーバー側の draft を一切書き換えずに任意の過去リビジョンを Markdown へ変換し、`.emit/queries/revisions/<articleId>-<revId>.md` へ**非破壊オフロード**できる。
  - **Pattern B（メタデータのみ返す場合）**:
    - 非破壊での過去本文オフロード単体は不可となるため、`revision_list` で日時・リビジョンを確認 → ユーザー承認後に `revision_restore` でサーバー上の draft を差し替え → `emit pull <id>` で取り込む 2 段階フロー（または EmDash 側への `revision_get` 追加要望）を検討する。

---

## 4. 想定インターフェース案（Pattern A を前提とした場合）

- **CLI**:
  - `emit revisions <fileOrId> [--limit <n>]` — 過去リビジョン一覧を表示（0-HTTP ではなくリモート MCP `revision_list` を 1 回呼び出す）。
  - `emit revisions <fileOrId> --rev <revisionId>` — 指定リビジョンを Portable Text → Markdown（Frontmatter 含む）へ変換して `.emit/queries/revisions/<articleId>-<revisionId>.md` にオフロード保存（**`content/` の正本ファイルは直接上書きしない**）。
- **MCP**:
  - `sync_revisions({ filePath?, id?, limit?, revisionId?, offload? })`
  - 一覧取得時はコンテキスト節約のためコンパクトなメタデータのみ返却し、`revisionId` 指定時は `.emit/queries/revisions/` へオフロードしたファイルパスと要約を返す。

---

## 5. 設計上の注意点

- **正本・キャッシュ不変**: オフロード先は `.emit/queries/revisions/` とし、`base_snapshots` や `sync_state`、および `content/<collection>/...` は直接変更しない。反映は AI エージェントまたはユーザーが差分確認のうえ正本を編集し、`emit push` で行う。
- **関連リソースの整合**: 過去リビジョンの本文を戻しても、その後に `delete-media` や `delete-term` 等で削除されたメディア・タクソノミーまでは自動復元されないため、反映後は既存の `emit doctor` / `emit push` のプリフライトガードで参照整合を検証する。
- **正典ドキュメントとの分離**: 本ドキュメントは構想メモであり、実装着手までは `docs/sync-engine-and-revisions.md` および `docs/cli-and-mcp-reference.md` には記載しない。
