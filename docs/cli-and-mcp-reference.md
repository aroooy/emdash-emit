# CLI Command & MCP Tool Complete Reference

This document provides the complete reference for all **26 top-level CLI commands** (plus **9 subcommands**) and all **25 Model Context Protocol (MCP) tools** in Emit (`emdash-emit`).

---

## Part 1: CLI Command Reference

- **Global Option `--offline` / `EMIT_OFFLINE=1` / `.emit/config.json` `offlineMode: true`** (since v0.2.16): Enables fail-closed offline mode (precedence: `--offline` > `EMIT_OFFLINE` > `offlineMode`). Blocks all outbound HTTP calls with `OFFLINE_MODE_NETWORK_FORBIDDEN` and suggests 0-HTTP alternatives (e.g. `--from-snapshot`, `article-search --show-body`).

### 1. `emit init`

Initializes the current directory as an Emit local workspace (`.emit/config.json`, `.emit/cache.db`, and `.emit/.gitignore`).

```bash
emit init [--origin <url>] [-p, --profile <name>] [--no-link]
```

- `--origin <url>`: Optional EmDash origin URL. If omitted, inherits from the resolved profile or `EMDASH_ORIGIN`.
- `-p, --profile <name>`: Initialize against a named profile. If that profile's registered `workspace` points to a folder that was moved or renamed, `emit init --profile <name>` repairs the link to the current directory (`🔗 Re-linked profile ...`).
- `--no-link`: Do not register this directory in `~/.config/emit/profiles.yaml`.
- **Non-Destructive Re-Init**: Re-running `emit init` on an existing workspace preserves `defaultCollection`, `defaultLocale`, `postsSyncLimit`, `mediaSyncLimit`, `concurrency`, `localMediaRefs`, and `createdWithVersion`.

---

### 2. `emit profile` (5 Subcommands: `list`, `add`, `set-token`, `remove`, `current`)

Manages connection profiles across multiple EmDash instances in `~/.config/emit/profiles.yaml` (mode `0600`).

```bash
# 1. List all configured profiles and workspace links
emit profile list

# 2. Add or update a profile in place (preserves existing token/workspace when omitted)
emit profile add <name> --origin <url> [--token <pat>] [--workspace <path>]

# 3. Show currently resolved profile for this directory and resolution rationale ("Resolved by: ...")
emit profile current

# 4. Rotate only the token of an existing profile (prompts with terminal echo off)
emit profile set-token <name> [--stdin] [--token <pat>]

# 5. Remove a profile
emit profile remove <name>
```

- **Token Rotation (`emit profile set-token <name>`)**: Resolves credentials in the order `--token` → `--stdin` → interactive TTY prompt (echo disabled). Pass `--token ''` to clear a token intentionally. Never prints old or new token values.

---

### 3. `emit new`

Scaffolds a new draft article in `<collection>/draft/<yyyyMMdd>_<ulid>-<title>.md` completely offline with Guard **G18 (`DUPLICATE_SLUG_CONFLICT`)** validation.

> [!NOTE]
> **File names are Emit-managed**: the human-readable filename stem mirrors the frontmatter `title` (falling back to `slug`). Editing only `slug` does **not** rename the file on push — the canonical URL slug is the frontmatter value and is delivered to the server regardless (identical behavior in CLI and MCP). Actual renames (e.g., `title` or `status` edits) are reported as `previousFilePath` (`📄 Renamed local file: …`).

```bash
emit new <slug> [options]
```

- `<slug>`: URL slug for the article (required).
- `-t, --title <title>`: Human-readable article title (defaults to `<slug>`).
- `-c, --collection <name>`: Collection name (defaults to `posts` or config `defaultCollection`).
- `-l, --locale <locale>`: Locale code (defaults to `ja` or config `defaultLocale`).
- `-b, --byline <slug>`: Author byline slug (defaults to first cached non-guest author ordered by `slug ASC`).
- `-C, --categories <categories...>`: Category slugs or ULIDs (comma-separated or space-separated).
- `-T, --tags <tags...>`: Tag slugs or ULIDs (comma-separated or space-separated).
- `-d, --description <desc>`: Article excerpt / SEO meta description (`seo.description`).
- `-f, --featured-image <pathOrId>`: Featured image (`../../../../media/drafts/cover.jpg` or 26-char media record ULID).
- `--inherit-taxonomies`: Copy raw taxonomy slugs directly from the `--translation-of` source article instead of auto-mapping by locale.
- `--no-taxonomies`: Skip taxonomy auto-mapping when using `--translation-of`.
- `--translation-of` also inherits `featuredImage`; a storageKey-derived ULID is normalized to the media record id when a local companion confirms it (`[FEATURED_IMAGE_NORMALIZED]`).
- `--translation-of` also inherits `slug`; passing an explicit slug that differs prints a one-line `ℹ️` naming the source slug (kept, not blocked — cross-locale slug identity is a site convention, v0.2.6 R9).
- `--translation-of` also inherits `publishedAt` by default (`--no-inherit-published-at` / MCP `inheritPublishedAt: false` to leave `null`). Because `commitPostPush` prioritizes `publishedAt` for the filename date prefix, the first push renames the translation file to match that date.
- `--no-term-hints`: Suppress the 1-line taxonomy summary after scaffolding (deprecated no-op compatible flag; `emit new` no longer dumps truncated term lists).
- `-p, --profile <name>`: Explicitly select a connection profile.

---

### 4. `emit pull`

Synchronizes remote articles, taxonomies (categories/tags), bylines, and referenced media into the local workspace.

