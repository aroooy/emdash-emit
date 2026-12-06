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
import { ApiError } from '../../client/error.js';
import type { CacheDatabase } from '../../db/cache.js';
import { isSnapshotStale, snapshotAgeDays } from '../../utils/snapshot-freshness.js';
import { resolveSearchDateBoundaries } from '../../utils/search-date.js';
import { clampSearchLimit } from '../../utils/search-options.js';
import { storageKeyToMarkdownRef } from '../../utils/naming.js';
import { iterWorkspaceArticles } from '../workspace/index.js';
import { collectArticleStorageKeys, collectArticleReferencedMediaIds } from './body_scan.js';
import { DEFAULT_COLLECTION } from '../../utils/config.js';
import { discoverLocalCollections } from '../../utils/workspace.js';
import type {
  LocalMirrorIndex,
  MediaSearchHit,
  MediaSearchResult,
  MediaSearchSnapshotInfo,
  MediaSearchSort,
} from './types.js';

/**
 * Offline search over the mirrors this workspace already holds (plus the cached metadata
 * snapshot in `cache.db`, when present and `mirroredOnly` is not set).
 *
 * Issues zero HTTP requests and works on a plane. Coverage is still bounded to local mirrors
 * and the cached snapshot timestamp, so callers must frame the output as local-only rather than
 * live library truth.
 */
