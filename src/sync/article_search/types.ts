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
import { SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT } from '../../utils/search-options.js';

export const ARTICLE_SEARCH_DEFAULT_LIMIT = SEARCH_DEFAULT_LIMIT;
export const ARTICLE_SEARCH_MAX_LIMIT = SEARCH_MAX_LIMIT;

export interface ArticleSearchSnapshotInfo {
  capturedAt: string;
  ageDays: number;
  stale: boolean;
  articleCount: number;
}

export interface ArticleSearchHit {
  id: string;
  slug: string | null;
  title: string;
  collection?: string;
  status?: string;
  locale?: string;
  translationGroup?: string;
  snippet?: string;
  createdAt?: string;
  publishedAt?: string | null;
  updatedAt?: string;
  isLocal: boolean;
  localPath: string | null;
  quarantined?: boolean;
  fromSnapshot?: boolean;
  bodyUnverified?: boolean;
  /** True when date/status were filled from the local snapshot catalog (FTS returns neither). */
  enrichedFromSnapshot?: boolean;
  /** True when enrichment could not be rev-verified against the live remote revision. */
  enrichmentStale?: boolean;
  /** Verified Markdown body included when `showBody: true` and `!bodyUnverified`. */
  body?: string;
  /** True when `body` exceeded `maxBodyChars` and was truncated. */
  bodyTruncated?: boolean;
  /** Present locales in the article's translation group (populated by `missingLocale`). */
  presentLocales?: string[];
  score?: number;
  matchedOn: Array<'id' | 'title' | 'slug' | 'excerpt' | 'body' | 'tag' | 'category' | 'recency'>;
}

export interface ArticleSearchFacets {
  byCategory: Record<string, number>;
  byPresentLocales: Record<string, number>;
  byYear: Record<string, number>;
  byStatus: Record<string, number>;
}

export interface ArticleSearchResult {
  hits: ArticleSearchHit[];
  searchMode: 'local' | 'fts';
  scannedCount: number;
  totalCount: number | null;
  walkComplete: boolean;
  truncated: boolean;
  normalizedQuery: string;
  taxonomyFetchCount: number;
  taxonomyCacheHitCount: number;
  fallbackReason?: string;
  snapshot?: ArticleSearchSnapshotInfo;
  snapshotEnrichedCount?: number;
  facets?: ArticleSearchFacets;
}

export interface ArticleSearchOptions {
  id?: string;
  query?: string;
  tag?: string;
  category?: string;
  status?: 'draft' | 'published';
  slug?: string;
  locale?: string;
  missingLocale?: string;
  ungrouped?: boolean;
  translationGroup?: string;
  since?: string;
  until?: string;
  dateField?: 'publishedAt' | 'updatedAt' | 'createdAt';
  /** When true, query remote EmDash FTS endpoint directly (keyword-only, no filters). */
  live?: boolean;
  /** Include verified Markdown body on returned hits (0-HTTP, default mode only). */
  showBody?: boolean;
  /** Write bodies to `.emit/queries/bodies/<id>.md` instead of inlining (raises showBody limit to 10/max 20). */
  bodyOut?: boolean;
  /** Max body characters per hit when `showBody` is true (default 8000, max 32000). */
  maxBodyChars?: number;
  /** Compute 0-HTTP pre-limit facet counts (`byCategory`, `byPresentLocales`, `byYear`, `byStatus`). */
  facets?: boolean;
  limit?: number;
  collection?: string;
  origin: string;
  token?: string;
  fetchFn?: typeof fetch;
  workspaceRoot: string;
  cache?: CacheDatabase;
  includeConflicts?: boolean;
}
