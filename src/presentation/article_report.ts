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

import type { PrunedTaxonomiesDetail } from '../utils/taxonomy-key.js';
import type { LiveVerificationResult } from '../client/http.js';
import type { CacheDatabase } from '../db/cache.js';
import type { ArticleStatusItem } from '../sync/status.js';
import { isSnapshotStale } from '../utils/snapshot-freshness.js';
import type { ArticleSearchHit, ArticleSearchResult } from '../sync/article_search/index.js';

export type ArticleSearchSnapshotView = NonNullable<ArticleSearchResult['snapshot']>;

export interface MediaSearchSnapshotView {
  capturedAt: string;
  ageDays: number;
  stale: boolean;
  mediaCount: number;
}

/**
 * Evidence that `createArticleScaffold` rewrote an inherited `featuredImage` from a storageKey-derived ULID into the
 * media record id that local evidence confirms. Mirrors the shape Layer 2 returns in
 * `CreateArticleResult.assigned.featuredImageNormalizedFrom`.
 */
export interface FeaturedImageNormalizedNoticeOptions {
  /** The storageKey-derived ULID the source article carried. */
  normalizedFrom: string;
  /** The media record id Emit wrote into the new draft. */
  recordId: string;
  /** The translation source article whose value was inherited. */
  sourceArticleId: string;
  /** The storageKey local evidence recorded, when it did. */
  storageKey?: string;
  /** Evidence source that confirmed the record id (v0.2.9 S1). */
  via?: 'companion' | 'snapshot';
}

/**
 * Formats the notice for a `featuredImage` ULID that Emit normalized while scaffolding a translation.
 *
 * EmDash stores an externally sourced hero image in two provider shapes, and neither survives into the local frontmatter
 * as more than a bare ULID (`src/client/mapper.ts` `extractMediaUlid()` folds both forms down to one 26-character
 * string). That single value can name either the D1 record id or an ULID inside the R2 storageKey — two unrelated
 * identifier spaces (docs/media-id-spaces.md). Emit therefore rewrites only what local evidence confirms and always
 * says so: it mirrors records and never registers or repairs them.
 */
export function formatFeaturedImageNormalizedNotice(
  options: FeaturedImageNormalizedNoticeOptions,
): string {
  const storageNote = options.storageKey ? ` (storageKey ${options.storageKey})` : '';
  const evidenceLabel =
    options.via === 'snapshot' ? 'local media snapshot exact match' : 'local media companion YAML';
  return (
    `ℹ️ [FEATURED_IMAGE_NORMALIZED] The featuredImage inherited from source article ` +
    `${options.sourceArticleId} was ${options.normalizedFrom}, which matches the storageKey of a local media ` +
    `mirror${storageNote} whose record id is ${options.recordId}. Emit wrote the record id into the new draft so ` +
    `"emit push" references a record id rather than a storageKey. Evidence: ${evidenceLabel}. ` +
    `Nothing was sent to EmDash and no server data was changed.`
  );
}

export function formatSnapshotAge(capturedAt: string): string {
  const ms = Date.now() - Date.parse(capturedAt);
  if (!Number.isFinite(ms) || ms < 0) return 'just now';
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function formatSnapshotTimestamp(capturedAt: string): string {
  return `${capturedAt.slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * Presentation layer: unified report formatting helpers for CLI and MCP consumers.
 *
 * Shared presentation logic ensures that CLI and MCP outputs maintain identical
 * vocabulary, warning formats, and status representations without cross-consumer
 * coupling (Layer 3 intra-layer isolation).
 */

/**
 * Formats the warning for referenced media storageKeys that could not be resolved
 * against a media record or local mirror during pull.
 */
export function formatOrphanMediaWarning(orphanStorageKeys: string[] | undefined): string {
  if (!orphanStorageKeys || orphanStorageKeys.length === 0) return '';
  const keyList = orphanStorageKeys.join(', ');
  return (
    `⚠️ [UNRESOLVED_MEDIA_ASSET] ${orphanStorageKeys.length} storageKey(s) referenced in article bodies ` +
    `could not be matched to a media record or a local mirror and were not downloaded: ${keyList}. ` +
    `These keys are R2 storage keys, not media record ids — GET /_emdash/api/media/{id} searches the ` +
    `primary key, so a 404 here does not prove the record is missing. The library's own storageKeys are ` +
    `reachable from Emit: run "emit doctor --check-media-library" (or "emit pull-media --all" for complete backup) to index ` +
    `every record the server reports, which resolves these keys without any server-side query. To fetch exactly these ` +
    `keys, run "emit pull-media --storage-key <key>" (repeat the flag for multiple keys; MCP: sync_pull_media with ` +
    `storageKey). Verify by ` +
    `storageKey before registering anything: a blind INSERT can create a duplicate. Emit mirrors records ` +
    `and never repairs server data.`
  );
}