```bash
emit pull [target] [options]
```

- `[target]`: Optional article 26-character ULID or local file path. When specified, executes a targeted single-article pull (even if the article sits outside the per-collection sliding window).
- `-s, --status <draft|published|all>`: Filter by publication status in batch mode (default: `all`, which pulls up to `postsSyncLimit` `published` + `postsSyncLimit` `draft` articles **per collection** in parallel).
- `-c, --collection <collection>`: Collection name. When omitted, Emit syncs every target resolved config-first (`config.collections` in `.emit/config.json` → remote `GET /_emdash/api/schema/collections` auto-discovery → `defaultCollection`).
- `--locale <locale>`: Pull only articles matching a single locale (e.g., `ja`, `en`). In multi-locale workspaces (via `config.locales` or auto-discovered after `pullTaxonomies()`), omitting `--locale` queries each `(collection, locale)` sliding window independently and scopes pruning to pulled `(collection, locale)` directories; single-locale workspaces use the unfiltered fast path.
- `--no-prune`: Skip pruning local tracked articles that fell outside the sliding window.
- `-l, --limit <number>`: One-shot override for maximum **ARTICLES per status window per collection** (default: `30` or `config.postsSyncLimit` in `.emit/config.json`; applies to both remote pull and `--from-snapshot`, without modifying `.emit/config.json`).
- `--force`: Quarantine divergent local edits into `content/<collection>/conflicts/*.conflict.md` and overwrite with the canonical remote version.
- `--concurrency <n>`: Parallel HTTP fetch concurrency limit (default: `8`).
- `--posts-only`: Skip remote taxonomy synchronization in batch mode.
- `--refresh-taxonomies`: Bypass the 30-minute taxonomy/byline TTL cache (`taxonomyCacheTtlSeconds`, default `1800`) and force remote fetch.
- `--no-term-hints`: Suppress the 1-line taxonomy summary in batch mode (deprecated no-op compatible flag).
- `--no-media`: Skip automatic on-demand mirroring of referenced media assets.
- `--media`: Also run a bounded media library pass (`mediaSyncLimit`, default `100`).
- `--metadata-only`: With `--media` or on-demand media mirroring, write companion `.yaml` metadata only without downloading binary image files.
- `--local-media-refs` / `--no-local-media-refs`: Enable (default-ON) or disable rewriting mirrored body image URLs on disk to article-relative `../../../../media/<storageKey>` paths, persisting the choice to `.emit/config.json`.
- `--from-snapshot`: Restore article(s) offline from the local `.emit/cache.db` snapshot catalog with zero network calls (works without an auth token). Stores a `snapshot:<comparisonRev>` sentinel in `base_snapshots.rev` so offline `status`/`diff` work while `push` is blocked (`PULL_REQUIRED_BEFORE_PUSH`) until the next online `pull`. Unlike online `emit pull`, batch snapshot restore intentionally performs **no disk pruning** so local files outside the snapshot window remain untouched.
- `--no-media-restore`: When used with `--from-snapshot`, skip materializing cached media binaries from `media/_cache/` into `media/`.
- `--stale-threshold-days <days>`: Snapshot staleness warning threshold in days when using `--from-snapshot` (default: `30`).
- `-p, --profile <name>`: Explicitly select a connection profile.

---

### 5. `emit push`

Validates and pushes local Markdown article changes to the remote EmDash instance under a 7-minute distributed mutex lock, auto-uploading staged images in `media/drafts/`.

```bash
emit push [file] [options]
```

- `[file]`: Relative path, absolute path, or 26-char article ULID. When omitted without `--all`, Emit checks workspace status: 0 push-ready files exits cleanly, 1 push-ready file prompts for TTY confirmation (or proceeds with `-y, --yes`; override flags like `--force` / `--allow-publish` are rejected without an explicit target), and >= 2 files lists candidates and exits. Single-article pushes also print an `Outcome:` line (`stagedRevision` vs `published` vs `draft`).
- `--all`: Push all `modified` and `untracked` articles in the workspace (skips `invalid` files and `conflicts/` copies).
- `-y, --yes`: Skip the interactive TTY confirmation prompt when auto-targeting a single push-ready article.
- `--allow-publish`: Required by Guard **G3** when promoting an article to `status: published` (or publishing a remote draft revision live on a `published*` article).
- `--verify-live`: Opt-in unauthenticated smoke check against the derived `liveUrl` and its `og:image` after a live publish (5s/request, 10s total budget; non-blocking).
- `--allow-modified-opaque-blocks`: Bypass Guard **G9** (`MODIFIED_OPAQUE_BLOCK`) when `<!--ec:block ... -->` opaque block JSON or structural keys were modified (rejected in argument-less auto-target mode).
- `--no-taxonomy-audit`: Skip pre-PUT remote taxonomy divergence audit.
- `--refresh-taxonomies`: Bypass the 30-minute taxonomy/byline TTL cache (`taxonomyCacheTtlSeconds`, default `1800`) and force remote fetch before pushing.
- `--verbose`: Print full lists in push warnings (e.g. all reused already-promoted media asset paths instead of the default 3-item summary).
- `--allow-unapplied-taxonomies`: Bypass Guard **G17 (`TAXONOMY_APPLY_PENDING`)**.
- `--allow-wipe-taxonomies`: Bypass Guard **G19 (`DESTRUCTIVE_TAXONOMY_WIPE`)** to confirm intentional removal of all categories or tags.
- `--resolve-taxonomy <union|local|remote>`: Resolve a pending taxonomy 3-way merge conflict (Guard **G16**).
- `--revive`: Resurrect and push an article marked `delete_pending` (Guard **G15**).
- `-f, --force`: Bypass overridable safety guardrails (including `FEATURED_IMAGE_AMBIGUOUS_MEDIA_REFERENCE`).
- `--local-media-refs` / `--no-local-media-refs`: Override and persist the on-disk media reference spelling preference.
- `-p, --profile <name>`: Explicitly select a connection profile.

