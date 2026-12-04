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
import { readTaxonomyDir } from '../taxonomies.js';
import { parseMarkdownLenient } from '../../utils/frontmatter.js';
import { isSnapshotStale, snapshotAgeDays } from '../../utils/snapshot-freshness.js';
import { resolveSearchDateBoundaries } from '../../utils/search-date.js';
import { clampSearchLimit } from '../../utils/search-options.js';
import { discoverLocalCollections } from '../../utils/workspace.js';
import { iterAllWorkspaceArticles } from '../workspace/index.js';
import {
  taxonomyTermFilterAliases,
  taxonomyTermMatchesFilter,
  type TaxonomyTermAliases,
} from '../../utils/taxonomy-term-match.js';
import {
  inArticleDateRange,
  matchesArticleKeyword,
  parseArticleDates,
  resolveArticleDateField,
} from './query.js';
import {
  type ArticleSearchFacets,
  type ArticleSearchHit,
  type ArticleSearchOptions,
  type ArticleSearchResult,
} from './types.js';

function toArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * Reads local taxonomy definitions (`categories/` or `tags/` YAML) so a filter typed in one spelling can
 * resolve the others. A missing directory simply yields no definitions — matching then falls back to the
 * filter's own raw and decoded spellings, which still covers ASCII terms and already-decoded frontmatter.
 *
 * `readTaxonomyDir()` is the single source of truth for these files across the repository (it also decodes
 * legacy percent-encoded slugs into `slug` while preserving the raw value in `canonicalSlug`), so both the
 * local and remote search paths share one reader rather than re-implementing YAML parsing.
 */
export function readTaxonomyAliases(
  workspaceRoot: string,
  dirName: 'categories' | 'tags',
): TaxonomyTermAliases[] {
  return readTaxonomyDir(path.join(workspaceRoot, dirName)).map((item) => ({
    slug: item.slug,
    canonicalSlug: item.canonicalSlug,
    name: item.name,
  }));
}

/**
 * Searches local markdown articles in the workspace without any network communication.
 * Scans `content/<collection>/<locale>/{draft,published}/`.
 * `content/<collection>/conflicts/` is excluded by default; when `includeConflicts` is true, hits are flagged quarantined.
 */