/**
 * Renders the coverage line for a library-wide media pull: how many records the server reports, how
 * many this run walked, and any referenced key that even a complete walk could not match.
 */
export function formatMediaCoverageLine(res: {
  total: number;
  remoteTotalCount?: number | null;
  referencedUnmirroredStorageKeys?: string[];
}): string {
  const parts: string[] = [];
  const remoteTotal = res.remoteTotalCount;
  if (typeof remoteTotal === 'number' && remoteTotal > 0) {
    parts.push(
      `remote library holds ${remoteTotal} record(s), of which this run walked ${res.total}`,
    );
  }
  const unmirrored = res.referencedUnmirroredStorageKeys;
  if (unmirrored && unmirrored.length > 0) {
    parts.push(
      `⚠️ [UNREFERENCED_REMOTE_MEDIA] ${unmirrored.length} body storageKey(s) match no record in the complete remote library and no local mirror: ${unmirrored.join(', ')}. This is a lookup result, not proof that a record is absent — verify by storageKey (after the complete library walk above) before registering anything, because a blind INSERT can duplicate an existing record. (Note: this remote unreferenced check differs from doctor's media_isolated, which reports mirrored local files unreferenced by any article).`,
    );
  }
  return parts.length > 0 ? `\n${parts.join('\n')}` : '';
}

/**
 * Explains why automatic pruning deleted nothing because the library walk stopped early.
 *
 * Pruning authority is remote records only, and a bounded walk holds no authority over what sits past its
 * window: an unmirrored-looking file may simply be record 101 of a 400-record library. Deleting on that
 * knowledge would break the epistemic rule, so the safe answer is to say so and name the command that does
 * know. Shared by CLI and MCP so neither consumer invents its own wording for the same safety decision.
 */
export function formatPruneSkippedNotice(limit: number | null | undefined): string {
  const window = typeof limit === 'number' && limit > 0 ? ` (${limit})` : '';
  return (
    `ℹ️ Pruning skipped: the media walk stopped at the limit${window} and did not reach the end of the ` +
    `remote library, so deleted records cannot be proven. Run "emit pull-media --all" to prune safely, or ` +
    `raise "mediaSyncLimit" in .emit/config.json.`
  );
}

/**
 * Explains why window pruning kept specific out-of-window article files on disk instead of deleting them.
 *
 * Symmetric to `formatPruneSkippedNotice()`: unpushed local edits must never be silently discarded, nor
 * should they block clean articles and remote updates from syncing. Shared by CLI and MCP (Axis 3).
 */
export function formatPruneSkippedArticlesNotice(
  items: ReadonlyArray<{ id: string; slug: string; filePath: string }>,
  limit?: number | null,
): string {
  const affectedArticles = new Set(items.map((i) => i.id)).size;
  const windowMsg = typeof limit === 'number' && limit > 0 ? ` (currently: ${limit})` : '';
  const filesList = items.map((i) => `  - ${i.filePath} (${i.slug})`).join('\n');
  return (
    `🛡️ Pruning skipped for ${items.length} file(s) belonging to ${affectedArticles} article(s) outside the sync window${windowMsg} ` +
    `because they have unpushed local edits. Their local files and cache entries were kept untouched.\n` +
    `${filesList}\n` +
    `Recommended actions:\n` +
    `  1. Push local changes:   emit push <filePath>\n` +
    `  2. Adjust sync window:   update "postsSyncLimit" in .emit/config.json if a larger window is needed`
  );
}