---

### 6. `emit status`

Displays the local workspace synchronization status compared against the SQLite baseline cache, sorted newest-first by date prefix and ULID.

```bash
emit status [-c, --collection <collection>] [--status <draft|published|all>] [-s, --search <term>] [--slug <slug>] [--sync-status <state>] [--translation-group <ulid>] [--i18n] [--coverage-detail] [-p, --profile <name>]
```

- `-c, --collection <collection>`: Collection to check. When omitted, status scans every collection discovered under `content/` (falling back to `config.collections`).
- **`--i18n` translation coverage (summary-first, v0.2.6 R1)**: prints `N group(s): X complete, Y incomplete`, the ungrouped count, and up to 30 `missingPairs` entries (with a truncation note). `--coverage-detail` opts back into the full per-group matrix.

- **Status Badges**:
  - `🟢 [synced  ]`: Matches last synced baseline.
  - `🟣 [synced  ] published* ... [has unpublished draft]`: Published article holding an uncommitted remote draft revision (`status: published # draft revision` in frontmatter).
  - `🟡 [modified]`: Contains unpushed local edits.
  - `⚪ [untracked]`: Local scaffold not yet pushed to remote.
  - `🔴 [invalid ]`: YAML frontmatter failed strict parsing (`[healable]` via `emit pull` or `[uncached]` via `emit pull <ULID>`).

---

### 7. `emit diff`

Displays a unified line-by-line diff between the local working Markdown file and the reconstructed baseline snapshot.

```bash
emit diff [filePath] [-i, --id <ulid>] [-c, --collection <collection>] [--no-canonical] [-p, --profile <name>]
```

- `[filePath]`: Relative or absolute path to the local Markdown file. When both `[filePath]` and `--id` are omitted, diffs all `modified` articles in the collection (untracked files have no base snapshot to diff against and are noted in summary, whereas `emit push` includes both `modified` and `untracked` candidates).
- `-i, --id <ulid>`: Target article by 26-character ULID instead of file path.
- `-c, --collection <collection>`: Collection to inspect when omitting `[filePath]` and `--id` (default: `posts`).
- `--no-canonical` / `--canonical`: By default (`v0.3.8+`), `emit diff` normalizes local media refs (`../../../../media/<storageKey>`) to canonical EmDash media URLs (`/_emdash/api/media/file/<storageKey>`) in memory so untouched image path spellings do not clutter diffs (`--canonical` remains accepted as a compatible alias). Pass `--no-canonical` to inspect raw media path spelling differences.
- **`modifiedReason` & Clear Zero-Line Status (`v0.3.4`)**: When an article is marked `modified` with `+0 / -0 lines`, `emit diff` / `sync_diff` displays the specific reason (`pending-flag`, `equivalent-after-normalization`, `whitespace-only`, or conservative `content`), and `emit status` / `sync_status` surfaces `modifiedReason` in JSON (`actionRequired`) plus compact CLI tokens (`[equiv]`, `[ws]`, `[pending:taxonomy]`, `[pending:conflict]`).

---

### 7b. Lifecycle & Taxonomy Commands (`publish`, `discard-draft`, `preview`, `new-term`, `update-term`, `delete-term`)

- `emit publish <target> [--verify-live] [-c, --collection <collection>] [-p, --profile <name>]` — Promotes a staged draft or `published*` draft revision live without re-uploading body/taxonomies (enforces G15–G17 pending guards; optional `--verify-live` checks HTTP 200 and `og:image`).
- `emit discard-draft <target> [--force] [-c, --collection <collection>] [-p, --profile <name>]` — Discards a staged remote draft revision on a `published*` article (blocked for draft-only articles, G21).
- `emit preview [target] [--open] [-c, --collection <collection>] [-p, --profile <name>]` — Resolves and displays EmDash preview, live, and admin URLs.
- `emit new-term <category|tag> <slug> [-n, --name <name>] [--locale <locale>] [--parent <slug>] [-p, --profile <name>]` — Scaffolds a new local taxonomy term draft under `<categories|tags>/drafts/` (0-HTTP).
- `emit update-term <category|tag> <target> [--name <name>] [--slug <slug>] [--parent <slug>] [--locale <locale>] [-p, --profile <name>]` — Updates an existing taxonomy term's name, slug, or parent.
- `emit delete-term <category|tag> <target> [--locale <locale>] [--dry-run] [-y, --yes] [--no-backup] [-c, --collection <collection>] [-p, --profile <name>]` — Safely deletes a taxonomy term (dry-run without `--yes`; rescues YAML to `_trash/`).

---

### 8. `emit delete`

Deletes a local Markdown article and its remote counterpart on EmDash, creating a safety rescue backup at `<collection>/conflicts/<name>.deleted.md`.

```bash
emit delete <filePathOrId> [--allow-delete-published] [--discard-local-edits] [--dry-run] [-y, --yes] [-p, --profile <name>]
```