export function searchLocalArticles(options: ArticleSearchOptions): ArticleSearchResult {
  const root = options.workspaceRoot;
  const requestedCollection = options.collection?.trim();
  const targetCollections =
    requestedCollection && requestedCollection !== 'all'
      ? [requestedCollection]
      : discoverLocalCollections(root);

  const { sinceBoundary, untilBoundary } = resolveSearchDateBoundaries({
    since: options.since,
    until: options.until,
  });

  const trimmedQuery = options.query?.trim();
  const normalizedQuery = trimmedQuery ? trimmedQuery.toLowerCase() : '';
  const normalizedId = options.id?.trim().toUpperCase();
  const normalizedSlug = options.slug?.trim().toLowerCase();
  const normalizedLocale = options.locale?.trim().toLowerCase();
  const normalizedMissingLocale = options.missingLocale?.trim().toLowerCase();
  const ungroupedOnly = Boolean(options.ungrouped);
  const showBody = Boolean(options.showBody);
  const bodyOut = Boolean(options.bodyOut);
  const wantFacets = Boolean(options.facets);
  const maxBodyChars = Math.min(32_000, Math.max(200, Math.floor(options.maxBodyChars ?? 8000)));
  const normalizedTranslationGroup = options.translationGroup?.trim().toUpperCase();
  const normalizedTag = options.tag?.trim().toLowerCase();
  const normalizedCategory = options.category?.trim().toLowerCase();

  // A taxonomy filter typed in decoded spelling (`カメラレビュー`) must still match a frontmatter that
  // carries the canonical percent-encoded slug, and vice versa. Local definitions bridge the two spellings
  // when they exist; without them both raw and decoded forms of the filter are still tried.
  const categoryDefinitions = normalizedCategory
    ? readTaxonomyAliases(options.workspaceRoot, 'categories')
    : [];
  const tagDefinitions = normalizedTag ? readTaxonomyAliases(options.workspaceRoot, 'tags') : [];
  const categoryFilterAliases = normalizedCategory
    ? taxonomyTermFilterAliases(normalizedCategory, categoryDefinitions).map((alias) =>
        alias.toLowerCase(),
      )
    : [];
  const tagFilterAliases = normalizedTag
    ? taxonomyTermFilterAliases(normalizedTag, tagDefinitions).map((alias) => alias.toLowerCase())
    : [];

  const limit =
    showBody && !normalizedId
      ? bodyOut
        ? Math.min(Math.max(1, Math.floor(options.limit ?? 10)), 20)
        : Math.min(Math.max(1, Math.floor(options.limit ?? 3)), 5)
      : clampSearchLimit(options.limit);

  const snapshotMetas = options.cache
    ? targetCollections
        .map((col) => options.cache!.getSnapshotMeta(col))
        .filter((m): m is NonNullable<typeof m> => m !== null)
    : [];
  const snapshotMeta =
    snapshotMetas.length > 0
      ? {
          collection: targetCollections.join(','),
          capturedAt: Math.max(...snapshotMetas.map((m) => m.capturedAt)),
          articleCount: snapshotMetas.reduce((sum, m) => sum + m.articleCount, 0),
          mediaCount: snapshotMetas[0]!.mediaCount,
        }
      : null;
  const snapshotRows =
    snapshotMetas.length > 0 && options.cache
      ? targetCollections.flatMap((col) => options.cache!.listSnapshotArticles(col))
      : [];

  // Pass 1 (when missingLocale or facets is set): build unified local + snapshot translation-group locale map
  const groupLocalesMap = new Map<string, Set<string>>();
  if (normalizedMissingLocale || wantFacets) {
    const groupSeenDiskIds = new Set<string>();
    for (const { fullPath } of iterAllWorkspaceArticles(root, targetCollections, {
      statuses: ['published', 'draft'],
    })) {
      let content: string;
      try {
        content = fs.readFileSync(fullPath, 'utf8');
      } catch {
        continue;
      }
      const parsed = parseMarkdownLenient(content, fullPath);
      if (!parsed) continue;
      const fm = (parsed.frontmatter || {}) as unknown as Record<string, unknown>;
      const id = String(fm.id || '').trim();
      if (id) groupSeenDiskIds.add(id);
      const tg =
        typeof fm.translationGroup === 'string' && fm.translationGroup.trim()
          ? fm.translationGroup.trim().toUpperCase()
          : undefined;
      if (!tg) continue;
      const loc = (
        typeof fm.locale === 'string' && fm.locale.trim() ? fm.locale.trim() : 'ja'
      ).toLowerCase();
      let set = groupLocalesMap.get(tg);
      if (!set) {
        set = new Set<string>();
        groupLocalesMap.set(tg, set);
      }
      set.add(loc);
    }
    for (const row of snapshotRows) {
      if (groupSeenDiskIds.has(row.id)) continue;
      const tg = row.translationGroup?.trim().toUpperCase();
      if (!tg) continue;
      const loc = (row.locale?.trim() || 'ja').toLowerCase();
      let set = groupLocalesMap.get(tg);
      if (!set) {
        set = new Set<string>();
        groupLocalesMap.set(tg, set);
      }
      set.add(loc);
    }
  }

  const evaluateMissingLocale = (
    articleLocale: string | undefined,
    translationGroup: string | undefined,
  ): { include: boolean; presentLocales?: string[] } => {
    if (!normalizedMissingLocale) return { include: true };
    const ownLocale = (articleLocale?.trim() || 'ja').toLowerCase();
    if (ownLocale === normalizedMissingLocale) return { include: false };
    if (translationGroup) {
      const present = groupLocalesMap.get(translationGroup.toUpperCase()) ?? new Set([ownLocale]);
      if (present.has(normalizedMissingLocale)) return { include: false };
      return { include: true, presentLocales: Array.from(present).sort() };
    }
    return { include: true, presentLocales: [ownLocale] };
  };

  const sliceBodyForHit = (
    rawBody: string | undefined,
  ): { body?: string; bodyTruncated?: boolean } => {
    if (!showBody || rawBody === undefined) return {};
    if (rawBody.length > maxBodyChars) {
      return { body: rawBody.slice(0, maxBodyChars), bodyTruncated: true };
    }
    return { body: rawBody };
  };

  const statuses: Array<'draft' | 'published' | 'conflicts'> = options.includeConflicts
    ? ['published', 'draft', 'conflicts']
    : ['published', 'draft'];

  const hits: ArticleSearchHit[] = [];
  const facetEntries: Array<{
    categories: string[];
    presentKey: string;
    year: string;
    status: string;
  }> = [];
  const recordFacet = (
    categories: string[],
    articleLocale: string | undefined,
    translationGroup: string | undefined,
    publishedAt: string | null | undefined,
    createdAt: string | undefined,
    status: string,
  ): void => {
    if (!wantFacets) return;
    const ownLoc = (articleLocale?.trim() || 'ja').toLowerCase();
    let presentKey = 'ungrouped';
    if (translationGroup) {
      const set = groupLocalesMap.get(translationGroup.toUpperCase()) ?? new Set([ownLoc]);
      presentKey = Array.from(set).sort().join(',');
    } else if (articleLocale?.trim()) {
      presentKey = ownLoc;
    }
    const dateStr = publishedAt || createdAt;
    const year = dateStr && /^\d{4}/.test(dateStr) ? dateStr.slice(0, 4) : 'undated';
    facetEntries.push({
      categories,
      presentKey,
      year,
      status: status || 'unknown',
    });
  };
  const seenDiskIds = new Set<string>();
  let scannedCount = 0;

  for (const {
    relPath,
    fullPath,
    fileName: file,
    status,
    collection: entryCollection,
  } of iterAllWorkspaceArticles(root, targetCollections, { statuses })) {
    const isConflict = status === 'conflicts';
    const defaultStatus = isConflict ? 'draft' : status;

    scannedCount++;

    let content: string;
    try {
      content = fs.readFileSync(fullPath, 'utf8');
    } catch {
      continue;
    }

    const parsed = parseMarkdownLenient(content, fullPath);
    if (!parsed) {
      continue;
    }
    const fm = (parsed.frontmatter || {}) as unknown as Record<string, unknown>;
    const bodyText = parsed.body;

    const articleId = String(fm.id || '').trim();
    if (articleId) {
      seenDiskIds.add(articleId);
    }
    const articleSlug = String(fm.slug || '').trim();
    const articleTitle = String(fm.title || file.replace(/\.md$/, '')).trim();
    const articleStatus = String(fm.status || defaultStatus)
      .trim()
      .toLowerCase();
    const articleLocale =
      typeof fm.locale === 'string' && fm.locale.trim() ? fm.locale.trim() : undefined;
    const articleTranslationGroup =
      typeof fm.translationGroup === 'string' && fm.translationGroup.trim()
        ? fm.translationGroup.trim()
        : undefined;

    // ID filter
    if (normalizedId && articleId.toUpperCase() !== normalizedId) {
      continue;
    }

    // Status filter
    if (options.status && articleStatus !== options.status.toLowerCase()) {
      continue;
    }

    // Locale filter
    if (normalizedLocale && (articleLocale || '').toLowerCase() !== normalizedLocale) {
      continue;
    }

    // Ungrouped filter
    if (ungroupedOnly && articleTranslationGroup) {
      continue;
    }

    // Missing translation locale filter
    const missingCheck = evaluateMissingLocale(articleLocale, articleTranslationGroup);
    if (!missingCheck.include) {
      continue;
    }

    // Translation group filter
    if (
      normalizedTranslationGroup &&
      articleTranslationGroup?.toUpperCase() !== normalizedTranslationGroup
    ) {
      continue;
    }

    // Slug filter
    if (normalizedSlug) {
      if (!articleSlug.toLowerCase().includes(normalizedSlug)) {
        continue;
      }
    }

    // Date range filter
    const dates = parseArticleDates({
      ...fm,
      createdAt: fm.createdAt,
      publishedAt: fm.publishedAt,
    });
    const dateToCompare = resolveArticleDateField(dates, articleStatus, options.dateField);
    if (!inArticleDateRange(dateToCompare, sinceBoundary, untilBoundary)) {
      continue;
    }

    // Taxonomy filters — terms live under the frontmatter's `taxonomies:` map, never at the top level.
    const frontmatterTaxonomies = (
      fm.taxonomies && typeof fm.taxonomies === 'object' ? fm.taxonomies : {}
    ) as Record<string, unknown>;
    const categories = toArray(frontmatterTaxonomies.categories).map((c) =>
      String(c).toLowerCase(),
    );
    if (
      normalizedCategory &&
      !categories.some((c) => taxonomyTermMatchesFilter(c, categoryFilterAliases))
    ) {
      continue;
    }

    const tags = toArray(frontmatterTaxonomies.tags).map((t) => String(t).toLowerCase());
    if (normalizedTag && !tags.some((t) => taxonomyTermMatchesFilter(t, tagFilterAliases))) {
      continue;
    }

    // Keyword match
    const matchedOn: Array<
      'id' | 'title' | 'slug' | 'excerpt' | 'body' | 'tag' | 'category' | 'recency'
    > = [];

    if (normalizedQuery) {
      const textMatches = matchesArticleKeyword(
        {
          title: articleTitle,
          slug: articleSlug,
          excerpt: typeof fm.excerpt === 'string' ? fm.excerpt : undefined,
          body: bodyText,
        },
        normalizedQuery,
      );
      matchedOn.push(...textMatches);

      const queryTermAliases = taxonomyTermFilterAliases(normalizedQuery);
      if (categories.some((c) => taxonomyTermMatchesFilter(c, queryTermAliases))) {
        matchedOn.push('category');
      }
      if (tags.some((t) => taxonomyTermMatchesFilter(t, queryTermAliases))) {
        matchedOn.push('tag');
      }

      if (matchedOn.length === 0) {
        continue;
      }
    } else {
      matchedOn.push(normalizedId ? 'id' : 'recency');
    }

    recordFacet(
      categories,
      articleLocale,
      articleTranslationGroup,
      dates.publishedAt,
      dates.createdAt,
      articleStatus,
    );
    hits.push({
      id: articleId,
      slug: articleSlug || null,
      title: articleTitle,
      collection: entryCollection,
      status: articleStatus,
      ...(articleLocale ? { locale: articleLocale } : {}),
      ...(articleTranslationGroup ? { translationGroup: articleTranslationGroup } : {}),
      ...(missingCheck.presentLocales ? { presentLocales: missingCheck.presentLocales } : {}),
      ...sliceBodyForHit(bodyText),
      createdAt: dates.createdAt,
      publishedAt: dates.publishedAt,
      updatedAt: dates.updatedAt,
      isLocal: true,
      localPath: relPath,
      quarantined: isConflict,
      matchedOn,
    });
  }

  let snapshotInfo: ArticleSearchResult['snapshot'];
  if (snapshotMeta && options.cache) {
    const ageDays = snapshotAgeDays(snapshotMeta.capturedAt);
    snapshotInfo = {
      capturedAt: new Date(snapshotMeta.capturedAt).toISOString(),
      ageDays,
      stale: isSnapshotStale(snapshotMeta.capturedAt),
      articleCount: snapshotMeta.articleCount,
    };

    for (const row of snapshotRows) {
      if (seenDiskIds.has(row.id)) {
        continue;
      }

      scannedCount++;

      if (normalizedId && row.id.toUpperCase() !== normalizedId) {
        continue;
      }

      const rowStatus = row.status.toLowerCase();
      if (options.status && rowStatus !== options.status.toLowerCase()) {
        continue;
      }

      const rowLocale = row.locale?.trim() || undefined;
      if (normalizedLocale && (rowLocale || '').toLowerCase() !== normalizedLocale) {
        continue;
      }

      const rowTranslationGroup = row.translationGroup?.trim() || undefined;
      if (ungroupedOnly && rowTranslationGroup) {
        continue;
      }

      const missingCheck = evaluateMissingLocale(rowLocale, rowTranslationGroup);
      if (!missingCheck.include) {
        continue;
      }

      if (
        normalizedTranslationGroup &&
        rowTranslationGroup?.toUpperCase() !== normalizedTranslationGroup
      ) {
        continue;
      }

      const rowSlug = (row.slug || '').trim();
      if (normalizedSlug && !rowSlug.toLowerCase().includes(normalizedSlug)) {
        continue;
      }

      const dates = parseArticleDates({
        createdAt: row.createdAt ?? undefined,
        publishedAt: row.publishedAt ?? undefined,
        updatedAt: row.updatedAt ?? undefined,
      });
      const dateToCompare = resolveArticleDateField(dates, rowStatus, options.dateField);
      if (!inArticleDateRange(dateToCompare, sinceBoundary, untilBoundary)) {
        continue;
      }

      const categories = parseJsonStringArray(row.categoriesJson).map((c) => c.toLowerCase());
      if (
        normalizedCategory &&
        !categories.some((c) => taxonomyTermMatchesFilter(c, categoryFilterAliases))
      ) {
        continue;
      }

      const tags = parseJsonStringArray(row.tagsJson).map((t) => t.toLowerCase());
      if (normalizedTag && !tags.some((t) => taxonomyTermMatchesFilter(t, tagFilterAliases))) {
        continue;
      }

      const matchedOn: Array<
        'id' | 'title' | 'slug' | 'excerpt' | 'body' | 'tag' | 'category' | 'recency'
      > = [];

      if (normalizedQuery) {
        const textMatches = matchesArticleKeyword(
          {
            title: row.title,
            slug: rowSlug,
            excerpt: row.excerpt ?? undefined,
            // Case 5 (`list-stale`) carries stale creation-time body from the list API; exclude it
            // from keyword body search to avoid false hits/misses on outdated content.
            body: row.bodySource === 'list-stale' ? undefined : (row.bodyMarkdown ?? undefined),
          },
          normalizedQuery,
        );
        matchedOn.push(...textMatches);

        const queryTermAliases = taxonomyTermFilterAliases(normalizedQuery);
        if (categories.some((c) => taxonomyTermMatchesFilter(c, queryTermAliases))) {
          matchedOn.push('category');
        }
        if (tags.some((t) => taxonomyTermMatchesFilter(t, queryTermAliases))) {
          matchedOn.push('tag');
        }

        if (matchedOn.length === 0) {
          continue;
        }
      } else {
        matchedOn.push(normalizedId ? 'id' : 'recency');
      }

      const isUnverifiedBody = row.bodySource === 'list-stale';
      recordFacet(
        categories,
        rowLocale,
        rowTranslationGroup,
        dates.publishedAt,
        dates.createdAt,
        rowStatus,
      );
      hits.push({
        id: row.id,
        slug: rowSlug || null,
        title: row.title || row.id,
        collection: row.collection,
        status: rowStatus,
        ...(rowLocale ? { locale: rowLocale } : {}),
        ...(rowTranslationGroup ? { translationGroup: rowTranslationGroup } : {}),
        ...(missingCheck.presentLocales ? { presentLocales: missingCheck.presentLocales } : {}),
        ...(!isUnverifiedBody ? sliceBodyForHit(row.bodyMarkdown ?? undefined) : {}),
        createdAt: dates.createdAt,
        publishedAt: dates.publishedAt,
        updatedAt: dates.updatedAt,
        isLocal: false,
        localPath: null,
        fromSnapshot: true,
        ...(isUnverifiedBody ? { bodyUnverified: true } : {}),
        matchedOn,
      });
    }
  }

  // Sort newest first by dateToCompare
  hits.sort((a, b) => {
    const da = a.publishedAt || a.createdAt || '';
    const db = b.publishedAt || b.createdAt || '';
    return db.localeCompare(da);
  });

  const truncated = hits.length > limit;
  const slicedHits = hits.slice(0, limit);

  let facets: ArticleSearchFacets | undefined;
  if (wantFacets) {
    const byCategoryRaw: Record<string, number> = {};
    const byPresentLocales: Record<string, number> = {};
    const byYear: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    for (const entry of facetEntries) {
      for (const c of entry.categories) {
        if (c) byCategoryRaw[c] = (byCategoryRaw[c] || 0) + 1;
      }
      byPresentLocales[entry.presentKey] = (byPresentLocales[entry.presentKey] || 0) + 1;
      byYear[entry.year] = (byYear[entry.year] || 0) + 1;
      byStatus[entry.status] = (byStatus[entry.status] || 0) + 1;
    }
    const byCategory: Record<string, number> = {};
    for (const [k, v] of Object.entries(byCategoryRaw)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 20)) {
      byCategory[k] = v;
    }
    facets = { byCategory, byPresentLocales, byYear, byStatus };
  }

  return {
    hits: slicedHits,
    searchMode: 'local',
    scannedCount,
    totalCount: hits.length,
    walkComplete: true,
    truncated,
    normalizedQuery,
    taxonomyFetchCount: 0,
    taxonomyCacheHitCount: 0,
    ...(snapshotInfo ? { snapshot: snapshotInfo } : {}),
    ...(facets ? { facets } : {}),
  };
}
