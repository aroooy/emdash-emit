/*
 * Copyright (C) 2026 SPORT-SERVICE RS★R
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import type { CacheDatabase } from '../../db/cache.js';
import type { StorageKey } from '../../utils/media-id.js';
import { SEARCH_MAX_LIMIT } from '../../utils/search-options.js';

export const MEDIA_BINARY_EXTENSIONS = [
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.avif',
  '.svg',
] as const;

export const MEDIA_LIST_PAGE_SIZE = 100;

/** Hit cap for a media search, shared by the remote walk and the offline mirror scan. */
export const MEDIA_SEARCH_MAX_LIMIT = SEARCH_MAX_LIMIT;

export interface EmDashMediaItem {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  width?: number | null;
  height?: number | null;
  alt?: string | null;
  caption?: string | null;
  url?: string;
  storageKey?: StorageKey;
  contentHash?: string | null;
  status?: 'pending' | 'ready' | 'failed';
  createdAt?: string;
}

/** Result of promoting a local draft image into the canonical `media/` layout. */
export interface PromotedMediaFile {
  /** Workspace-relative path of the promoted binary, e.g. `media/<markdownRef>.png`. */
  filePath: string;
  /**
   * Workspace-relative path of the shared stem for the binary and its companion YAML, e.g.
   * `media/<markdownRef>`. Recorded as `media_state.markdown_ref` so a body storageKey resolves to this
   * mirror without parsing a filename.
   */
  markdownRef: string;
}

export interface PromoteDraftMediaOptions {
  workspaceRoot: string;
  origin: string;
  draftAbsPath: string;
  item: EmDashMediaItem;
  removeDraft?: boolean;
}

/** A body image reference whose media record could not be resolved. */
export interface OrphanMediaDescriptor {
  /** The storageKey taken from the article body URL `/_emdash/api/media/file/<storageKey>`. */
  storageKey: StorageKey;
  /** ULID segment(s) found inside the storageKey, uppercased, in document order. */
  ulids: string[];
  ext: string;
}

/**
 * A locally mirrored asset that can be used to re-verify a body storageKey without inventing remote
 * data: the media/ companion YAML already records both the record id and the confirmed storageKey.
 */
export interface LocalMediaMirrorCandidate {
  /** Media record id read from the companion YAML (`id:`) or the canonical filename stem. */
  mediaId: string;
  /** The storageKey recorded by the companion YAML, when present. */
  storageKey?: string;
  /** Companion YAML file name relative to `media/`. */
  metaFile: string;
}

/**
 * A media mirror's on-disk identity under the storageKey naming rule.
 *
 * `markdownRef` is the stem both the binary and its companion YAML share, derived from the storageKey the
 * article body references. `legacyBaseNames` enumerates every older stem this asset may still occupy — the
 * un-prefixed `<id>-<name>` form and any `<yyyyMMdd>_<id>-<name>` form written by earlier Emit versions or
 * by a local promotion with a provisional date — so one pull can rename an existing workspace into the new
 * layout without re-downloading a byte.
 */
export interface MediaMirrorNames {
  markdownRef: string;
  ext: string;
  legacyBaseNames: string[];
}

export interface PullMediaOptions {
  workspaceRoot: string;
  origin?: string;
  token?: string;
  refreshToken?: string;
  article?: string;
  collection?: string;
  limit?: number;
  all?: boolean;
  /**
   * Emergency local reset: quarantine every attributable mirror (and unreferenced `media/drafts/`)
   * not referenced by any current workspace article into `media/_trash/`. Runs 0-HTTP and requires
   * a clean article tree (Guard G25 `MEDIA_FORCE_PRUNE_DIRTY_TREE`).
   */
  forcePrune?: boolean;
  /** Mirror exactly these storageKeys, resolved from the library walk. */
  storageKeys?: StorageKey[];
  downloadFiles?: boolean;
  /**
   * Delete local mirrors whose companion names a record the complete remote walk did not report. Since
   * v0.1.42 the library-walk paths pass `true` by default, and pruning additionally requires the walk to
   * have reached the end of the library (`remoteIndex.complete`) plus an article-reference protection pass
   * — so a bounded walk never deletes anything it cannot prove is gone.
   */
  prune?: boolean;
  fetchFn?: typeof fetch;
  /**
   * Workspace cache. When provided, every mirrored asset is registered in `media_state` with its storageKey
   * and mirror path, which is what lets a body reference resolve by index instead of by filename — mirrors
   * are named after the storageKey and no longer carry the record id.
   */
  cache?: CacheDatabase;
}