/**
 * Frames an offline media search as what it is: a view of this workspace's mirrors and nothing else.
 *
 * The failure mode this guards against is inference — an agent that reads a local-only list as the library's
 * truth concludes an absent asset does not exist remotely and re-uploads a duplicate on returning online. So
 * the framing is loud, appears first, and repeats on the empty result.
 */
export function formatOfflineSearchHeader(
  scannedCount: number,
  snapshot?: MediaSearchSnapshotView,
): string {
  if (!snapshot) {
    return (
      `[SOURCE: LOCAL WORKSPACE ONLY (OFFLINE)]\n` +
      `Searched ${scannedCount} mirrored asset(s) in this workspace.\n` +
      `Remote EmDash library was NOT queried.`
    );
  }
  const staleTag = snapshot.stale ? ' ⚠️ [STALE_SNAPSHOT: >7d old]' : '';
  return (
    `[SOURCE: LOCAL WORKSPACE + SNAPSHOT @ ${formatSnapshotTimestamp(snapshot.capturedAt)} (${formatSnapshotAge(snapshot.capturedAt)}) (OFFLINE)]\n` +
    `Searched ${scannedCount} mirrored/cached asset(s) (${snapshot.mediaCount} in snapshot).${staleTag}\n` +
    `Remote EmDash library was NOT queried live.`
  );
}

/** The absence-protection line an offline search must print when it finds nothing. */
export const OFFLINE_SEARCH_EMPTY_NOTICE =
  'No matching media found in local workspace. (Remote EmDash library was NOT checked. The asset may exist remotely.)';

/** The machine-readable counterpart of that framing for MCP JSON payloads. */
export function buildOfflineSearchFraming(snapshot?: MediaSearchSnapshotView): {
  source: 'local_mirrors';
  remoteQueried: false;
  warning: string;
  snapshot?: MediaSearchSnapshotView;
  staleSnapshot?: true;
} {
  return {
    source: 'local_mirrors',
    remoteQueried: false,
    warning:
      'Remote CMS was NOT checked. Absence from this list does NOT prove the asset does not exist remotely.',
    ...(snapshot ? { snapshot } : {}),
    ...(snapshot?.stale ? { staleSnapshot: true as const } : {}),
  };
}

/**
 * Options for rendering article diff summary reports.
 */
export interface ArticleDiffReportOptions {
  targetFile: string;
  targetId: string;
  isModified: boolean;
  baseRev: string;
  baseSavedAt: number; // in epoch seconds
  additions: number;
  deletions: number;
  unifiedDiff: string;
}

/**
 * Renders a standardized line-by-line diff report for an article against its baseline snapshot.
 * Matches the canonical diff format established in diff.ts.
 */
export function formatArticleDiffReport(options: ArticleDiffReportOptions): string {
  return [
    `--- Diff for ${options.targetFile} (${options.targetId}) ---`,
    `Status: ${options.isModified ? '🟡 Modified' : '🟢 In Sync with base snapshot'}`,
    `Base Rev: ${options.baseRev}`,
    `Base Saved At: ${new Date(options.baseSavedAt * 1000).toISOString()}`,
    `Changes: +${options.additions} / -${options.deletions} lines`,
    '',
    'Unified Diff:',
    '----------------------------------------',
    options.unifiedDiff,
    '----------------------------------------',
  ].join('\n');
}

/**
 * Renders a notice informing the user that deleted taxonomy terms were pruned from frontmatter.
 */
