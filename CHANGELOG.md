# Changelog

All notable changes to the `emdash-emit` (`emit`) project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [0.3.9] - 2026-12-07

### Added & Changed

- **`iframe` Safe G9 Edits & Authoring Guide (`src/client/portable-text.ts`, `src/sync/preflight.ts`, `src/presentation/guide.ts`)**:
  - Added `validateAddedIframeBlock()` and `inspectIframeBlockEdit()` so adding or updating `_type: "iframe"` opaque blocks with a valid `https://` `src` (keeping `_type`, `_key`, and non-`src` structural keys unchanged) passes Guard G9 with a `warnings` notice and without `--allow-modified-opaque-blocks`. Invalid/non-`https://` URLs and structural key edits remain blocked.
  - Updated `sync_guide` (`MEDIA_SECTION`) with `_type: "iframe"` (`embed/...` URL) instructions and `seo.image` authoring guidance (`null` recommended, or `/_emdash/api/media/file/<storageKey>`).
- **`verifyLive` `og:image` Diagnostics (`src/client/http.ts`, `src/presentation/article_report.ts`)**:
  - Added `ogImageMethod?: 'HEAD' | 'GET'` to `LiveVerificationResult` (omitted when timing out before the image request).
  - Updated `formatLiveVerificationLine()` to include `ogImageUrl` and `[HEAD]`/`[GET]` on failure so `og:image 404` causes can be diagnosed immediately.
- **`seo.image` Provenance Resolution & 404 Protection (`src/sync/media/companions.ts`, `src/sync/push/media_stage.ts`, `src/sync/push/index.ts`, `src/sync/guards.ts`)**:
  - Added `resolveSeoImageProvenance()` and wired `resolveSeoImageValue()` across all 3 `pushArticle()` paths (create, update, and conflict-merge re-push).
  - Automatically resolves bare ULIDs and local mirror paths (`media/...`, `../../../../media/...`) to `/_emdash/api/media/file/<storageKey>` via local companion YAML or fresh `snapshot_media` (stale snapshots >= 7 days emit a warning only without rewriting; unrelated non-ULID/non-path strings pass through unchanged).
  - Added `SEO_IMAGE_AMBIGUOUS_MEDIA_REFERENCE` and `SEO_IMAGE_UNRESOLVED_MEDIA_ID` (`409`, bypassable only via `--force`) to `OPERATIONAL_ERROR_CODES` and `REMEDIATION_MAP`.
- **Documentation Sync**:
  - Updated `README.md` (`3-Tier AST Engine` section and `25 Preflight Checks` heading), `docs/markdown-and-ast.md` (Guard G9 Class 1/3 rules), and `docs/sync-engine-and-revisions.md` (`LiveVerificationResult` shape).

---

## [0.3.8] - 2026-12-06

### Added & Changed

- **`gallery` & `core:gallery` Dual Support under Guard G9**:
  - Extended `inspectOpaqueBlockChanges()` (`src/client/portable-text.ts`) and `preflight.ts` to support both legacy `_type: "gallery"` and `_type: "core:gallery"` blocks for safe `images` additions, removals, and reorderings (interpolating the actual block `_type` in reasons/warnings; `gallery` ↔ `core:gallery` type changes remain blocked).
  - Updated `src/presentation/guide.ts` gallery example to `_type: "gallery"` with an `emit preview` verification note.
- **Canonical Media Diff Default-ON (`Changed`)**:
  - Enabled `canonical` media-ref normalization by default in `inspectArticleDiff()` (`options.canonical !== false`), CLI `emit diff` (`--no-canonical` to opt out; `--canonical` kept as a compatible alias), and MCP `sync_diff` (`canonical: false` to inspect raw media path diffs), resolving `candidateStorageKeys` from `cache.listMediaStates()` and keeping `classifyModifiedReason()` aligned.
- **`media-diff` / `sync_media_diff` Reason & Locale Classification**:
  - Added `reason` (`'missing-media-alt' | 'missing-article-alt' | 'text-diff'`), `locale`, and pre-filter totals (`totalMismatchCount`, `byReason`, `byLocale`) to `MediaDiffResult`, plus `--reason` / `--locale` filters on CLI & MCP.

---

## [0.3.7] - 2026-12-06

### Added & Changed

- **Context Compression & `config.json` Missing Diagnostics**:
  - Summarized `[LOCAL_IMAGE_AUTO_UPLOAD] Reused N already-promoted media asset(s)` warnings in `src/sync/push/media_stage.ts` to count + first 3 items by default; added `--verbose` / `verbose: true` on `push` (single & `pushAll`) for full lists.
  - Changed MCP `sync_doctor` default `offload` to `'auto'`, summarizing non-ok `details` arrays inline at 10 items while preserving full un-truncated payloads in `.emit/queries/`; added `--details` to CLI `emit doctor`.
  - Updated `doctor` `origin_consistency` check (`src/sync/doctor.ts`) to detect missing `.emit/config.json` and suggest `emit init` instead of diffing against `https://example.com`.
- **Media Search Sorting, Unused Filter & `media-diff` (26th MCP Tool)**:
  - Added `sort: 'createdAt:desc' | 'createdAt:asc'` and `unusedOnly: true` (0-HTTP with Epistemic `articleSnapshotStatus` / `unusedCoverageWarning` framing) to `emit media-search` / `sync_media_search`.
  - Added independent `emit media-diff` / MCP `sync_media_diff` (`runMediaDiff` in `src/sync/media/media_diff.ts`) to compare article `![alt]` against mirrored media YAML / `snapshot_media` `alt` & `caption` metadata (0-HTTP).
- **`core:gallery` Safe G9 Edits & Guide Enhancements**:
  - Updated `inspectOpaqueBlockChanges()` (`src/client/portable-text.ts`) and `preflight.ts` to allow adding/removing/reordering canonical `asset` items in `core:gallery.images` while keeping existing items and top-level structural keys protected by Guard G9.
  - Updated `src/presentation/guide.ts` with a minimal `core:gallery` block example and `featuredImage` auto-normalization note.
- **`ENTRY_LOCKED` Lock Diagnostics (`src/client/lock.ts`)**:
  - Included remaining lease duration (`expires in Xm Ys`), optional `acquiredAt`, and tab-close retry guidance in `ENTRY_LOCKED` errors.

---

## [0.3.6] - 2026-12-06

### Added & Changed