export interface PullMediaResult {
  total: number;
  downloaded: number;
  skipped: number;
  deleted?: number;
  /** Local unreferenced stems moved to `media/_trash/` by `forcePrune`. */
  quarantinedStems?: string[];
  /** Referenced local stems preserved by `forcePrune`. */
  keptReferenced?: number;
  /** Unattributable local stems (no companion ULID) left untouched by `forcePrune`. */
  keptUnattributable?: number;
  /**
   * Media ids that Emit could not mirror in this run. An article-targeted pull collects every ULID a
   * body mentions, but a migrated corpus bakes the R2 `storageKey` into the body URL, and those ULIDs
   * are media ids only by coincidence — so most of them resolve to nothing. That is a known shape of a
   * migrated corpus, not an unresolved reference: for an article-targeted pull this field counts only
   * references that failed every id lookup AND every storageKey check, and `unresolvedIds` below holds
   * the ids that merely resolved to no record.
   */
  failed?: number;
  /**
   * Article-targeted pulls only: how many collected media ULIDs returned no record. Expected for a
   * migrated corpus, where the body URL carries an R2 storageKey rather than a media id, so these are
   * reported separately from `failed` and never presented as unresolved references.
   */
  unresolvedIds?: number;
  articleId?: string;
  mediaIds?: string[];
  /**
   * Body storageKeys confirmed by evidence Emit actually holds: the canonical lookup resolved a record
   * under that ULID (its own storageKey may differ), or a local mirror companion already names it. Such
   * a key is healthy and must never be escalated as missing.
   */
  verifiedStorageKeys?: string[];
  /**
   * Body storageKeys that neither a resolved record nor confirmed local metadata could match.
   * Populated only for an article-targeted pull, where body references are inspected one by one.
   */
  orphanStorageKeys?: string[];
  /**
   * Total media records reported by the server (`totalCount` of the list operation) for a library-wide
   * pull. Lets a user tell "this run covered N of M" apart from "the library has N items".
   */
  remoteTotalCount?: number | null;
  /**
   * StorageKeys referenced by workspace articles that no local mirror names and that a complete remote
   * library walk also did not report. Populated only for `--all` pulls, where the walk is exhaustive.
   */
  referencedUnmirroredStorageKeys?: string[];
  /**
   * Set when pruning was requested but the library walk stopped before the end of the remote library: a
   * bounded walk cannot tell "deleted remotely" from "sits at item 101", so deleting anything would violate
   * the epistemic rule and nothing is deleted. Presentation (CLI/MCP) renders the explanation — Layer 2
   * never logs it, per the non-CLI logging invariant.
   */
  pruneSkippedReason?: 'incomplete_walk';
}

/**
 * Reads the media library once and returns its full storageKey index.
 *
 * `GET /_emdash/api/media` accepts only `cursor`, `limit`, `page`, `mimeType`, `folderId`, `q`, and
 * `includeUsage`, so a specific body reference cannot be looked up by key: the list operation is the
 * only handle that reaches migrated assets, whose storageKey differs from the record id that
 * `GET /_emdash/api/media/{id}` keys on. Every item in the response carries its own `storageKey` and
 * the listing is cursor-bounded by `totalCount`, so one walk indexes the whole library. The response's
 * `totalCount` is reported alongside the index so callers can tell "the key is absent from a complete
 * library" apart from "the walk stopped early".
 */