export function formatPrunedTaxonomiesNotice(
  pruned: PrunedTaxonomiesDetail | undefined,
): string | null {
  if (!pruned) return null;
  const parts: string[] = [];
  if (pruned.categories && pruned.categories.length > 0) {
    parts.push(`categories: ${JSON.stringify(pruned.categories)}`);
  }
  if (pruned.tags && pruned.tags.length > 0) {
    parts.push(`tags: ${JSON.stringify(pruned.tags)}`);
  }
  if (parts.length === 0) return null;
  return `🏷️ Pruned deleted taxonomy term(s) from frontmatter (${parts.join(', ')}). Push the file to apply changes on remote.`;
}

export type SnapshotSearchStatus = 'fresh' | 'stale' | 'missing';

export interface SnapshotSearchFraming {
  snapshotStatus: SnapshotSearchStatus;
  ageDays?: number;
  capturedAt?: string;
  absenceGuaranteed: boolean;
  truncatedHint?: string;
  userNotice?: string;
  recommendedAction?: string;
}

/**
 * Shared epistemic and freshness framing for CLI and MCP search (article & media).
 * Distinguishes 100%-corpus coverage (`absenceGuaranteed`) from `limit`-capped display (`truncatedHint`).
 */
export function buildSnapshotSearchFraming(options: {
  snapshot?: { capturedAt: string; ageDays: number; stale: boolean };
  hitCount: number;
  totalCount?: number | null;
  truncated?: boolean;
  walkComplete?: boolean;
  isLive?: boolean;
  query?: string;
  kind: 'article' | 'media';
  isMcp?: boolean;
}): SnapshotSearchFraming {
  const snapshotStatus: SnapshotSearchStatus = !options.snapshot
    ? 'missing'
    : options.snapshot.stale
      ? 'stale'
      : 'fresh';

  const trimmedQuery = options.query?.trim() ?? '';
  const isShortLiveQuery = Boolean(
    options.isLive && trimmedQuery.length > 0 && trimmedQuery.length < 3,
  );

  const absenceGuaranteed = options.isLive
    ? !isShortLiveQuery && options.walkComplete !== false
    : snapshotStatus === 'fresh';

  let truncatedHint: string | undefined;
  if (options.truncated) {
    const limitSyntax = options.isMcp ? 'limit' : '--limit';
    if (typeof options.totalCount === 'number' && options.totalCount > options.hitCount) {
      truncatedHint = `Showing top ${options.hitCount} of ${options.totalCount} match(es); raise ${limitSyntax} to see more.`;
    } else {
      truncatedHint = `Hit limit reached at ${options.hitCount}; raise ${limitSyntax} to see more matches.`;
    }
  }

  let userNotice: string | undefined;
  let recommendedAction: string | undefined;

  if (options.isLive) {
    if (options.hitCount === 0 && isShortLiveQuery) {
      userNotice = 'Live FTS uses trigram indexing and may miss queries shorter than 3 characters.';
      recommendedAction =
        'Omit --live / live to run an exact substring search across the local workspace and snapshot index.';
    } else if (options.walkComplete === false) {
      userNotice =
        'Live FTS returned a partial page (nextCursor present); more remote matches may exist.';
      recommendedAction = 'Refine the keyword or raise limit.';
    }
  } else if (snapshotStatus === 'missing') {
    userNotice =
      options.hitCount === 0
        ? 'No matching items found in local workspace files. Full-library snapshot has not been captured yet, so older remote items were not searched.'
        : 'Full-library snapshot has not been captured yet; only local workspace files were searched.';
    recommendedAction =
      options.kind === 'article'
        ? 'Run sync_snapshot(action: "capture") / "emit snapshot capture" to index the full remote library (or pass live: true / --live for keyword-only FTS).'
        : 'Run sync_snapshot(action: "capture") / "emit snapshot capture" to index the full remote media library.';
  } else if (snapshotStatus === 'stale') {
    const age = options.snapshot!.ageDays;
    userNotice =
      options.hitCount === 0
        ? `No matching items found in the ${age}-day-old snapshot. Items added or updated remotely since capture are not included.`
        : `Searched ${age}-day-old snapshot; items added or updated remotely since capture may not be reflected.`;
    recommendedAction =
      options.kind === 'article'
        ? 'Run sync_snapshot(action: "capture") / "emit snapshot capture" to refresh the index (or pass live: true / --live for keyword-only FTS).'
        : 'Run sync_snapshot(action: "capture") / "emit snapshot capture" to refresh the media index.';
  }

  return {
    snapshotStatus,
    ...(options.snapshot
      ? { ageDays: options.snapshot.ageDays, capturedAt: options.snapshot.capturedAt }
      : {}),
    absenceGuaranteed,
    ...(truncatedHint ? { truncatedHint } : {}),
    ...(userNotice ? { userNotice } : {}),
    ...(recommendedAction ? { recommendedAction } : {}),
  };
}