- `<filePathOrId>`: File path or 26-character ULID.
- `--allow-delete-published`: Required safety confirmation when deleting a live published article.
- `--discard-local-edits`: Allow deleting an article that has unpushed local modifications (edits are still backed up to `.deleted.md`).
- `--dry-run`: Preview the deletion without modifying disk or remote.
- `-y, --yes`: Confirm deletion (without `--yes`, runs as dry-run preview).

---

### 9. `emit conflicts` (4 Subcommands: `list`, `diff`, `resolve`, `prune`)

Inspects, diffs, resolves, and prunes quarantined sync conflict copies (`.conflict.md`) and deletion rescue backups (`.deleted.md`) in `<collection>/conflicts/`. Running `emit conflicts` with no subcommand defaults to `list`.

```bash
# 1. List all quarantined copies and deletion backups
emit conflicts list [-c, --collection <collection>]

# 2. View unified diff between a quarantined copy and its canonical article
emit conflicts diff <filePath> [-c, --collection <collection>]

# 3. Resolve a conflict by accepting the quarantined local copy or the canonical file
emit conflicts resolve <filePath> --accept-local [-f, --force] [-c, --collection <collection>]
emit conflicts resolve <filePath> --accept-canonical [-c, --collection <collection>]

# 4. Prune old rescue copies
emit conflicts prune [--older-than <duration>] [--allow-orphan-rescues] [--dry-run] [-c, --collection <collection>]
```

---

### 10. `emit doctor`

Runs offline-by-default diagnostic checks across the workspace and `.emit/cache.db`, with opt-in remote probes.

```bash
emit doctor [-c, --collection <collection>] [--strict-media] [--check-media-urls] [--check-media-library] [--check-auth] [--check-featured-images] [-p, --profile <name>]
```

- `--strict-media`: Treat missing local media mirrors as errors instead of warnings.
- `--check-media-urls`: _(Opt-in network)_ Probe `HEAD /_emdash/api/media/file/<storageKey>` for locally unresolved media references.
- `--check-media-library`: _(Opt-in network)_ Walk the remote media library via metadata only to report total remote assets vs local mirror coverage.
- `--check-auth`: _(Opt-in network)_ Probe `GET /_emdash/api/content/<collection>?limit=1` to verify token validity (`2xx` ok, `401`/`403` error, `404`/`5xx`/unreachable warning).
- `--check-featured-images`: _(Opt-in, 0-HTTP)_ Audit every local article's `featuredImage` against local companions and `snapshot_media` to surface `storageKey`-derived landmines before push.

---

### 11. `emit pull-taxonomies`

Standalone command to download remote categories and tags into `categories/<locale>/*.yaml` and `tags/<locale>/*.yaml`.

```bash
emit pull-taxonomies [-p, --profile <name>]
```

---

### 12. `emit pull-media`

Downloads media assets and companion `.yaml` metadata into `media/<markdownRef>.<ext>`.

```bash
emit pull-media [-a, --article <id-or-path>] [--storage-key <key...>] [--all] [--no-prune] [--metadata-only] [-p, --profile <name>]
```

- `-a, --article <id-or-path>`: Pull only media assets referenced by a specific article (`featuredImage` and body images).
- `--storage-key <key...>`: Mirror one or more specific R2 `storageKey`s (reports 3 explicit outcomes: mirrored, orphan `[UNRESOLVED_MEDIA_ASSET]` exiting 1, or healthy/already-verified needing no download).
- `--all`: Walk the entire remote media library and download all binaries (**Heavy Full Backup Only**; default window is `mediaSyncLimit: 100`). For library discovery, use `emit snapshot` + `emit media-search` + `--storage-key` instead, and `emit prune-media` to reset an oversized `media/` directory.
- `--no-prune`: Disable automatic pruning of unreferenced local mirrors whose remote records were deleted (pruning only runs when `walkComplete === true`).
- `--metadata-only`: Download companion `.yaml` files only.

---

### 12b. `emit push-media`

Uploads standalone local image file(s) to the remote EmDash media library and/or updates `alt` and `caption` metadata on existing media records (symmetric counterpart to `emit pull-media`).

```bash
emit push-media <targets...> [--alt <text>] [--caption <text>] [-p, --profile <name>]
```

- `<targets...>`: One or more targets:
  - **Mode A (`media/<stem>.yaml`)**: Updates remote `PUT /_emdash/api/media/{mediaId}` from `--alt` / `--caption` flags (and writes them back to the `.yaml` preserving all other fields) or, when flags are omitted, pushes the `alt` and `caption` values edited directly in `media/<stem>.yaml`.
  - **Mode B (local image file)**: If the image is an already-mirrored `media/<stem>.<ext>` with a valid companion `media/<stem>.yaml` `id:`, deterministically routes to Mode A metadata update. Otherwise validates via `probeLocalImageFile()`, uploads via the 4-phase upload contract (or dedup), and mirrors into `media/<markdownRef>.<ext>` + `.yaml` (moving files from `media/drafts/*` and copying external paths so originals are preserved).
  - **Mode C (`<mediaId>` or `<storageKey>`)**: Resolves `storageKey` to its 26-character D1 `mediaId` (never passing `storageKey` directly to `PUT /_emdash/api/media/{mediaId}`) and updates remote metadata.
- `--alt <text>` / `--caption <text>`: Explicit metadata values to set (pass `""` to clear an existing value).
- **Note on Media Ordering**: `createdAt` is server-assigned when the D1 record ULID is issued (= upload order). Emit never parses EXIF metadata and exposes no upload sorting flags.

---