export interface RemoteStorageKeyIndex {
  /** Every storageKey present in the remote media library, as reported by the list endpoint. */
  storageKeys: Set<string>;
  /** ULIDs of the records those keys belong to, for reporting a match as a record id. */
  mediaIdsByStorageKey: Map<string, string>;
  /**
   * The full `EmDashMediaItem` each storageKey resolves to, exactly as the list endpoint reported it.
   * These carry `filename`, `mimeType`, and `size` — everything `mediaMirrorNames()` needs to derive a
   * mirror stem, collision suffix, and extension — so an article-driven mirror can reuse a walked record
   * instead of fetching `GET /_emdash/api/media/{id}` again per asset. A walk that only builds the key set
   * (doctor's coverage check) still populates this; nothing reads it unless a mirror stage asks for it.
   */
  recordsByStorageKey: Map<string, EmDashMediaItem>;
  /** The same records keyed by their record id, so an article body that references a media id resolves too. */
  recordsById: Map<string, EmDashMediaItem>;
  /** `totalCount` reported by the server, or null when the response did not include it. */
  totalCount: number | null;
  /** True only when the walk finished without hitting `maxItems`. */
  complete: boolean;
  /**
   * Records actually read from the list endpoint. Live EmDash reports no `totalCount` at all, so this
   * walked count is the only figure a coverage report can state; it equals `storageKeys.size` unless a
   * record repeated a key or lacked one.
   */
  scannedCount: number;
}

/** The set of storageKeys a mirror stage actually resolved to a walked record and mirrored. */
export interface MirroredAssetResult {
  /** StorageKeys matched to a walked record and written to `media/` (binary + companion). */
  mirroredStorageKeys: Set<string>;
  /** How many of those were freshly downloaded versus already up-to-date on disk. */
  downloaded: number;
  skipped: number;
  /**
   * Referenced storageKeys no walked record mirrors, but confirmed evidence proves healthy: the walk stored
   * that exact key, or a walked record / local mirror companion names the ULID baked into the key. Such a key
   * is healthy and must never be escalated as missing.
   */
  verifiedStorageKeys: string[];
  /**
   * Referenced storageKeys that no walked record owns and no confirmed local mirror metadata names. A key
   * whose ULID matches a record the walk resolved under that id is downgraded to `verifiedStorageKeys`,
   * never escalated here — Emit mirrors records and never repairs server data.
   */
  orphanStorageKeys: string[];
}

export interface MediaSearchSnapshotInfo {
  capturedAt: string;
  ageDays: number;
  stale: boolean;
  mediaCount: number;
}

/** One media-search hit, decorated with the local mirror state Emit actually holds. */
export interface MediaSearchHit {
  /** D1 media record id (uppercase ULID). NEVER usable in a body URL. */
  mediaId: string;
  /** R2 storage key — the only value valid in `/_emdash/api/media/file/<storageKey>`. */
  storageKey: string | null;
  filename: string | null;
  mimeType: string | null;
  size: number | null;
  alt: string | null;
  caption: string | null;
  createdAt?: string;
  /** True when Emit already mirrors this asset (media_state or companion YAML confirms it). */
  mirrored: boolean;
  /** Workspace-relative mirror path (`media/<markdownRef>.<ext>`), null when not mirrored. */
  localPath: string | null;
  /** True when this hit came from the cached metadata snapshot rather than a local mirror. */
  fromSnapshot?: boolean;
  /** True when this snapshot hit has a cached binary in `media/_cache/`. */
  cached?: boolean;
  /** Which field matched the query, so an agent can read why a row was returned. */
  matchedOn: Array<'filename' | 'alt' | 'caption' | 'storageKey' | 'mirrorStem'>;
}

export interface MediaSearchFacets {
  byMimeType: Record<string, number>;
  byMirrored: { mirrored: number; snapshotOnly: number };
  byYear: Record<string, number>;
}

export type MediaSearchSort = 'createdAt:desc' | 'createdAt:asc';