export interface ArticleSearchHeaderOptions {
  live?: boolean;
  query?: string;
  since?: string;
  until?: string;
  tag?: string;
  category?: string;
  slug?: string;
  id?: string;
  locale?: string;
  missingLocale?: string;
  ungrouped?: boolean;
}

/**
 * Formats the header line for article search results.
 */
export function formatArticleSearchHeader(
  result: ArticleSearchResult,
  options: ArticleSearchHeaderOptions,
): string {
  const filters: string[] = [];
  if (options.id) filters.push(`id:${options.id}`);
  if (options.query) filters.push(`"${options.query}"`);
  if (options.locale) filters.push(`locale:${options.locale}`);
  if (options.missingLocale) filters.push(`missing-locale:${options.missingLocale}`);
  if (options.ungrouped) filters.push('ungrouped');
  if (options.tag) filters.push(`tag:#${options.tag}`);
  if (options.category) filters.push(`category:${options.category}`);
  if (options.slug) filters.push(`slug:${options.slug}`);
  if (options.since) filters.push(`since ${options.since}`);
  if (options.until) filters.push(`until ${options.until}`);

  const subject = filters.length > 0 ? filters.join(' ') : 'recency browse';
  const truncLabel = result.truncated ? ' [truncated at limit]' : '';

  if (options.live || result.searchMode === 'fts') {
    return `Article search (live FTS): ${subject} (${result.scannedCount} hit(s))${truncLabel}`;
  }

  if (!result.snapshot) {
    return `Article search (local workspace only — no snapshot): ${subject} (searched ${result.scannedCount} article(s))${truncLabel}`;
  }

  const staleTag = result.snapshot.stale
    ? ` ⚠️ [STALE_SNAPSHOT: ${result.snapshot.ageDays}d old]`
    : '';
  return `Article search (local + snapshot @ ${formatSnapshotTimestamp(result.snapshot.capturedAt)}): ${subject} (searched ${result.scannedCount} article(s), ${result.snapshot.articleCount} in snapshot)${staleTag}${truncLabel}`;
}

/**
 * Formats a single article search hit line.
 */