export function searchLocalMirrorMedia(options: {
  query?: string;
  since?: string;
  until?: string;
  limit?: number;
  mirrorIndex: LocalMirrorIndex;
  cache?: CacheDatabase;
  mirroredOnly?: boolean;
  facets?: boolean;
  sort?: MediaSearchSort;
  unusedOnly?: boolean;
  workspaceRoot?: string;
}): MediaSearchResult {
  const { sinceBoundary, untilBoundary } = resolveSearchDateBoundaries({
    since: options.since,
    until: options.until,
  });

  const trimmed = options.query?.trim();
  if (
    trimmed !== undefined &&
    !trimmed &&
    sinceBoundary === null &&
    untilBoundary === null &&
    !options.unusedOnly
  ) {
    throw new ApiError({
      message: 'A non-empty search query is required.',
      code: 'MEDIA_SEARCH_QUERY_REQUIRED',
      status: 400,
      suggestion: 'Provide a search keyword (filename, alt text, caption, or storageKey).',
    });
  }
  const normalizedQuery = trimmed ? trimmed.toLowerCase() : '';

  const limit = clampSearchLimit(options.limit);
  const wantFacets = Boolean(options.facets);
  const wantSort = options.sort;
  const wantUnusedOnly = Boolean(options.unusedOnly);

  let usedMediaIds: Set<string> | undefined;
  let usedStorageKeys: Set<string> | undefined;
  let articleSnapshotStatus: 'fresh' | 'stale' | 'missing' | undefined;
  let unusedCoverageWarning: string | undefined;

  if (wantUnusedOnly) {
    usedMediaIds = new Set<string>();
    usedStorageKeys = new Set<string>();
    const collections = options.workspaceRoot
      ? discoverLocalCollections(options.workspaceRoot, { defaultCollection: DEFAULT_COLLECTION })
      : [DEFAULT_COLLECTION];
    if (options.workspaceRoot) {
      for (const col of collections) {
        for (const art of iterWorkspaceArticles(options.workspaceRoot, col)) {
          try {
            const content = fs.readFileSync(art.fullPath, 'utf8');
            for (const id of collectArticleReferencedMediaIds(content)) usedMediaIds.add(id);
            for (const desc of collectArticleStorageKeys(content)) {
              usedStorageKeys.add(desc.storageKey);
            }
          } catch {
            // Ignore unreadable file
          }
        }
      }
    }
    const latestSnap = options.cache?.getLatestSnapshotMeta() ?? null;
    if (!latestSnap) {
      articleSnapshotStatus = 'missing';
      unusedCoverageWarning =
        'Unreferenced within local articles only (article snapshot is missing; run "emit snapshot" before deleting any asset).';
    } else if (isSnapshotStale(latestSnap.capturedAt)) {
      articleSnapshotStatus = 'stale';
      unusedCoverageWarning =
        'Unreferenced within local articles + stale snapshot only (run "emit snapshot" to refresh before deleting any asset).';
    } else {
      articleSnapshotStatus = 'fresh';
    }
    if (options.cache && latestSnap) {
      const snapCollections = new Set([latestSnap.collection, ...collections]);
      for (const col of snapCollections) {
        for (const row of options.cache.listSnapshotArticles(col)) {
          if (row.featuredImage) {
            for (const id of collectArticleReferencedMediaIds(
              `featuredImage: ${row.featuredImage}`,
            )) {
              usedMediaIds.add(id);
            }
          }
          for (const desc of collectArticleStorageKeys(row.bodyMarkdown)) {
            usedStorageKeys.add(desc.storageKey);
          }
        }
      }
    }
  }
  const byMimeType: Record<string, number> = {};
  const byMirrored = { mirrored: 0, snapshotOnly: 0 };
  const byYear: Record<string, number> = {};
  const recordMediaFacet = (
    mimeType: string | null | undefined,
    mirrored: boolean,
    createdAt: string | null | undefined,
  ): void => {
    if (!wantFacets) return;
    const mime = mimeType?.trim() || 'unknown';
    byMimeType[mime] = (byMimeType[mime] || 0) + 1;
    if (mirrored) byMirrored.mirrored += 1;
    else byMirrored.snapshotOnly += 1;
    const year = createdAt && /^\d{4}/.test(createdAt) ? createdAt.slice(0, 4) : 'undated';
    byYear[year] = (byYear[year] || 0) + 1;
  };

  const index = options.mirrorIndex;
  const hits: MediaSearchHit[] = [];
  let matchCount = 0;
  const seenMediaIds = new Set<string>();
  const seenStorageKeys = new Set<string>();

  for (const entry of index.values()) {
    seenMediaIds.add(entry.mediaId);
    seenStorageKeys.add(entry.storageKey);

    // Mirrors carry no reliable creation stamp unless the companion recorded one; an unknown stamp cannot be
    // placed inside a requested range, so a date-narrowed search skips it rather than guessing.
    if (sinceBoundary !== null || untilBoundary !== null) {
      if (!entry.createdAt) continue;
      const instant = Date.parse(entry.createdAt);
      if (!Number.isFinite(instant)) continue;
      if (sinceBoundary !== null && instant < sinceBoundary) continue;
      if (untilBoundary !== null && instant >= untilBoundary) continue;
    }

    const stem = entry.localPath ? path.basename(entry.localPath).replace(/\.[^.]+$/, '') : '';
    const matchedOn: Array<'filename' | 'alt' | 'caption' | 'storageKey' | 'mirrorStem'> = [];
    if (!normalizedQuery) {
      matchedOn.push('mirrorStem');
    }
    if (entry.filename && entry.filename.toLowerCase().includes(normalizedQuery)) {
      matchedOn.push('filename');
    }
    if (entry.alt && entry.alt.toLowerCase().includes(normalizedQuery)) {
      matchedOn.push('alt');
    }
    if (entry.caption && entry.caption.toLowerCase().includes(normalizedQuery)) {
      matchedOn.push('caption');
    }
    if (entry.storageKey.toLowerCase().includes(normalizedQuery)) {
      matchedOn.push('storageKey');
    }
    if (stem && stem.toLowerCase().includes(normalizedQuery) && !matchedOn.includes('storageKey')) {
      matchedOn.push('mirrorStem');
    }
    if (matchedOn.length === 0) continue;
    if (
      wantUnusedOnly &&
      (usedMediaIds?.has(entry.mediaId.toUpperCase()) || usedStorageKeys?.has(entry.storageKey))
    ) {
      continue;
    }

    matchCount++;
    recordMediaFacet(null, true, entry.createdAt);
    if (!wantSort && hits.length >= limit) continue;

    hits.push({
      mediaId: entry.mediaId,
      storageKey: entry.storageKey,
      filename: entry.filename,
      mimeType: null,
      size: null,
      alt: entry.alt,
      caption: entry.caption,
      createdAt: entry.createdAt ?? undefined,
      mirrored: true,
      localPath: entry.localPath,
      matchedOn,
    });
  }

  let snapshotInfo: MediaSearchSnapshotInfo | undefined;
  let snapshotOnlyCount = 0;

  // EmDash's media library is site-wide (collection-independent), so read the latest snapshot meta
  // regardless of which collection captured it.
  const snapshotMeta = options.cache?.getLatestSnapshotMeta() ?? null;
  if (snapshotMeta && !options.mirroredOnly && options.cache) {
    const ageDays = snapshotAgeDays(snapshotMeta.capturedAt);
    snapshotInfo = {
      capturedAt: new Date(snapshotMeta.capturedAt).toISOString(),
      ageDays: Number.isFinite(ageDays) ? ageDays : 0,
      stale: isSnapshotStale(snapshotMeta.capturedAt),
      mediaCount: snapshotMeta.mediaCount,
    };

    const snapshotRows = options.cache.listSnapshotMedia();
    for (const row of snapshotRows) {
      if (seenMediaIds.has(row.mediaId)) continue;
      if (row.storageKey && seenStorageKeys.has(row.storageKey)) continue;
      snapshotOnlyCount++;

      if (sinceBoundary !== null || untilBoundary !== null) {
        if (!row.createdAt) continue;
        const instant = Date.parse(row.createdAt);
        if (!Number.isFinite(instant)) continue;
        if (sinceBoundary !== null && instant < sinceBoundary) continue;
        if (untilBoundary !== null && instant >= untilBoundary) continue;
      }

      const stem = row.storageKey ? storageKeyToMarkdownRef(row.storageKey) : '';
      const matchedOn: Array<'filename' | 'alt' | 'caption' | 'storageKey' | 'mirrorStem'> = [];
      if (!normalizedQuery) {
        matchedOn.push(row.storageKey ? 'storageKey' : 'filename');
      } else {
        if (row.filename && row.filename.toLowerCase().includes(normalizedQuery)) {
          matchedOn.push('filename');
        }
        if (row.alt && row.alt.toLowerCase().includes(normalizedQuery)) {
          matchedOn.push('alt');
        }
        if (row.caption && row.caption.toLowerCase().includes(normalizedQuery)) {
          matchedOn.push('caption');
        }
        if (row.storageKey && row.storageKey.toLowerCase().includes(normalizedQuery)) {
          matchedOn.push('storageKey');
        }
        if (
          stem &&
          stem.toLowerCase().includes(normalizedQuery) &&
          !matchedOn.includes('storageKey')
        ) {
          matchedOn.push('mirrorStem');
        }
      }
      if (matchedOn.length === 0) continue;
      if (
        wantUnusedOnly &&
        (usedMediaIds?.has(row.mediaId.toUpperCase()) ||
          (row.storageKey ? usedStorageKeys?.has(row.storageKey) : false))
      ) {
        continue;
      }

      matchCount++;
      recordMediaFacet(row.mimeType, false, row.createdAt);
      if (!wantSort && hits.length >= limit) continue;

      hits.push({
        mediaId: row.mediaId,
        storageKey: row.storageKey ?? null,
        filename: row.filename ?? null,
        mimeType: row.mimeType ?? null,
        size: row.size ?? null,
        alt: row.alt ?? null,
        caption: row.caption ?? null,
        createdAt: row.createdAt ?? undefined,
        mirrored: false,
        localPath: null,
        fromSnapshot: true,
        ...(row.cachedAt ? { cached: true } : {}),
        matchedOn,
      });
    }
  }

  let finalHits = hits;
  if (wantSort) {
    finalHits = [...hits].sort((a, b) => {
      const ta = a.createdAt ? Date.parse(a.createdAt) : NaN;
      const tb = b.createdAt ? Date.parse(b.createdAt) : NaN;
      const validA = Number.isFinite(ta);
      const validB = Number.isFinite(tb);
      if (validA && validB) {
        return wantSort === 'createdAt:desc' ? tb - ta : ta - tb;
      }
      if (validA !== validB) return validA ? -1 : 1;
      return a.mediaId.localeCompare(b.mediaId);
    });
    finalHits = finalHits.slice(0, limit);
  }

  const totalLocalCount = index.size + snapshotOnlyCount;

  // Every mirrored asset (and cached snapshot row, when present) was examined, so coverage of the local set is
  // complete. What is NOT complete is live remote truth, and `source` / `snapshot` on the consumer side says so.
  return {
    hits: finalHits,
    scannedCount: totalLocalCount,
    walkComplete: true,
    totalCount: totalLocalCount,
    truncated: matchCount > finalHits.length,
    normalizedQuery,
    ...(snapshotInfo ? { snapshot: snapshotInfo } : {}),
    ...(wantFacets ? { facets: { byMimeType, byMirrored, byYear } } : {}),
    ...(articleSnapshotStatus ? { articleSnapshotStatus } : {}),
    ...(unusedCoverageWarning ? { unusedCoverageWarning } : {}),
  };
}