### 12c. `emit delete-media`

Safely deletes one or more media records from the remote EmDash server and local `media/` mirror, enforcing Guard **G20 (`MEDIA_IN_USE_PROTECTION`)** and moving deleted local files into `media/_trash/<stem>.deleted.*`.

```bash
emit delete-media <targets...> [--dry-run] [--no-backup] [-c, --collection <collection>] [-p, --profile <name>]
```

- `<targets...>`: One or more local mirror files (`media/<stem>.<ext>` or `media/<stem>.yaml`), R2 `storageKey`s, or 26-character D1 `mediaId`s. (`storageKey` is resolved to its D1 `mediaId` before `DELETE /_emdash/api/media/{mediaId}`).
- `--dry-run`: Offline preview of target resolution and Guard G20 local reference checks (`0` network calls; works without an auth token in CLI).
- `--no-backup`: Unlink local mirror files directly after remote `DELETE` instead of moving them to `media/_trash/<stem>.deleted.*`.
- `-c, --collection <collection>`: Seeds collection discovery; Guard G20 reference protection always scans every collection under `content/` regardless. Every report includes `[LOCAL_REFERENCE_SCAN_ONLY] references from articles outside this workspace are NOT checked`.

### 12d. `emit prune-media`

Resets local `media/` back to article-referenced assets only by moving unreferenced attributable mirrors (and unreferenced `media/drafts/` files) into `media/_trash/` (0-HTTP; requires clean article tree, Guard G25).

```bash
emit prune-media [-c, --collection <collection>] [-p, --profile <name>]
```

- `-c, --collection <collection>`: Seeds collection discovery; the unreferenced-mirror scan always covers every collection under `content/`.

---

### 13. `emit article-search`

Searches articles exhaustively across the local workspace and `.emit/cache.db` snapshot (0-HTTP, no auth token required) by keyword, taxonomy, status, slug, or date range — or passes `--live` for keyword-only remote FTS. Omit `[query]` to browse recent articles.

```bash
emit article-search [query] [--id <ulid>] [-t, --tag <slug>] [-c, --category <slug>] [--status <draft|published>] [--slug <slug>] [--locale <locale>] [--missing-locale <locale>] [--ungrouped] [--translation-group <ulid>] [--show-body] [--body-out] [--max-body-chars <n>] [--facets] [--out <path>] [--since <date>] [--until <date>] [--date-field <publishedAt|updatedAt|createdAt>] [--live] [-l, --limit <n>] [--include-conflicts] [-p, --profile <name>]
```

- `--id <ulid>`: Filter by exact 26-char article ULID (0-HTTP local + snapshot).
- `--locale <locale>` / `--missing-locale <locale>` / `--ungrouped`: Filter by article locale, find articles lacking a translation in `<locale>` across the unified local + snapshot corpus, or find articles without a `translationGroup`.
- `--show-body` / `--body-out` / `--max-body-chars <n>`: Include verified Markdown body on returned hits (0-HTTP; omits unverified `list-stale` snapshot bodies). `--body-out` writes bodies to `.emit/queries/bodies/<id>.md` (raises default cap from 3/max 5 to 10/max 20 without `--id`).
- `--facets` / `--out <path>`: Include 0-HTTP pre-limit facet counts (`byCategory`, `byPresentLocales`, `byYear`, `byStatus`), or write the full JSON result to `<path>`.
- `--since` / `--until`: Accepts `today`, `yesterday`, or `YYYY-MM-DD`. Malformed values fail with `DATE_BOUNDARY_INVALID`.
- `--live`: Query EmDash `/_emdash/api/search` (FTS) directly. Requires a non-empty keyword query and rejects `--id`, `--tag`, `--category`, `--status`, `--locale`, `--missing-locale`, `--ungrouped`, `--translation-group`, `--show-body`, `--body-out`, `--facets`, `--since`, and `--until` (`LIVE_SEARCH_UNSUPPORTED_FILTER`). Enriches hits with `snapshot_articles` status/dates when available (`[enriched: snapshot (unverified)]` when rev cannot be verified).
- `-l, --limit <n>`: Max hits to return (default: `20`, max: `50`). When more matches exist, `truncatedHint` advises raising `--limit`.
- Freshness & coverage framing (`buildSnapshotSearchFraming`): Reports `snapshotStatus` (`fresh` < 7d, `stale` >= 7d, or `missing`), `absenceGuaranteed`, and actionable next steps (`emit snapshot` or `--live`).

---

### 14. `emit media-search`

Searches media exhaustively across local workspace mirrors (`media_state` + `media/*.yaml`) and `.emit/cache.db` `snapshot_media` (0-HTTP, no auth token required) by filename, alt text, caption, and `storageKey`. Omit `[query]` to browse newest media assets.

```bash
emit media-search [query] [-l, --limit <n>] [--mirrored-only] [--since <date>] [--until <date>] [--suggest-keywords] [--facets] [--out <path>] [-p, --profile <name>]
```

- `-l, --limit <n>`: Max hits (default: `20`, max: `50`).
- `--mirrored-only`: Filter to assets already mirrored in `media/` (excludes snapshot-only records).
- `--suggest-keywords`: Append top local tag slugs as keyword suggestions.
- `--facets` / `--out <path>`: Include 0-HTTP pre-limit facet counts (`byMimeType`, `byMirrored`, `byYear`), or write the full JSON result to `<path>`.

---

### 15. `emit snapshot`