export function formatArticleSearchHit(hit: ArticleSearchHit, index?: number): string {
  const num = typeof index === 'number' ? `${index + 1}.`.padEnd(4, ' ') : '  ';
  const dateStr = hit.publishedAt?.slice(0, 10) || hit.createdAt?.slice(0, 10) || '----';
  const statusStr = `[${hit.status || 'unknown'}]`;
  const localeStr = hit.locale ? ` [${hit.locale}]` : '';
  const presentStr =
    hit.presentLocales && hit.presentLocales.length > 0
      ? ` [present: ${hit.presentLocales.join(', ')}]`
      : '';
  const qStr = hit.quarantined ? ' [quarantined — never push]' : '';
  const localStr = hit.isLocal
    ? hit.localPath
      ? `[local: ${hit.localPath}]`
      : '[local]'
    : hit.fromSnapshot
      ? `[snapshot]${hit.bodyUnverified ? ' [body unverified]' : ''}`
      : '[remote only]';
  const enrichedStr = hit.enrichedFromSnapshot
    ? hit.enrichmentStale
      ? ' [enriched: snapshot (unverified)]'
      : ' [enriched: snapshot]'
    : '';

  const lines = [
    `  ${num}${dateStr} ${statusStr}${localeStr} ${hit.title} (id: ${hit.id})${presentStr}${qStr} ${localStr}${enrichedStr}`,
  ];

  if (hit.snippet) {
    lines.push(`     ${hit.snippet}`);
  }
  if (hit.body !== undefined) {
    lines.push('     --- body ---');
    for (const bodyLine of hit.body.split('\n')) {
      lines.push(`     ${bodyLine}`);
    }
    lines.push(`     --- end body${hit.bodyTruncated ? ' (truncated)' : ''} ---`);
  }
  if (!hit.isLocal && !hit.quarantined) {
    if (hit.fromSnapshot) {
      if (hit.bodyUnverified) {
        lines.push(`     --> Body unverified in snapshot; fetch live: emit pull ${hit.id}`);
      } else {
        lines.push(
          `     --> Read offline: emit article-search --id ${hit.id} --show-body | Pull offline: emit pull ${hit.id} --from-snapshot`,
        );
      }
    } else {
      lines.push(`     --> To edit or pull locally: emit pull ${hit.id}`);
    }
  }

  return lines.join('\n');
}

/**
 * Formats the notice when 0 hits were found.
 */
export function formatArticleSearchEmptyNotice(
  result: ArticleSearchResult,
  live?: boolean,
): string {
  if (live || result.searchMode === 'fts') {
    return 'No matching articles found in live FTS index.';
  }
  if (!result.snapshot) {
    return 'No matching articles found in local workspace (no snapshot captured yet).';
  }
  return `No matching articles found (${result.scannedCount} local/snapshot article(s) searched).`;
}

/**
 * Formats supplementary hit-limit notice for search results capped by `limit`.
 * Shared across article and media search (CLI and MCP).
 */
export function formatSearchHitLimitNotice(
  hitCount: number,
  options?: { isMcp?: boolean },
): string {
  const limitSyntax = options?.isMcp ? 'limit' : '--limit';
  return `Hit limit reached at ${hitCount}; raise ${limitSyntax} to see more matches.`;
}

/**
 * v0.2.6 R9 — cross-locale slug mismatch inside one translation group.
 *
 * `translationGroup` lives only in frontmatter and `getWorkspaceStatus` already carries it, so the
 * comparison runs 0-HTTP over locally known articles. It is deliberately an *info*, never a warning
 * or guard: matching translated articles under one slug is a site convention (some sites rely on a
 * locale/404 fallback instead), and Emit must not enforce or block either choice.
 */
export interface TranslationSlugGroupMember {
  id: string;
  slug: string;
  locale?: string;
  translationGroup?: string;
}

export interface TranslationSlugMismatch {
  siblingSlug: string;
  siblingLocale?: string;
}

export function findTranslationGroupSlugMismatch(
  items: readonly TranslationSlugGroupMember[],
  articleId: string,
  currentSlug?: string,
): TranslationSlugMismatch | undefined {
  const self = items.find((item) => item.id === articleId);
  const group = self?.translationGroup;
  if (!group) return undefined;
  const slug = currentSlug ?? self.slug;
  const sibling = items.find(
    (item) => item.id !== articleId && item.translationGroup === group && item.slug !== slug,
  );
  return sibling ? { siblingSlug: sibling.slug, siblingLocale: sibling.locale } : undefined;
}

export function formatTranslationSlugMismatchNotice(mismatch: TranslationSlugMismatch): string {
  const who = mismatch.siblingLocale ? `locale "${mismatch.siblingLocale}"` : 'a sibling article';
  return (
    `Same translation group: ${who} uses slug "${mismatch.siblingSlug}". Keeping the mismatch — ` +
    'cross-locale matching then relies on your site-level locale/404 fallback convention. ' +
    'Creating the article via sync_new/emit new without an explicit slug inherits it from the source.'
  );
}