export interface MediaSearchResult {
  hits: MediaSearchHit[];
  /** Records inspected across local mirrors and cached snapshot. */
  scannedCount: number;
  /** True when all local mirrors and snapshot records were inspected. */
  walkComplete: boolean;
  /** Server-reported totalCount when present (live EmDash reports none). */
  totalCount: number | null;
  /** True when hits were cut at `limit`. */
  truncated: boolean;
  /** Query as normalized for matching (lowercased), echoed so agents can audit. Empty for a recency browse. */
  normalizedQuery: string;
  /** Present when a metadata snapshot exists in cache.db. */
  snapshot?: MediaSearchSnapshotInfo;
  /** Present when `facets: true` was requested (computed across all matched items before limit). */
  facets?: MediaSearchFacets;
  /** Present when `unusedOnly: true` was requested: article snapshot coverage status. */
  articleSnapshotStatus?: 'fresh' | 'stale' | 'missing';
  /** Present when `unusedOnly: true` was requested: Epistemic warning framing non-exhaustiveness. */
  unusedCoverageWarning?: string;
}

export type MediaAltMismatchReason = 'missing-media-alt' | 'missing-article-alt' | 'text-diff';

export interface MediaAltMismatch {
  filePath: string;
  line: number;
  locale?: string;
  reason: MediaAltMismatchReason;
  storageKey: string;
  mediaId: string | null;
  articleAlt: string;
  mediaAlt: string | null;
  mediaCaption: string | null;
}

export interface MediaDiffResult {
  scannedArticles: number;
  checkedImages: number;
  /** Unfiltered total mismatch count across all scanned articles. */
  totalMismatchCount: number;
  /** Filtered mismatch count (equals `mismatches.length`). */
  mismatchCount: number;
  /** Breakdown by reason before `--reason` / `--locale` filtering. */
  byReason: Record<MediaAltMismatchReason, number>;
  /** Breakdown by locale (or `'unknown'`) before `--reason` / `--locale` filtering. */
  byLocale: Record<string, number>;
  mismatches: MediaAltMismatch[];
}

export interface LocalMirrorEntry {
  mediaId: string;
  storageKey: string;
  /** Workspace-relative binary path, read from media_state.markdown_ref / workspace_path. */
  localPath: string | null;
  /** Companion YAML metadata only — never guessed from a filename. */
  filename: string | null;
  alt: string | null;
  caption: string | null;
  /** Creation instant as recorded in the companion YAML, when present. Null means unknown, not old. */
  createdAt: string | null;
}

/** storageKey -> mirror entry. Built from confirmed metadata sources only. */
export type LocalMirrorIndex = Map<string, LocalMirrorEntry>;

export interface PushMediaOptions {
  workspaceRoot: string;
  origin: string;
  token: string;
  refreshToken?: string;
  targets: string[];
  alt?: string;
  caption?: string;
  cache?: CacheDatabase;
  fetchFn?: typeof fetch;
}

export interface PushMediaItemResult {
  target: string;
  action: 'uploaded' | 'deduplicated' | 'metadata-updated';
  mediaId: string;
  storageKey?: string;
  url?: string;
  filePath?: string;
  yamlPath?: string;
  alt?: string;
  caption?: string;
}

export interface PushMediaResult {
  items: PushMediaItemResult[];
}

export const LOCAL_REFERENCE_SCAN_ONLY_WARNING =
  '[LOCAL_REFERENCE_SCAN_ONLY] references from articles outside this workspace are NOT checked';

export interface DeleteMediaOptions {
  workspaceRoot: string;
  origin: string;
  token?: string;
  refreshToken?: string;
  targets: string[];
  collection?: string;
  dryRun?: boolean;
  noBackup?: boolean;
  cache?: CacheDatabase;
  fetchFn?: typeof fetch;
}

export interface DeleteMediaItemResult {
  target: string;
  action: 'deleted' | 'already-deleted' | 'refused' | 'error';
  mediaId?: string;
  storageKey?: string;
  filePath?: string;
  yamlPath?: string;
  backupPaths?: string[];
  size?: number | null;
  referencedBy?: string[];
  error?: {
    code: string;
    message: string;
  };
}

export interface DeleteMediaResult {
  dryRun: boolean;
  items: DeleteMediaItemResult[];
  warnings: string[];
}