- **Post Revision History Declared Non-Scope Policy**:
  - Documented in `EMIT_MCP_INSTRUCTIONS` (`src/mcp/server.ts`), `emit guide` / `sync_guide` (`src/presentation/guide.ts`), `docs/sync-engine-and-revisions.md` (§3.5), `docs/safety-guards-and-diagnostics.md` (FAQ Q9), and `README.md` that Emit intentionally does not implement post revision history or past-revision rollback because the EmDash REST API (`/_emdash/api/openapi.json`) exposes no revision-history endpoints (directing users to local Git, EmDash Admin, or EmDash's own built-in MCP at `/_emdash/api/mcp` [`revision_list` / `revision_restore`]).
  - Added CLI/MCP symmetry assertions in `tests/mcp.test.ts` and `tests/cli.test.ts`.
- **Authoritative Spec Sync (`docs/architecture-and-layers.md`)**:
  - Updated SQLite schema documentation from `v10` to `v11` (including `sync_metadata` table) and added `taxonomyCacheTtlSeconds` to the `.emit/config.json` reference table.

---

## [0.3.5] - 2026-12-06

### Added

- **`emit diff --canonical` / MCP `sync_diff({ canonical: true })`**:
  - Added read-only `canonicalizeArticleMediaRefs()` (`src/utils/media-body-refs.ts`) and `canonical?: boolean` on `inspectArticleDiff()` (`src/sync/diff.ts`) to compare canonical EmDash media URLs (`/_emdash/api/media/file/<storageKey>`) instead of local relative paths (`../../../../media/<storageKey>`) without modifying disk files.
- **Taxonomy, Byline & OpenAPI TTL Caching (D1/HTTP Cost Reduction)**:
  - Upgraded `.emit/cache.db` to **Schema v11** (`src/db/migrations.ts`) with a generic `sync_metadata` key-value table (`getSyncMetadata`, `setSyncMetadata`, `deleteSyncMetadata` in `src/db/cache.ts`).
  - Added `taxonomyCacheTtlSeconds` in `.emit/config.json` (default `1800`s / 30 min) and `--refresh-taxonomies` / `refreshTaxonomies: true` on `pull` and `push` to skip redundant `pullTaxonomies()` and `syncRemoteBylines()` HTTP calls within TTL while auto-invalidating `taxonomies_synced_at:<origin>` on 4xx `TaxonomySyncFailure`, `update-term`, `delete-term`, and `termsOnly` promotions.
  - Cached `/_emdash/api/openapi.json` max batch limit (`openapi_max_limit:<origin>`, 24h TTL, success-only) in `getRemoteMaxBatchLimit()` (`src/sync/pull/list.ts`), passing `cache` from `orchestrator.ts` and `snapshot/index.ts`.

### Changed & Fixed

- **1-Line Taxonomy Summary (Context Hygiene)**:
  - Replaced truncated `maxTags` taxonomy hint dumps in `formatTaxonomiesHint()` (`src/sync/taxonomies.ts`) and callers (`new`, `pull`, `pull-taxonomies`, `sync_new`, `sync_pull`, `sync_pull_taxonomies`) with a concise 1-line summary (`Taxonomies: X categories, Y tags (see categories/<locale>/ and tags/<locale>/)`, or 0-term setup guidance). `--no-term-hints` / `termHints: false` remains accepted for backward compatibility.
- **Characterization Gate for Request 43 (`canonical` vs `disk-spelling`)**:
  - Added regression coverage in `tests/modified_reason.test.ts` verifying that canonical baselines matched against localized `disk-spelling` mirrors resolve cleanly as `synced` rather than `[ws]`.

---

## [0.3.4] - 2026-12-06

### Added

- **`modifiedReason` & Zero-Line `Modified` Diff Clarity**:
  - Added `ModifiedReason` (`'content' | 'pending-flag' | 'whitespace-only' | 'equivalent-after-normalization'`) and `classifyModifiedReason()` in `src/sync/diff.ts` with fail-safe priority (`additions + deletions > 0` always wins as `'content'`; conservative `'content'` fallback for unknown 0-line differences).
  - Updated `inspectArticleDiff()` to inspect `syncState` pending flags (`conflictPending`, `taxonomyConflictPending`, `taxonomyApplyPending`) and display clear, actionable `Status:` guidance when `Modified` with `+0 / -0 lines`.
  - Updated `getWorkspaceStatus()` (`src/sync/status.ts`) to classify `modifiedReason` within the 30-item `actionRequired` cap and surface compact CLI tokens (`[equiv]`, `[ws]`, `[pending:taxonomy]`, `[pending:conflict]`) in `emit status`.

### Fixed & Refactored

- **P0 Integrity Fixes**:
  - Fixed `findLayer2SiblingViolations()` in `tests/layering.test.ts` to strip both `.ts` and `.js`, resolve directory `/index` targets, isolate `sync/workspace/commit` as Layer 2-only (with `commitArticleSnapshot` removed from `sync/workspace/index.ts` barrel re-exports), and verify violations via a hermetic synthetic fixture.
  - Replaced non-existent `emit snapshot capture` CLI suggestions with `emit snapshot` across guards, snapshot pull, and presentation reports.
  - Fixed `sync_article_search` instructions in `src/mcp/server.ts` (snapshot-first 0-HTTP by default, `live: true` for FTS, removed non-existent `offline: true` mention).
  - Promoted `legacy_flat_layout` `suggestion` to top-level on `DoctorCheck` (`src/sync/doctor.ts`) so CLI `emit doctor` displays it.
  - Mapped legacy `syncLimit` in `loadConfig()` (`src/utils/config.ts`) so `resolvePostsSyncLimit` fallback is reachable.
- **P1/P2/P3 Alignment & Deduplication**:
  - Extracted shared Layer 0 `resolveWorkspaceContext()` kernel (`src/utils/workspace-context.ts`) for CLI and MCP, shared G15–17 pending guards (`src/sync/pending-guards.ts`), forwarded `config.concurrency` in MCP `sync_pull`, extracted `formatLocalFirstMediaSummary()`, `CacheDatabase.selectOne/selectAll`, `DEFAULT_COLLECTION`, and `isLegacyCompanionName()`, removed dead presentation exports, fixed G17 `--allow-unapplied-taxonomies` flag name, and aligned CLI/MCP/architecture/guardrails documentation.

---

## [0.3.3] - 2026-12-04

### Added

- **Per-Locale Sliding Window (`collection × locale`) with Single-Locale Fast Path**:
  - Added optional `locales?: string[]` in `.emit/config.json` (`loadConfig()` trims, lowercases, and deduplicates entries) and Layer 0 locale discovery helpers (`discoverCollectionLocales()`, `discoverWorkspaceLocales()` in `src/utils/workspace.ts`) ignoring reserved subdirectories (`drafts`, `_trash`, `conflicts`, `draft`, `published`, dot-dirs).
  - Updated `pullBatch()` (`src/sync/orchestrator.ts`) and `fetchStatusArticles()` (`src/sync/pull/list.ts`) to resolve locale mode per collection:
    - Explicit `--locale <lang>` / `sync_pull.locale`: pulls only that locale with `?locale=<lang>`.
    - Multi-locale (`config.locales` merged with local `content/<col>/<locale>/` or auto-discovered from `pullTaxonomies()` when `>= 2` locales exist): queries each `(collection, locale)` sliding window independently so high-volume locales never push other languages out of the window.
    - Single-locale (`<= 1` locale): keeps the zero-overhead unfiltered fast path (zero `?locale=` calls).
  - Scoped batch pruning in per-locale mode strictly to `content/<col>/<locale>/` prefixes so targeted `--locale` pulls never prune other languages, deduplicated duplicate ULIDs first-wins with warnings, warned on remote/query locale mismatches, and added one-shot HTTP `400` `?locale=` fallback for older EmDash servers.
  - Added `--locale <locale>` to `emit pull` (`src/cli/commands/pull.ts`) and `locale?: string` to MCP `sync_pull` (`src/mcp/tools/sync-pull.ts`), with unit tests in `tests/per_locale_window.test.ts`.

---

## [0.3.2] - 2026-12-04

### Fixed

- **Multi-Collection Snapshot Consistency (`snapshot`, `--status`, `--clear`, `--from-snapshot`)**:
  - Updated `captureWorkspaceSnapshot()` (`src/sync/snapshot/index.ts`) to accept `collections?: string[]`, sharing a single taxonomy sync, byline sync, and media library walk (`GET /_emdash/api/media`) across all target collections instead of repeating them per collection.
  - Updated `getWorkspaceSnapshotStatus()` and `clearWorkspaceSnapshot()` (plus CLI `emit snapshot --status` / `--clear` and MCP `sync_snapshot`) so omitting `-c` / `collection` inspects or clears **all** captured collections in `.emit/cache.db` rather than only `defaultCollection`.
  - Updated batch `emit pull --from-snapshot` and MCP `sync_pull({ fromSnapshot: true })` so omitting `-c` / `collection` restores **all** captured snapshot collections into `content/<collection>/...`.

---

## [0.3.1] - 2026-12-04

### Fixed

- **Remote Collection Discovery Envelope (`GET /_emdash/api/schema/collections`)**:
  - Updated `fetchRemoteCollections()` (`src/client/http.ts`) to parse EmDash's live `{ success: true, data: { items: [...] } }` response envelope (verified on `aroooy.net`; direct `data` / `items` arrays are also accepted defensively) and skip entries with `hidden: true`. Previously, live EmDash origins returning `data.items` triggered `Unexpected response shape` and fell back to `defaultCollection`.
  - Added regression test coverage in `tests/multi_collection.test.ts` and verified live resolution against `https://aroooy.net`.

---

## [0.3.0] - 2026-12-04

### ⚠️ Breaking Changes & Upgrade Guide

- **Multi-Collection Workspace Layout (`content/<collection>/<locale>/{draft,published}/`)**:
  - Replaced the single-collection top-level `posts/` layout with `content/<collection>/<locale>/{draft,published}/` and `content/<collection>/conflicts/` (e.g. `content/posts/ja/published/...`, `content/pages/ja/published/...`, `content/reviews/ja/draft/...`).
  - Article-relative local media references (`localMediaRefs: true`) automatically adjust from 3 levels to 4 levels (`../../../../media/<storageKey>`).
  - **Upgrade path from `v0.2.x`** (manual `mv` is **not** supported because `sync_state.local_file_path` in `.emit/cache.db` stores workspace-relative paths and existing `../../../media/` links are not rewritten until a canonical pull):
    1. Push or finish all pending local edits on `v0.2.x` (if your workspace is Git-tracked, commit your clean state before re-syncing).
    2. Delete the old workspace directory (including `.emit/cache.db` and `.emit/config.json`) or start in a fresh directory.
    3. Run `emit init` followed by `emit pull`.
  - `emit doctor` (`legacy_flat_layout`) now detects both legacy top-level `posts/` directories and stale non-`content/` `sync_state.local_file_path` rows in `.emit/cache.db`.

### Added

- **First-Class Multi-Collection Support & Config-First Discovery**:
  - Added Layer 0 `CONTENT_DIR = 'content'`, `collectionDir()`, and `discoverLocalCollections()` in `src/utils/workspace.ts` (zero expansion to `ALLOWED_LAYER_2_SYMBOLS`).
  - Added optional `collections?: string[]` to `.emit/config.json` (`EmitConfig`), and fixed `loadConfig()` to read `offlineMode?: boolean`.
  - Added `schemaCollectionsEndpoint()`, `fetchRemoteCollections()`, and `resolveRemoteTargetCollections()` in `src/client/http.ts` with config-first priority: explicit `-c` / `collection` > `config.collections` (0 extra HTTP) > `GET /_emdash/api/schema/collections` (`{ data: [{ slug }] }`) > `[defaultCollection]` with epistemic warnings (including actionable `schema:read` permission guidance on HTTP 401/403).
  - Updated `pullBatch()` (`src/sync/orchestrator.ts`), `emit pull` / `sync_pull`, and `emit snapshot` / `sync_snapshot` to sync all resolved collections while sharing a single taxonomy sync and `MediaMirrorSession`, with `postsSyncLimit` applied per collection.
  - Added `defaultCollection` fallback to `apiResponseToLocal()` (`src/client/mapper.ts`) so custom collection entries omitting `collection`/`type` in remote JSON land under `content/<collection>/`.
- **Cross-Collection Safety Guards, Search, Status, Push & Conflicts**:
  - Guard G20 (`delete-media`), `prune-media`, `pull-media --prune`, and `delete-term` (`TERM_IN_USE_PROTECTION`) now scan **all** collections under `content/` so assets and tags referenced only in custom collections are never mistakenly deleted.
  - Updated `isQuarantinedRelativePath()` (Guard G12) to `content/<collection>/conflicts/<file>.md`, `assertSafeCliOutPath()` to block `content/` and `media/`, and `conflicts.ts` to report cross-collection ambiguity clearly.
  - Added `--collection` / `collection` filtering (defaulting to all collections) and `collection` hit metadata to `article-search` / `sync_article_search`, and multi-collection defaults to `status` / `sync_status` and `push --all` / `sync_push({ pushPending: true })`.

---

## [0.2.17] - 2026-12-04

### Added

- **Taxonomy Term Deletion (`emit delete-term` / `sync_delete_term`)**:
  - Added Layer 1 `deleteTaxonomyTerm()`, `isReservedTaxonomySubdir()`, `TermInUseDeletionForbiddenError` (`TERM_IN_USE_PROTECTION`), and `TermHasChildrenDeletionForbiddenError` (`TERM_HAS_CHILDREN_PROTECTION`, ULID `parentId` matching) in `src/sync/taxonomies.ts`, exporting `resolveLocalTermTarget()` for DRY reuse.
  - Supports 0-HTTP deletion of offline staged `drafts/` terms (works under `EMIT_OFFLINE=1` / `--offline`) and remote single-locale `DELETE /_emdash/api/taxonomies/{taxonomy}/terms/{canonicalSlug}?locale=...` for synced terms (404 resolves as `already-deleted`; 400/non-2xx leaves local YAML intact).
  - Rescues deleted YAML mirrors into `categories/_trash/` or `tags/_trash/` (excluded from `readTaxonomyDir()` and `pullTaxonomies()` pruning), with CLI dry-run by default unless `--yes` is passed and MCP `dryRun?: boolean`.
  - Synchronized CLI command & MCP tool counts (`25` / `25`) across `tests/mcp.test.ts`, `README.md`, `AGENTS.md`, and `docs/cli-and-mcp-reference.md`.

---

## [0.2.16] - 2026-12-04

### Added

- **Fail-Closed Offline Mode & Layer 0 HTTP Accounting (`src/utils/network-policy.ts`)**:
  - Added `AsyncLocalStorage`-backed Layer 0 network policy (`parseEnvOffline`, `resolveOfflineMode`, `runWithNetworkContext`, `assertNetworkAllowedAndCount`) with precedence `--offline` > `EMIT_OFFLINE` (`"1"`/`"true"` vs `"0"`/`"false"`) > `.emit/config.json` `offlineMode`.
  - Wired `assertNetworkAllowedAndCount` into `authenticatedFetch()`, `fetchPublicWithTimeout()`, `refreshAccessToken()` (`src/client/auth.ts`), and cross-origin R2 signed-URL PUTs (`src/client/media.ts`), throwing `OFFLINE_MODE_NETWORK_FORBIDDEN` with contextual 0-HTTP alternatives.
  - Attached `httpRequests` (and `offline: true` when active) to MCP `_meta` across both `formatToolSuccess` and `formatToolError` via `withResolvedContext()`.
  - Added fresh-snapshot nudge on online single-article `pull` (`emit pull <id>` / `sync_pull({ id })`) when the article is already present in a fresh snapshot, plus a Delete & Cleanup Matrix in `guide.ts`.
- **v0.2.15 Follow-Up Polish**:
  - Auto-created `.emit/queries/.gitignore` (`*\n`, preserved across rolling GC) so existing pre-v0.2.15 workspaces never surface `.emit/queries/` in `git status`.
  - Added monotonic sequence suffix to `formatOffloadStamp()` to prevent same-millisecond filename collisions.
  - Added `src/cli/out-path.ts` (`assertSafeCliOutPath`) to block CLI `--out` path traversal/symlink escapes and accidental writes inside `media/` or `<collection>/`.
  - Added `queriesCleared: boolean` to `SnapshotClearResult` (`clearWorkspaceSnapshot()`).

---

## [0.2.15] - 2026-12-04

### Added

- **MCP Context Economy (`compact` hits, 0-HTTP `facets`, `.emit/queries/` `offload`, and `bodyOut`)**:
  - Added Layer 3 `src/presentation/mcp_offload.ts` (`applyJsonOffload`, `applyTextOffload`, `compactArticleHit`, `compactMediaHit`, `writeBodyOffloadFile`, rolling GC up to 30 query files / 50 body files) plus `.emit/queries/` cleanup in `clearWorkspaceSnapshot()` and `queries/` in `EMIT_GITIGNORE_TEMPLATE`.
  - Added 0-HTTP pre-limit `facets` (`byCategory`, `byPresentLocales`, `byYear`, `byStatus` for articles; `byMimeType`, `byMirrored`, `byYear` for media) and `bodyOut` (`.emit/queries/bodies/<id>.md`, raising `showBody` limit cap to 10/max 20) across MCP (`sync_article_search`, `sync_media_search`) and CLI (`emit article-search --facets --body-out --out`, `emit media-search --facets --out`).
  - Wired `offload: 'auto' | 'never' | 'always'` (default `'auto'` at >6KB or >10 hits; `'never'` opt-in on `sync_doctor` keeping non-`ok` checks inline; `'auto'` on `sync_status` when `coverageDetail: true`) across `sync_article_search`, `sync_media_search`, `sync_diff`, `sync_conflicts`, `sync_status`, and `sync_doctor`.

### Changed

- **MCP Search Default Detail (`detail: 'compact'` vs `'full'`)**:
  - `sync_article_search` and `sync_media_search` now default to `detail: 'compact'` (omitting `null` keys, duplicated `snapshot` metadata while keeping `snapshotCount` + full `framing`, and uniform browse `matchedOn: ["recency"]`, while always preserving truthy epistemic flags `quarantined`, `bodyUnverified`, `enrichedFromSnapshot`, `enrichmentStale`). Pass `detail: 'full'` + `offload: 'never'` for the exact legacy payload.

---

## [0.2.14] - 2026-12-04

### Added

- **3-Universe Data Visibility Map & Guide Enhancements (`src/presentation/guide.ts`, `sync_guide`)**:
  - Added `topic: 'search'` (`SEARCH_VISIBILITY_SECTION`) to `getEmitGuide()` and `sync_guide` documenting the 3-Universe Data Visibility Map (Local Window vs. `.emit/cache.db` Snapshot vs. Remote Live), `emit article-search` / `sync_article_search` Golden Path workflows, `since v0.2.x` capability markers, and a dynamic `Emit v<version>` footer via `getPackageVersion()`.
  - Added `emit guide --topic <topic>` (`-t`) CLI option mirroring `sync_guide`'s `topic` parameter (post-release follow-up).
- **Snapshot Search Filters & Read-Only Body Access (`emit article-search` / `sync_article_search`)**:
  - Added `--id` (`id`), `--locale` (`locale`), `--missing-locale` (`missingLocale`, 2-pass unified local + snapshot translation-group lookup with `presentLocales`), `--ungrouped` (`ungrouped`), and `--show-body` / `--max-body-chars` (`showBody` / `maxBodyChars`, capped at default 3 / max 5 hits without `id`, and excluding unverified `list-stale` snapshot bodies).
  - Rejected all new filters when `live: true` via `LIVE_SEARCH_UNSUPPORTED_FILTER`.

### Changed

- **Honest Offline Snapshot Vocabulary & UTC Provenance**:
  - Replaced misleading `"metadata-only"` / `"metadata snapshot"` phrasing in `emit snapshot`, `sync_snapshot`, and `guide.ts` with explicit descriptions that articles include full Markdown bodies, taxonomies, and metadata while media stores metadata unless `--include-media` is enabled.
  - Updated `formatSnapshotTimestamp()` to append `UTC` and updated `formatArticleSearchHit()` to display locale badges and offline `--show-body` / `--from-snapshot` action hints.

---

## [0.2.13] - 2026-12-03

### Added

- **Published `liveUrl` derivation & opt-in `verifyLive` smoke check**:
  - Added `stripPreviewTokenFromUrl()` (`src/client/endpoints.ts`) and `fetchPreviewAndLiveUrls()` (`src/client/http.ts`) to derive site-agnostic `liveUrl` values (never throwing on malformed URLs) across `previewArticle`, `publishArticle` (including `alreadyPublished: true`), and live-published `pushArticle`, plus `publishedUrls` in batch `sync_push`.
  - Added opt-in `--verify-live` (CLI `push` / `publish`) and `verifyLive` (MCP `sync_push` / `sync_publish`) powered by unauthenticated `fetchPublicWithTimeout()` and `verifyLivePageAndOgImage()` (5s/request, 10s total budget, three-state `pass`/`fail`/`skipped`, never failing the underlying publish/push).
- **MCP return completeness (`groupStatus` & `sync_new` metadata)**:
  - Surfaced freshness-guarded `groupStatus` (`source: 'local+snapshot'`, `snapshotStatus: 'fresh' | 'stale' | 'missing'`) on `sync_publish` and live `sync_push` via `buildPublishGroupStatus()`.
  - Added `locale`, `status`, `translationGroup` (propagated via `CreateNewArticleResult.translationSource.translationGroup`), `publishedAt`, and `featuredImage` fields to `sync_new`'s embedded JSON metadata.

---

## [0.2.12] - 2026-12-03

### Added

- **MCP `sync_preview` & DRY `sync_guide` parity tools**:
  - Added `sync_preview` (`src/mcp/tools/sync-preview.ts`) reusing `previewArticle` to return EmDash preview and admin URLs (auto-resolving a single `draft`/`published*` candidate when `target` is omitted).
  - Extracted the authoring/media guide into shared Layer 3 `src/presentation/guide.ts` (`getEmitGuide(topic)`) and added `sync_guide` (`topic?: 'all' | 'authoring' | 'media' | 'guards' | 'troubleshooting'`, 0-HTTP).

### Changed

- **Uniform MCP tool descriptions (`tests/mcp.test.ts` gate: `120 <= len <= 650` across all 24 tools)**:
  - Standardized `sync_*` tool descriptions to a concise 4-element template (`What + Network`, `When / Golden Path`, `Safety / Guards`, `sync_guide` pointer), trimming redundant prose on `sync_push` / `sync_pull` while filling gaps on `sync_doctor`, `sync_status`, `sync_snapshot`, and `sync_new`.

---

## [0.2.11] - 2026-12-03

### Added

- **Local unreferenced media reset (`emit prune-media` / `sync_prune_media`, Guard G25 `MEDIA_FORCE_PRUNE_DIRTY_TREE`)**:
  - Added 0-HTTP non-destructive reset (`forcePruneUnreferencedMirrors` via `pullMedia({ forcePrune: true })`) that quarantines attributable local mirrors in `media/` (and unreferenced `media/drafts/` files) not referenced by any current workspace article (`draft/`, `published/`, `conflicts/`) into `media/_trash/<stem>.deleted.<ext>` and deletes their `media_state` cache row.
  - Enforces a clean-tree gate (Guard G25: refuses when `modified`, `untracked`, or `invalid` articles exist) and never touches unattributable files without a companion ULID.
- **Media Golden Path & `pull-media --all` guidance**:
  - Updated `AGENTS.md`, `docs/media-pipeline.md` (§5.3), `docs/cli-and-mcp-reference.md`, `emit pull-media --all` help, and `sync_pull_media` description to steer full-library discovery to `emit snapshot` + `emit media-search` + `--storage-key`, reserving `pull-media --all` for full backups.

---

## [0.2.10] - 2026-12-03

### Added

- **`translationGroup` first-class filter (`emit status`, `sync_status`, `emit article-search`, `sync_article_search`) & Schema v10**:
  - Added `--translation-group <ulid>` / `translationGroup` filtering to `status` and `article-search`, surfacing `locale` and `translationGroup` on `ArticleSearchHit`.
  - Migrated `cache.db` from Schema v9 to v10 (`snapshot_articles.translation_group` + `idx_snapshot_articles_translation_group`). `live: true` rejects `translationGroup` with `LIVE_SEARCH_UNSUPPORTED_FILTER`.
- **`SAME_ULID_SIBLING` diagnostic warning (`emit status`, `sync_status`, `emit push`, `sync_push`)**:
  - Added `findSameUlidSiblingWarnings()` (`src/sync/status.ts`) to actively warn when an `invalid` or `untracked` `.md` file shares a ULID with another article in the same collection (e.g. an editor path typo).
- **Push phase `timingsMs` & MCP timeout recovery guidance (`sync_push`)**:
  - Added `timingsMs` (`taxonomyPromoteMs`, `bylineSyncMs`, `mediaMs`, `auditMs`, `writeRequestMs`, `taxonomyApplyMs`, `commitMs`, `totalMs`) to `PushResult` and surfaced it in `sync_push` (including `slowItems` in batch summaries when `totalMs >= 5000`), plus timeout recovery guidance (`sync_status({ search: "<ULID or slug>" })`) in the `sync_push` tool description.

---

## [0.2.9] - 2026-12-03

### Added

- **Snapshot stem resolution for `featuredImage` (`emit push` & `emit new --translation-of`) (S1)**:
  - Added `CacheDatabase.findSnapshotMediaByStorageKeyPrefix()` and shared `isSnapshotStale()` (`src/utils/snapshot-freshness.ts`), expanding `resolveFeaturedImageProvenance()` beyond `media/*.yaml` companions to fresh (`<7d`) `snapshot_media` rows using exact raw first-`.`-segment matching and Cartesian checking against `getSnapshotMediaById()`.
  - In `preserveOrResolveFeaturedImage()`, Step 1 (`cache.getEntry()` remote object restoration) now runs before provenance normalization so already-working `external`-provider articles are preserved untouched.
- **Ambiguous `featuredImage` protection (`FEATURED_IMAGE_AMBIGUOUS_MEDIA_REFERENCE`, 409) (S2)**:
  - Added `FEATURED_IMAGE_AMBIGUOUS_MEDIA_REFERENCE` to `OPERATIONAL_ERROR_CODES` and `REMEDIATION_MAP` when a `featuredImage` ULID matches multiple media records (or conflicts between `media_id` and another record's `storage_key` stem). Bypassable with `--force` / `force: true` (note: `--force` now also bypasses this check, with a warning that forcing an ambiguous reference can resolve to the wrong hero image). `emit new --translation-of` warns without rewriting on ambiguous or stale-snapshot matches.
- **0-HTTP `featuredImage` landmine audit (`emit doctor --check-featured-images` / `sync_doctor({ checkFeaturedImages: true })`) (S4)**:
  - Audits all local `draft` / `published` articles' `featuredImage` ULIDs against companions and `snapshot_media` with `snapshotStatus` framing and tailored remediation (`emit snapshot` for stale matches, `emit pull-media --storage-key` for fresh matches).
- **Window discoverability & coverage (`emit pull --limit` / `sync_pull({ limit })` & `sync_status.window`) (S5)**:
  - Added `-l, --limit <number>` to `emit pull` (and `limit` to MCP `sync_pull`) as a one-shot override for `postsSyncLimit` (both remote pull and `--from-snapshot`, without modifying `.emit/config.json`).
  - Added `window` (`postsSyncLimit`, `localTracked`, plus `remoteArticles` and `localeBreakdown` via `getSnapshotLocaleCounts()` when a snapshot exists) to `sync_status` and `emit status`.

### Changed

- **Honest unconfirmed `featuredImage` warning wording (S3)**: replaced `"EmDash resolves it"` with `"Emit sends it as a media record id without confirming it exists — if the value is actually an R2 storageKey or wrong ID, the hero image will 404 (see docs/media-id-spaces.md)."`

## [0.2.8] - 2026-12-02

### Added

- **Single `emit push` / `sync_push` outcome line (P1)**: added `classifyPushOutcome()` and `formatPushOutcomeLine()` in `src/presentation/article_report.ts` (shared with `buildPushBatchSummary()`) so single pushes explicitly report `stagedRevision` vs `published` vs `draft` right after the push confirmation.
- **ULID targeting for `emit push`, `sync_push`, and `sync_diff` (P2)**: `resolveArticleTarget()` (`src/sync/diff.ts`) now resolves bare Crockford 26-char ULIDs passed as `filePath` (with `findLocalFilesByUlid` fallback for untracked drafts; non-Crockford 26-char legacy names stay on the filename path). `sync_push` also accepts `id?: string`.
- **Selective batch `sync_push({ filePaths })` (P4)**: push an explicit list of relative paths and/or 26-char ULIDs in one summary-first batch call (with 5-way mode exclusion, duplicate target deduplication, and fail-fast target resolution before pushing).

### Changed

- **Disk normalization notice on `push` (P3)**: `commitPostPush()` adds a `Local file normalized on disk` notice when a same-path `update` rewrites the file (`serializedContent !== rawContent`).

## [0.2.7] - 2026-12-02

### Added

- **Translation `publishedAt` inheritance (`emit new --translation-of` / `sync_new`) (D2)**:
  - Inherit source `publishedAt` by default when scaffolding a translation (`assigned.publishedAt` is populated only when non-null). Pass `--no-inherit-published-at` (MCP `inheritPublishedAt: false`) to leave `publishedAt: null`. Because `commitPostPush` prioritizes `publishedAt` for the filename date prefix, the first push renames the translation file to match that date.
- **Sibling `raw_json` confirmation for `featuredImage` (R6 third evidence source, D3)**:
  - When neither a local media companion nor `snapshot_media` confirms `featuredImage`, `preserveOrResolveFeaturedImage` now checks `cache.listEntries(collection)` for a synced sibling in the same `translationGroup` whose cached `raw_json` names the same ULID with `provider !== 'external'` and a non-empty `id`. Confirmed assets emit an informational `notices` line instead of a warning (external-provider entries remain excluded).

### Fixed

- **`AmbiguousProfileError` CLI duplication (D1)**: removed the redundant `Please specify a profile...` and `Available profiles:` lines in `src/cli/context.ts` that duplicated `AmbiguousProfileError.message`.

### Documentation

- **Deterministic Preflight Validation philosophy & count alignment** (`README.md`, `docs/safety-guards-and-diagnostics.md`, `docs/README.md`, `docs/cli-and-mcp-reference.md`, `emit guide`):
  - Reframed G1–G24 as code-level validation gates at the system boundary (not prompt rules for AI agents), aligned CLI/MCP/guard counts across `README.md` (`24` commands + `9` subcommands, `21` MCP tools, `24` guards) and `docs/README.md`, added `emit preview` / `emit push-media` / `emit delete-media` to the README CLI table, and fixed TOC numbering (`3. Recommended .gitignore`).

## [0.2.6] - 2026-12-02

The i18n-feedback batch (requirements R1–R13 from the multi-locale production session, consolidated into this single release; see `docs/plans/v0.2.006-active-profile-removal.md`).

### Breaking

- **`active:` profile concept retired entirely (R10)**: `resolveTargetProfile()` (explicit `--profile` → workspace directory match → unique origin match → single profile) was the only resolution path; `active:` never affected it.
  - CLI `emit profile use` removed (5 subcommands remain: `list`, `add`, `set-token`, `remove`, `current`); `emit profile add --active` removed; `profile list` keeps only the `(matches current directory)` marker; `emit profile current` now prints `Resolved Profile:` (was `Active Profile:` — scripts grepping that label need updating).
  - MCP `profile_switch` is session-scoped only: the `persist` parameter is gone (it never needed to write `profiles.yaml`). `profile_list` drops `activeProfile` / per-profile `active` and reports `resolvedByDirectory` plus `sessionProfile` when `profile_switch` was used. `_meta.resolvedBy` gained `mcp-session-profile-switch` to distinguish it from an explicit tool argument.
  - Public API (`src/index.ts` re-exports `src/utils/profile.js`): `getProfile()` and `setActiveProfile()` removed; `setProfile(name, config, customPath?)` lost the `makeActive` parameter; `ProfilesFile` lost the `active` field. Use `resolveTargetProfile()`.
  - **Migration is non-destructive**: legacy files keep loading with an `active:` key (silently ignored, never a parse error); the key disappears on the next save. No manual file editing required.
- **`sync_status(i18n: true)` coverage is summary-first (R1)**: default payload now carries `{ groupCount, completeGroups, incompleteGroups, ungroupedCount }` plus `missingPairs` capped at 30 (`missingPairsTruncated`). The full per-group `groups` matrix is opt-in via `coverageDetail: true` (CLI: `emit status --coverage-detail`).

### Added

- **MCP `sync_push({ pushPending: true })` batch mode (R7)**: pushes all locally modified/untracked articles (same discovery as `emit push --all`; `pushAll()` called directly, no orchestrator signature change). Summary-first response: `{ pushed, stagedAsDraft, published, conflicts, failed, skipped, invalid }`, top-10 actionable items, folded `renamed: [{from,to}]`, folded notices with totals. Locks remain per-article.
- **Term-hint opt-outs (R3)**: MCP `sync_new`/`sync_pull` `termHints` (default `true`) and CLI `emit new --no-term-hints` / `emit pull --no-term-hints`. When shown, hint lists are scoped to the target locale — filtering runs before dedupe, so a same-slug term in the requested locale is never hidden behind another locale's term. Batch-translation lane documented in `emit guide`, README, and MCP instructions.
- **`PushResult.notices` (R6/R12/R9)**: info-level push-time notices rendered as ℹ️ symmetrically in CLI and MCP; never in `Warnings`.
- **Translation-group slug divergence is info, never a guard (R9)**: `sync_new(translationOf)` names the source slug once when an explicit slug diverges; pushes name the sibling slug after push (0-HTTP, frontmatter evidence only). Documented under "Deliberate Non-Guards" in `docs/safety-guards-and-diagnostics.md`.

### Changed

- **featuredImage staging decision tree (R6/R12)**: companion-confirmed ids stay silent; a storageKey-derived ULID confirmed by a companion is normalized to the record id (payload, disk frontmatter, and baseline all updated); an id known only from the local media snapshot produces an info notice pointing at `emit pull-media`; a total miss keeps a warning whose text no longer suggests `media_upload` (Emit cannot create media records — Epistemic Media Rule) and double-checks the record-id-vs-storageKey mixup (`docs/media-id-spaces.md`).
- **`[UNRESOLVED_MEDIA_ASSET]` remediation text (R8)** now names `emit pull-media --storage-key <key>` / `sync_pull_media({ storageKey })`.
- **AmbiguousProfileError (R11)**: message names the current directory and the three real remedies (explicit `profile` argument / `profile_switch` session / point the working directory at a workspace) instead of a vague "please specify".
- **`sync_new` display (R4/R5)**: translation scaffolds show the resolved (inherited) slug instead of `undefined`, and state that the client ULID is not yet the remote id (`{"remoteId": null, ...}`) — the ULID is client-side until first push.

### Fixed

- **Slug-only edits (R13, closed as by-design with a regression test)**: the filename stem mirrors `title` (falling back to `slug`), so editing only `slug` intentionally does not rename the file while the new slug still reaches the server. Mental model documented next to `emit new` in `docs/cli-and-mcp-reference.md`.

## [0.2.5] - 2026-12-01

### Added

- **Normalization of storageKey-derived `featuredImage` on `emit new --translation-of` / `sync_new`**:
  - A `featuredImage` ULID inherited from a translation source can be an R2 `storageKey` ULID (migrated articles store `featured_image` as `{ provider: 'external', src: '/_emdash/api/media/file/<storageKey>' }`, which `extractMediaUlid()` folds to a bare ULID), unrelated to the D1 record `id`. When a local media companion (`media/*.yaml`) confirms the record id, the scaffold now writes that record id and reports `[FEATURED_IMAGE_NORMALIZED]` (CLI and MCP share `formatFeaturedImageNormalizedNotice()`).
  - Evidence is local only (0 HTTP): the media companion YAML (`media/*.yaml`) is the only evidence source. Without evidence the inherited value is left untouched and nothing is reported. Explicit `--featured-image` values are never rewritten.
  - `CreateArticleResult.assigned` gained optional `featuredImageNormalizedFrom`, `featuredImageSourceId`, `featuredImageStorageKey`.
  - Layering: one new Layer 2 sibling edge `sync/new.ts` → `./media/companions.js` (owner-approved).

## [0.2.4] - 2026-11-27

### Added

- **Pending Draft Terms in `emit status` / `sync_status`**:
  - Added `summary.draftTerms` (`categories`, `tags`, `total`, `items`) to `getWorkspaceStatus()` (`src/sync/status.ts`) and displayed pending draft counts in `emit status` and `emit status --i18n` with 0 HTTP calls.
- **Standalone Draft Term Promotion (`emit push --terms` / MCP `sync_push({ termsOnly: true })`)**:
  - Extracted shared topological + cycle-guarded promotion engine `promoteDraftTermsWithAncestors()` and added `promoteAllDraftTerms()` in Layer 1 (`src/sync/taxonomies.ts`).
  - Added CLI `emit push --terms` and MCP `sync_push({ termsOnly: true })`, plus a hint in `emit push --all` when 0 articles are modified but staged `drafts/` terms remain.
- **Locale-Scoped `# <Name>` Inline Comments (`byLocale`)**:
  - Extended `TaxonomyCandidates` (`src/utils/frontmatter.ts`) and `loadLocalTaxonomyCandidates()` (`src/sync/taxonomies.ts`) with `byLocale` so frontmatter `# <Name>` inline comments resolve to the article's own locale label.
  - **Upgrade note**: Pre-existing disk files whose `# <Name>` comments were written with another locale's label may temporarily appear as `[modified]` in `emit status` until normalized by the next `emit push` or `emit pull`.
- **Taxonomy Sync HTTP Optimization & `.emit/config.json` `noTaxonomyAudit` Option**:
  - Skips redundant `POST .../terms/{taxonomy}` calls (`syncArticleTaxonomies`) on article updates when local `taxonomies:` are unchanged from baseline (while keeping G16 pre-PUT audit active by default and preserving `sync_state.remoteTaxonomyHash`).
  - Added optional `noTaxonomyAudit?: boolean` (default `false`) to `.emit/config.json` (`src/utils/config.ts`) with pure Layer 0 resolver `resolveNoTaxonomyAuditOption()` (`--taxonomy-audit` / `--no-taxonomy-audit` > `.emit/config.json` > `false`).

---

## [0.2.3] - 2026-11-27

### Fixed

- **Locale-Scoped Taxonomy Resolution (`byLocale`) for Cross-Locale Identical Slugs**:
  - Extended `loadLocalTaxonomyMaps()` (`src/sync/taxonomies.ts`) with a backwards-compatible `byLocale` map (`Record<locale, { slugToId, idToSlug }>`) and exported `resolveTermIdForLocale()` / `resolveCanonicalSlugForLocale()`.
  - Fixed `promoteDraftTaxonomiesForArticle()` (`src/sync/push/taxonomy_plan.ts`) so offline draft terms in `categories/drafts/<locale>/` and `tags/drafts/<locale>/` are no longer silently skipped when another locale (e.g. `ja`) already has a term with the same slug (e.g. `ai`).
  - Fixed `canonicalizeFrontmatterTaxonomies()` and `syncArticleTaxonomies()` to prefer `byLocale[articleLocale]` so multi-language posts receive their own locale's term ULIDs on `POST .../terms/{taxonomy}`, while preserving global fallback (with a non-blocking warning when the article's locale already has its own taxonomy terms) for single-tag-set workspaces.
  - Note (follow-up): `loadLocalTaxonomyCandidates()` (Layer B `# <Name>` inline comment spelling) remains global and may display another locale's label when slugs collide across locales.

---

## [0.2.2] - 2026-11-27

### Added

- **Existing Taxonomy Term Updates (`emit update-term` / MCP `sync_update_term`)**:
  - Added `taxonomyTermEndpoint()` (`src/client/endpoints.ts`), `updateTaxonomyTerm()` (`src/sync/taxonomies.ts`), CLI `emit update-term <category|tag> <target>` (`src/cli/commands/update-term.ts`), and MCP `sync_update_term` (`src/mcp/tools/sync-update-term.ts`).
  - Supports updating `name` (`label`), `slug`, `parentId` (`--parent` / `--clear-parent`), and `description` via `PUT /_emdash/api/taxonomies/{taxonomy}/terms/{termSlug}` (with optional `?locale=` selector for translations sharing a slug), followed by `pullTaxonomies()` mirror refresh.
  - Supports offline updates on unpromoted `drafts/` terms and forwards `description` during `emit push` promotion (`src/sync/push/taxonomy_plan.ts`).
  - Performs fail-fast `DUPLICATE_TERM_SLUG` validation on renames and warns when local articles (including `posts/conflicts/`) still reference an old slug.
  - Persists `description` in taxonomy YAML mirrors (`serializeTaxonomyYaml()`, `loadLocalTaxonomyTerms()`).

---

## [0.2.1] - 2026-11-27

### Added

- **Offline Taxonomy Creation (`emit new-term` / MCP `sync_new_term` & Auto-Promotion on Push)**:
  - Added `createLocalDraftTerm()` (`src/sync/taxonomies.ts`), CLI `emit new-term <category|tag> <slug>` (`src/cli/commands/new-term.ts`), and MCP `sync_new_term` (`src/mcp/tools/sync-new-term.ts`) to stage new categories and tags completely offline under `categories/drafts/<locale>/` and `tags/drafts/<locale>/`.
  - Protected `drafts/` directories from `pullTaxonomies()` pruning while `readTaxonomyDir()` transparently loads them so Guard **G4** (`INVALID_TAXONOMY_ERROR`) remains strict against typos while accepting explicitly staged draft terms.
  - Added `promoteDraftTaxonomiesForArticle()` (`src/sync/push/taxonomy_plan.ts`) to automatically `POST /_emdash/api/taxonomies/{taxonomy}/terms` in parent-before-child topological order before article writes, verify returned slug parity (`TAXONOMY_SLUG_MISMATCH`), promote to canonical `<taxonomy>/<locale>/<serverId>-<name>.yaml`, and update shared `taxonomyMaps` in-place.

### Changed

- **`pushAll` Taxonomy Sync & Cache Optimization**:
  - `pushAll()` (`src/sync/orchestrator.ts`) now refreshes remote taxonomies once upfront (preserving partial-failure protection and `drafts/`) and loads `taxonomyMaps` + `candidates` once into memory, sharing them across all `pushArticle()` calls via `PushOptions.taxonomyMaps?` and `PushOptions.candidates?` (eliminating $2N$ repeated disk YAML reads).
  - Optimized Guard **G4** term lookup in `runPreflightChecks()` (`src/sync/preflight.ts`) from $O(N)$ `Array.includes` to $O(1)$ `Set.has`.

## [0.2.0] - 2026-11-27

### BREAKING CHANGES

- **Multi-Language First Workspace Layout (`<collection>/<locale>/{draft,published}/`)**:
  - Articles are now stored under `<collection>/<locale>/draft/` and `<collection>/<locale>/published/` (e.g. `posts/ja/published/...`, `posts/en/draft/...`) instead of flat `<collection>/{draft,published}/`.
  - `<collection>/conflicts/` remains at the collection root (`posts/conflicts/`) to preserve the `isQuarantinedRelativePath` contract.
  - Relative media references inside article bodies now use `../../../media/<storageKey>.<ext>` (3 levels deep) instead of `../../media/...`.
  - `computeArticleRelativePath()` and `resolveCanonicalArticlePath()` now require a non-empty `locale: string` parameter.
  - **Upgrade Guide**:
    1. Existing workspaces with `posts/{draft,published}/*.md` should re-pull (`emit pull --force`) or re-initialize into a fresh directory.
    2. `emit doctor` detects legacy 2-tier `posts/{draft,published}/*.md` files with a `legacy_flat_layout` warning.
    3. If `emit pull` initially runs with the default sliding window and older articles are outside the window, `emit status` may transiently omit them until `emit pull <id>` or a full `emit pull --limit <n>` fetches them into the new 3-tier layout.

### Changed

- **`--translation-of` Default Taxonomy Behavior (Auto-Map)**:
  - `emit new --translation-of <fileOrId>` (and MCP `sync_new`) now automatically maps categories and tags from the source article to the target `--locale` via `translationGroup` match, falling back to same-`slug` match in the target locale, and skipping unmapped terms with a warning.
  - Added `--inherit-taxonomies` (`inheritTaxonomies: true`) to copy raw slugs directly, and `--no-taxonomies` (`noTaxonomies: true`) to skip auto-mapping.

### Added

- **Taxonomy `locale` & `translationGroup` Serialization and Locale-Scoped Directories**:
  - `pullTaxonomies()` now organizes taxonomy YAML files under `categories/<locale>/<id>-<name>.yaml` and `tags/<locale>/<id>-<name>.yaml`, serializing `locale` and `translationGroup` (accepting `translationGroup` / `translation_group` / `translationGroupId` from EmDash) and automatically pruning legacy flat files directly under `categories/` and `tags/`.
  - Added `loadLocalTaxonomyTerms()` in `src/sync/taxonomies.ts`.
- **0-HTTP Translation Coverage Matrix (`emit status --i18n` / `sync_status { i18n: true }`)**:
  - Added `locale` and `translationGroup` to `ArticleStatusItem` and `buildTranslationCoverage()` in `src/sync/status.ts` to report translation groups, present locales, missing locale pairs, and ungrouped count offline.
- **Doctor `legacy_flat_layout` Check**:
  - `emit doctor` / `sync_doctor` warns when legacy 2-tier `posts/{draft,published}/*.md` files remain in the workspace.
- **Structural Gate (`tests/layout_string_sync.test.ts`)**:
  - Added a static test enforcing that CLI commands, MCP tools/server instructions, guard/preflight/portable-text messages, and documentation remain synchronized with the 3-tier layout (`posts/<locale>/{draft,published}/`, `../../../media/`).
- **Custom Schema Fields Support (Opaque Pass-Through & Simple `fields:` Editing)**:
  - Upgraded SQLite cache schema to **v9** (`base_snapshots.extra_data_json TEXT`) to non-destructively preserve complex custom fields (nested objects, secondary Portable Text arrays, object arrays) during `pull` → `push` cycles without cluttering Markdown frontmatter.
  - Added optional `fields:` (`string | number | boolean | null | string[]`) to `FrontmatterSchema` and deterministic key-sorted YAML serialization (omitted entirely when empty to preserve byte identity for standard `posts`).
  - Added leaf-level 3-Way Merge (`fields.<key>`) in `mergeFrontmatter()` (`src/sync/merge.ts`) and **Guard G24 (`RESERVED_CUSTOM_FIELD_KEY`)** in `src/sync/guards.ts` / `src/sync/preflight.ts`.

## [0.1.66] - 2026-11-27

### Added

- **Multi-Language Translation Lifecycle (Phase 1: `translationOf` / `translationGroup` & Locale-Scoped G18)**:
  - Added optional `translationOf` (create-only source ULID) and `translationGroup` (server-assigned shared group ULID) fields to `FrontmatterSchema` and `formatFrontmatterYaml()` (`src/utils/frontmatter.ts`) with 100% byte-for-byte backwards compatibility for single-locale articles.
  - Updated `apiResponseToLocal()` and `localToApiPayload()` (`src/client/mapper.ts`) so `POST /_emdash/api/content/{collection}` sends `translationOf` on create (never on `PUT` updates) and records the server's `translationGroup` back to disk and `base_snapshots` while clearing `translationOf`.
  - Scoped Guard **G18 (`DUPLICATE_SLUG_CONFLICT`)** to `(collection, locale, slug)` (case-insensitive `locale` comparison, matching EmDash `UNIQUE(slug, locale)`), backed by multi-row `getSyncStatesBySlug()` / `getEntriesBySlug()` lookups in `src/db/cache.ts` (zero schema migrations).
  - Added `--translation-of <fileOrId>` to `emit new [slug]` and `translationOf` to MCP `sync_new`, inheriting `slug` (when omitted), `featuredImage`, and `bylines` while keeping `categories`/`tags` empty by default (with warning) to respect EmDash's per-locale taxonomy resolution.
  - _Note_: The first `emit pull` on existing translated articles will perform a one-time frontmatter normalization adding `translationGroup` (updating `local_hash` once).

## [0.1.65] - 2026-11-26

### Added

- **EmDash 1.5 / 1.6 Safety Guards (Phase 1: Co-editing Room & Remote Media `usedIn`)**:
  - **Guard G23 (`ACTIVE_COEDITING_SESSION`)**: `acquireLock()` (`src/client/lock.ts`) now detects `room === true` on EmDash 1.5+ lock responses and blocks `emit push`, `emit publish`, and `emit discard-draft` (and corresponding MCP tools) before overwriting active browser co-editing sessions, releasing any just-acquired caller lease cleanly. Bypassable via `--force` / `force: true` (backwards compatible with EmDash 1.4).
  - **Remote `usedIn` Enforcement on Guard G20 (`MEDIA_IN_USE_PROTECTION`)**: `fetchRemoteMediaDetail()` (`src/client/media.ts`) now extracts `usedIn` from `GET /_emdash/api/media/{id}` with zero extra HTTP requests. `deleteMedia()` refuses deletion via Guard G20 when remote articles reference the asset, and omits `[LOCAL_REFERENCE_SCAN_ONLY]` once remote `usedIn` is verified.
  - Added regression test in `tests/publish_command.test.ts` for post-publish `GET` failure recovery (`PUBLISH_FAILED` + `"emit pull <id>"` + lock release).

## [0.1.64] - 2026-11-26

### Fixed

- **Envelope `_rev` Extraction in `emit publish` / `emit discard-draft` (`v0.1.63` Regression)**:
  - Fixed a regression limited to the new `v0.1.63` commands (`publishArticle` and `discardDraftArticle` in `src/sync/orchestrator.ts`) where `unwrapItem()` was called before `extractRev()`, stripping `data._rev` from `{ data: { item, _rev } }` server responses and falling back to integer `version` (causing `HTTP 409 Conflict: Revision precondition did not match` on real EmDash servers).
  - `publishArticle` now also fails explicitly with recovery guidance (`emit pull <id>`) if the post-publish `GET` fails, protecting Track 2 `comparisonRev` integrity.
  - Added JSDoc guidance on `extractRev()`, unit coverage in `tests/api_rev.test.ts`, and real `{ data: { item, _rev } }` envelope assertions in `tests/publish_command.test.ts` and `tests/discard_draft.test.ts`.

## [0.1.63] - 2026-11-26

### Added

- **Staging Authoring DX (`emit preview`, `emit publish` / `sync_publish`, `emit discard-draft` / `sync_discard_draft`)**:
  - `emit push` (and MCP `sync_push`) now includes `🛠️ Admin: <origin>/_emdash/admin/content/<collection>/<id>` in its output (`PushResult.adminUrl` and `hasDraftRevision`).
  - Added `emit preview [target]` (`--no-open` supported) which queries `POST /_emdash/api/content/{collection}/{id}/preview-url` when available and gracefully falls back to the Admin URL.
  - Added `emit publish <target>` and MCP `sync_publish` to promote a staged remote draft (`published*`) or `draft` article to live `published` status without re-uploading content, enforcing local unmodified checks, pending-flag guards, and Guard **G22 (`REMOTE_CHANGED_BEFORE_PUBLISH`)** (moves `posts/draft/` -> `posts/published/` automatically via `commitArticleSnapshot`).
  - Added `emit discard-draft <target>` and MCP `sync_discard_draft` to discard a staged remote draft on a `published` article and re-pull the live version, enforcing Guard **G21 (`DRAFT_ONLY_DISCARD_FORBIDDEN`)** and protecting unpushed local edits unless `--force` / `force: true` is passed (quarantining local edits to `posts/conflicts/`).

## [0.1.62] - 2026-11-25

### Fixed

- **Test-Suite Hermeticity: Ambient `~/.config/emit/profiles.yaml` Dependency (CI failures on clean environments)**:
  - `tests/setup/env-isolation.ts` now pins `process.env.HOME` and `os.homedir()` (which does not follow `HOME`) to a per-worker throwaway directory and scrubs `USERPROFILE`, structurally blocking silent fallback to the developer machine's profiles/credentials files — the class of failure that made 7 tests pass locally but fail in CI.
  - MCP-facing tests (`article_search`, `mcp`, `status_unpublished_draft`) now pass an explicit test `profilesPath` (seeded via `setProfile`) to `createMcpServer` instead of relying on ambient home config; the invalid token-in-`.emit/config.json` tier was removed from fixtures.
  - CLI tests (`cli.test.ts`: pull target resolution, argument-less diff/push) seed deterministic auth (`EMDASH_TOKEN`) so context resolution reaches the branch under test. The profile-resolution-error test deliberately does _not_ set an env token — `resolveAuth()`'s env tier would short-circuit the explicit `--profile` lookup — and instead seeds one profile in the hermetic home so `resolveTargetProfile()` throws the not-found error deterministically through `reportActionFailure`.

## [0.1.61] - 2026-11-24

### Changed

- **Non-Blocking Window Prune (`emit pull` / `sync_pull`)**:
  - Out-of-window articles (or ULID-sharing duplicates) with unpushed local edits no longer abort `pullBatch()`. Affected ULIDs are excluded from pruning (`PullBatchResult.pruneSkipped` + `windowLimit`), keeping their local files and `cache.db` entries untouched while clean pruning and remote updates complete normally.
  - Added shared Layer 3 formatter `formatPruneSkippedArticlesNotice()` in `src/presentation/article_report.ts`, used by both `emit pull` and MCP `sync_pull` (`isError: false`).

### Deprecated

- `SyncPruneConflictError` is no longer thrown by `pullBatch()` (the class export and error-handler branches remain intact for backwards compatibility; removal is planned for `v0.2.0`).

## [0.1.60] - 2026-11-24

### Fixed

- **Offline Media Re-Materialization After Manual Mirror Deletion (End-User Feedback ②)**: `restoreSnapshotReferencedMedia()` (`src/sync/pull/media_stage.ts`) now skips a storageKey only when the physical mirror binary exists on disk (`mirrorIndex.get(key)?.localPath`), instead of any `mirrorIndex.has()` entry backed solely by a historical `media_state` record. Users who free disk space by deleting `media/<file>` binaries now get them re-linked from `media/_cache/` (0 HTTP) on the next `emit pull --from-snapshot` instead of `[MEDIA_CACHE ... skipped=N]`. Stage 3b cache-candidate selection (`src/sync/snapshot/index.ts`) applies the same physical-presence criterion, so hand-deleted mirrors no longer permanently exempt their keys from re-caching.

### Changed

- **Deterministic Newest-First Media Cache Budget Selection (End-User Feedback ①)**: `listSnapshotMedia()` now orders by `created_at DESC` (indexed via `idx_snapshot_media_created_at`; NULL timestamps sort last), and Stage 3b re-sorts candidates by `createdAt`/`mediaId` before consuming the `snapshotMediaLimit` / `snapshotMediaMaxBytes` budget. On multi-thousand-asset libraries, the freshest uploads now win the cache budget instead of an unspecified SQLite scan order. Side effect: snapshot-origin hits in `emit media-search` / `sync_media_search` are now deterministically newest-first (JSON schema unchanged, element order only).

## [0.1.59] - 2026-11-24

### Added

- **Media Cache Observability (`snapshot --status` & `doctor`)**:
  - `getWorkspaceSnapshotStatus(cache, collection, workspaceRoot?)` now reports real `media/_cache/` file count and byte size (`mediaCache: { cachedCount, totalBytes }`), surfaced by `emit snapshot --status` (including orphan caches when `meta === null`) and MCP `sync_snapshot({ action: "status" })`.
  - `emit doctor` / `sync_doctor` now checks missing media references against size-verified `media/_cache/` entries (0-HTTP) and emits an informational `media_cache_available` (`[MEDIA_CACHE_AVAILABLE]`) check guiding `emit pull --from-snapshot`.

### Changed

- **README Overhaul**:
  - Added `Why Emit?` (Cloudflare D1 quota defense with upfront sync vs. zero-cost local iteration, offline media staging, G1–G20 guardrails), `1-Minute Daily Workflow`, an updated ASCII architecture diagram, `media/_cache/` workspace entry, and synchronized CLI/MCP tables (`17` MCP tools, `G1–G20`, `Schema v8`, `--include-media`, `--live`).

## [0.1.58] - 2026-11-24

### Fixed

- **Declare `js-yaml@^4.1.0` in `dependencies` (fixes #1)** _(re-released as `0.1.58` due to npm registry version lock on `0.1.56`/`0.1.57`)_:
  - Added `js-yaml` (`^4.1.0`, matching `@types/js-yaml@^4.0.9`) to runtime `dependencies` in `package.json` so non-hoisted / linked installs (`pnpm`, `npm --install-strategy=linked`) no longer fail with `ERR_MODULE_NOT_FOUND` and runtime YAML parsing/dumping uses v4 rather than `gray-matter`'s transitive `js-yaml` v3.

## [0.1.56] - 2026-11-24

### Added

- **Opt-In Offline Media Cache & Materialization (`media/_cache/`, Schema v8)**:
  - `emit snapshot` (`--include-media` / `--no-include-media`, `--media-cache-limit <n>`, `--media-cache-max-bytes <bytes>`, `--prune-cache`, with offline `optionalAuth` for `--status`/`--clear`/`--prune-cache`) and MCP `sync_snapshot` (extended `action` enum with `"prune-cache"`, plus `includeMedia`, `mediaCacheLimit`, `mediaCacheMaxBytes`) download remote media binaries into `media/_cache/<basename>` (with `.gitignore` `*`, SHA-256 `content_hash`, and 0-GET incremental skip) under default budgets (`200` items / `512 MiB`, `[MEDIA_CACHE_BUDGET]` on cap; byte cap is planned pre-download from remote `size` metadata).
  - `emit pull --from-snapshot` (default-ON, opt-out via `--no-media-restore` / `restoreMedia: false`) materializes referenced media from `media/_cache/` into `media/<stem>.<ext>` + companion `.yaml` (`id:` = D1 `mediaId`) + `media_state` with 0 HTTP requests via `linkSync` → `COPYFILE_FICLONE` → `copyFileSync`, verifying file `size` (`[MEDIA_CACHE_CORRUPT]`) and omitting `[MEDIA_NOT_GUARANTEED]` when all referenced assets are resolved.
  - Added `snapshotMedia`, `snapshotMediaLimit`, and `snapshotMediaMaxBytes` config keys (`resolveSnapshotMediaOption` in Layer 0; CLI-only `.emit/config.json` persistence), Schema v8 `snapshot_media` columns (`cached_at`, `cache_path`, `content_hash`), site-wide `--clear` GC ordering, `isReservedMediaSubdir()` isolation across `doctor` / `media-search` / `pull-media --prune` / `delete-media`, and `cached?: boolean` on `MediaSearchHit`.

## [0.1.55] - 2026-11-24

### Breaking Changes

- **Unified Snapshot-First Search & Removed Paginated Scan Search (`emit article-search` / `emit media-search` / `sync_article_search` / `sync_media_search`)**:
  - Default `article-search` and `media-search` now run 0-HTTP exhaustive searches across local workspace files and `.emit/cache.db` snapshots (`optionalAuth: true` in CLI).
  - Removed `--max-scan` / `maxScan`, `--offline` / `offline`, `executeScanSearch`, `searchRemoteMedia`, and `[WALK_INCOMPLETE]` warnings. Passing removed CLI flags (`--max-scan`, `--offline`) is rejected by Commander as an unknown option.

### Added

- **Explicit Live FTS Mode (`--live` / `live: true` on `article-search` / `sync_article_search`)**:
  - Queries EmDash `/_emdash/api/search` directly for keyword-only searches while preserving `snapshot_articles` status/date enrichment (`enrichedFromSnapshot`, `enrichmentStale`) and `nextCursor` truncation reporting.
  - Rejects unsupported filters (`tag`, `category`, `status`, `since`, `until`) or empty queries with `LIVE_SEARCH_UNSUPPORTED_FILTER` instead of falling back to bounded scans.
- **AI-First `snapshotStatus` Framing (`buildSnapshotSearchFraming` in `src/presentation/article_report.ts`)**:
  - Shared across CLI and MCP: reports `snapshotStatus` (`fresh` / `stale` / `missing`), `absenceGuaranteed`, `truncatedHint`, `userNotice`, and `recommendedAction`, and embeds freshness/coverage guidance into `sync_article_search` and `sync_media_search` MCP tool descriptions.

## [0.1.54] - 2026-11-23

### Added

- **Offline Snapshot Fallback Pull (`--from-snapshot` / `fromSnapshot`, `src/sync/pull/snapshot_pull.ts`, `src/presentation/pull_report.ts`)**:
  - Added `emit pull [target] --from-snapshot [--stale-threshold-days <n>]` (works without an auth token via `optionalAuth: true`) and MCP `sync_pull(fromSnapshot?: true, staleThresholdDays?)` to restore articles from `.emit/cache.db` when offline with zero network calls.
  - Supports both targeted single-article restore (throws epistemic `SNAPSHOT_MISS` when absent, never claiming remote absence) and batch 30+30 newest-first restore (with zero disk pruning, `[SNAPSHOT_FALLBACK captured_at=...]`, `[MEDIA_NOT_GUARANTEED]`, and `[SNAPSHOT_STALE]` warnings).
  - Commits restored baselines through `commitArticleSnapshot()` using an explicit `snapshot:<comparisonRev>` sentinel in `base_snapshots.rev` (Track 1) and `comparisonRev` in `sync_state.remote_rev` (Track 2), so offline `emit status` and `emit diff` work out of the box.
- **Push Sentinel Guard & Seamless Online Promotion (`src/sync/push/guards.ts`, `src/sync/pull/fast_path.ts`, `src/sync/guards.ts`)**:
  - `evaluatePrePreflightGuards()` blocks pushing snapshot-restored baselines with `PULL_REQUIRED_BEFORE_PUSH` so `snapshot:...` never leaks into `PUT { _rev }`.
  - Returning online and running `emit pull` confirms `isSameRev` in `tryFastPathOrHeal()` and upgrades `base_snapshots.rev` in-place to the live Track 1 `remoteRev` while preserving any offline local edits (`localEditsPreserved: true`), unblocking `emit push` without `--force`.
- **Schema v7 (`snapshot_articles` Extension, `src/db/migrations.ts`, `src/db/cache.ts`, `src/client/mapper.ts`, `src/sync/snapshot/index.ts`)**:
  - Extended `snapshot_articles` with `featured_image`, `seo_json`, `locale`, and `bylines_json` via conditional `ALTER TABLE` migration (preserving all `sync_state.local_hash` and `base_snapshots.hash` invariants).
  - Updated `captureWorkspaceSnapshot()` to refresh bylines (`syncRemoteBylines()`), extract the 4 new columns (including from `baseFm` on 0-GET reuse), and require a single `GET` instead of 0-GET reuse on pre-v7 rows (`locale === null`). Uses `row.locale === null` to accurately distinguish v6 degraded rows from v7 empty fields.

## [0.1.53] - 2026-11-23

### Added

- **Standalone Media Deletion & Guard G20 (`emit delete-media` / `sync_delete_media`, `src/sync/media/delete_media.ts`, `src/sync/media/target_resolve.ts`, `src/client/media.ts`, `src/cli/commands/media.ts`, `src/mcp/tools/sync-delete-media.ts`, `src/presentation/media_report.ts`)**:
  - Added `emit delete-media <targets...> [--dry-run] [--no-backup] [-c, --collection <collection>] [-p, --profile <name>]` and MCP tool `sync_delete_media(targets, dryRun?, noBackup?, collection?, profile?)` to complete the media lifecycle alongside `pull-media` and `push-media`.
  - **Shared Target Resolution (`src/sync/media/target_resolve.ts`)**: Resolves `media/<stem>.yaml`, `media/<stem>.<ext>` (strictly via companion `.yaml` `id:`), 26-character D1 `mediaId`, or R2 `storageKey` (reverse-resolved to D1 `mediaId` before calling `DELETE /_emdash/api/media/{mediaId}`).
  - **Guard G20 (`MEDIA_IN_USE_PROTECTION`, `MediaInUseDeletionForbiddenError`)**: Evaluates `collectPruneProtectionSets()` (extended with `referencingFilesByStem` and `referencingFilesByRecordId`) before any network request, refusing deletion of any asset referenced in local workspace articles (`draft/`, `published/`, `conflicts/`, excluding `.deleted.md` backups) with no bypass flag and `[LOCAL_REFERENCE_SCAN_ONLY]` epistemic notice.
  - **Offline `--dry-run` & Post-DELETE Rescue Backup (`media/_trash/`)**: `--dry-run` performs 0 network requests (and runs without an auth token in CLI). In execution mode, local mirror files are moved into `media/_trash/<stem>.deleted.yaml` and `media/_trash/<stem>.deleted.<ext>` (excluded from `emit doctor` unattributable media warnings) only after remote `DELETE` succeeds.

### Changed

- **Server-Authoritative Media Ordering Policy (`AGENTS.md`, `docs/media-pipeline.md`, `docs/cli-and-mcp-reference.md`)**:
  - Codified as an architectural invariant (Invariant 3) that media `createdAt` and list order derive exclusively from EmDash's server-issued ULIDs (= upload order); Emit never parses EXIF metadata and exposes no client-side upload sorting flags.

## [0.1.52] - 2026-11-23

### Added

- **Unified Standalone Media Upload & Metadata Sync (`emit push-media` / `sync_push_media`, `src/sync/media/push_media.ts`, `src/client/media.ts`, `src/cli/commands/media.ts`, `src/mcp/tools/sync-media-search.ts`)**:
  - Added `emit push-media <targets...> [--alt <text>] [--caption <text>] [-p, --profile <name>]` and MCP tool `sync_push_media(targets, alt?, caption?, profile?)` as the symmetric counterpart to `emit pull-media` / `sync_pull_media`.
  - **Mode A (Companion YAML metadata sync)**: Passing `media/<stem>.yaml` updates remote `PUT /_emdash/api/media/{mediaId}` from `--alt` / `--caption` flags (merging back into the `.yaml` while preserving all other fields) or, when flags are omitted, pushes the `alt` and `caption` values edited directly in `media/<stem>.yaml`. Supports empty string `""` clearing.
  - **Mode B (Local image upload & deterministic mirror routing)**: Passing an already-mirrored `media/<stem>.<ext>` with a valid companion `media/<stem>.yaml` `id:` deterministically routes to Mode A metadata update. Passing a new image file validates it via `probeLocalImageFile()`, uploads via the 4-phase contract, and promotes into `media/<markdownRef>.<ext>` + `.yaml` (moving files from `media/drafts/*` and copying external paths so user originals are preserved).
  - **Mode C (`<mediaId>` / `<storageKey>` metadata update)**: Resolves `storageKey` to its 26-character D1 `mediaId` (respecting the Two Media ID Spaces invariant) before calling `PUT /_emdash/api/media/{mediaId}`, while rejecting missing local file paths (`./`, `../`, `/`, `~/`, `media/`, `.yaml`) immediately with `MISSING_LOCAL_IMAGE_FILE` / `MEDIA_COMPANION_NOT_FOUND`.

### Fixed

- **Deduplication Hit Metadata Sync (`src/client/media.ts`)**:
  - `resolveReusableUpload()` (local `media_state` cache hit) and `finalizeServerDedupHit()` (server `existing: true` hit) now call `syncRemoteMediaMetadata()` when non-empty `alt` or `caption` is provided (last-writer-wins; 0 `PUT` requests when omitted or empty).

## [0.1.51] - 2026-11-22

### Changed

- **Guard G9 (`MODIFIED_OPAQUE_BLOCK`) 3-Class Relaxation & Bypass Flag (`src/client/portable-text.ts`, `src/sync/preflight.ts`, `src/cli/commands/push.ts`, `src/mcp/tools/sync-push.ts`)**:
  - Replaced strict index-by-index `verifyOpaqueBlocksUntampered()` check in preflight with `inspectOpaqueBlockChanges()` (3-pass multiset 1:1 matching: `_key` → exact fence → `_type` positional), keeping `verifyOpaqueBlocksUntampered()` strict for existing callers.
  - **Class 1 (Safe `image` attribute edits)**: Automatically permits editing `alignment`, `displayWidth`, `displayHeight`, `caption`, `title`, and `alt` on `_type === 'image'` blocks with Zod validation when structural keys (`_key`, `asset`, `crop`, `hotspot`, etc.) are unchanged, emitting a preflight warning.
  - **Class 2 (Pure removals / reordering)**: Permits removing existing blocks (`removedCount`) or reordering matched blocks (`reorderedCount` via LIS) with preflight warnings.
  - **Class 3 (Tampering / invalid references)**: Blocks invalid JSON, structural key edits, unknown custom block edits, and added `image` blocks with non-canonical/relative `asset.url` (or `asset.storageKey` mismatch) unless `--allow-modified-opaque-blocks` (CLI, including `--all`, disallowed in auto-target) or `allowModifiedOpaqueBlocks: true` (MCP `sync_push`) is passed.

## [0.1.50] - 2026-11-22

### Fixed

- **Conflict Resolution Status & Diff Alignment (`src/sync/conflicts.ts`, v0.1.50 #2)**:
  - `resolveConflict(..., { strategy: 'accept-local' })` previously overwrote `sync_state.local_hash` with the restored file's hash, causing `emit status` to falsely report `🟢 [synced]`, `emit diff` to print `🟢 In Sync with base snapshot` above a non-empty diff, and `emit push --all` to skip pushed-pending articles. It now preserves `baseSnapshot.hash` (or `existingSync.localHash`, keeping all existing `sync_state` columns intact and skipping `saveSyncState()` when neither exists) so substantial local edits remain `modified` until pushed.
  - Because the restored canonical file is now accurately tracked as `modified`, running a second `emit conflicts resolve --accept-local` on the same article before pushing requires `--force` (`CanonicalHasUnpushedEditsError` protection).

### Changed

- **Status-Filtered Article Search Routing (`src/sync/article_search/remote.ts`, v0.1.50 #3)**:
  - Added `Boolean(options.status)` to `mustUseScan` in `searchRemoteArticles()` so `query` + `--status <draft|published>` routes to `executeScanSearch()` rather than EmDash's FTS endpoint (which ignores `status` and omits it from items). Scan-mode limits (`defaultMaxScan = 300`, or `50` with taxonomy filters when no snapshot exists) and `[WALK_INCOMPLETE]` rules now apply when `--status` is specified.
- **Smart Argument-Less `emit diff` and `emit push` (`src/cli/commands/status.ts`, `src/cli/commands/push.ts`, `src/sync/status.ts`, `src/sync/orchestrator.ts`, v0.1.50 #4)**:
  - Extracted shared `selectPushCandidates()` in Layer 1 (`src/sync/status.ts`) used by both `pushAll()` and CLI `emit push`.
  - `emit diff` (with `-c, --collection`) now diffs all `modified` articles when invoked without `[filePath]` or `--id` (printing a note if untracked/invalid files exist).
  - `emit push` (with `-y, --yes`) now auto-targets when exactly 1 push-ready article exists (prompting on TTY via `readConfirmLine`, requiring `-y` on non-TTY, listing candidates when >= 2, and rejecting override flags like `--force` / `--allow-publish` unless a file path is explicitly provided).

## [0.1.49] - 2026-11-22

### Added

- **FTS Snapshot Enrichment & Snapshot-Aware Offline Hint (`src/sync/article_search/remote.ts`, `src/sync/article_search/types.ts`, `src/presentation/article_report.ts`, `src/mcp/tools/sync-article-search.ts`, v0.1.49 P0–P1)**:
  - Remote FTS hits now look up `cache.getSnapshotArticle(item.id)` (0 HTTP) to populate missing `status`, `createdAt`, `publishedAt`, and `updatedAt` fields instead of falling back to `---- [unknown]`.
  - Attaches `enrichedFromSnapshot: true` and `enrichmentStale: true` (`[enriched: snapshot (unverified)]`) whenever live rev verification is unavailable or mismatches, upgrading to `[enriched: snapshot]` only when a rev candidate matches `isSameRev()`.
  - Remote searches attach `snapshot` metadata only when a snapshot exists (preserving byte-identical outputs without snapshots), upgrading `formatArticleSearchOfflineHint()` to report `the full library snapshot (N articles @ YYYY-MM-DD, <age>)` and `>= 7d` stale warnings.
- **Article Search Hit-Limit Notice & CLI/MCP Symmetry (`src/presentation/article_report.ts`, `src/presentation/media_report.ts`, `src/cli/commands/article-search.ts`, `src/mcp/tools/sync-article-search.ts`, v0.1.49 P2)**:
  - Extracted shared `formatSearchHitLimitNotice()` in `src/presentation/article_report.ts` (delegated to by `formatMediaSearchHitLimitNotice()`), extended `formatArticleSearchWalkIncompleteNotice()` with `{ limit, isMcp }`, and replaced the hardcoded MCP `[WALK_INCOMPLETE]` string in `sync_article_search` with the shared formatter.

### Changed

- **Doctor `media_isolated` Metadata-Only Label Alignment (`src/sync/doctor.ts`, v0.1.49 P3)**:
  - Added `hasBinary: boolean` to `details.unreferenced[]`, sorted binary-backed assets ahead of companion-only entries in representative file lists, and rendered `media metadata entry/entries (YAML companion only, no mirrored binary file)` when all unreferenced items lack binaries, while preserving `status: 'ok'` and zero deletion suggestions.

## [0.1.48] - 2026-11-22

### Fixed

- **Lenient Frontmatter Parsing in `deleteArticle` and `resolveArticleTarget` (`src/sync/delete.ts`, `src/sync/diff.ts`, v0.1.48)**:
  - `deleteArticle()` and `resolveArticleTarget()` previously invoked strict `parseMarkdown()`, causing `emit delete` (and `emit diff` fallback ID resolution on files without a filename ULID) to fail with a `YAMLException` on articles with syntax-repairable frontmatter (e.g., unquoted percent-encoded taxonomy slugs). Both paths now parse through `parseMarkdownLenient()` first, aligning all inspector/deletion/diff commands with `AGENTS.md` Invariant 5.
- **CLI Failure Presentation in `status`, `diff`, and `init` (`src/cli/commands/status.ts`, v0.1.48)**:
  - Wrapped the `.action(...)` handlers for `emit status`, `emit diff`, and `emit init` in `try / catch (err) { reportActionFailure(err); }` so invalid `--profile` flags or `[CACHE_SCHEMA_MISMATCH]` errors exit cleanly with `❌ <message>` instead of exposing raw stack traces.

### Added

- **Structural Invariant Enforcer Gates — Axes 6–9 & Rule ⇔ Enforcer Table (`tests/layering.test.ts`, `AGENTS.md`, `docs/architecture-and-layers.md`, v0.1.48)**:
  - Added 4 static enforcement gates to `tests/layering.test.ts` (bringing the suite to 11 tests across Axes 0–9 + Layer 2 Sibling Isolation) with actionable error messages naming the canonical replacement function:
    - **Axis 6 (`saveSyncState` Call-Site Isolation)**: Restricts `.saveSyncState(` calls to `db/baseline.ts` (`retrackLocalHashOnly`), `sync/workspace/commit.ts` (`commitArticleSnapshot`), and `sync/conflicts.ts`.
    - **Axis 7 (Lenient Frontmatter Parse Isolation)**: Restricts `gray-matter` imports to `utils/frontmatter.ts` and requires all 7 inspector/deletion/diff modules (`status`, `doctor`, `conflicts`, `delete`, `diff`, `article_search/local`, `media/body_scan`) to import and use `parseMarkdownLenient()`.
    - **Axis 8 (CLI Failure Presenter Isolation)**: Requires every `src/cli/commands/*.ts` module to route failures through `reportActionFailure()` or `reportProfileFailure()`.
    - **Axis 9 (MCP Tool Error & `_meta` Wrapper Isolation)**: Requires every `src/mcp/tools/*.ts` module to wrap tool execution via `withResolvedContext()` / `formatToolError()` from `src/mcp/tool-errors.ts`.
  - Added the **Invariant ⇔ Enforcer Mapping Table** to `AGENTS.md` §3 pairing all core invariants with their enforcing types, static gates, and test suites.
- **`pstack`-Inspired Verification & Structural Quality Skills (`.agents/skills/{interrogate,correct,blast-radius}/SKILL.md`, v0.1.48)**:
  - Bundled three workspace skills under `.agents/skills/` for AI coding agents (Antigravity, Claude Code, Cursor):
    - `interrogate`: Execution-proven adversarial review for code diffs and implementation plans (automatically drops speculative findings lacking a runnable reproduction or `file:line` proof).
    - `correct`: 5-level mistake-class encoder (Architecture → Types → Structural Gate → Behavior Test → Docs) with mandatory Fail-First verification.
    - `blast-radius`: Impact and safety proof across SQLite `cache.db` migrations, Two-Layer Representation, Two-Track Revisions, and CLI/MCP symmetry.

## [0.1.47] - 2026-11-22

### Added

- **Remote Full-Library Metadata Snapshot (`emit snapshot` / `sync_snapshot`, `src/sync/snapshot/`, `src/db/migrations.ts`, `src/db/cache.ts`, v0.1.47)**:
  - Upgraded `.emit/cache.db` to **Schema v6** (`CURRENT_CACHE_SCHEMA_VERSION = 6`), adding three independent snapshot catalog tables (`snapshot_meta`, `snapshot_articles`, `snapshot_media`) without altering existing sync state or baseline invariants.
  - Added `captureWorkspaceSnapshot()`, `getWorkspaceSnapshotStatus()`, and `clearWorkspaceSnapshot()` (also re-exported from `src/index.ts`), plus CLI `emit snapshot [--status] [--clear] [-c, --collection] [--concurrency] [-p, --profile]` and MCP `sync_snapshot` (`action: "capture" | "status" | "clear"`).
  - Enforces the **Draft Selective Single GET** invariant via `body_source` (`list-live` | `single-get` | `list-stale`) and `taxonomy_verified` self-healing: clean published articles reuse list payloads with 0 extra GETs, matching `comparisonRev` rows reuse verified `base_snapshots` / prior snapshot rows with 0 extra GETs, and failed taxonomy or single-GET fallbacks are marked for automatic re-verification on the next capture.
  - Stores site-wide (collection-independent) media catalog records keyed by `media_id` with nullable `storage_key` in `snapshot_media`, pruning stale rows only when `walkComplete === true` and preserving shared media until the final `snapshot_meta` entry is cleared.
- **Snapshot-Aware Offline Search & 0-GET Taxonomy Fast-Path (`src/sync/article_search/`, `src/sync/media/local_search.ts`, `src/presentation/`, `emit status` / `sync_status`)**:
  - `article-search --offline` / `sync_article_search(offline: true)` merges `snapshot_articles` below local disk files (`seenDiskIds` precedence), excludes `list-stale` bodies from keyword body matching, and marks hits with `[snapshot]` / `[body unverified]`.
  - `media-search --offline` / `sync_media_search(offline: true)` merges site-wide `snapshot_media` below local mirrors (`mirroredOnly: true` skips snapshot rows) using `getLatestSnapshotMeta()`.
  - Remote `article-search` with `--tag` / `--category` checks `snapshot_articles` (`'snapshot-hit'` when `taxonomyVerified === 1` and `isSameRev`), dynamically expands `defaultMaxScan` from `50` to `300` when a snapshot exists for the target collection, and caps remote term GETs at `MAX_TAXONOMY_REMOTE_FETCHES = 100` (setting `walkComplete: false` if reached).
  - Both offline search headers and `emit status` / `sync_status` surface snapshot capture timestamp, age, and `[STALE_SNAPSHOT]` warnings when `>= 7` days old, while keeping output identical when no snapshot is present.

## [0.1.46] - 2026-11-21

### Changed

- **Documentation Architecture Reorganization & Domain Specifications (`docs/`, `README.md`, `AGENTS.md`, `package.json`, v0.1.46)**:
  - Archived and renamed all 37 historical implementation plans and backlogs under `docs/plans/` using zero-padded SemVer + topic naming (`v0.1.012-taxonomy-blackbox-eval` through `v0.1.046-documentation-architecture-reorg.md`), flattening 28 single-file plan folders into standalone `.md` files while preserving multi-file evaluation directories and Git history (`git mv`).
  - Established 7 domain-boundary authoritative specifications directly under `docs/` alongside `docs/media-id-spaces.md` and `docs/npm-publish-guide.md`—with Mermaid architecture flowcharts in `architecture-and-layers.md`, `sync-engine-and-revisions.md`, `markdown-and-ast.md`, and `media-pipeline.md`, plus `taxonomies-and-bylines.md`, `safety-guards-and-diagnostics.md`, and `cli-and-mcp-reference.md`.
  - Streamlined `AGENTS.md` (359 → 146 lines) into an architectural constitution featuring a domain specification routing table, 4-tier layering & allowlist governance (`ALLOWED_LAYER_2_SYMBOLS` and Layer 2 sibling snapshot Ask First enforcement), Top 7 Core System Invariants, the 4-Step Golden Path, and the Commit Readiness Checklist.
  - Restructured `README.md` (1,322 → 365 lines) around Emit's 4 core technical pillars (Lossless 3-Tier Portable Text ⇔ Markdown Sync, True Local-First Offline Authoring & Two-Layer Representation, CMS-Grade Concurrency & Structure-Aware 3-Way Merge, and 19 AI Safety Guardrails & Epistemic Search), preserving `### 6. Recommended .gitignore`, 16-command CLI summary table, 14-tool MCP summary table, and specification navigation index with zero information loss.
  - Updated `package.json` `description` and `keywords` to highlight offline Markdown authoring and lossless Portable Text bidirectional synchronization.

## [0.1.45] - 2026-11-21

### Fixed

- **Media Search Date Boundary Error Code (`src/utils/search-date.ts`, `src/sync/media/remote_index.ts`, `src/sync/media/local_search.ts`, v0.1.45 P1)**:
  - Invalid `--since` / `--until` boundaries in media search previously threw `MEDIA_SEARCH_QUERY_REQUIRED` with a misleading "A non-empty search query is required" suggestion. Centralized date-boundary parsing and `ApiError` construction into `resolveSearchDateBoundaries()` (Layer 0), ensuring all article and media search commands throw `DATE_BOUNDARY_INVALID` consistently.
- **Lenient Frontmatter Repair in Offline Article Search (`src/utils/frontmatter.ts`, `src/sync/article_search/local.ts`, v0.1.45 P4)**:
  - `searchLocalArticles` previously bypassed `lenientRepairMarkdownFrontmatter()` by calling `gray-matter` directly, causing articles with syntax-repairable frontmatter (e.g. unquoted percent-encoded slugs) to be skipped offline while `status` / `doctor` reported them as `healable: true`. Introduced `parseMarkdownLenient()` in Layer 0 and unified all 6 read-only inspection paths (`article_search/local.ts`, `status.ts`, `doctor.ts`, `conflicts.ts` x2, `media/body_scan.ts`), removing `gray-matter` imports outside `utils/frontmatter.ts`.

### Changed

- **Media Search Layering & Presentation Consolidation (`src/sync/media/local_search.ts`, `src/presentation/media_report.ts`, v0.1.45 P2–P3)**:
  - Extracted `searchLocalMirrorMedia()` from `src/sync/media/types.ts` into `src/sync/media/local_search.ts`, restoring `types.ts` to pure type/constant definitions.
  - Moved CLI media-search formatting into `src/presentation/media_report.ts` and unified `[WALK_INCOMPLETE]` wording across CLI and MCP via `formatMediaSearchWalkIncompleteNotice()`, backed by characterization snapshots and presentation symmetry tests.
- **Media Scanner Convergence & Search Fast-Path Extraction (`src/utils/media-refs.ts`, `src/sync/media/body_scan.ts`, `src/sync/article_search/remote.ts`, v0.1.45 P5–P6)**:
  - Removed redundant regex harvests on `scannedRefs` in `collectArticleStorageKeys()`.
  - Consolidated `classifyMediaUrl` and `isInlineCodeSpan` into `scanClassifiedMediaReferences()` in Layer 0 (`src/utils/media-refs.ts`), reducing `scanArticleMediaDetailed()` in `doctor.ts` to a thin wrapper.
  - Extracted `readTaxonomiesFromBaseline()` from `executeScanSearch()` with explicit `BaselineTaxonomyRead` reason codes for discrete precondition unit testing.
- **Shared Search Limit Constants & Workspace Article Iterator (`src/utils/search-options.ts`, `src/sync/workspace/articles.ts`, v0.1.45 P7–P8)**:
  - Centralized `SEARCH_DEFAULT_LIMIT`, `SEARCH_MAX_LIMIT`, and `clampSearchLimit()` in `src/utils/search-options.ts` while preserving existing `maxScan` defaults and public re-exports.
  - Added `iterWorkspaceArticles()` in `src/sync/workspace/articles.ts` (documented in `AGENTS.md` Workspace Contracts) to replace 6 duplicated directory traversal loops across `status`, `doctor`, `conflicts`, `pull_library`, `article_search/local`, and `media/prune_protect`. `status` / `doctor` preserve `excludeDeletedBackups: false` for backwards compatibility, while `pull_library` census now excludes `.deleted.md` rescue backups by default.

## [0.1.44] - 2026-11-21

### Added

- **Media Search Hit-Limit Early Exit (`searchRemoteMedia`, `src/sync/media/remote_index.ts`, v0.1.44 P1)**:
  - Remote media search stops scanning remote pages immediately once `--limit` is satisfied (`hitLimitReached`), saving superfluous HTTP pagination requests.
  - Epistemic completeness is strictly preserved: a hit-limited scan retains `walkComplete: false` and sets `truncated: true`, continuing to output `[WALK_INCOMPLETE]` without asserting negative existence.
  - Symmetrical hit-limit diagnostic notice (`formatMediaSearchHitLimitNotice`) informs CLI users and MCP agents how to broaden the result window (`raise --limit` / `raise limit`).
- **Baseline Fast-Path for Taxonomy Filtering in Article Search (`executeScanSearch`, `src/sync/article_search/remote.ts`, v0.1.44 P2)**:
  - Eliminates N+1 remote GET requests during scan-based article search (`--category` / `--tag`) by reading taxonomy terms directly from local baseline snapshots (`base_snapshots.frontmatter_yaml`) for clean, tracked articles.
  - Strictly guarded by five preconditions: valid cache record, rev-check match via composite comparison key (`extractComparisonRev` extracting version from Base64 transport tokens if omitted in list items), all four pending flags clear (`deletePending`, `bodyConflictPending`, `taxonomyApplyPending`, `taxonomyConflictPending`), and disk content clean (`isLocalFileUnmodified`).
  - Search maintains pure read-only semantics: passing `healOnSpellingMatch: false` ensures spelling variations (e.g. localized media refs) evaluate the fast-path without mutating `sync_state.local_hash` as a side effect.
  - Graceful fallback: unpushed local edits, remote revisions, missing snapshots, or legacy snapshots without recorded taxonomies seamlessly fall back to individual GET requests.
  - Cache hit statistics (`taxonomyCacheHitCount`) are exposed in CLI headers and MCP tool results.
- **Offline Search Guidance for Agents & Users (`formatArticleSearchOfflineHint`, `src/presentation/article_report.ts`, v0.1.44 P3)**:
  - Emits proactive hints when remote article search yields 0 hits or encounters walk truncation, directing agents to instant local Markdown body search (`--offline` / `offline: true`).
  - Shared formatter guarantees unified wording across CLI and MCP, while MCP payloads include structured metadata (`hint.offlineSearch === true`).

## [0.1.43] - 2026-11-21

### Added

- **Multidimensional Past Article Search & Targeting (`emit article-search` / MCP `sync_article_search`, v0.1.43 P1–P4)**:
  - Discover articles outside the default 30-post sync window by keyword, date range (`--since` / `--until` accepting `today`, `yesterday`, or `YYYY-MM-DD`), status, slug, category, or tag, then target the canonical ULID with `emit pull <id>`. The query is optional — run it bare to browse recent articles by recency.
  - Two routes behind one decision rule: the official `GET /_emdash/api/search` FTS endpoint (Primary) when only a query and/or status is supplied, and a bounded client-side list walk (Scan) whenever taxonomy or date filters are involved, because search returns neither taxonomy nor dates. Date filtering needs **zero extra GETs** — the list API already carries `createdAt` / `updatedAt` / `publishedAt` per item.
  - Early-exit on the scan route: the list API is `createdAt` descending, so a `--since` boundary stops the walk and still reports `walkComplete: true`. A short query (under three Unicode characters) that FTS cannot match falls back to the scan route so absence is never misread.
  - Local tracking state (`synced` / `modified` / untracked) is shown per hit, with `--> To edit or pull locally: emit pull <id>` guidance for remote-only hits. Epistemic rule: absence is only proven when `walkComplete: true`; an unfinished walk prints `[WALK_INCOMPLETE]` and may never assert the article does not exist.
  - Full offline search (`--offline` / `offline: true`) scans workspace Markdown bodies with zero network requests, covering local files only — absence in an offline result never proves remote absence.

### Fixed

- **Taxonomy Filters Never Matched Non-ASCII Terms in Article Search (`src/utils/taxonomy-term-match.ts`, `src/sync/article_search/local.ts`, `src/sync/article_search/remote.ts`)**:
  - A workspace stores taxonomy terms as decoded slugs (`カメラレビュー`) while remote assigned terms come back as canonical percent-encoded slugs (`%e3%82%ab...`). Comparing one raw string against the other silently yielded zero matches for every non-ASCII `--tag` / `--category` filter, in both the local and remote search paths.
  - New pure Layer 0 helper `taxonomyTermFilterAliases()` expands a user-supplied filter into every spelling it may legitimately match (raw, decoded, canonical slug, and human-readable name) through the local definitions, and `taxonomyTermMatchesFilter()` compares through those spellings while preserving substring behavior for partial filters. Without local definitions, both raw and decoded forms of the filter are still tried, so ASCII terms and already-decoded frontmatter keep working.
  - Local search also read taxonomy terms from the top-level `fm.categories` / `fm.tags` keys, which the canonical schema never emits — terms live under the frontmatter's `taxonomies:` map. Filters silently matched nothing; both paths now read `fm.taxonomies.categories` / `fm.taxonomies.tags`.
  - Both search paths now share one taxonomy-definition reader: `readTaxonomyAliases()` in `src/sync/article_search/local.ts` delegates to `readTaxonomyDir()` (Layer 1), the repository's single source of truth, replacing duplicated ad-hoc YAML parsing.

## [0.1.42] - 2026-11-21

### Added

- **Date-Range & Recency Media Search (`src/cli/commands/media.ts`, `src/mcp/tools/sync-media-search.ts`, `src/utils/search-date.ts`, v0.1.42 P1)**:
  - `emit media-search` now takes an **optional** query: run it bare to browse the newest assets in the remote library, or narrow the window with `--since <date>` / `--until <date>` accepting `today`, `yesterday`, or `YYYY-MM-DD` (local time). MCP `sync_media_search` gains matching `since` / `until` arguments.
  - The list API is newest-first, so a bounded `--since` boundary stops the walk early and still reports `walkComplete: true` — a date-bounded browse never pays for scanning the whole library, and the completeness claim stays honest.
  - Since/until boundaries are parsed **independently**, so a same-day range (`--since 2026-11-21 --until 2026-11-21`) keeps that day's assets instead of silently resolving to an empty window. An unparseable boundary fails fast with `MEDIA_SEARCH_QUERY_REQUIRED` rather than returning zero hits.
- **Offline Media Search (`--offline` / `offline: true`, v0.1.42 P2)**:
  - Searches only this workspace's media mirrors (`media/` binaries plus their companion YAML and the `media_state` index) with **zero network requests**, so an agent can answer "do we already have this asset?" without touching the origin.
  - Epistemic framing is enforced in output: the header states the result covers local files only, an empty offline result prints an explicit notice, and nothing in the offline path may assert that an asset is absent remotely.

### Changed

- **Media Library Pruning Is Now Default-ON (v0.1.42 P4)**:
  - `emit pull-media` (and MCP `sync_pull_media`) now prune local mirrors whose companion `.yaml` names a media record that no longer exists on remote, **without requiring `--prune`**. Pass `--no-prune` (or `noPrune: true`) to suppress the pass.
  - Pruning stays gated on epistemic completeness: it runs only when the library walk was complete (`remoteIndex.complete`). A walk cut off at `mediaSyncLimit` skips pruning entirely and reports `[PRUNE_SKIPPED]` with the reason, so a partial view can never delete an asset that merely sits outside the window.
  - Reference protection (`src/sync/media/prune_protect.ts`) additionally shields any mirror still named by an article body, a frontmatter `featuredImage`, or a rescue copy under `<collection>/conflicts/`, even when its record is gone from remote.

### Fixed

- **Same-Day Date Boundary Collapse (`src/sync/media/remote_index.ts`)**: `since` and `until` were resolved through a shared branch, so an equal pair produced a null boundary and the browse returned nothing. Each side is now parsed on its own, and the same-day window resolves inclusively.
- **Empty-Query Search Rejected (`src/cli/commands/media.ts`)**: the guard that demanded a query blocked the recency browse; it now only fires when no search criterion at all (query, date range, or offline mode) was supplied.
- **Companion `createdAt` Parsed as a `Date` Object (`src/sync/media/companions.ts`)**: `js-yaml` returns a native `Date` for unquoted ISO scalars, which failed the string type guard and dropped companion dates from search and prune-protection matching. `parseCompanionDate()` now normalizes both `Date` objects and strings.

## [0.1.41] - 2026-11-20

### Added

- **Unterminated Code Fence Diagnostics (`src/client/portable-text.ts`, `src/sync/preflight.ts`, v0.1.41 P2)**:
  - Added pure Layer 0 diagnostic helper `detectCodeFenceIssues()` that detects backtick code fences left open until the end of the article body (`kind: 'unterminated'`).
  - Integrated into Preflight Guards warnings: alerts authors when trailing headings, paragraphs, or images would disappear on EmDash due to an unclosed fence, without blocking the push (`valid: true`).
  - Reporting line numbers track post-preflight body content (after Guard G7 title trim) for exact alignment with the author's editor.
  - Excludes closing fence variations (info strings on close, shorter runs) from false-positive warnings, as CommonMark legitimately treats them as code content, preserving technical articles that document Markdown syntax.
- **Unreferenced Staging Draft Media & Isolated Media Filename Visibility (`src/sync/doctor.ts`, v0.1.41 P3)**:
  - Extended Check 6 (`media_isolated`) in `emit doctor` to inspect `media/drafts/` and report unreferenced draft image files under `details.draftsStaging: { count, files }`.
  - Displays actual unreferenced file names in `check.message` for both `media/` mirrors and `media/drafts/` staging files (up to 3 files plus `and N more`), providing immediate human visibility in the CLI without breaking JSON details in MCP `sync_doctor`.
  - Keeps check status as `ok` to ensure clean workspaces never degrade to `warnings`. Automatic deletion remains strictly prohibited.
- **Epistemic Clarification for Remote Media Coverage (`src/presentation/article_report.ts`, v0.1.41 P3)**:
  - Added distinction note to `[UNREFERENCED_REMOTE_MEDIA]` output clarifying that unreferenced remote keys (referenced by articles but absent from complete remote walk) are distinct from local unreferenced mirrors reported by `media_isolated`.

### Fixed

- **Published Article Draft Staging Notice Gap (`src/sync/push/commit.ts`, v0.1.41 P1)**:
  - Fixed a gap where pushing updates to a live-only published article (`@live:...`) without `--allow-publish` failed to emit the draft staging warning because the check previously evaluated pre-push sync state (`hadRemoteDraft`).
  - Evaluates post-push comparison revision (`Track 2`) via `hasUncommittedDraftRevision()` as the single source of truth: reliably emits `'Changes were staged as a draft on EmDash (live version unchanged). Use --allow-publish to publish live.'` across all successful push paths (clean push, create, and 409 clean 3-way merge PUT retry).
  - Emits `'Existing uncommitted remote draft was overwritten by this push (previous draft revision replaced).'` when an existing uncommitted remote draft was overwritten.
  - Ensures 409 conflict-marker abort paths (`handled: true`) emit no false staging warnings since local modifications were not transmitted.

## [0.1.40] - 2026-11-20

### Added

- **Thematic Break (`---` / `***` / `___`) Bidirectional Conversion (`src/client/portable-text.ts`, v0.1.40 P3)**:
  - Standalone thematic break lines — surrounded by blank lines, or at a block boundary / document start / end — now convert to EmDash's canonical `{ _type: 'break' }` block (confirmed against production EmDash) instead of being stored as a three-character paragraph (`<p>---</p>`).
  - Reverse conversion emits the canonical `---` spelling for plain break blocks, and also serializes legacy `_type: 'divider'` / `_type: 'hr'` blocks to `---` for compatibility.
  - Symmetrical Tier-3 fallback (`isPlainBreakBlock`, Layer 0): a break block carrying extended properties (e.g. `style`, `color`) is preserved verbatim as an opaque comment fence (`<!--ec:block ... -->`) and round-trips exactly, so custom divider metadata can never be silently dropped.
  - Parsing order is fixed deliberately: the thematic-break check runs after code fences and image blocks, before table detection and before paragraph parsing. That ordering prevents `---` from being consumed as a table delimiter row and eliminates the pre-existing bug where `___` was misread as an emphasis mark.
- **Inline Formatting Variants & CommonMark Flanking Compliance (`src/client/portable-text.ts`, v0.1.40 P1)**:
  - `*italic*` and `__bold__` are now recognized as `em` / `strong`, absorbing the notation variance EmDash's server already accepts.
  - Follows CommonMark §6.4/§6.5 flanking delimiter rules asymmetrically, as the spec requires: `_` / `__` cannot open or close emphasis inside a word (fixing the long-standing bug where `foo_bar_baz` italicized `bar`), while `*` / `**` may.
  - Reverse conversion is symmetrical with that asymmetry: an `em` span adjacent to alphanumeric characters renders as `*…*` rather than `_…_`, so intraword emphasis such as `foo*bar*baz` survives a full pull cycle and cannot produce phantom diff3 conflicts during 3-way merge.
- **Autolink Support (`src/client/portable-text.ts`, v0.1.40 P2)**: `<https://example.com>` and `<mailto:user@example.com>` now parse into a `link` markDef plus span instead of degrading to plain text. Reverse conversion normalizes any link whose display text equals its `href` to the single autolink form, guaranteeing identical AST on re-parse.
- **Task List Safety Mapping (`src/client/portable-text.ts:isTaskListItem`, v0.1.40 P4)**: `- [ ] ` / `- [x] ` checkbox syntax is preserved intact through round trips without corrupting list structure. The exported Layer 0 contract helper `isTaskListItem()` is reserved for a future EmDash task-list schema and is intentionally not wired into the current parse pipeline.
- **Setext Heading Diagnostics (Guard G8, v0.1.40 P5)**: `Title\n---` and `Some text\n---\nmore` now raise a warning recommending an ATX heading (`# Heading`), instead of silently storing the underline as a paragraph.

### Fixed

- **Intraword Emphasis Loss (`src/client/portable-text.ts:renderSpans`, v0.1.40 P1)**: parsing `foo*bar*baz` produced an `em` span, but reverse conversion rendered `_`, which the flanking rule then refused to re-parse — dropping the mark and re-spelling an unedited line. This violated the loss-free AST principle and could surface as a divergence on an untouched line in `push/merge_stage.ts`. Reverse conversion now selects the delimiter from the surrounding characters.
- **False-Positive Setext Warning (Guard G8, v0.1.40 P5)**: a blockquote immediately followed by `---` was correctly resolved into a thematic break, yet G8 still warned that the document used an unsupported Setext heading — telling users to rewrite content that already converts correctly. The exclusion set gained `>` and `=` so it tracks the parser's own prose-line rule as closely as a single-character class can.

### Known Limitations

- **Residual G8 Setext false positives (accepted)**: Guard G8 inspects only the first character of a line, while the parser classifies block types, so the two predicates are not identical. `* item\n---\nx`, `+ item\n---\nx` and `1. item\n---\nx` still warn even though the AST is produced correctly; the warning is cosmetic and never blocks a push. Widening the negated character class is deliberately prohibited: excluding `*` or digits would also swallow legitimate Setext headings such as `*emphasized text*\n---` and `2026 was great\n---`. Achieving full agreement would require duplicating a CommonMark block parser, contrary to this release's principle of a lightweight preflight with no external parser. Pinned by `T5-6`, which fails if the class is widened.
- **Source fidelity normalization**: reverse conversion normalizes notation without changing meaning — `*italic*` becomes `_italic_` (except in intraword positions), and `***` / `___` become `---`. This appears on disk only through the full-pull path (`apiResponseToLocal`); push writes the raw Markdown from disk. `hasSpellingTransform` and `retrackLocalHashOnly()` keep re-tracking the hash, so `emit status` still reports `synced` — the author's original notation choice is not preserved, but sync integrity is.
- **Nested emphasis remains out of scope**: `parseInline()` performs a flat regex scan without building an AST tree, so constructs like `*a **b** c*` degrade linearly rather than nesting correctly (documented and pinned by `T1-5`).

## [0.1.39] - 2026-11-19

### Added

- **Bidirectional GFM Table Support for EmDash 1.5 (`src/client/portable-text.ts`, v0.1.39 P5)**:
  - Added native GFM pipe table parser in `markdownToPortableText`, converting Markdown tables into EmDash 1.5 Portable Text table AST (`_type: 'table'`, `hasHeaderRow: true`, `rows: [{ _type: 'tableRow', cells: [{ _type: 'tableCell', isHeader: boolean, textAlign: string, content: PortableTextSpan[], markDefs: MarkDef[] }] }]`).
  - Supports column alignment (`:---`, `:---:`, `---:`) mapped to `textAlign`.
  - Supports inline rich text formatting (bold, italic, inline code, links, strikethrough) within table cells.
  - Symmetrical reverse conversion in `portableTextToMarkdown` with lossless round-trip fidelity.
  - Symmetrical Tier-3 fallback (`isPlainTableBlock`): complex table features not expressible in GFM (such as `colspan`/`rowspan` > 1, custom column widths, multi-paragraph cell contents, or tables without header rows) safely fall back to opaque HTML comment fences (`<!--ec:block ... -->`), protected by Guard G9 (`MODIFIED_OPAQUE_BLOCK`).
  - Removed outdated "Markdown tables are not supported" warning from `detectUnsupportedMarkdownSyntax` (Guard G8).
- **Unreferenced Local Media Diagnostics (`src/sync/doctor.ts`, v0.1.39 P3)**:
  - Added read-only diagnostic check `media_isolated` (Check 6b) in `runWorkspaceDoctor` that reports local companion-backed media files in `media/` not referenced by any article body or frontmatter `featuredImage`.
  - Adheres strictly to epistemic integrity: reported with `status: 'ok'` so healthy workspaces do not flip to warnings, companion-less files are separated as `unattributable`, and no destructive deletion actions are suggested.
- **Git-like Default for Conflicts (`src/cli/commands/conflicts.ts`, v0.1.39 P2)**:
  - Executing bare `emit conflicts` without subcommands now defaults to `list`, matching Git ergonomics (`git status` style). Clean workspaces report `✅ No conflicts or rescue backups found`.

### Changed

- **G3 Publish Guard Suggestion Symmetry (`src/sync/preflight.ts`, v0.1.39 P1)**:
  - Standardized G3 preflight suggestion text to `'To publish the article live, re-run with --allow-publish (or allowPublish: true in MCP). Otherwise, keep status as draft.'`, symmetrical across CLI and MCP.
- **Clarified Offline Draft Media Promotion (`README.md`, MCP `sync_push`, v0.1.39 P4)**:
  - Clarified documentation across README, MCP tool descriptions, and server prompts that uploaded offline draft images (`media/drafts/<file>`) are moved (not copied) into `media/<markdownRef>.<ext>` upon successful push.

## [0.1.38] - 2026-11-19

### Added

- **Profile Resolution Rationale (`src/utils/profile-resolution.ts`, CLI, MCP)**:
  - New Layer 0 helper publishing one shared source for how a profile was chosen (`current directory match`, `origin match`, `explicit --profile`, `only configured profile`, `active default`), consumed by `emit profile current`, the `emit profile list` labels, and MCP `profile_list` (`resolvedBy` / `matchesCwd`).
  - `emit profile list` now separates `(matches current directory)` from `(active default — used only outside registered workspaces)`, removing the long-standing misreading of the old bare `(active)` marker. No resolution order changed: a registered workspace containing the current directory still wins over the `active` fallback, so no manual `profile use` is needed inside a linked workspace.
- **Workspace Link Drift Detection (`src/utils/profile.ts:detectWorkspaceLinkDrift`)**:
  - Detects the case where a profile's registered `workspace` path no longer matches the directory being operated on after a folder move or rename, and reports both paths. Shared by the CLI warning in `resolveContext()` (stderr) and doctor check `workspace_link_consistency` (Check 2b), so the two can never disagree. Comparison goes through `resolveDirectoryForComparison()`, so symlinks (`/var` vs `/private/var`) and trailing slashes do not produce false drift, and a registered path that does not exist yet is not reported as drift.
  - The check is pushed only when a link exists and is stale; an unregistered profile adds no line, keeping a healthy report quiet.
- **Non-Destructive Link Repair (`emit init --profile <name>`)**: re-points a drifted profile's workspace at the current directory and prints `🔗 Re-linked profile ...`. `initWorkspace()` now merges into an existing `.emit/config.json` instead of overwriting it, preserving `defaultCollection`, `defaultLocale`, sync limits, `concurrency`, `localMediaRefs`, unrelated keys written by other code paths, and `createdWithVersion`. The three `resolveInitPlan()` auto-link guards are unchanged.
- **Generated `.emit/.gitignore` (`src/utils/config.ts:ensureEmitGitignore`)**: `emit init` now ships ignore rules for its own machine-local SQLite cache (`cache.db`, `cache.db-wal`, `cache.db-shm`, `cache.db.bak-*`, `mcp_state.json`), so a new workspace never commits the database binary. An existing file is never rewritten or appended to, and nothing outside `.emit/` is ever written — repository-level ignore policy (notably whether `media/` is tracked) stays the user's, per README §6. `initWorkspace()` returns `{ gitignoreCreated }` so the CLI reports what actually happened.
- **Credential Rotation Without Retyping the Profile (`emit profile set-token <name>`)**: replaces only the token, carrying `origin`, `workspace`, `defaultCollection` and `defaultLocale` forward. Input resolves `--token` → `--stdin` → interactive prompt with terminal echo disabled on a TTY; `--stdin` supports keychain piping (`security find-generic-password ... | emit profile set-token <name> --stdin`) and CI without the value ever reaching argv or shell history. The command announces `Replaces the existing token ...` before writing and never prints either value; an unknown name is rejected with one actionable line, and an empty pipe fails instead of silently blanking the credential.
- **Opt-In Auth Validity Probe (`emit doctor --check-auth`, MCP `sync_doctor checkAuth: true`)**: new async `runRemoteAuthCheck()` (Check 2c) sends exactly one authenticated `GET /_emdash/api/content/<collection>?limit=1` and reads only the HTTP status — `2xx` → `ok` naming the auth source, `401`/`403` → `error` with an `emit profile set-token <name>` remediation, any other status or an unreachable origin → `warning`. The article endpoint (the resource Emit actually pushes to) is used deliberately so a posts-only token is never reported as broken. Plain `emit doctor` performs no auth request at all, and the probe introduces no new error code, leaving the guard registry untouched.

### Changed

- **Doctor Check Sequence**: the report's documented order gained `workspace_link_consistency` (2b, inside the synchronous environment group) and `auth_validity` (2c, awaited immediately after it). `runEnvironmentChecks()` remains a pure synchronous function with no HTTP inside; the `await` positions in `runWorkspaceDoctor()` are what fix the sequence, and its docblock now states that logical id order and execution order differ on purpose.
- **Characterization Snapshot Flips (deliberate)**: `tests/v0138_characterization.test.ts` pinned the pre-v0.1.38 behavior first (P0), then recorded exactly three intended changes — `.emit/` now holds `.gitignore`, the profile subcommand set gained `set-token`, and the doctor option set gained `--check-auth`.

### Fixed

- **Flaky Profile Tests on macOS**: drift tests compare through `fs.realpathSync`, mock `os.homedir()` (not only `process.env.HOME`) so an ambient `~/.config/emit/profiles.yaml` cannot decide an outcome, and read `profiles.yaml` before deleting the throwaway `HOME` in cleanup.

## [0.1.37] - 2026-11-18

### Added

- **Sync Limit & Concurrency Precedence Resolver (`src/utils/sync-limit-precedence.ts`)**:
  - Centralized `resolvePostsSyncLimit` / `resolveMediaSyncLimit` / `resolveConcurrency` in a pure Layer 0 helper with exact pre-refactor `||` precedence semantics, replacing 12 scattered fallback chains across CLI `pull`, MCP `sync_pull`, and the Layer 2 orchestrator.
  - Removed the magic number `8` for concurrency in favor of `DEFAULT_CONFIG`.
  - Added `tests/sync_limit_precedence.test.ts` including a static symmetry rail that forbids inline fallback chains from regressing in consumers.

### Changed

- **Guard Registry Source Metadata (`src/sync/guards.ts`)**: Refreshed the stale `source:` line metadata for G12 / G15 / G16 / G17, which pointed at the pre-modularization `src/sync/push.ts`, to their actual emission sites in `src/sync/push/guards.ts` (lines 46, 72, 98, 123).

### Refactored

- **Characterization Snapshot Rails (`tests/cli_pull_snapshot.test.ts`, `tests/doctor_snapshot.test.ts`)**: Added byte-invariance snapshot tests for the CLI batch-pull output and `emit doctor` report as invariance gates to be consumed by the giant-function splits below.
- **`uploadMediaFile` Phase Helpers (`src/client/media.ts`)**: Extracted the four transport phases into focused private helpers — `resolveReusableUpload` (reuse/dedup recovery), `finalizeServerDedupHit` (server dedup short-circuit), `putBinaryStream` (upload-url + binary PUT streaming), and `confirmUpload` (confirm POST plus `media_state`/companion writes) — leaving `uploadMediaFile` as a linear orchestrator over the 4-stage flow. No payload, endpoint, guard, or state-write changes.
- **`runWorkspaceDoctor` Check Groups (`src/sync/doctor.ts`)**: Split the 619-line monolith into three private helpers — `runEnvironmentChecks`, `runContentIntegrityChecks`, and `runMediaIntegrityChecks` — behind a shared read-only `DoctorCheckContext`. DB write authority (`clearConflictsByKind`) remains in the orchestrator via an `afterAutoClear` callback, preserving the exact check sequence and write ordering (snapshot-identical output).
- **CLI Batch Pull Stages (`src/cli/commands/pull.ts`)**: Extracted the batch branch into named stages — `runBatchPull`, `printBatchPullProgress`, `printBatchTaxonomyHint`, `printBatchPullSummary`, and `runBatchIncludeMediaStage` — using a local structural `BatchPullSummary` type so the Layer 2 consumer allowlist stays untouched.
- **Barrel Re-export Convergence (`src/sync/pull.ts`, `src/sync/push.ts`, `src/sync/media.ts`)**: The three thin barrels are now reserved exclusively as the public npm façade re-exported by `src/index.ts`. All 41 repository-internal import sites (Layer 2 `orchestrator`/`doctor`/media stages, Layer 3 CLI/MCP, and 19 test files) were rewired to the implementation entities (`sync/pull/index.js`, `sync/push/index.js`, `sync/media/index.js`). The layering sibling snapshot and the G11 label source check follow the new paths; `ALLOWED_LAYER_2_SYMBOLS` remains unchanged.

## [0.1.36] - 2026-11-16

### Added

- **Preserved Opaque Blocks Diagnostic & Guidance Pipeline (`src/client/portable-text.ts`, `src/presentation/pull_report.ts`)**:
  - Implemented `countPreservedOpaqueBlocks` in Layer 0 (`src/client/portable-text.ts`) with strict code block exclusion via `stripCodeBlocks` to accurately count Tier 3 comment fences (`<!--ec:block ... -->`) without false positives from documentation code samples.
  - Added `preservedBlocks?: number` to `PullResult` (Layer 2) across full pull, differential fast-path skip, healing, and `localEditsPreserved` branches.
  - Implemented pure string formatter `formatPreservedBlocksHint` in Layer 3 (`src/presentation/pull_report.ts`), returning standardized helpful diagnostic hints (`💡 Preserved N styled/custom block(s) (<!--ec:block ... -->) retaining alignment/layout.`) for CLI pull and MCP `sync_pull`.
  - Added unit test suite `tests/pull_report.test.ts` and symmetry tests in `tests/presentation_symmetry.test.ts`.

### Documentation

- **The Dual-Track Image Model & Authoring Rules (`README.md`, `AGENTS.md`)**:
  - Documented the Dual-Track Image Model (Track A: Plain Image Local-First preview vs Track B: Preserved Block Round-trip Fidelity), clarifying the intentional design trade-off between local editor preview and server-side layout attribute protection.
  - Established golden authoring rules for images: always author new images using standard Markdown (`![alt](../../media/drafts/...)`), and manipulate preserved blocks by moving or deleting entire comment lines without manually crafting JSON.
  - Enhanced tool descriptions for MCP `sync_pull`, `sync_push`, and `sync_diff` with explicit preserved block safety guidelines for autonomous AI agents.

## [0.1.35] - 2026-11-16

### Fixed

- **Styled Image Blocks Tier 3 Opaque Fence Protection (`src/client/portable-text.ts`)**:
  - Implemented `isPlainImageBlock` with a strict fail-safe whitelist (`KNOWN_PLAIN_IMAGE_KEYS = {_type, _key, alt, asset}`) and 2-tier inspection (checking top-level block properties and inner `asset` properties).
  - Preserved standard Markdown `![alt](url)` (Tier 1) for plain image blocks and blocks with empty/null attributes (`caption: null`, `title: ''`).
  - Automatically falls back image blocks carrying layout, styling, or custom metadata (e.g. `alignment`, `displayWidth`, `displayHeight`, `caption`, `title`, or extended `asset` properties) to Tier 3 opaque comment fences (`<!--ec:block ... -->`).
  - Guarantees 100% round-trip fidelity between Markdown and Portable Text AST, preventing destructive reset/initialization of server-side image styles on subsequent push.
  - Guard G9 (`MODIFIED_OPAQUE_BLOCK`) automatically protects styled image fences against accidental modification or deletion on disk.
  - Unified test date calculations in `tests/local_media_refs.test.ts` and `tests/push_media_pipeline.test.ts` with `formatDatePrefix` to eliminate timezone mismatch errors across early morning JST runs.

## [0.1.34] - 2026-11-15

### Added

- **Consolidated Pull Presentation Formatters (`src/presentation/pull_report.ts`)**:
  - Created `src/presentation/pull_report.ts` consolidating pull-related reporting into Layer 3: `formatTaxonomySyncFailure`, `formatTaxonomySyncSuccess`, `formatArticleMediaSummary`, `formatPullStatusBreakdown`, and `formatPullWindowLabel`.
  - Added unit and symmetry tests in `tests/presentation_symmetry.test.ts` verifying identical formatting output between direct presentation calls and CLI re-exports, as well as static import alignment across CLI and MCP.

### Changed

- **Unified Taxonomy Sync Failure Notifications**:
  - Replaced divergent taxonomy sync failure warnings across CLI (`src/cli/commands/pull.ts`) and MCP (`src/mcp/tools/sync-pull.ts`) with standardized `formatTaxonomySyncFailure`, eliminating 7 divergent warning patterns and providing consistent diagnostic messages for human users and AI agents.
  - Aligned partial failure semantics in `printTaxonomySyncSummary`: suppressed misleading partial success counts when either categories or tags fail, matching MCP behavior.
  - Maintained 2-block backward-compatible re-exports in `src/cli/commands/pull.ts` (Block 1 from `presentation/article_report.js`, Block 2 from `presentation/pull_report.js`), ensuring zero breakage for existing tests and consumers.
- **Style and Licensing Parity**:
  - Added MIT license headers (SPORT-SERVICE RS★R) across 12 newly introduced modules (`src/sync/media/`, `src/sync/guards.ts`, `src/utils/media-refs.ts`), achieving 100% license coverage across all 105 TypeScript modules.
  - Standardized barrel file comments in `src/sync/media.ts` to align with `pull.ts` and `push.ts`.
  - Reordered presentation imports to the top of `src/cli/commands/pull.ts`.

## [0.1.33] - 2026-11-15

### Added

- **Static Architecture & Quality Gates (Axis 5, Rule 5)**:
  - Enforced Axis 5 non-CLI logging isolation in `tests/layering.test.ts`: strictly prohibits `console.log` and `console.debug` outside `src/cli/` to protect MCP stdio streams.
  - Enforced Rule 5 guard coverage in `tests/guards.test.ts`: verified test assertion coverage across all 20 unique guard error codes across 16 active guards, adding explicit tests for G11, G12, and G17.
  - Integrated `npm run check:cycles` using `madge --circular` into the test and verification pipeline.
- **Governance & Specification Archive**:
  - Created `docs/README.md` as the index and central directory for specifications and refactoring plans.
  - Updated `AGENTS.md` with Axis 5, Rules 1-5, Ask First Policy, and Commit Readiness Checklist.

### Fixed

- **Circular Import Eradication**:
  - Extracted `calculateHash` into `src/sync/workspace/hash.ts`, breaking the `commit.ts` <-> `index.ts` circular dependency.
  - Relocated canonical `MEDIA_FILE_ROUTE_PREFIX` to `src/utils/media-refs.ts`, breaking the `media-body-refs.ts` <-> `media-refs.ts` circular dependency.

## [0.1.32] - 2026-11-15

### Added

- **Batch Pull Taxonomy Orchestration Facade (`src/sync/orchestrator.ts`)**:
  - Encapsulated remote taxonomy synchronization into `orchestrator.ts:pullBatch` (symmetric with `pullSingleArticle`), eliminating consumer-level duplicate calls and try/catch omissions.
  - Provided `onTaxonomySync` callback for CLI progress output while returning full `OrchestratorTaxonomiesResult` with 4 counts.
- **Media Reference Precedence Isolation (`src/utils/media-ref-precedence.ts`)**:
  - Extracted `resolveLocalMediaRefsOption` to Layer 0 pure function (`src/utils/media-ref-precedence.ts`) while keeping persistence CLI-only.

### Fixed

- **Draft Initial Pull Staleness Fix (`src/sync/pull/fast_path.ts`, `src/sync/pull/index.ts`)**:
  - Discarded stale list `rawItem` for untracked drafts when `Boolean(draftRevisionId)` is true, triggering selective single-GET to fetch the canonical draft body.

## [0.1.31] - 2026-11-15

### Added

- **0-GET Pruned Taxonomy Auto-Healing (`src/sync/pull/fast_path.ts`, `src/sync/taxonomies.ts`)**:
  - Automatically reconciles frontmatter taxonomy assignments when categories or tags were deleted on remote EmDash without triggering destructive `--force` pulls or wasting network GET calls.
  - When taxonomy sync is performed at the start of pull, untouched articles (`currentDiskHash === existingSync.localHash`) detect deleted terms and prune them in-place within the fast path (`tryFastPathOrHeal`).
  - Preserves explicit empty arrays (e.g. `tags: []`) when all terms in a taxonomy are deleted, enabling clean remote relation cleanup on subsequent push instead of abandoning orphan `post_terms` relations.
  - Rewrites Layer A baseline snapshot (`bumpBaselineHashOnly: false` with canonicalized slugs and verbatim ULID preservation), eliminating phantom diffs in `emit diff` (`inspectArticleDiff`).
  - Implements the epistemic rule: when taxonomies sync was skipped (`--posts-only`) or failed, auto-pruning is strictly suppressed (`canPruneTaxonomies: false`). Unpushed local edits are 100% protected against auto-pruning.
- **Layer 0 Predicate & Detail Types (`src/utils/taxonomy-key.ts`)**:
  - Added `isKnownTaxonomyTerm`, `TaxonomyLookupMaps`, and `PrunedTaxonomiesDetail` to Layer 0.
  - Accurately checks terms against exact ULID (`idToSlug`), canonical slug, decoded slug, and unique name aliases (`slugToId`), while safely preserving loser ULIDs in slug collisions.
- **Layer 3 Dedicated Notice Formatter (`src/presentation/article_report.ts`)**:
  - Added `formatPrunedTaxonomiesNotice(pruned)` in `src/presentation/article_report.ts`, surfacing clear notifications in CLI (`emit pull`) and MCP (`sync_pull`) identifying exactly which terms were pruned.

### Changed

- **Guard G19 Remote Audit Parity (`src/sync/push/taxonomy_plan.ts`, `src/sync/push/index.ts`)**:
  - Connected `auditRemoteTaxonomies` result (`remoteTaxAudit`) to `syncArticleTaxonomies`.
  - When remote audit confirms remote assignments are already 0 (`remoteCount === 0`, e.g. following remote term deletions), Guard G19 (`DESTRUCTIVE_TAXONOMY_WIPE`) is cleanly bypassed, dispatching `POST /terms/{taxonomy} { termIds: [] }` to clean up remote orphan relations safely without requiring manual `--allow-wipe-taxonomies`.

## [0.1.30] - 2026-11-15

### Added

- **Single-Article Pull Orchestration Facade (`src/sync/orchestrator.ts`)**:
  - Added `pullSingleArticle`, `PullSingleArticleOptions`, and `PullSingleArticleResult` to `src/sync/orchestrator.ts` as the Layer 2 designated coordinator counterpart to `pullBatch`.
  - Consolidates the single-article pipeline (optional taxonomy synchronization, article pull with on-demand media mirroring, and optional full media library sync) into a single reusable entry point shared by CLI (`src/cli/commands/pull.ts`) and MCP (`src/mcp/tools/sync-pull.ts`).
  - Enforces clean architectural layering: returns structured flags (`categoriesFailed`, `tagsFailed`, `error`) without UI strings, leaving presentation formatting to Layer 3. Registered in `ALLOWED_LAYER_2_SYMBOLS['orchestrator']` in `tests/layering.test.ts` with zero intra-layer sibling coupling exceptions.
- **Deterministic Taxonomy Term Deduplication (`src/sync/taxonomies.ts`)**:
  - Extracted and exported `dedupeTermsBySlug` supporting `'slug-grouped'` (categories) and `'frequency'` (tags) modes. Replaced local closure in `getLocalTaxonomiesSummary` and enabled direct unit testing of winner selection and tie-breaking invariants.
- **Robust CLI Explicit Boolean Option Resolution (`src/cli/context.ts`)**:
  - Introduced `resolveExplicitBooleanOption` in `src/cli/context.ts` using Commander's `getOptionValueSource('media') === 'cli'` paired with `getOptionValue('media')`.
  - Accurately differentiates `--media` (`true`), `--no-media` (`false`), and unprovided (`undefined`) without raw `process.argv` scanning, while safely handling Commander's `--no-*` source attribution behavior and argument ordering.

### Changed

- **Media Library Walk Pagination Unification (`src/sync/media/`)**:
  - Exported `fetchMediaListPage` from `src/sync/media/remote_index.ts` and replaced the inline HTTP pagination walk in `src/sync/media/pull_library.ts:pullMedia()`, unifying media list endpoint queries, `MEDIA_LIST_FAILED` error wrapping, and cursor progression across `collectRemoteStorageKeys`, `searchRemoteMedia`, and `pullMedia`.
  - Removed unused imports (`unwrapEnvelope`, `ApiError`, `mediaListEndpoint`) in `src/sync/media/pull_library.ts`, ensuring strict compliance with `noUnusedLocals: true`.

## [0.1.29] - 2026-11-15

### Added

- **Single-Article On-Demand Media Mirroring (`src/sync/pull/media_stage.ts`, `src/sync/pull/index.ts`)**:
  - Automatically discovers and mirrors article-referenced media assets (Markdown body images and frontmatter `featuredImage`) into `media/` during single-article pulls (`emit pull <id>`, `sync_pull`).
  - Immediately resolves **Markdown body image references** to local relative paths (`../../media/<storageKey>.<ext>`) in 1 step without requiring manual `emit pull-media --article <id>` or a subsequent `--force` pull. Scope limit: the disk rewriting applies only to body `![...](/_emdash/api/media/file/<storageKey>)` references. A frontmatter `featuredImage` is mirrored into `media/` as a companion-backed asset, but its frontmatter value always stays the canonical 26-character D1 record ULID — Emit never rewrites it to a local path (see `docs/media-id-spaces.md`).
  - Implements `MediaMirrorSession` with 0-HTTP short-circuit when all referenced assets exist locally (verifying file size and upserting `localContentHash` via `computeFileSha256` and `mediaRecordIdForStem` without guessing stem prefixes).
  - Unifies `featuredImage` resolution: uses D1 `MediaRecordId` single-GET lookup via `/api/media/{id}` in single-article pull **only when the article carries no body images** (Case B — one body image is enough to route the article through the shared library walk, Case A), and the shared `recordsById` map from `RemoteStorageKeyIndex` in batch pull or articles with body images (0 extra GETs). When the walk already completed (`complete === true`) and the id is absent from it, the redundant individual GET is skipped instead of paying for a request that must 404.
  - In-flight deduplication across parallel article pulls prevents duplicate downloads and accurately aggregates session counts. Batch media statistics are session-wide: `downloaded`/`skipped` count each shared storageKey once, not once per referencing article.
- **CLI `emit pull [target]` Target Resolution & Symmetry (`src/cli/commands/pull.ts`, `src/sync/diff.ts`)**:
  - Allows `emit pull [target]` where `target` can be an article ULID or a workspace relative/absolute file path (e.g. `emit pull posts/draft/20261115_<ulid>-title.md`).
  - Added frontmatter `id` disk fallback to `resolveArticleTarget` in `src/sync/diff.ts`.
  - Added clean error reporting for invalid/unresolvable target paths (`ARTICLE_TARGET_UNRESOLVED`) registered in `OPERATIONAL_ERROR_CODES`.
  - Added single-article media sync summary, orphan image warnings, and taxonomy sync warnings.
  - Supported `--media` on single-article pull to trigger library pull, and explicit `--no-media` to skip media mirroring.
- **MCP `sync_pull` Target Symmetry & `noMedia` Support (`src/mcp/tools/sync-pull.ts`)**:
  - Added `noMedia: true` option to `sync_pull` schema to mirror CLI `--no-media`.
  - Added single-article media sync summary reporting and taxonomy failure notes.
- **Fast-Path Relative Media Reference Self-Healing (`src/sync/pull/fast_path.ts`)**:
  - Extended `tryFastPathOrHeal` to detect and heal unmirrored referenced assets even when the article revision is unchanged.
  - Guaranteed `updateConfigSyncedVersion` execution on all fast-path exits.
- **On-Demand Byline Catalog Refresh on Unknown Author ID (`src/sync/pull/index.ts`, `src/sync/bylines.ts`)**:
  - Single-article pull inspects `rawItem` for unknown byline IDs not yet recorded in SQLite cache. If detected, triggers `syncRemoteBylines` to refresh local authors before generating frontmatter.

### Changed

- **1-Pass Batch Media Processing (`src/sync/orchestrator.ts`)**:
  - Replaced the 2-pass disk rewrite loop in `pullBatch` with shared `MediaMirrorSession`, eliminating redundant file reads/writes and saving media state directly during the primary article pull.
  - Injected `loadLocalTaxonomyCandidates` once at batch start, avoiding redundant filesystem traversals across parallel article pulls.
- **Unified `pullArticleMedia` / `pullMedia` on `mirrorReferencedAssetsFromIndex` (`src/sync/media/`)**:
  - Replaced bespoke loops in `pull_article.ts` and `pull_library.ts` with shared `mirrorReferencedAssetsFromIndex`.
- **Safe `filename` Fallbacks (`src/sync/media/naming_mirror.ts`)**:
  - Added safe fallback to `item.storageKey` or `image.jpg` when remote `item.filename` is missing or undefined. The mirror extension now comes from `filename` first and falls back to the storageKey's own extension, so a filename-less record never derives an extension from an inner `.ulid` segment of a multi-ULID key.

### Fixed

- **Byline Staleness Check Accepted Slugs As Well As Ids (`src/sync/pull/index.ts`)**:
  - `getBylineIdToSlug()` fed the byline references found in `rawItem` into `cachedMaps.idToSlug` only. Because a remote item can carry a byline **slug** (or both), a slug always missed the id-keyed map and every pull re-ran `syncRemoteBylines` even when the author was already cached. The check now treats a reference as known when it appears in either `idToSlug` or `slugToId`, so a cached workspace performs zero byline requests per article. Regression test: `tests/sync.test.ts` ("does not trigger on-demand bylines sync when rawItem contains already-cached byline slug or ID").
- **Bounded Library Walks For Referenced-Media Resolution (`src/sync/pull/media_stage.ts`, `src/sync/media/pull_article.ts`, `src/sync/media/pull_library.ts`)**:
  - The shared `MediaMirrorSession` walk, the article-targeted media pull, and the targeted `--storage-key` pull each walked the **entire** remote media library. On a fleet-scale instance that made one article's pull pay for thousands of list requests. All three are now bounded by `mediaSyncLimit` (default 300; unlimited only for an explicit full-library pass), matching how `emit pull-media --all` and `--check-media-library` already behave. A key outside the window is reported as unresolved, never asserted absent, and `complete === false` keeps per-record lookups available.
- **Targeted `pull-media --storage-key` Never Reports Silence As Success (`src/cli/commands/pull.ts`, `src/mcp/tools/sync-pull.ts`)**:
  - When nothing was downloaded but the key was confirmed by local mirror metadata, the command printed a success line for a pull that mirrored nothing (or exited silently). It now reports `ℹ️ Targeted storageKey(s) not downloaded` naming the reason — "confirmed by local mirror metadata already in media/" versus "not found within the bounded library walk" — and keeps the existing exit-1 path only for genuine orphans. MCP mirrors the same wording instead of claiming `✅ Successfully pulled`.

## [0.1.28] - 2026-11-15

### Fixed

- **Order-Independent Unmodified Detection Across All Layer 2 Paths (`src/sync/orchestrator.ts`, `src/sync/conflicts.ts`, `src/sync/pull/{quarantine,fast_path}.ts`)**:
  - Replaced all 5 remaining raw `calculateHash(content) !== syncState.localHash` comparisons in Layer 2 with `isLocalFileUnmodified()` so articles whose disk bytes differ from `sync_state.local_hash` only by media reference spelling (`../../media/<storageKey>` vs `/_emdash/api/media/file/<storageKey>`) or taxonomy comment decoration are never misclassified as having unpushed local edits:
    1. `pullBatch` prune guard (`src/sync/orchestrator.ts`) — prevents false `SyncPruneConflictError` on window-out articles.
    2. `resolveConflict(..., 'accept-local')` & `pruneConflicts` (`src/sync/conflicts.ts`) — prevents false `CanonicalHasUnpushedEditsError`.
    3. `quarantineDivergentLocalCopies` (`src/sync/pull/quarantine.ts`) — prevents false quarantine of unmodified duplicate ULID files.
    4. `handleRemoteDeletedArticle` (`src/sync/pull/quarantine.ts`) — prevents false `deletePending: true` on 404/410 remote deletion.
    5. `tryFastPathOrHeal` (`src/sync/pull/fast_path.ts`) — prevents false `localEditsPreserved: true` when remote revision advances and heals `sync_state.local_hash` once via `retrackLocalHashOnly` on skip, while preserving the raw hash check at the `carriesDepthFreeMediaRef` legacy self-heal branch (`AGENTS.md` §7).
- **`computeContextDiff` `contextLines` Support (`src/sync/diff.ts`)**:
  - Wired `options?.contextLines` (defaulting to `0` to preserve zero-context token efficiency and existing diff output) into `computeContextDiff()`, emitting surrounding context lines (` ${line}`) and adjusted hunk headers (`@@ -start1,len1 +start2,len2 @@`) when `contextLines > 0` is explicitly requested.

### Changed

- **Complete 4-Tier Layering Gate & `mcp-heartbeat` Relocation (`src/utils/mcp-heartbeat.ts`, `tests/layering.test.ts`)**:
  - Moved MCP heartbeat process inspection (`checkMcpProcess`, `touchMcpHeartbeat`, `removeMcpHeartbeat`) to Layer 0 (`src/utils/mcp-heartbeat.ts`, reusing `getPackageVersion` from `src/utils/version.ts`), keeping `src/mcp/heartbeat.ts` as a backward-compatible barrel re-export and eliminating the Layer 2 → Layer 3 import in `src/sync/doctor.ts`.
  - Normalized `src/sync/orchestrator.ts` and 14 test files to import `calculateHash` / workspace contracts from `src/sync/workspace/index.ts`, and `src/sync/doctor.ts` to import `storageKeyFromMediaMeta` from `src/utils/media-companion.ts`.
  - Extended `tests/layering.test.ts` with **Axis 0** (Layer 0 never imports Layer 1/2/3) and **Axis 4** (Layers 0/1/2 never import Layer 3 `cli/`, `mcp/`, `presentation/`).
- **Modular Pull Architecture & Cache Migration Separation (`src/sync/pull/`, `src/db/migrations.ts`)**:
  - Split `src/sync/pull.ts` (1,163 lines) into 5 focused modules under `src/sync/pull/` (`types.ts`, `list.ts`, `quarantine.ts`, `fast_path.ts`, `index.ts`) using `FastPathContext` to eliminate closure capture, while keeping `src/sync/pull.ts` as a barrel re-export.
  - Extracted SQLite schema initialization and versioned migrations (`runCacheMigrations`, `CURRENT_CACHE_SCHEMA_VERSION`) from `src/db/cache.ts` into `src/db/migrations.ts`.
- **CLI `pull` / `push` Failure Presentation & Deduplication (`src/cli/report-failure.ts`, `src/cli/context.ts`, `src/cli/commands/{pull,push}.ts`)**:
  - Extended `reportActionFailure` to format `PushValidationError`, `SyncPruneConflictError`, and `FrontmatterParseError`, and unified all catch blocks in `pull.ts` and `push.ts`.
  - Extracted `resolveAndPersistLocalMediaRefs()` in `src/cli/context.ts`, `printTaxonomySyncSummary()` in `src/cli/commands/pull.ts`, and `printPushArticleDetails()` in `src/cli/commands/push.ts`.
- **Zero Unused Locals Gate (`tsconfig.json`)**:
  - Removed all unused imports, variables, and internal function parameters across `src/` and `tests/`, and enabled `"noUnusedLocals": true` in `tsconfig.json`.

## [0.1.27] - 2026-11-15

### Fixed

- **Order-Independent Baseline Reconstruction & Diagnostic Alignment (`src/sync/baseline-reconstruction.ts`, `src/sync/diff.ts`, `src/sync/doctor.ts`, `src/sync/delete.ts`)**:
  - Fixed a self-contradiction bug in `inspectArticleDiff` (`src/sync/diff.ts`) where calling `emit diff` / `sync_diff` _before_ `emit status` on an untouched article with localized media references returned `status: 'modified'` (`Status: 🟡 Modified`) despite `diff.hasChanges === false` (`No changes detected.`).
  - Unified `isLocalFileUnmodified()` across `status.ts`, `diff.ts`, `doctor.ts`, and `delete.ts` so spelling-only differences between `sync_state.local_hash` and disk bytes are recognized and healed regardless of which command runs first.
- **Unified CLI Failure Presentation Without Double Prefixing (`src/cli/report-failure.ts`)**:
  - Consolidated 5 duplicate `reportActionFailure` implementations (`delete`, `new`, `conflicts`, `doctor`, `media`) into `src/cli/report-failure.ts`.
  - Fixed missing `❌ Error:` prefix on generic errors in `emit delete` and `emit new` while preventing double `❌ Error: ❌ ...` prefixes on pre-formatted errors (`DuplicateSlugError`, `UnpushedModificationsError`, `PublishedArticleDeletionForbiddenError`).

### Changed

- **Sync-State-Only Hash Retracking (`retrackLocalHashOnly` in `src/db/baseline.ts`)**:
  - Centralized hash-only re-tracking (updating `sync_state.local_hash` when disk spelling changes without touching `base_snapshots`) into Layer 0 (`src/db/baseline.ts`), replacing 3 independent `saveSyncState` call sites in `status.ts`, `orchestrator.ts`, and `pull.ts`.
- **Taxonomy Consolidation (`src/sync/taxonomies.ts`, `src/utils/taxonomy-key.ts`)**:
  - Consolidated category and tag save/prune loops in `pullTaxonomies()` into `writeAndPruneTaxonomyDir()`.
  - Unified deterministic collision winner ordering (`count desc → ULID desc`) into `compareTaxonomyTermDeterministically()`, guaranteeing 100% winner parity between Layer A (`loadLocalTaxonomyMaps`) and Layer B (`getLocalTaxonomiesSummary`).
  - Extracted taxonomy key normalization helpers (`normalizeTaxonomyKey`, `isPercentEncodedTerm`, `canonicalSlugOf`, `aliasesOf`) into Layer 0 (`src/utils/taxonomy-key.ts`).
- **MCP Tool Context & Preflight Local Image Probe (`src/mcp/tool-errors.ts`, `src/sync/preflight/image_probe.ts`)**:
  - Added `withResolvedContext()` and `formatToolTextWithMeta()` in `src/mcp/tool-errors.ts` to standardize context error handling and `_meta` suffix formatting across MCP tools.
  - Extracted local draft image probing (`probeLocalImageFile`) into `src/sync/preflight/image_probe.ts` while preserving guard-specific remediation messages for G5, G10, and G11.

## [0.1.26] - 2026-11-15

### Added

- **Two-Layer Representation for Taxonomy YAML Definitions (`src/sync/taxonomies.ts`)**:
  - Extended Two-Layer Representation from article frontmatter (`taxonomies:`) to category and tag YAML definition files (`categories/*.yaml`, `tags/*.yaml`).
  - Disk format (Layer B) presents human-readable decoded slugs (`slug: ローカルガイド`) while preserving the raw server slug in `canonicalSlug: "%e3%83%ad..."` (omitted for standard ASCII terms where `canonicalSlug === slug`).
  - Added safe YAML scalar serialization (`serializeTaxonomyYaml`) using `formatYamlScalar`:
    - Guarantees single-line output, completely eliminating multi-line folded blocks (`slug: >-`) previously triggered by long percent-encoded strings in js-yaml.
    - Reliably quotes YAML reserved words (`on`, `true`), numeric strings (`2026-review`), and symbols (`買い物(レビュー)`), preventing unintended type coercion during round-trip parsing.
  - Added backward-compatible loading in `readTaxonomyDir()`: seamlessly loads legacy v0.1.25 files (`slug: '%e3...'` without `canonicalSlug`) and transparently decodes them in memory until refreshed on next pull.
  - Implemented 2-Phase Collision Resolution in `loadLocalTaxonomyMaps()`:
    - **Phase 1 (Canonical Registration)**: Registers all canonical slugs first (`idToSlug[item.id]` strictly returns canonical slug for Layer A transport, baseline snapshots, and hash calculations; ties broken deterministically by count desc, then ULID desc).
    - **Phase 2 (Alias Registration)**: Registers decoded slugs and display names only when they do not collide with any canonical slug and uniquely map to a single term ID. Preserves loser terms' unique name aliases while avoiding alias poisoning.
    - Dropped collision losers from Layer B presentations (`getLocalTaxonomiesSummary()`, `formatTaxonomiesHint()`) via `dedupeBySlug`, presenting clean winner candidates in AI prompts and CLI outputs.

## [0.1.25] - 2026-11-14

### Added

- **Frontmatter Draft Revision Visualization (`status: published # draft revision`)**:
  - Implemented explicit, human-readable draft revision annotation on the `status:` frontmatter line when a published article tracks an uncommitted remote draft revision.
  - File inspectors, text editors (VS Code, Obsidian, Cursor), and AI agents can immediately recognize that the file reflects an uncommitted draft revision without needing to query CLI `emit status`.
  - Maintained 100% YAML 1.1/1.2 parser transparency: inline comments are ignored by `gray-matter` and `FrontmatterSchema` (Zod), preserving `status: 'published'` without altering AST or schema contracts.
  - Automatically maintained across lifecycles: added on pull when `draftRevisionId` is present, maintained when staging drafts via push, and automatically removed when published live (when the remote publish response reports no remaining draft revision) or discarded.
- **Single Source of Truth Helper (`src/utils/draft-revision.ts`)**:
  - Centralized `hasUncommittedDraftRevision(syncState)` in Layer 0. All disk representation, baseline reconstruction, diagnostics, and warnings derive strictly from `sync_state.remote_rev.includes('@draft:')` when status is published, eliminating guesswork from CLI arguments or partial local state.
- **Unified 3-Axis Disk Spelling Engine (`src/utils/disk-spelling.ts`)**:
  - Centralized `resolveDiskSpelling()` and `renderForDisk()` in Layer 0, unifying all 3 disk representation dimensions (taxonomy percent-encoding, article-relative media references, and draft revision annotation) into a single resolver shared by pull, commit, diff, and status.

### Changed

- **Phase 0 Refactoring: Centralized Article Snapshot Commit (`src/sync/workspace/commit.ts`)**:
  - Eliminated dangerous code duplication across 6 distinct snapshot and disk writing locations (`pull.ts` fast-path heals ×3, full pull, `push/commit.ts`, and `push/merge_stage.ts`).
  - Centralized all snapshot writes into `commitArticleSnapshot()`, structurally guaranteeing the 4 synchronization invariants:
    1. `localHash === calculateHash(diskContent)` (strict disk byte tracking)
    2. `baseline.hash === calculateHash(canonicalContent)` (canonical baseline tracking)
    3. `frontmatter` in base snapshots stores remote-derived Layer A values only (no synthetic noise)
    4. `revForTransport` (Track 1) and `revForComparison` (Track 2) remain strictly separated.
  - Eliminated phantom diffs and baseline desynchronization across all standard pull, heal, and status inspection paths.

---

## [0.1.24] - 2026-11-14

### Added

- **Draft Revision Synchronization for Published Articles (`src/sync/pull.ts`)**:
  - Supported EmDash's architecture where published articles (`status: 'published'`) can hold uncommitted/staged draft revisions (`draftRevisionId`).
  - Generalized single GET fallthrough condition from `itemStatus !== 'published'` to `needsFullDraftFetch = isDraft || hasDraftRevision`:
    - **Published articles with draft revisions (`draftRevisionId` present)**: Discards the stale list `rawItem` (which only contains published `liveData`) and executes a single GET (`GET /posts/{id}`) to fetch the full 10-block draft body into `posts/published/<file>.md`.
    - **Clean published articles (`draftRevisionId === null`)**: Completely maintains the zero-overhead fast-path with **zero extra HTTP requests (0-GET)**.
- **Unpublished Draft Status Visualization (`src/sync/status.ts`, `src/cli/commands/status.ts`, MCP `sync_status`)**:
  - Added `hasUnpublishedDraft?: boolean` to `ArticleStatusItem`.
  - Automatically flags published articles whose remote revision tracks an uncommitted draft (`@draft:` in `sync_state.remote_rev`).
  - CLI `emit status` clearly highlights them with a purple icon and badge: `🟣 [synced  ] published*  posts/published/...  [has unpublished draft]`.
  - MCP `sync_status` transparently exposes `hasUnpublishedDraft: true` in JSON payloads.
- **Push Semantics Documentation & Safety Rails for Published Drafts**:
  - Documented push semantics: EmDash stages PUT updates as drafts when `status` is omitted (Emit's default). To publish changes live to web, `--allow-publish` must be explicitly passed.
  - Added contextual safety warnings during push (`src/sync/push/commit.ts`): when pushing published articles that carry remote draft revisions (`hadRemoteDraft`), Emit warns if changes were staged as drafts (without `--allow-publish`) or published live to web (with `--allow-publish`). Clean published articles remain warning-free.
  - Verified and tested that unpushed local edits during draft advancement are safely preserved in `posts/conflicts/*.conflict.md` with `body_conflict_pending = 1` and Guard G12 rescue copy protection.

## [0.1.23] - 2026-11-14

### Added

- **Selective Single-Article GET Fallthrough for Updated Drafts (`src/sync/pull.ts`)**:
  - Resolved architectural discrepancy where EmDash's list API (`GET /posts?status=draft`) returns stale creation-time `posts.data` while the latest content resides in the `revisions` table, which previously caused `emit pull` to overwrite local draft files with outdated content and mark them up-to-date.
  - Implemented selective fallthrough in `pullArticle`:
    - **Draft articles with advanced remote revisions**: Automatically discards the incomplete list `rawItem` and fetches the full canonical article via single GET (`articleContentEndpoint`), accurately reflecting added blocks, images, and edits.
    - **Published articles**: Fully preserves the zero-overhead fast-path—uses the list `rawItem` directly without extra single GET requests, maintaining byte-identical consistency and zero additional network calls.
    - **Fail-safe fallback**: Any article with missing or undefined status defaults safely to `'draft'`, ensuring single GET retrieval rather than writing incomplete content.
  - Hardened unpushed edit protection: Divergent local copies continue to be safely quarantined under `posts/conflicts/*.conflict.md` with `body_conflict_pending = 1` and Guard G12 push protection across both draft and published states.

## [0.1.22] - 2026-11-14

### Added

- **Two-Track Revision Architecture & Draft Revision Advancement Detection**:
  - Solved EmDash server architecture nuance where draft saves update `draftRevisionId` (ULID) while keeping `posts.version` and `posts.updatedAt` unchanged, which previously caused `emit pull` fast-path to falsely report `already up-to-date`.
  - Implemented **Two-Track Revision Invariant**:
    - **Track 1 (`revForTransport`)**: Preserves verbatim server revision tokens (Base64 string like `3:2026-11-14T...`) in `base_snapshots.rev` and `entries.rev`. Prioritized in `push/index.ts:136` for REST PUT `{ _rev }` requests, strictly preventing synthetic key contamination and HTTP 409 conflict loops.
    - **Track 2 (`revForComparison`)**: Stores composite revision identifiers (`${version}@draft:${draftRevisionId}` or `${version}@live:${liveRevisionId}`) in `sync_state.remote_rev` across all 4 save paths (`pull.ts` full pull, `pull.ts` fast-path heal branches, `push/commit.ts`, and `push/merge_stage.ts`).
  - Added `extractComparisonRev` (`src/client/api.ts`): Field-first composite key generator prioritizing explicit revision ULIDs (`draftRevisionId` -> `liveRevisionId`) with clean version fallback.
  - Added `isSameRev` (`src/client/api.ts`): Strict multi-stage revision comparator supporting exact matches, composite key comparisons, legacy-to-composite cache migration, and Base64 round-trip verification.
  - Added `formatRevForDisplay` (`src/client/api.ts`): Clean presentation formatter for CLI/MCP outputs, displaying only the clean version number (e.g. `rev: 3`) while hiding internal `@draft:...` tracking details in `status.ts` and `diff.ts`.
  - Added `CacheDatabase.runTransaction<T>` (`src/db/cache.ts`): Safe transaction helper wrapping `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` for multi-step SQLite operations.
  - Added Unicode NFC normalization to `tryDecodeTaxonomyTerm` (`src/utils/frontmatter.ts`), guaranteeing consistent string comparisons regardless of OS file system encoding (NFD vs NFC).
  - Extended `transitionContentStatus` (`src/sync/push/transport.ts`) to return `StatusTransitionResult { rev, rawJson }`, ensuring post-publish/unpublish commit updates Track 2 with remote status and revision ULIDs accurately.
  - Full production workspace verification: achieved 100% idempotency (`0 updated, 60 skipped/up-to-date`) on successive `pull` runs and verified clean create, update, and delete push lifecycles.

## [0.1.21] - 2026-11-14

### Added

- **Frontmatter Taxonomy Japanese Decoded Display & Two-Layer Representation**:
  - Implemented human-readable Japanese decoded display (`    - 未分類`, `    - カメラ`) in Markdown frontmatter `taxonomies:` by default instead of percent-encoded slugs (`    - "%e6%9c%aa%e5%88%86%e9%a1%9e"`).
  - Established strict Two-Layer Representation Invariant:
    - **Layer A (Internal Data Layer)**: Remote API payloads, `computeTaxonomyHash`, and SQLite baseline snapshots (`base_snapshots.frontmatter_yaml`) strictly preserve canonical percent-encoded slugs, preventing hash divergence, 409 conflicts, and Guard G16 triggers.
    - **Layer B (Presentation & Serialization Layer)**: Disk Markdown files (`serializeMarkdown`, `formatFrontmatterYaml`) and hint formatters (`formatTaxonomiesHint`) render decoded terms using safe unquoted CJK scalars or auto-quoted YAML strings via `formatYamlScalar`.
  - Added Phantom Diff Prevention: `isBaselineSpellingMatch` (`src/sync/status.ts`) and `inspectArticleDiff` (`src/sync/diff.ts`) detect percent-encoded disk content via `carriesPercentEncodedTaxonomy` and selectively serialize baseline markdown with matching encoding (`preferEncodedTaxonomy`), ensuring untouched files never report spurious `modified` status.
  - Implemented Self-Healing on Pull (`src/sync/pull.ts`):
    - **Branch 1 (Valid frontmatter)**: Upgrades percent-encoded taxonomy terms to decoded format in-place on disk and bumps baseline snapshot hash atomically without remote refetching.
    - **Branch 2 (Broken/unquoted legacy syntax)**: Leniently repairs invalid frontmatter via `lenientRepairMarkdownFrontmatter` -> `parseMarkdown` -> `serializeMarkdown` to clean decoded YAML and synchronizes baseline snapshot atomically.
    - **Branch 3 (Unpushed local modifications)**: Preserves local edits intact without touching disk.
    - Achieves complete idempotency: subsequent pull runs are zero-overhead no-ops (`0 updated, N skipped/up-to-date`).
  - Added NFC Unicode normalization for taxonomy alias resolution in `loadLocalTaxonomyMaps` and `createArticleScaffold`, accepting raw Japanese terms (`-C 未分類 -T カメラレビュー`) seamlessly without spurious warnings.
  - Dual-indexed candidates in `loadLocalTaxonomyCandidates` and refined human-readable name comments in frontmatter YAML (`# 日本語名`), automatically omitting redundant comments when term equals display name.

## [0.1.20] - 2026-11-14

### Added

- **One-shot Article Scaffolding via Extended Arguments (`sync_new` & `emit new`)**:
  - Extended `createArticleScaffold` (`src/sync/new.ts`), CLI `emit new` (`src/cli/commands/new.ts`), and MCP `sync_new` (`src/mcp/tools/sync-new.ts`) with `-C, --categories`, `-T, --tags`, `-d, --description`, and `-f, --featured-image` arguments.
  - Implemented centralized input normalization (`normalizeStringList`) supporting both array and comma-separated string inputs with whitespace trimming across MCP and CLI layers.
  - Added uppercase Crockford Base32 normalization for 26-character ULID `featuredImage` values prior to disk write, keeping disk frontmatter immediately canonical.
  - Added epistemic validation for taxonomy arguments: checks local `categories/` and `tags/` definitions when present and surfaces non-blocking warnings via `CreateArticleResult.warnings` without halting draft scaffolding.
  - Enhanced CLI and MCP outputs with structured `Assigned: ...` confirmation line, separating assigned values, taxonomy warnings, and available hint summaries.
  - Eliminates the error-prone post-creation Frontmatter manual editing step for AI agents and human authors.

## [0.1.19] - 2026-11-14

### Added

- **Local-First Featured Image Auto-Upload & ID Resolution (Guard G10 Extension)**:
  - Allowed direct local image paths (`../../media/drafts/<filename>` or already-promoted `../../media/<filename>`) in frontmatter `featuredImage`.
  - During `emit push` / `sync_push`, local draft featured images are automatically uploaded via EmDash Media API (`upload-url` → `PUT` → `confirm`) and resolved to their canonical 26-character D1 `mediaId` (ULID) in the remote push payload.
  - On push completion, frontmatter `featuredImage` on disk and in baseline snapshots is committed as the canonical media record ULID, maintaining byte-identical baseline synchronization.
  - Implemented shared upload pool deduplication: referencing the identical image in both article body and `featuredImage` executes binary upload and file promotion exactly once without duplicating remote assets or triggering filesystem collisions.
  - Added two-stage lookup for already-promoted mirrors (supporting both stem-based and direct `storageKey` filename references) and suppressed spurious companion verification warnings for newly uploaded assets.
  - Guarded against 409 conflict: 3-way merge strictly honors scalar conflict rules (Remote takes precedence with warning log), keeping baseline snapshots and disk state fully aligned (note: auto-uploaded draft images remain promoted in local media mirror and tracked in `media_state` for future doctor/media cleanups).

## [0.1.18] - 2026-11-13

### Added

- **4-Tier Architectural Layering & Invariant Gates (`tests/layering.test.ts`)**:
  - Formally established 4-tier layer isolation: Layer 0 (Primitives & Infra), Layer 1 (Sync Upstream), Layer 2 (Sync Downstream), and Layer 3 (Consumers & Presentation).
  - Mechanically verified via Vitest:
    - Axis 1: Layer 1 files never import Layer 2 modules.
    - Axis 2: Layer 3 imports only allowed Layer 2 public symbols from an explicit allowlist snapshot.
    - Axis 3: MCP tools (`src/mcp/`) never import from CLI command modules (`src/cli/commands/`).
    - Layer 2 Sibling Coupling Gate: Layer 2 downstream modules never import from sibling modules except via a minimal, explicit coordinator snapshot (`orchestrator`, `doctor`, `push/media_stage`).
- **Unified Presentation Layer (`src/presentation/article_report.ts`)**:
  - Unified report formatters (`formatOrphanMediaWarning`, `formatMediaCoverageLine`, `formatArticleDiffReport`), ensuring CLI and MCP produce symmetric vocabulary and identical warning outputs.
  - Added actionable `remediationFor(code)` in `src/sync/guards.ts` covering G1–G19 without adding new error codes.
- **Branded Media ID Spaces & Strict Type Safety (`src/utils/media-id.ts`)**:
  - Formally separated D1 record IDs (`MediaRecordId`) and R2 object keys (`StorageKey`) at the TypeScript type level.
  - Added strict runtime validators `toMediaRecordId()` and `toStorageKey()`, validating extensions, paths, and Crockford Base32 syntax across supply boundaries.
  - Centralized all REST endpoint URL builders in `src/client/endpoints.ts` with byte-identical regression tests in `tests/api.test.ts`.

### Refactored

- **Modular Push Pipeline Deconstruction (`src/sync/push/`)**:
  - Decomposed `pushArticle` from a monolithic module into 9 focused pipeline stages: `types.ts`, `guards.ts`, `preflight_stage.ts`, `taxonomy_plan.ts`, `media_stage.ts`, `tax_audit.ts`, `transport.ts`, `merge_stage.ts`, `commit.ts`, coordinated by `index.ts`.
  - Unified post-push commit processing via `pendingFlagsFor` (`PendingFlagsResult`), strictly guaranteeing symmetry and NULL rules across create, update, and conflict paths.
  - Eliminated synthetic responses in taxonomy divergence audit.
  - Established T2-1 regression lock guaranteeing preflight conflict markers check (G6) evaluates strictly before taxonomy conflict pending check (G16).
- **Workspace Contracts & Media Refactoring**:
  - Centralized filesystem mutations and hash contracts into `src/sync/workspace/index.ts`.
  - Moved companion metadata parsing to `src/utils/media-companion.ts` (Layer 0), eliminating `./media.js` import from `preflight.ts`.
  - Moved body scanning (`scanArticleMediaReferences`, `carriesDepthFreeMediaRef`, `shouldPreferLegacyRef`) to `src/utils/media-body-refs.ts` (Layer 0), eliminating sibling coupling between `delete.ts` and `media/body_scan.ts`.
  - Consolidated Crockford Base32 ULID regexes and validation into `src/utils/ulid.ts` (30 call sites aggregated, `extractFilenameUlid` separated).

## [0.1.17] - 2026-11-12

### Fixed

- **Draft image localization on push (`localMediaRefs: true`)**:
  - A draft image auto-uploaded from `media/drafts/` during `emit push` / `sync_push` now lands on disk as an article-relative mirror reference (`../../media/<storageKey>`) instead of a canonical remote URL. Promotion of the uploaded file into `media/` (P6) was running _after_ the body localization pass, and `localizeArticleMediaRefs` only rewrites a reference whose storageKey already has a real mirror under `media/`, so a freshly uploaded image stayed spelled as `/_emdash/api/media/file/<storageKey>` on disk until the next pull.
  - The fix relocates promotion to just after the remote POST/PUT (and its conflict handling) and before localization, on both the create and update paths. Promotion still never runs when the remote article write fails or a 3-way merge aborts the push, so the compensation window stays intact: the draft image remains staged under `media/drafts/`, the article file keeps its original draft-path reference, and `media_state` keeps `status: 'uploaded'` for the next run.

### Removed

- **Zero-Communication Article Scaffolding (`emit new` / `sync_new`)**:
  - Removed `checkRemoteDuplicateSlug` network calls during `emit new` and MCP `sync_new`. Article scaffolding is now 100% local-first and zero-communication (0ms instant response even when offline or in airplane mode).
  - Remote slug collision detection is deferred to `emit push` / `sync_push`. Guard G18 (`DUPLICATE_SLUG_CONFLICT`) now operates strictly against local files and indexed `cache.db` entries.

### Changed

- **Remote Slug Conflict Guidance on Push**:
  - When creating a new article via `emit push`, if remote EmDash returns `422 Unprocessable Entity` with `SLUG_CONFLICT` (or `details.slug`), `PUSH_CREATE_FAILED` now provides a targeted suggestion guiding the user or AI agent to change the `slug` in frontmatter and re-run push (leveraging Emit's automatic file renaming and cache tracking).
  - Detection stays strictly code-first: an explicit code that names another failure (`VALIDATION_ERROR`, `ENTRY_LOCKED`, `FORBIDDEN`, ...) keeps the generic suggestion, and a body-less `409` on create is reported as contention rather than a taken slug. Message-text matching is consulted only when the server sends no structured code at all, which covers EmDash builds that predate `SLUG_CONFLICT`.
  - Note: EmDash enforces slug uniqueness on `(slug, locale)` including trashed entries, so a slug freed by moving an entry to Trash stays reserved; the guidance names that case explicitly.

## [0.1.16] - 2026-11-12

### Added

- **Media Search Index (`emit media-search` / `sync_media_search`)**:
  - Search pre-uploaded remote EmDash media assets across filename, alt text, caption, storageKey, and local mirror stems without downloading bulk binary files (conserving bandwidth, disk space, and LLM context).
  - Client-side pagination walk: Does not rely on the remote server's `q` parameter (which only filters filenames), enabling multi-lingual search over `alt` and `caption` metadata.
  - Epistemic completeness reporting: Reports `scannedCount` and `walkComplete: boolean`. When stopped early at `--max-scan`, emits `[WALK_INCOMPLETE]` and refuses to assert that an asset is absent, preventing AI hallucinations and rogue duplicate INSERTs.
  - Local mirror decoration: Resolves `mirrored: boolean`, `localPath`, and companion metadata against schema v5 `media_state` and companion YAMLs (`media/*.yaml`) without schema migrations.
  - Keyword hints (`--suggest-keywords`): Suggests top 10 local tag slugs (sorted by frequency count) to help discover assets in migrated corpora with opaque ULID filenames.

- **Targeted StorageKey Mirroring (`--storage-key`)**:
  - `emit pull-media --storage-key <key>` and MCP `sync_pull_media({ storageKey })`: Allows AI agents and users to mirror an individual asset discovered via search without pulling the full library or an entire article.
  - Directly reuses walked remote records via `syncSingleMediaItem()` without issuing duplicate `GET /_emdash/api/media/{id}` requests.
  - Enforces mutual exclusivity with `--article` and `--all` at the CLI level.

### Changed

- **Guard G5 / G11 Suggestion Guidance**:
  - `LOCAL_IMAGE_DETECTED` and `MISSING_LOCAL_IMAGE_FILE` suggestions now recommend looking up mirrored assets via `emit media-search` / `sync_media_search` and replacing local paths with canonical `/_emdash/api/media/file/<storageKey>` URLs, emphasizing that metadata matching resolves only confirmed local mirrors.

## [0.1.15] - 2026-11-12

### Added

- **Article-Relative Local Media References (`localMediaRefs`, default-ON)**:
  - Workspace setting `.emit/config.json → localMediaRefs` (default `true`). Mirrored body images are written to disk as article-relative `../../media/<storageKey>` references so Markdown preview and local tooling resolve them offline from the article's own directory, instead of the canonical `/_emdash/api/media/file/<storageKey>` URL.
  - Round-trip symmetry is preserved: the **baseline snapshot and hash stay canonical**, so the 3-way merge, `sync_state.local_hash`, and the remote payload all keep the canonical URL, while only the file on disk carries the local spelling. Push localizes _after_ preflight canonicalization, so an article that spells images locally still pushes the exact canonical body.
  - CLI flags `emit pull --local-media-refs` / `emit push --local-media-refs` enable the setting and persist it; `--no-local-media-refs` clears a remembered preference. MCP `sync_pull` / `sync_push` accept a `localMediaRefs` argument that overrides the stored setting, matching CLI precedence (explicit argument > remembered config).
  - `emit diff` renders the baseline in whichever spelling the disk already carries, so an untouched local-ref article never reports a phantom media rewrite and only a real edit shows up.

- **Canonical Sliding Window Size (`postsSyncLimit: 30`)**:
  - The default sliding window limit is canonicalized to `30` (fetching up to 30 `published` + up to 30 `draft` articles in parallel, for a maximum working set of 60 files on the staging desk), bounding local filesystem footprint and aligning with Cloudflare Workers / D1 execution limits. Single-article fetch (`emit pull <id>`) remains fully available for out-of-window posts.

- **Fast-Path Frontmatter Self-Healing (H1 / P1)**:
  - `tryFastPathOrHeal` in `src/sync/pull.ts` now validates `parseMarkdown` even when the disk hash matches the cached baseline. Legacy files whose unquoted percent-encoded taxonomy slugs never parse were previously skipped forever, so `emit status` reported them invalid while `emit pull` did nothing.
  - Such files are repaired locally by `lenientRepairMarkdownFrontmatter` and re-tracked against their own repaired hash; the `base_snapshot` is left untouched, values are never altered, and no per-article or taxonomy fetch is issued — batch pulls of large legacy corpora stay fast (verified: only list/bylines/openapi requests for healed articles).
  - Only when local lenient repair fails does the pull fall through to the full remote re-serialization path (which preserves unpushed bodies and quarantines divergence as before).
- **Lenient Repair Indentation Correctness**: `lenientRepairMarkdownFrontmatter` re-indents sequence items relative to their own parent taxonomy key (`sequenceParentIndent`) instead of hardcoding 4 spaces, so legacy 2-space sequences under a 2-space `categories:` key — the actual production corruption shape — are repaired correctly. Repaired candidates are additionally gated on gray-matter producing a plain object before schema validation.
- **Status & Doctor Diagnostic Alignment (H2 / P2)**:
  - `getWorkspaceStatus` adds `healable` per invalid item and `summary.healableInvalid`, classifying exactly the set `emit doctor` can recover. `emit status` now shows `🟠 healable` vs `🔴 invalid` and reports `N invalid (M healable)`.
  - `emit doctor` reports leniently repairable frontmatter as a `warning` with an explicit `emit pull` instruction instead of silently passing, so `status`, `doctor`, and `pull` never disagree.
- **Accurate Repair Hints (H3 / P3)**: CLI `emit status` and MCP `sync_status` distinguish healable from unrecoverable invalid files (`healableInvalid` / `unrecoverableInvalid` in the MCP payload) and describe the actual repair mechanism (local syntax-only re-quoting, no article fetch for cached unchanged revisions).

- **Cache Schema v5 Migration (`media_state_v5`)**:
  - Upgraded SQLite cache schema to version 5. Replaced `local_hash` PRIMARY KEY in `media_state` with `storage_key` PRIMARY KEY to model the immutable public address space accurately.
  - Separated `local_content_hash` (local SHA-256 binary digest) and `remote_record_ref` (`media-record:<id>`), resolving the historical collision asymmetry. Added index `idx_media_state_content_hash`.
  - Added dedicated methods `getMediaStateByContentHash` and `deleteMediaStateByContentHash` for upload recovery. Preserved the upload confirmation invariant where old temporary storageKey entries are cleanly deleted before committing confirmed double-ULID keys.

### Added

- **Two Media ID Spaces Specification (`docs/media-id-spaces.md`)**: a standalone reference documenting EmDash's two unrelated media ULIDs — the D1 `media` record `id` (used by `GET /_emdash/api/media/{id}` and every write endpoint) and the R2 object `storageKey` (served by `/_emdash/api/media/file/{storageKey}`) — with an identifier/endpoint matrix, a live production example proving they never match for the same asset, why a 401/404 from either route proves only a failed lookup, how migrated corpora enter a workspace (newest-first `mediaSyncLimit` window plus empty migrated featured images), and the `verifiedStorageKeys` → `orphanStorageKeys` resolution order.
- **Discovery Points for Humans and Agents**: the specification is reachable from every surface that touches media — README (§ Directory Structure & Data Specifications, Key Features, frontmatter schema note, `emit pull-media`, and a new FAQ entry for images that do not render in a local preview), AGENTS.md (§1 Reference Documents plus the workspace tree and Guard section), MCP `instructions` (the two-ULID rule and a media-window hint on `[MEDIA]`), `emit guide`, and the `emit doctor` "Media References" warning, which now states that a missing local mirror is not a broken reference. Tests assert the pointer survives in MCP instructions, `emit guide` output, and the doctor message.

### Changed

- **Media Mirror Coverage — Local `url:` Recovery and a Complete Library Walk**: the audit that proved all 4,008 records exist also showed why Emit could not see them: only 6 of the 33 migrated companions carried a `storageKey:` field, and `pullMedia` stopped at `mediaSyncLimit` (300), so 3,708 assets were unreachable and 27 healthy companions produced false warnings.
  - New exported `storageKeyFromMediaMeta(doc)` reads a companion's storageKey from `storageKey:` when present and otherwise recovers it from the canonical `url:` (`/_emdash/api/media/file/<storageKey>`, absolute or root-relative). A `url` that is not a file route names no key, and an explicit field always wins. `collectLocalMediaMirrorCandidates` and the `emit doctor` media index both use it, so a migrated companion verifies its own body reference instead of warning forever. `legacy_*` residue stays excluded.
  - `pullMedia` reports coverage: `PullMediaResult.remoteTotalCount` carries the server's `totalCount`, and CLI/MCP append `remote library holds N record(s), of which this run walked M`. Under `--all` the walk is exhaustive, so it doubles as a storageKey census — `referencedUnmirroredStorageKeys` lists body keys that neither a local companion nor any remote record names, surfaced as `[UNREFERENCED_REMOTE_MEDIA]` and worded as a lookup result rather than a missing record. Local mirrors seed the active-key set, so `--prune` never deletes an asset this run's window simply did not reach.
  - New exported `collectRemoteStorageKeys()` walks the library cursor-by-cursor (100 per page) into a `RemoteStorageKeyIndex`, and `findUnmirroredStorageKeys()` reports against it. A walk that stopped early is marked `complete: false` and yields nothing, because a partial walk proves nothing about the rest of the library.
  - **Live-server correction (verified against aroooy.net)**: the deployed EmDash list endpoint returns only `{ items, nextCursor }` — no `totalCount` at all — so `RemoteStorageKeyIndex` adds `scannedCount`, and a _complete_ walk becomes the library figure that coverage lines report (`remoteTotalCount` falls back to it; an incomplete walk reports nothing rather than a partial page count). A complete `emit pull-media --all` run states its own library size instead of printing the previous `remote library holds 0 record(s)`, and `emit doctor --check-media-library` reads "The remote library walk reached N media record(s)" when the server supplies no total.
- **Article-targeted media reporting no longer calls a storageKey a failure**: on aroooy.net `emit pull-media --article <id>` printed `4 failed` for an article whose four images were all mirrored correctly, because the ULIDs collected from body URLs are R2 storageKeys and the canonical id lookup cannot match them by design.
  - `pullArticleMedia` now counts those in a new `PullMediaResult.unresolvedIds`, and `failed` counts only references that failed the id lookup **and** every storageKey check (i.e. genuine `orphanStorageKeys`).
  - New exported `formatArticleMediaSummary` renders CLI output as `(0 downloaded, 0 skipped/up-to-date, 4 verified/mirrored). (4 body ULID(s) are R2 storageKeys, not media record ids, so no id lookup was expected to match)`; MCP `sync_pull_media` gained the same `verified/mirrored` count and explanation. The reassuring note is suppressed whenever something genuinely is unresolved.
  - README (`emit pull-media`), `docs/media-id-spaces.md`, and `PullMediaResult` docstrings now state that a migrated body's ULIDs are expected to resolve to nothing.
  - `emit doctor --check-media-library` (MCP `sync_doctor checkMediaLibrary: true`) states the remote record count against the number of assets this workspace mirrors, so a missing-file warning reads as coverage. Plain `emit doctor` stays offline.
  - Guidance now routes through Emit first: `[UNRESOLVED_MEDIA_ASSET]`, the doctor suggestion, README, MCP instructions, `emit guide`, and `docs/media-id-spaces.md` all route to `emit doctor --check-media-library` (metadata-only walk) first and reserve `emit pull-media --all` for deliberate full offline backups, with server-side verification only for what a complete walk could not match. Maintenance-only guardrails are enforced across CLI help, MCP schema descriptions, and `emit guide` outputs.
- **Media Resolution Stays Epistemic (production investigation follow-up)**: a live D1 audit of the migrated corpus proved that all 4,008 media records exist and every WordPress `storage_key` is registered, so the earlier "the D1 record is missing" framing was wrong — the 401/404 symptoms come from addressing `GET /_emdash/api/media/{id}` (D1 primary key) with an R2 `storageKey`, and from calling the authenticated admin API without a bearer token. Emit must therefore never conclude that a record is absent, and its advice must never invite a duplicate registration:
  - CLI warning renamed to `⚠️ [UNRESOLVED_MEDIA_ASSET]`, and both its wording and `emit doctor --check-media-urls`'s suggestion now state that a 404 proves only a failed lookup and instruct verification by storageKey (`wrangler d1 SELECT` on the media table, or the admin UI) before registering anything. The old "Register the missing media records" instruction is gone.
  - New exported `collectLocalMediaMirrorCandidates(mediaDir)` indexes every `media/*.yaml` companion by both its record id and its recorded `storageKey`, skipping `legacy_*` residue so fabricated metadata can never serve as verification evidence.
  - `PullMediaResult` adds `verifiedStorageKeys`: a body key is confirmed when Emit resolved a record under that ULID (even if the record reports a different storageKey) or when a local mirror companion names it, so such a key is never escalated as missing. Only keys with no evidence at all stay in `orphanStorageKeys`.

### Removed

- **Legacy Synthesized Media Fallback (`media/legacy_*` companions)**:
  - Deleted `syncSynthesizedMediaItem` and every direct file-route fallback branch in `pullArticleMedia`: Emit no longer downloads a `/_emdash/api/media/file/<storageKey>` asset that no media record resolves to, never invents a media record for it, and writes nothing into `media/`. Registering records belongs to EmDash (admin UI) or Wrangler — Emit mirrors records and does not repair server data. This also eliminates the self-destruct bug where a synthesized pair was unlinked during cleanup because its `legacy_` base name never matched the referenced id.
  - `pullArticleMedia` now collects every body storageKey via the new exported `collectArticleStorageKeys` (markdown images, HTML `img` tags, opaque fences, and legacy container lines) and reports the keys no media record could mirror as `orphanStorageKeys`, which CLI `emit pull-media --article` prints as a warning and MCP `sync_pull_media` returns both as an unresolved-keys list and the same warning. See **Changed** above for how that warning is worded now.
  - `emit doctor` no longer recognizes `legacy_*` stems in its known-storageKey set, so leftover residue is reported as a missing reference instead of silently satisfying it; with `--check-media-urls` a key the origin still serves is downgraded to an informational "served by the file route but matched by no local mirror or record lookup" note, and the check's suggestion always points at storageKey verification through the EmDash admin UI or wrangler rather than at `pull-media`.
  - `emit pull-media --prune` explicitly skips `legacy_*` files (they match no media id) so existing residue is never deleted implicitly; it must be removed by hand after the remote record is registered. Media metadata lookup also refuses to read a `legacy_*.yaml` as a real record's metadata.

---

## [0.1.14] - 2026-11-10

### Added

- **Taxonomy Strategy Enforcement (R1 / P1)**:
  - Made `mergeTaxonomies` in `src/sync/merge.ts` the single authoritative decision point for 3-way merge resolution, strictly honoring `--resolve-taxonomy local|remote` (CLI and MCP).
  - Extended strategy adoption to Case 2 (remote deleted vs local modified) and Case 4 (both modified), recording `strategyAdoptions` in merge warnings and returning discarded terms.
  - Clarified destructive single-side adoption semantics (ours/theirs): explicit `--resolve-taxonomy` bypasses `DESTRUCTIVE_TAXONOMY_WIPE` guard without requiring `--allow-wipe-taxonomies`.
  - Extended `TAXONOMY_UNION_REJECTED` guidance when server constraints (e.g. single category limit) reject strategy-adopted taxonomy assignments.
- **Body & Taxonomy Conflict Pending Separation (R2 / P2)**:
  - Upgraded SQLite cache schema to version 3 (`CURRENT_CACHE_SCHEMA_VERSION = 3`), adding dedicated `body_conflict_pending` and `taxonomy_conflict_pending` columns to `sync_state`.
  - Maintained `conflict_pending = MAX(body_conflict_pending, taxonomy_conflict_pending)` for full backward compatibility.
  - Re-ordered push guards: evaluated preflight Guard G6 (`UNRESOLVED_CONFLICT_MARKERS`) before G15 (`TAXONOMY_CONFLICT_PENDING`) to eliminate misleading taxonomy flags and circular suggestions when body conflict markers remain.
- **Remote-Deleted Article Deadlock Resolution (R3 / P3)**:
  - Unified HTTP 404/410 detection across initial PUT, conflict remote GET, and auto-merge retry PUT into actionable `[REMOTE_ARTICLE_DELETED]` with 3 clear escape routes.
  - Added `emit pull <id> --force` unpushed edits preservation: safely moves divergent local files to `<collection>/conflicts/*.local-dropped.md`, unlinks canonical article, deletes DB tracking record, and returns `deleted: true, quarantined: true`.
  - Added `--discard-local-edits` to CLI `emit delete` and MCP `sync_delete` to allow purging local and DB state on remote 404 while preserving unpushed modifications in `.deleted.md`.
- **Conflict Metadata Consistency & Lifecycle (R4 / P4)**:
  - Updated `saveSyncState` UPSERT to clear `conflict_copy_path`, `conflict_copy_hash`, and `conflict_at` to `NULL` only when all conflict pendings are 0, preserving recovery links if only one conflict type is resolved.
  - Added `clearConflictsByKind(id, kind: 'body' | 'taxonomy' | 'all')`.
  - Updated `emit conflicts resolve --accept-canonical` to call `clearConflictsByKind(id, 'body')`, unblocking subsequent bare pushes.
  - Updated `accept-local` to explicitly pass zeroed conflict fields to `saveSyncState`.
- **Doctor Diagnostic Coverage (R5 / P5)**:
  - Added checks for `taxonomy_apply_pending = 1` (with actionable remote term/permission verification suggestion) and `delete_pending = 1` (with local cleanup / `--revive` suggestions).
  - Separated body vs taxonomy conflict pending warnings in `emit doctor` and auto-cleared resolved flags on a per-kind basis when no divergence or conflict copies exist.
- **SQLite Native `VACUUM INTO` Backups (R6 / P6)**:
  - Replaced manual filesystem copy with SQLite native `prepare('VACUUM INTO ?').run(bakPath)`, producing clean atomic backups from WAL databases.
  - Derived backup filenames dynamically from `package.json` version (`.bak-<version>-<timestamp>`).
  - Implemented unconditional sweep of 0-byte backup files during `pruneBackups`.

---

## [0.1.13] - 2026-11-09

### Added

- **Pre-PUT Taxonomy Divergence Audit (R1 / EMIT-001)**:
  - Audits remote taxonomy assignments (`GET /_emdash/api/content/:collection/:id/terms/{category,tag}`) prior to PUT when article defines taxonomies.
  - Detects out-of-band remote taxonomy modifications independent of entry `_rev` and routes directly into 3-way merge / guards.
  - Added schema v2 migration (`CURRENT_CACHE_SCHEMA_VERSION = 2`), adding `remote_taxonomy_hash` and `taxonomy_apply_pending` with `.bak-0.1.12-<timestamp>` WAL-checkpointed backup (3-generation retention).
  - Added `--no-taxonomy-audit` and `--allow-unapplied-taxonomies` flags to CLI `emit push` and MCP `sync_push`.
- **Partial Failure Handling for Taxonomy Sync (R2 / EMIT-002)**:
  - Added Guard G17 (`TAXONOMY_APPLY_PENDING`): if body PUT succeeds but term POST fails, records `taxonomy_apply_pending = 1` and blocks bare re-push until resolved.
  - Reverts baseline taxonomy terms and hash to prior values on partial failure without rolling back body changes.
  - Automatically syncs taxonomies in single-article pull (`emit pull <id>` / MCP `sync_pull`) unless `postsOnly: true` is explicitly specified.
- **Hierarchical Taxonomy Term Flattening (R5 / EMIT-008)**:
  - Recursively traverses and flattens nested `children` terms in `pullTaxonomies` (`fetchTerms`), preserving `parentId` in `categories/<id>-<label>.yaml` and `tags/<id>-<label>.yaml` with visited-set cycle guard and depth limit (32).
  - Unifies local taxonomy candidate indexing and slug-to-term ID resolution across hierarchical taxonomy trees.
- **Quarantine, Doctor & MCP Enhancements (R3, R6, R8)**:
  - Conflict copy deduplication: reuses canonical `.conflict.md` if unedited without incrementing numeric suffix.
  - Added `.local-dropped` type recognition and `🛡️ [FORCE DROPPED]` reporting in `emit conflicts list`.
  - Added `warnings` in MCP `sync_status` when unreviewed quarantine copies exist in `<collection>/conflicts/`.
  - Added `prune` action with `olderThan`, `dryRun`, `allowOrphanRescues` to MCP `sync_conflicts`.
  - Added `--strict-media` option to CLI `emit doctor` and MCP `sync_doctor`.
  - Added `profile` and `workspaceRoot` to MCP heartbeat recording state.

### Fixed

- **Cache Schema Mismatch Presentation (R4 / EMIT-006)**:
  - Wrapped `CacheDatabase` initialization in CLI context resolver so `[CACHE_SCHEMA_MISMATCH]` exits with exit code 1 and a clean message instead of printing raw Node stack traces.
- **Deterministic Filename Resolution (R7 / EMIT-005)**:
  - Symmetrically resolved date prefixes and titles between batch fast-path and full pull.
- **3-State Taxonomy Evaluation**:
  - Treated missing or malformed term lists as `unknown` (`null`) instead of `none` (`[]`), avoiding false divergence detection on unsupported or mock endpoints.

### Notes & Migration

- **Schema v2 Self-Healing for Existing Workspaces**:
  - Articles synchronized prior to v0.1.12 will have `remote_taxonomy_hash` set to `NULL` in the SQLite cache upon upgrading to schema v2. The remote taxonomy hash is automatically calculated and saved on the article's first subsequent `emit push` or `emit pull`, after which out-of-band taxonomy divergence auditing is fully active.

---

## [0.1.12] - 2026-11-09

### Added

- **Phase 0: SQLite Schema Migration & WAL Safety**:
  - Implemented schema versioning via `PRAGMA user_version` (`CURRENT_CACHE_SCHEMA_VERSION = 1`).
  - Added safe migration with `PRAGMA wal_checkpoint(TRUNCATE)` before backup and 3-generation backup retention (`.bak-0.1.11-<timestamp>`).
  - Added new columns: `conflict_pending`, `delete_pending`, `conflict_copy_hash`, `conflict_copy_path`, and `conflict_at`.
  - Added future schema mismatch guard (`[CACHE_SCHEMA_MISMATCH]`) to prevent database corruption when running older binaries.
- **Phase 3 & 4: Strict Set-Algebraic Taxonomy 3-Way Merge & Push Guards**:
  - Replaced ambiguous dispute logic with strict set-algebraic 3-way taxonomy merge: mutual deletions and clean single-side edits are non-conflicting.
  - Automatic clean union of remote taxonomy additions with explicit logging: `🏷️ Merged remote taxonomy change(s)`.
  - Added `DESTRUCTIVE_TAXONOMY_WIPE` guard requiring `--allow-wipe-taxonomies` (or MCP `allowWipeTaxonomies: true`) when wiping existing remote terms with an empty array.
  - Added `TAXONOMY_UNION_REJECTED` error handling when server rejects a merged union (e.g. single category constraint), guiding user to `--resolve-taxonomy=local|remote`.
  - Added `TAXONOMY_CONFLICT_PENDING` push block: re-pushing an unresolved taxonomy conflict requires `--resolve-taxonomy` or `--force`.
  - Added `DELETE_PENDING_ARTICLE` push block: pushing delete-pending articles requires `--revive` (or `--force`).
- **Phase 6: Conflict Pruning & MCP Heartbeat**:
  - Added `emit conflicts prune` (`--older-than <duration>`, `--dry-run`, `--allow-orphan-rescues`) with unpushed edit safety guards.
  - Added MCP Heartbeat state recording (`~/.config/emit/mcp_state.json` mode 0600) and stale process detection in `emit doctor` / `sync_doctor` (`ESRCH` cleanup, `EPERM` tolerance, and `mtime` outdating check).
  - Maintained complete backward compatibility in `emit status` by omitting the `Flags:` line when all flags are 0.

### Fixed

- **Phase 1: Revision Normalization & Heal Symmetry**:
  - Fixed false-positive unpushed edits quarantine caused by Base64 token vs numeric revision formats (`normalizeRev()`).
  - Kept raw opaque tokens strictly unchanged for server `_rev` PUT transmission and storage.
- **Phase 2: Remote Delete Verification**:
  - Added exponential backoff GET verification with `Cache-Control: no-cache` and `_cb=<timestamp>` to prevent false-success deletion races.
  - Treated HTTP 404 and HTTP 410 (Gone) as confirmed deletion.
  - Protected unpushed local edits on remote delete as `orphan: true` instead of discarding local files.
- **Phase 5: Doctor Informational Media Classification**:
  - Classified code-fence, inline-code, and placeholder media references as `informationalRefs` (Info level).
  - Only unresolved normal body image references trigger warnings, allowing clean workspaces with sample code to report Overall PASS (exit 0).

---

## [0.1.11] - 2026-11-09

### Fixed

- **Doctor Media References False-Positive (D1)**:
  - Resolved `/_emdash/api/media/file/<storageKey>` references against indexed `media/*.yaml` companion documents and local media files.
  - Fixes false-positive warnings where valid remote canonical image references were falsely reported as missing from disk.
- **Push 3-Way Merge Taxonomy Preservation (D2)**:
  - Ensured remote taxonomy terms are fetched via `/_emdash/api/content/{collection}/{id}/terms/{category,tag}` during 409 conflict resolution, rather than assuming empty taxonomies from content GET endpoint.
  - Added `taxonomyConflicts` detection in `mergeTaxonomies`: when local and remote both modify taxonomies differently, push aborts to prevent silent data loss.
- **CLI Clean Error Output for Frontmatter Failures (D4)**:
  - In `emit push`, trapped `FrontmatterParseError` and plain errors to display single-line actionable error messages with suggestions instead of raw Node runtime stack traces (conforming to AGENTS.md §5).
- **Single Article Pull Non-Destructive Heal Symmetry (D5)**:
  - Extended the non-destructive frontmatter healing (`tryFastPathOrHeal`) to single-article pull (`emit pull <ULID>`), eliminating behavioral divergence between batch pull and single ID pull.
- **Guide & Package Distribution (D6)**:
  - Added `emit delete`, `emit conflicts`, `emit doctor`, and `emit pull-media` to `emit guide`'s Handy Commands.
  - Included `CHANGELOG.md` in `package.json`'s `files` distribution array.

---

## [0.1.10] - 2026-11-08

### Summary of Major Architectural Upgrades (Phases 1a, 1b, 2, 3, 4)

Version 0.1.10 represents a comprehensive modernization of Emit into an AI-first, zero-data-loss content authoring environment. It eliminates phantom diffs, hardens deletion and conflict safety, enhances workspace diagnostics, and introduces targeted media syncing.

### Added

- **Phase 1a & 1b: Non-Destructive Frontmatter & Inline Taxonomy Comments**
  - **Non-destructive frontmatter healing**: Unquoted colons, invalid YAML indentations, and encoding quirks are healed non-destructively while strictly preserving local body edits.
  - **Inline Taxonomy Comments (`# <Name>`)**: Frontmatter arrays for categories and tags now support trailing inline comments (e.g. `- tech # 技術`, `- 01M6... # Cloudflare`) so human and AI authors see names alongside IDs.
  - **Bidirectional taxonomy resolution**: Resolves names to IDs and IDs to names cleanly, eliminating phantom diffs on repeated pulls and pushes.
  - **Author Byline normalization**: Strict validation and default auto-selection of active authors for `emit new` / `sync_new`.

- **Phase 2: Slug Collision Guards, Safe Deletion, and Summary-First Status**
  - **Duplicate Slug Guard (`DuplicateSlugError` / `DUPLICATE_SLUG_GUARD`)**: Prevents creating new articles whose slugs clash with existing local files (draft or published), indexed cache entries, or remote CMS posts.
  - **Safe Deletion (`emit delete` / `sync_delete`)**:
    - Remote `DELETE` API call with Cloudflare Workers/D1 confirmation.
    - Automatic safety backup: writes a rescue copy to `posts/conflicts/<filename>.deleted.md` before unlinking.
    - Protection against unpushed local modifications (`UnpushedModificationsError` / `UNPUSHED_MODIFICATIONS_PROTECTION`).
    - Guard against unintended deletion of live published articles (`PublishedArticleDeletionForbiddenError`).
    - Media file protection: referenced images in `media/` are preserved even when the article is deleted.
    - Dry-run mode (`--dry-run` / `dryRun: true`) works without requiring authentication tokens.
  - **Summary-First Status (`emit status` / `sync_status`)**: Capped at 30 actionable items and 5 recent articles to prevent context window overflow for AI coding assistants. Added query filters for `search` and `status`.

- **Phase 3: Conflict Management Suite, Workspace Doctor, and Uniform `_meta`**
  - **Conflict Management Tooling (`emit conflicts` / `sync_conflicts`)**:
    - `list`: Categorizes quarantined files as `⚠️ SYNC CONFLICT` (`.conflict.md`) or `🗑️ DELETED RESCUE` (`.deleted.md`) with companion metadata and sizes.
    - `diff`: Displays unified diff between quarantined copy and canonical article.
    - `resolve`: Supports `--accept-local` (restore quarantined content to canonical) and `--accept-canonical` (safely discard quarantine copy).
    - **Guard G13 (`CANONICAL_HAS_UNPUSHED_EDITS` / `CanonicalHasUnpushedEditsError`)**: Overwriting a canonical article via `accept-local` is strictly blocked if the canonical file contains unpushed local modifications, requiring an explicit `--force` (`force: true`) flag.
    - **Guard G14 (`QUARANTINED_PATH_REQUIRED` / `QuarantinedPathRequiredError`)**: Restricts resolve operations strictly within `<collection>/conflicts/`, preventing arbitrary file unlinks or overwrites.
    - Warnings on restoring rescue files missing valid Crockford ULIDs.
  - **Workspace Doctor (`emit doctor` / `sync_doctor`)**: Comprehensive diagnostic suite checking version compatibility, origin consistency, frontmatter integrity, conflicts/quarantine, baseline sync status, and referenced media disk existence.
  - **Version Tracking**: Added `createdWithVersion` and `lastSyncedVersion` to `.emit/config.json`, updated automatically on sync operations.
  - **Uniform MCP `_meta`**: Every MCP tool response (both success and error) carries uniform metadata containing `profile`, `workspace`, `origin`, and `resolvedBy` rationale.

- **Phase 4: Targeted Media Sync Optimization & Git Best Practices**
  - **Targeted Media Pull (`emit pull-media --article <ULID>` / `sync_pull_media(article: <ULID>)`)**: Downloads only the media assets referenced by a specific article (frontmatter `featuredImage` and body Markdown/HTML images) without syncing the full multi-hundred media library.
  - **Git Media Management Guidance**: Clear recommendations in `README.md` and `.gitignore` on excluding binary images while tracking companion YAML metadata (`media/*.yaml`).
  - **Complete Documentation Harmonization**: Full alignment across `README.md`, `EMIT_MCP_INSTRUCTIONS`, and CLI command help.

### Changed

- **README Authoring Desk & Division of Labor clarification**: Non-Goals are now stated as deliberate design decisions rather than missing capabilities — `postsSyncLimit` can be raised to effectively sync the full article set, the sliding window bounds what stays on disk (not what is reachable via `emit pull <id>`), and a new "Division of Labor with the Official EmDash MCP" section documents that bulk media library management and site-wide operations are intentionally delegated to the official EmDash MCP / Admin Dashboard. A matching FAQ entry ("comprehensive piece referencing my entire back-catalog") was added, and the `--all` note now honestly reflects that `emit pull-media --all` exists while articles deliberately omit it.
- Standardized CLI failure outputs across `emit new`, `emit delete`, and `emit conflicts` to print clean single-line actionable errors with suggestions and exit code 1, rather than dumping raw runtime stack traces.
- Hermetic test isolation: tests stub `fetch` and isolate temporary `HOME` configurations to prevent ambient leakage from developer profiles.

### Known Limitations

- **Orphaned media records are not reported by `emit doctor`**: If a draft media upload succeeded but the subsequent article push failed, Emit keeps the record in `media_state` with `status = 'failed'` for compensation on the next run. A record that never gets retried remains visible only in the local cache and may linger as a `pending` entry in the remote media library; `emit doctor` currently checks referenced-media _disk existence_ but does not yet report these failed/pending `media_state` entries (planned for a future release). Run `emit pull-media` to re-verify library state in the meantime.
- **Article-targeted media pull (`--article`) scans remote Portable Text content with a ULID regex fallback** when no local Markdown body is available, which may collect ULIDs appearing outside body image references; precise AST-based extraction is planned for a future release.

---

## [0.1.9] - 2026-11-04

### Added

- **Sliding Window Staging Desk Model**: Bounded synchronizations defaulting to latest 100 articles (`postsSyncLimit`) per status (`all`, `draft`, `published`).
- **Offline Draft Media Upload Pipeline**: Standalone image references in `media/drafts/*` are automatically uploaded to EmDash R2 storage and rewritten to storageKey-based URLs during `emit push`.
- **Preflight Guards G1–G12**: Enforces strict invariants before writing to remote CMS (ID mismatch check, unintended publish guard, merge conflict marker detection, title autotrim, opaque block verification, etc.).
- **Distributed Mutex Lock**: Distributed 7-minute lease protocol via `POST /_emdash/api/content/{collection}/{id}/lock` to prevent multi-agent write collisions.

### Changed

- Refactored `emit pull` to automatically sync taxonomies (`categories/` and `tags/`) by default alongside articles.

---

## [0.1.8] - 2026-10-31

### Added

- Initial release of `emdash-emit`.
- Local-first synchronization engine for Cloudflare Workers + D1 powered EmDash CMS.
- Multi-site profile management (`emit profile add`, `list`, `use`, `remove`).
- Native SQLite cache database using Node.js built-in `node:sqlite`.
- Initial Model Context Protocol (MCP) server support over stdio.