/**
 * Outcome of a single article push (v0.2.8 P1), shared between single-article presenters and batch
 * summaries so both classify `stagedRevision` vs `published` vs `draft` identically.
 */
export type PushOutcome = 'stagedRevision' | 'published' | 'draft';

export function classifyPushOutcome(
  res: { hasDraftRevision?: boolean },
  diskStatus?: string,
): PushOutcome {
  if (res.hasDraftRevision) return 'stagedRevision';
  if (diskStatus === 'published') return 'published';
  return 'draft';
}

export function formatPushOutcomeLine(outcome: PushOutcome, options?: { prefix?: string }): string {
  const prefix = options?.prefix ?? '';
  switch (outcome) {
    case 'stagedRevision':
      return `${prefix}Outcome: stagedRevision — staged as remote draft revision (live article unchanged; re-push with allowPublish=true / --allow-publish to publish live).`;
    case 'published':
      return `${prefix}Outcome: published — published live.`;
    case 'draft':
      return `${prefix}Outcome: draft — synced as draft.`;
  }
}

export function formatLiveVerificationLine(liveCheck: LiveVerificationResult): string {
  if (liveCheck.status === 'skipped') {
    return `⚠️ Live check skipped (${liveCheck.error || 'no_live_url'}).`;
  }
  if (liveCheck.status === 'pass') {
    const imgPart = liveCheck.ogImageSkipped
      ? 'og:image skipped (no og:image tag)'
      : `og:image ${liveCheck.ogImageStatus}`;
    return `✅ Live check passed: page ${liveCheck.pageStatus}, ${imgPart}.`;
  }
  const parts: string[] = [];
  if (liveCheck.pageStatus !== undefined) parts.push(`page ${liveCheck.pageStatus}`);
  if (liveCheck.ogImageStatus !== undefined) parts.push(`og:image ${liveCheck.ogImageStatus}`);
  if (liveCheck.error) parts.push(liveCheck.error);
  return `⚠️ Live check failed (${parts.join(', ') || 'unknown error'}).`;
}

export interface PublishGroupStatusSummary {
  translationGroup: string;
  source: 'local+snapshot';
  snapshotStatus: 'fresh' | 'stale' | 'missing';
  locales: Record<string, string>;
}

/**
 * Summarizes sibling locale statuses for a `translationGroup` using local workspace items
 * merged with collection-scoped `snapshot_articles` (`cache.getSnapshotMeta(collection)`).
 */
export function buildPublishGroupStatus(
  statusItems: ArticleStatusItem[],
  cache: CacheDatabase,
  collection: string,
  articleId: string,
): PublishGroupStatusSummary | undefined {
  const self = statusItems.find((it) => it.id === articleId);
  const tg = self?.translationGroup?.trim();
  if (!tg) return undefined;

  const snapMeta = cache.getSnapshotMeta(collection);
  const snapshotStatus: 'fresh' | 'stale' | 'missing' = !snapMeta
    ? 'missing'
    : isSnapshotStale(snapMeta.capturedAt)
      ? 'stale'
      : 'fresh';

  const byId = new Map<string, { locale: string; status: string }>();
  for (const row of cache.listSnapshotArticles(collection)) {
    if (row.translationGroup?.trim().toUpperCase() === tg.toUpperCase()) {
      byId.set(row.id, { locale: row.locale || 'ja', status: row.status });
    }
  }
  for (const item of statusItems) {
    if (item.translationGroup?.trim().toUpperCase() === tg.toUpperCase()) {
      byId.set(item.id, {
        locale: item.locale || 'ja',
        status: item.hasUnpublishedDraft ? 'published*' : item.status || 'draft',
      });
    }
  }

  const locales: Record<string, string> = {};
  for (const entry of Array.from(byId.values()).sort((a, b) => a.locale.localeCompare(b.locale))) {
    locales[entry.locale] = entry.status;
  }

  return {
    translationGroup: tg,
    source: 'local+snapshot',
    snapshotStatus,
    locales,
  };
}
