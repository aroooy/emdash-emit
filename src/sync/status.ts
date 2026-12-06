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

import fs from 'node:fs';
import path from 'node:path';
import type { CacheDatabase } from '../db/cache.js';
import {
  formatFrontmatterParseError,
  parseMarkdown,
  parseMarkdownLenient,
} from '../utils/frontmatter.js';
import { calculateHash, CONFLICTS_SUBDIR, iterWorkspaceArticles } from './workspace/index.js';
import { CONTENT_DIR } from '../utils/workspace.js';
import { hasUncommittedDraftRevision } from '../utils/draft-revision.js';
import { isLocalFileUnmodified, reconstructBaseline } from './baseline-reconstruction.js';
import { classifyModifiedReason, computeContextDiff, type ModifiedReason } from './diff.js';
import { loadLocalTaxonomyTerms } from './taxonomies.js';
import { formatRevForDisplay } from '../client/api.js';
import {
  compareArticleFilenameDesc,
  extractUlidFromFilename,
  stripDatePrefix,
} from '../utils/naming.js';

export interface ArticleStatusItem {
  id: string;
  slug: string;
  title: string;
  status: 'draft' | 'published';
  syncStatus: 'synced' | 'modified' | 'untracked' | 'invalid';
  modifiedReason?: ModifiedReason;
  filePath: string;
  locale?: string;
  translationGroup?: string;
  rev?: string;
  cached?: boolean;
  error?: string;
  /** True when strict parsing failed but a syntax-only lenient repair would succeed (recoverable by `emit pull`). */
  healable?: boolean;
  conflictPending?: boolean;
  deletePending?: boolean;
  orphan?: boolean;
  taxonomyApplyPending?: boolean;
  /** True when a published article has unpublished draft changes on remote (@draft: composite rev). */
  hasUnpublishedDraft?: boolean;
}

export interface WorkspaceStatusResult {
  items: ArticleStatusItem[];
  summary: {
    total: number;
    synced: number;
    modified: number;
    untracked: number;
    invalid: number;
    /** Invalid files that a syntax-only lenient repair can fix (subset of `invalid`). */
    healableInvalid: number;
    /** Preserved divergent local copies stored in `<collection>/conflicts/` by a pull. */
    conflicts: number;
    /** Extended state flags preserving backward compatibility of the main 4 summary counts */
    flags?: {
      conflictPending: number;
      orphan: number;
      deletePending: number;
      taxonomyApplyPending: number;
      hasUnpublishedDraft?: number;
    };
    /** Unpromoted offline draft taxonomy terms staged under `categories/drafts/` or `tags/drafts/`. */
    draftTerms?: {
      categories: number;
      tags: number;
      total: number;
      items: Array<{
        taxonomy: 'category' | 'tag';
        locale: string;
        slug: string;
        name: string;
        filePath: string;
      }>;
    };
  };
}

export interface StatusFilterOptions {
  search?: string;
  slugFilter?: string;
  status?: 'draft' | 'published';
  syncStatus?: 'synced' | 'modified' | 'untracked' | 'invalid';
  translationGroup?: string;
}

/**
 * Filters a list of article status items based on search term, slug, publication status, sync status, or translation group.
 */