Captures, inspects, or clears a full-library offline snapshot (full article bodies, taxonomies, and media metadata; media binaries opt-in via `--include-media`) in `.emit/cache.db` (Schema v10) for exhaustive 0-HTTP search, `--from-snapshot` offline article restore, opt-in `media/_cache/` binary caching, and 0-GET remote taxonomy filtering.

- `-c, --collection <collection>`: Collection to snapshot. When omitted on capture, Emit snapshots every target resolved config-first (`config.collections` → remote `GET /_emdash/api/schema/collections` auto-discovery → `defaultCollection`).

```bash
emit snapshot [-c, --collection <collection>] [--status] [--clear] [--prune-cache] [--include-media | --no-include-media] [--media-cache-limit <n>] [--media-cache-max-bytes <bytes>] [--concurrency <number>] [-p, --profile <name>]
```

---

### 16. `emit guide`

Prints the Golden Path workflow cheat sheet, two-ID-space reminder, and AI collaboration safety rules to stdout (zero network or workspace context required).

```bash
emit guide [--topic <topic>]
```

- `-t, --topic <topic>`: Section to display — `all` (default), `authoring`, `search` (3-Universe Data Visibility Map & offline `article-search` Golden Path, since v0.2.14), `media`, `guards`, or `troubleshooting`. Output ends with a dynamic `Emit v<version>` footer.

---

### 17. `emit mcp`

Starts the Emit Model Context Protocol (MCP) server over stdio.

```bash
emit mcp [-w, --workspace <path>]
```

---

## Part 2: Model Context Protocol (MCP) Tool Reference

All 26 MCP tools attach structured `_meta` (`profile`, `workspace`, `origin`, `resolvedBy`, `httpRequests`, and `offline` when active) to workspace-scoped responses and format errors via `formatToolError()` with error codes and remediation suggestions.

| #   | MCP Tool Name          | CLI Equivalent         | Key Parameters (Zod Schema)                                                                                                                                                                                                                                                                                                                                                                      | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | ---------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `sync_status`          | `emit status`          | `collection?`, `status?` (`"draft"\|"published"`), `syncStatus?`, `search?`, `slugFilter?`, `translationGroup?`, `i18n?`, `coverageDetail?`, `offload?`, `profile?`                                                                                                                                                                                                                              | Inspect local workspace tracking status, summary counts, `modifiedReason` on `actionRequired` items, `SAME_ULID_SIBLING` warnings, `window` (`postsSyncLimit`, `localTracked`, plus `remoteArticles` & `localeBreakdown` when a snapshot exists), and `actionRequired` items (`i18n: true` adds summary-first translation coverage; `coverageDetail: true` opts into full groups with `offload: "auto"`).                                                                      |
| 2   | `sync_diff`            | `emit diff`            | `filePath?`, `id?`, `canonical?`, `offload?`, `profile?`                                                                                                                                                                                                                                                                                                                                         | Inspect unified diff between local working file and reconstructed baseline snapshot (`canonical` defaults to `true` in `v0.3.8+`, normalizing local media refs to `/_emdash/api/media/file/<storageKey>` in memory; pass `canonical: false` for raw path diffs), including `modifiedReason` guidance (`offload: "auto"` writes >6KB diffs to `.emit/queries/*.diff`).                                                                                                          |
| 3   | `sync_new`             | `emit new`             | `slug?` _(optional when `translationOf` is set)_, `title?`, `collection?`, `locale?`, `translationOf?`, `inheritTaxonomies?`, `noTaxonomies?`, `inheritPublishedAt?` (default `true`), `byline?`, `categories?`, `tags?`, `description?`, `featuredImage?`, `termHints?` (default `true`), `profile?`                                                                                            | Scaffold a new draft article (or localized translation via `translationOf` with locale Auto-Map, `publishedAt` inheritance, and `termHints: false` opt-out) offline with canonical ULID, G18 `(collection, locale, slug)` check, 1-line locale-scoped taxonomy summary, and structured metadata JSON (`id`, `slug`, `locale`, `status`, `translationGroup?`, `publishedAt?`, `featuredImage?`).                                                                                |
| 4   | `sync_pull`            | `emit pull`            | `collection?`, `id?`, `filePath?`, `status?`, `locale?`, `limit?`, `force?`, `noPrune?`, `prune?`, `postsOnly?`, `refreshTaxonomies?`, `termHints?` (default `true`), `noMedia?`, `includeMedia?`, `metadataOnly?`, `localMediaRefs?`, `fromSnapshot?`, `restoreMedia?`, `staleThresholdDays?`, `profile?`                                                                                       | Pull batch sliding window (articles + taxonomies within TTL cache unless `refreshTaxonomies: true` + on-demand referenced media; per `(collection, locale)` on multi-locale sites), pull a single article by `id`/`filePath`, or restore offline from snapshot (`fromSnapshot: true`). `limit` overrides `postsSyncLimit` one-shot; `termHints: false` drops the 1-line taxonomy summary.                                                                                      |
| 5   | `sync_push`            | `emit push`            | `filePath?` _(path or 26-char ULID)_, `id?`, `filePaths?` _(array of paths/ULIDs)_, `termsOnly?`, `pushPending?`, `allowPublish?`, `verifyLive?`, `allowModifiedOpaqueBlocks?`, `noTaxonomyAudit?`, `refreshTaxonomies?`, `allowUnappliedTaxonomies?`, `allowWipeTaxonomies?`, `resolveTaxonomy?` (`"union"\|"local"\|"remote"`), `revive?`, `force?`, `localMediaRefs?`, `verbose?`, `profile?` | Push a single article (`filePath` or `id`; reports `Outcome:`, `🌐 Live:` / `groupStatus` when published live, optional `verifyLive` smoke check, and `⏱️ Timings:` + `SAME_ULID_SIBLING` warnings), an explicit selection (`filePaths`, summary-first), or ALL pending articles with `pushPending: true` (includes `publishedUrls` and `slowItems` when `totalMs >= 5000`). On MCP client timeout, verify `syncStatus` / `rev` via `sync_status({ search })` before retrying. |
| 6   | `sync_delete`          | `emit delete`          | `filePath?`, `id?`, `allowDeletePublished?`, `discardLocalEdits?`, `dryRun?`, `profile?`                                                                                                                                                                                                                                                                                                         | Delete an article locally and remotely after creating a `.deleted.md` rescue backup in `conflicts/`.                                                                                                                                                                                                                                                                                                                                                                           |
| 7   | `sync_conflicts`       | `emit conflicts`       | `action?` (`"list"\|"diff"\|"resolve"\|"prune"`, defaults to `"list"`), `filePath?`, `strategy?` (`"accept-local"\|"accept-canonical"`), `force?`, `olderThan?`, `allowOrphanRescues?`, `dryRun?`, `collection?`, `offload?`, `profile?`                                                                                                                                                         | List, diff, resolve, or prune quarantined `.conflict.md` and `.deleted.md` rescue copies (`offload: "auto"` for large list/diff payloads).                                                                                                                                                                                                                                                                                                                                     |
| 8   | `sync_doctor`          | `emit doctor`          | `collection?`, `strictMedia?`, `checkMediaUrls?`, `checkMediaLibrary?`, `checkAuth?`, `checkFeaturedImages?`, `offload?`, `profile?`                                                                                                                                                                                                                                                             | Run workspace diagnostics (offline by default; opt-in remote probes via `checkAuth`, `checkMediaUrls`, `checkMediaLibrary`; opt-in 0-HTTP landmine audit via `checkFeaturedImages`; `offload` defaults to `"auto"`, summarizing non-ok `details` arrays inline at 10 items while writing full un-truncated JSON to `.emit/queries/`).                                                                                                                                          |
| 9   | `sync_pull_taxonomies` | `emit pull-taxonomies` | `profile?`                                                                                                                                                                                                                                                                                                                                                                                       | Standalone sync of remote categories and tags into `categories/<locale>/*.yaml` and `tags/<locale>/*.yaml`.                                                                                                                                                                                                                                                                                                                                                                    |
| 10  | `sync_pull_media`      | `emit pull-media`      | `article?`, `storageKey?`, `limit?`, `all?`, `noPrune?`, `downloadFiles?`, `profile?`                                                                                                                                                                                                                                                                                                            | Mirror media assets by article (`article`), specific key (`storageKey`), or bounded library window (`mediaSyncLimit`). Use `sync_snapshot` + `sync_media_search` for library discovery instead of `all: true`.                                                                                                                                                                                                                                                                 |
| 10b | `sync_prune_media`     | `emit prune-media`     | `collection?`, `profile?`                                                                                                                                                                                                                                                                                                                                                                        | 0-HTTP local reset: quarantine unreferenced attributable mirrors in `media/` (and unreferenced `media/drafts/`) into `media/_trash/` (requires clean article tree, Guard G25).                                                                                                                                                                                                                                                                                                 |
| 11  | `sync_push_media`      | `emit push-media`      | `targets` _(required, `string[]`)_, `alt?`, `caption?`, `profile?`                                                                                                                                                                                                                                                                                                                               | Upload standalone local image file(s) (`media/drafts/*` move or external copy) and/or sync `alt`/`caption` metadata from flags or local `media/<stem>.yaml`.                                                                                                                                                                                                                                                                                                                   |
| 12  | `sync_delete_media`    | `emit delete-media`    | `targets` _(required, `string[]`)_, `dryRun?`, `noBackup?`, `collection?`, `profile?`                                                                                                                                                                                                                                                                                                            | Delete unreferenced media asset(s) from remote and local `media/` with Guard G20 (`MEDIA_IN_USE_PROTECTION`) and rescue backup to `media/_trash/` (MCP requires an authenticated profile even for `dryRun`).                                                                                                                                                                                                                                                                   |
| 13  | `sync_media_search`    | `emit media-search`    | `query?`, `since?`, `until?`, `limit?`, `mirroredOnly?`, `sort?` (`"createdAt:desc"\|"createdAt:asc"`), `unusedOnly?`, `suggestKeywords?`, `facets?`, `detail?`, `offload?`, `profile?`                                                                                                                                                                                                          | Exhaustive 0-HTTP search across local mirrors and `snapshot_media` with `snapshotStatus` framing (`unusedOnly: true` adds `articleSnapshotStatus` / `unusedCoverageWarning`), `detail: "compact"` (default) / `"full"`, pre-limit `facets`, and `offload: "auto"` (`.emit/queries/`).                                                                                                                                                                                          |
| 13b | `sync_media_diff`      | `emit media-diff`      | `filePath?`, `id?`, `collection?`, `offload?`, `profile?`                                                                                                                                                                                                                                                                                                                                        | Compare image alt texts in local Markdown article(s) against mirrored media YAML / `snapshot_media` `alt` and `caption` metadata (0-HTTP, read-only), reporting only mismatched entries (`offload: "auto"`).                                                                                                                                                                                                                                                                   |
| 14  | `sync_article_search`  | `emit article-search`  | `id?`, `query?`, `tag?`, `category?`, `status?`, `slug?`, `locale?`, `missingLocale?`, `ungrouped?`, `translationGroup?`, `since?`, `until?`, `dateField?`, `live?`, `showBody?`, `bodyOut?`, `maxBodyChars?`, `facets?`, `detail?`, `offload?`, `limit?`, `includeConflicts?`, `profile?`                                                                                                       | Exhaustive 0-HTTP search across local Markdown and `snapshot_articles` (`detail: "compact"` + `offload: "auto"` defaults, pre-limit `facets`, `missingLocale`, `ungrouped`, `showBody` / `bodyOut`), or keyword-only remote FTS with `live: true` (`LIVE_SEARCH_UNSUPPORTED_FILTER`).                                                                                                                                                                                          |
| 15  | `sync_snapshot`        | `emit snapshot`        | `action?` (`"capture"\|"status"\|"clear"\|"prune-cache"`, defaults to `"capture"`), `collection?`, `concurrency?`, `includeMedia?`, `mediaCacheLimit?`, `mediaCacheMaxBytes?`, `profile?`                                                                                                                                                                                                        | Capture, inspect, clear, or prune the full-library offline snapshot (full article bodies, taxonomies, media metadata, and opt-in `media/_cache/` binaries) in `cache.db`.                                                                                                                                                                                                                                                                                                      |
| 16  | `profile_list`         | `emit profile list`    | _(none)_                                                                                                                                                                                                                                                                                                                                                                                         | List all configured profiles, origins, workspaces, and which profile the server's working directory resolves to.                                                                                                                                                                                                                                                                                                                                                               |
| 17  | `profile_switch`       | _(MCP session only)_   | `name` _(required)_                                                                                                                                                                                                                                                                                                                                                                              | Switch the active profile for the current MCP session only (never writes `profiles.yaml`).                                                                                                                                                                                                                                                                                                                                                                                     |
| 18  | `sync_publish`         | `emit publish`         | `target` _(required)_, `localMediaRefs?`, `verifyLive?`, `profile?`                                                                                                                                                                                                                                                                                                                              | Promote a staged remote draft (`published*`) or `draft` article to live `published` status without re-uploading content (enforces local unmodified check & Guard G22). Returns `liveUrl`, `groupStatus`, and optional `verifyLive` smoke-check results.                                                                                                                                                                                                                        |
| 19  | `sync_discard_draft`   | `emit discard-draft`   | `target` _(required)_, `force?`, `localMediaRefs?`, `profile?`                                                                                                                                                                                                                                                                                                                                   | Discard a staged remote draft on a `published` article and re-pull the live version (enforces Guard G21; `force: true` quarantines unpushed local edits to `content/<collection>/conflicts/`).                                                                                                                                                                                                                                                                                 |
| 20  | `sync_new_term`        | `emit new-term`        | `taxonomy` _(`"category"\|"tag"`, required)_, `slug` _(required)_, `name?`, `locale?`, `parent?`, `translationOf?`, `profile?`                                                                                                                                                                                                                                                                   | Stage a new category or tag term completely offline under `categories/drafts/<locale>/` or `tags/drafts/<locale>/` (protected from `pull` pruning; auto-created & promoted on `sync_push`).                                                                                                                                                                                                                                                                                    |
| 21  | `sync_update_term`     | `emit update-term`     | `taxonomy` _(`"category"\|"tag"`, required)_, `target` _(required: ULID, YAML path, or slug)_, `name?`, `slug?`, `parent?`, `clearParent?`, `description?`, `locale?` _(selector)_, `profile?`                                                                                                                                                                                                   | Update an existing term on EmDash (`PUT /_emdash/api/taxonomies/{taxonomy}/terms/{termSlug}`) and refresh local YAML mirrors (or update staged `drafts/` terms offline). Warns if local articles still reference an old slug.                                                                                                                                                                                                                                                  |
| 21b | `sync_delete_term`     | `emit delete-term`     | `taxonomy` _(`"category"\|"tag"`, required)_, `target` _(required: ULID, YAML path, or slug)_, `locale?`, `dryRun?`, `noBackup?`, `collection?`, `profile?`                                                                                                                                                                                                                                      | Delete an offline `drafts/` term (0-HTTP) or synced single-locale term (`DELETE /_emdash/api/taxonomies/{taxonomy}/terms/{slug}?locale=`), enforcing `TERM_HAS_CHILDREN_PROTECTION` (ULID `parentId`) & `TERM_IN_USE_PROTECTION` (no bypass) and rescuing YAML to `categories/_trash/` or `tags/_trash/`. CLI runs dry-run unless `--yes` is passed.                                                                                                                           |
| 22  | `sync_preview`         | `emit preview`         | `target?` _(path or 26-char ULID)_, `collection?`, `profile?`                                                                                                                                                                                                                                                                                                                                    | Resolve EmDash `previewUrl`, derived `liveUrl` (`_preview` stripped), and `adminUrl` for an article (auto-selects single `draft`/`published*` article when `target` is omitted; never launches a browser).                                                                                                                                                                                                                                                                     |
| 23  | `sync_guide`           | `emit guide`           | `topic?` _(`"all"\|"authoring"\|"search"\|"media"\|"guards"\|"troubleshooting"`)_                                                                                                                                                                                                                                                                                                                | Return the Emit Authoring, Search Visibility Map & Media Golden Path guide on demand (0-HTTP, no workspace required).                                                                                                                                                                                                                                                                                                                                                          |