export function filterStatusItems(
  items: ArticleStatusItem[],
  filters: StatusFilterOptions,
): ArticleStatusItem[] {
  const normalizedGroup = filters.translationGroup?.trim().toUpperCase();
  return items.filter((item) => {
    if (filters.status && item.status !== filters.status) return false;
    if (filters.syncStatus && item.syncStatus !== filters.syncStatus) return false;
    if (normalizedGroup && item.translationGroup?.trim().toUpperCase() !== normalizedGroup) {
      return false;
    }
    if (filters.slugFilter) {
      const q = filters.slugFilter.toLowerCase();
      if (!item.slug.toLowerCase().includes(q)) return false;
    }
    if (filters.search) {
      const q = filters.search.toLowerCase();
      const match =
        item.title.toLowerCase().includes(q) ||
        item.slug.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        item.filePath.toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });
}

/**
 * Counts preserved divergent local copies in `content/<collection>/conflicts/`.
 * These files are informational rescue copies: they are never tracked, pushed, or pruned.
 */
export function countQuarantinedCopies(
  workspaceRoot: string,
  collection: string | readonly string[] = 'posts',
): number {
  const collections = Array.isArray(collection) ? collection : [collection];
  let total = 0;
  for (const col of collections) {
    const conflictsDir = path.join(workspaceRoot, CONTENT_DIR, col, CONFLICTS_SUBDIR);
    if (!fs.existsSync(conflictsDir)) continue;
    try {
      total += fs.readdirSync(conflictsDir).filter((f) => f.endsWith('.md')).length;
    } catch {
      // ignore
    }
  }
  return total;
}

/**
 * Scans the workspace directory and compares files against cache.db to compute sync status.
 */
export function getWorkspaceStatus(
  workspaceRoot: string,
  cache: CacheDatabase,
  collection: string | readonly string[] = 'posts',
): WorkspaceStatusResult {
  const collections = Array.isArray(collection) ? collection : [collection];
  const existingCollections = collections.filter((col) =>
    fs.existsSync(path.join(workspaceRoot, CONTENT_DIR, col)),
  );
  const items: ArticleStatusItem[] = [];
  let modifiedDetailedCount = 0;

  // Scan content/<collection>/<locale>/{draft,published}/ subdirectories via canonical workspace iterator
  for (const targetCollection of existingCollections)
    for (const {
      relPath,
      fullPath,
      fileName: file,
      status: sub,
      locale: entryLocale,
    } of iterWorkspaceArticles(workspaceRoot, targetCollection, {
      excludeDeletedBackups: false,
    })) {
      const content = fs.readFileSync(fullPath, 'utf8');

      try {
        const parsed = parseMarkdown(content);
        const currentHash = calculateHash(content);
        const syncState = cache.getSyncState(parsed.frontmatter.id);

        let syncStatus: 'synced' | 'modified' | 'untracked' = 'untracked';
        const conflictPending = syncState?.conflictPending === 1;
        const deletePending = syncState?.deletePending === 1;
        const taxonomyApplyPending = syncState?.taxonomyApplyPending === 1;
        const hasUnpublishedDraft = hasUncommittedDraftRevision(syncState);

        let modifiedReason: ModifiedReason | undefined = undefined;

        if (syncState) {
          const unmodified = isLocalFileUnmodified({
            workspaceRoot,
            cache,
            id: parsed.frontmatter.id,
            relPath,
            localContent: content,
            currentHash,
            syncState,
          });
          if (unmodified && !conflictPending && !taxonomyApplyPending) {
            syncStatus = 'synced';
          } else {
            syncStatus = 'modified';
            if (modifiedDetailedCount < 30) {
              modifiedDetailedCount++;
              const baseSnapshot = cache.getBaseSnapshot(parsed.frontmatter.id);
              if (baseSnapshot) {
                const reconstructed = reconstructBaseline({
                  workspaceRoot,
                  snapshot: baseSnapshot,
                  localContent: content,
                  currentHash,
                  syncState,
                  relPath,
                  fs,
                });
                const baseForCompare =
                  reconstructed.diskSpellingMarkdown === reconstructed.canonicalMarkdown ||
                  reconstructed.matchesDisk
                    ? reconstructed.diskSpellingMarkdown
                    : reconstructed.canonicalMarkdown;
                const diffResult = computeContextDiff(baseForCompare, content);
                modifiedReason = classifyModifiedReason({
                  additions: diffResult.additions,
                  deletions: diffResult.deletions,
                  baseText: baseForCompare,
                  canonicalText: reconstructed.canonicalMarkdown,
                  localText: content,
                  matchesNormalized: reconstructed.matchesDisk,
                  syncState,
                }).reason;
              } else {
                modifiedReason =
                  conflictPending || taxonomyApplyPending ? 'pending-flag' : 'content';
              }
            } else {
              modifiedReason = conflictPending || taxonomyApplyPending ? 'pending-flag' : 'content';
            }
          }
        }

        items.push({
          id: parsed.frontmatter.id,
          slug: parsed.frontmatter.slug,
          title: parsed.frontmatter.title,
          status: parsed.frontmatter.status,
          syncStatus,
          ...(modifiedReason ? { modifiedReason } : {}),
          filePath: relPath,
          locale: parsed.frontmatter.locale || entryLocale || 'ja',
          ...(parsed.frontmatter.translationGroup
            ? { translationGroup: parsed.frontmatter.translationGroup }
            : {}),
          rev: formatRevForDisplay(syncState?.remoteRev),
          hasUnpublishedDraft: hasUnpublishedDraft || undefined,
          conflictPending: conflictPending || undefined,
          deletePending: deletePending || undefined,
          taxonomyApplyPending: taxonomyApplyPending || undefined,
        });
      } catch (err: unknown) {
        const fallbackId = extractUlidFromFilename(file) || 'unknown';
        const baseWithoutDate = stripDatePrefix(file).replace(/\.md$/i, '');
        const fallbackTitle =
          fallbackId !== 'unknown' && baseWithoutDate.startsWith(`${fallbackId}-`)
            ? baseWithoutDate.slice(fallbackId.length + 1)
            : baseWithoutDate;
        const syncState = fallbackId !== 'unknown' ? cache.getSyncState(fallbackId) : null;
        const errorMsg = formatFrontmatterParseError(err);
        // Match `emit doctor`: distinguish files that a syntax-only lenient repair can recover from
        // files with unrecoverable frontmatter, so status and doctor never disagree.
        const healable = parseMarkdownLenient(content) !== null;

        items.push({
          id: fallbackId,
          slug: syncState?.slug || 'invalid-frontmatter',
          title: fallbackTitle,
          status: sub === 'conflicts' ? 'draft' : sub,
          syncStatus: 'invalid',
          filePath: relPath,
          ...(entryLocale ? { locale: entryLocale } : {}),
          rev: formatRevForDisplay(syncState?.remoteRev),
          cached: Boolean(syncState),
          healable: healable || undefined,
          error: errorMsg,
        });
      }
    }

  // Sort items descending by filename (YYYYMMDD_ prefix / ULID) so newest articles appear first
  items.sort((a, b) => compareArticleFilenameDesc(a.filePath, b.filePath));

  const draftTermEntries = loadLocalTaxonomyTerms(workspaceRoot)
    .filter((t) => t.isDraft)
    .map((t) => ({
      taxonomy: t.taxonomy,
      locale: t.locale || 'ja',
      slug: t.slug,
      name: t.name,
      filePath: t.filePath ? path.relative(workspaceRoot, t.filePath).replace(/\\/g, '/') : '',
    }))
    .sort((a, b) => a.filePath.localeCompare(b.filePath));
  const draftCatCount = draftTermEntries.filter((t) => t.taxonomy === 'category').length;
  const draftTagCount = draftTermEntries.filter((t) => t.taxonomy === 'tag').length;

  const summary = {
    total: items.length,
    synced: items.filter((i) => i.syncStatus === 'synced').length,
    modified: items.filter((i) => i.syncStatus === 'modified').length,
    untracked: items.filter((i) => i.syncStatus === 'untracked').length,
    invalid: items.filter((i) => i.syncStatus === 'invalid').length,
    healableInvalid: items.filter((i) => i.syncStatus === 'invalid' && i.healable).length,
    conflicts: countQuarantinedCopies(workspaceRoot, collection),
    flags: {
      conflictPending: items.filter((i) => i.conflictPending).length,
      orphan: items.filter((i) => i.orphan).length,
      deletePending: items.filter((i) => i.deletePending).length,
      taxonomyApplyPending: items.filter((i) => i.taxonomyApplyPending).length,
      hasUnpublishedDraft: items.filter((i) => i.hasUnpublishedDraft).length,
    },
    ...(draftTermEntries.length > 0
      ? {
          draftTerms: {
            categories: draftCatCount,
            tags: draftTagCount,
            total: draftTermEntries.length,
            items: draftTermEntries,
          },
        }
      : {}),
  };

  return { items, summary };
}

export interface PushCandidateSelection {
  toPush: ArticleStatusItem[];
  skipped: Array<{
    slug: string;
    filePath: string;
    reason: 'conflict_pending' | 'delete_pending' | 'taxonomy_apply_pending';
  }>;
}

/**
 * Filters workspace status items into push-eligible articles and pending-flag skips.
 * Shared between `pushAll` (Layer 2) and CLI argument-less `emit push` (Layer 3).
 */
export function selectPushCandidates(status: WorkspaceStatusResult): PushCandidateSelection {
  const eligibleItems = status.items.filter(
    (i) => i.syncStatus === 'modified' || i.syncStatus === 'untracked',
  );
  const skipped: PushCandidateSelection['skipped'] = [];
  const toPush = eligibleItems.filter((i) => {
    if (i.deletePending) {
      skipped.push({ slug: i.slug, filePath: i.filePath, reason: 'delete_pending' });
      return false;
    }
    if (i.conflictPending) {
      skipped.push({ slug: i.slug, filePath: i.filePath, reason: 'conflict_pending' });
      return false;
    }
    if (i.taxonomyApplyPending) {
      skipped.push({ slug: i.slug, filePath: i.filePath, reason: 'taxonomy_apply_pending' });
      return false;
    }
    return true;
  });
  return { toPush, skipped };
}

export interface TranslationCoverageEntry {
  id: string;
  slug: string;
  title: string;
  locale: string;
  status: 'draft' | 'published';
  syncStatus: ArticleStatusItem['syncStatus'];
  filePath: string;
}

export interface TranslationCoverageGroup {
  translationGroup: string;
  locales: string[];
  articles: TranslationCoverageEntry[];
}

export interface TranslationCoverageResult {
  locales: string[];
  /** Total number of translation groups (summary-first; always returned). */
  groupCount: number;
  /** Groups that cover every known locale (summary-first; always returned). */
  completeGroups: number;
  /** Groups missing at least one known locale (summary-first; always returned). */
  incompleteGroups: number;
  /**
   * Full per-group article details. Opt-in only (v0.2.6 R1): the default payload is
   * summary-first so MCP responses stay small; pass `includeGroups: true` for the
   * pre-v0.2.6 detail shape.
   */
  groups?: TranslationCoverageGroup[];
  ungroupedCount: number;
  missingPairs: Array<{
    translationGroup: string;
    presentLocales: string[];
    missingLocales: string[];
  }>;
  /** True when `missingPairs` exceeded {@link MAX_COVERAGE_MISSING_PAIRS} and was truncated. */
  missingPairsTruncated?: boolean;
}

/** Cap for `missingPairs` entries in a single coverage result (mirrors the 30-item action-required cap). */
export const MAX_COVERAGE_MISSING_PAIRS = 30;

/**
 * Computes a 0-HTTP translation coverage matrix from local workspace status items.
 *
 * Summary-first (v0.2.6 R1): by default returns aggregate counts (`groupCount`,
 * `completeGroups`, `incompleteGroups`), `ungroupedCount`, and a capped `missingPairs`
 * list (`missingPairsTruncated` signals truncation). Full per-group article details are
 * opt-in via `options.includeGroups`.
 */
export function buildTranslationCoverage(
  items: ArticleStatusItem[],
  options?: { includeGroups?: boolean },
): TranslationCoverageResult {
  const localeSet = new Set<string>();
  const groupMap = new Map<string, TranslationCoverageEntry[]>();
  let ungroupedCount = 0;

  for (const item of items) {
    const loc = item.locale || 'ja';
    localeSet.add(loc);
    if (!item.translationGroup) {
      ungroupedCount++;
      continue;
    }
    const list = groupMap.get(item.translationGroup) || [];
    list.push({
      id: item.id,
      slug: item.slug,
      title: item.title,
      locale: loc,
      status: item.status,
      syncStatus: item.syncStatus,
      filePath: item.filePath,
    });
    groupMap.set(item.translationGroup, list);
  }

  const locales = Array.from(localeSet).sort((a, b) => a.localeCompare(b));
  const groups: TranslationCoverageGroup[] = [];
  const missingPairs: TranslationCoverageResult['missingPairs'] = [];
  let completeGroups = 0;
  let incompleteGroups = 0;

  for (const [translationGroup, articles] of Array.from(groupMap.entries()).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const presentLocales = Array.from(new Set(articles.map((a) => a.locale))).sort((a, b) =>
      a.localeCompare(b),
    );
    const presentSet = new Set(presentLocales);
    const missingLocales = locales.filter((l) => !presentSet.has(l));
    groups.push({
      translationGroup,
      locales: presentLocales,
      articles: articles.sort((a, b) => a.locale.localeCompare(b.locale)),
    });
    if (missingLocales.length > 0) {
      incompleteGroups++;
      missingPairs.push({ translationGroup, presentLocales, missingLocales });
    } else {
      completeGroups++;
    }
  }

  const missingPairsTruncated = missingPairs.length > MAX_COVERAGE_MISSING_PAIRS;

  return {
    locales,
    groupCount: groups.length,
    completeGroups,
    incompleteGroups,
    ...(options?.includeGroups ? { groups } : {}),
    ungroupedCount,
    missingPairs: missingPairs.slice(0, MAX_COVERAGE_MISSING_PAIRS),
    ...(missingPairsTruncated ? { missingPairsTruncated: true } : {}),
  };
}

export interface SameUlidSiblingWarning {
  id: string;
  filePath: string;
  siblingPath: string;
  message: string;
}

/**
 * Detects `invalid` or `untracked` `.md` files whose ULID matches another article in the same
 * collection (e.g. an editor typo file created alongside a canonical article).
 */
export function findSameUlidSiblingWarnings(
  items: ArticleStatusItem[],
  targetIds?: string[],
): SameUlidSiblingWarning[] {
  const targetSet = targetIds ? new Set(targetIds.map((id) => id.trim())) : null;
  const byId = new Map<string, ArticleStatusItem[]>();
  for (const item of items) {
    if (!item.id || item.id === 'unknown') continue;
    const list = byId.get(item.id) || [];
    list.push(item);
    byId.set(item.id, list);
  }

  const warnings: SameUlidSiblingWarning[] = [];
  const seenFiles = new Set<string>();

  for (const item of items) {
    if (item.syncStatus !== 'invalid' && item.syncStatus !== 'untracked') continue;
    if (!item.id || item.id === 'unknown') continue;
    if (targetSet && !targetSet.has(item.id)) continue;

    const candidates = (byId.get(item.id) || []).filter(
      (other) => other.filePath !== item.filePath,
    );
    if (candidates.length === 0) continue;

    // Prefer synced/modified canonical siblings in the same directory
    const itemDir = path.dirname(item.filePath);
    const sibling =
      candidates.find(
        (c) =>
          (c.syncStatus === 'synced' || c.syncStatus === 'modified') &&
          path.dirname(c.filePath) === itemDir,
      ) ??
      candidates.find((c) => c.syncStatus === 'synced' || c.syncStatus === 'modified') ??
      candidates[0]!;

    if (seenFiles.has(item.filePath)) continue;
    seenFiles.add(item.filePath);

    warnings.push({
      id: item.id,
      filePath: item.filePath,
      siblingPath: sibling.filePath,
      message: `[SAME_ULID_SIBLING] ${item.syncStatus} file "${item.filePath}" shares ULID ${item.id} with "${sibling.filePath}" (possible editor path typo; review or remove).`,
    });
  }

  return warnings;
}
