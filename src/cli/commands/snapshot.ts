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

import type { Command } from 'commander';
import {
  captureWorkspaceSnapshot,
  clearWorkspaceSnapshot,
  getWorkspaceSnapshotStatus,
  pruneOrphanMediaCache,
} from '../../sync/snapshot/index.js';
import { formatSnapshotAge, formatSnapshotTimestamp } from '../../presentation/article_report.js';
import {
  formatMediaCacheStatusLine,
  formatMediaCacheSummary,
} from '../../presentation/media_report.js';
import { persistSnapshotMedia } from '../../utils/config.js';
import { isSnapshotStale } from '../../utils/snapshot-freshness.js';
import { resolveExplicitBooleanOption, type CliContextResolver } from '../context.js';
import { reportActionFailure } from '../report-failure.js';
import { resolveRemoteTargetCollections } from '../../client/http.js';

export function registerSnapshotCommand(
  program: Command,
  resolveContext: CliContextResolver,
): void {
  program
    .command('snapshot')
    .description(
      'Capture a full-library offline snapshot (full article bodies, taxonomies, and media metadata; media binaries opt-in via --include-media) into cache.db for 0-HTTP search, --from-snapshot restore, and 0-GET taxonomy filtering',
    )
    .option(
      '-c, --collection <collection>',
      'Collection to snapshot (omit to snapshot config.collections or auto-discovered collections)',
    )
    .option('--status', 'Show current snapshot freshness and counts without contacting remote')
    .option('--clear', 'Clear cached snapshot tables from cache.db and GC unreferenced media cache')
    .option('--prune-cache', 'Remove orphaned files in media/_cache/ not present in manifest')
    .option(
      '--include-media',
      'Opt-in: also download media binaries into media/_cache/ (remembered in .emit/config.json)',
    )
    .option('--no-include-media', 'Disable remembered snapshotMedia caching in .emit/config.json')
    .option('--media-cache-limit <number>', 'Max media binaries to cache per capture (default 200)')
    .option(
      '--media-cache-max-bytes <bytes>',
      'Max bytes to cache per capture (default 536870912 / 512 MiB)',
    )
    .option('--concurrency <number>', 'Max concurrent remote fetches (default from config)')
    .option('-p, --profile <name>', 'Explicitly use a specific connection profile')
    .action(async (options, command) => {
      try {
        const isLocalOnly = Boolean(options.clear || options.status || options.pruneCache);
        const ctx = resolveContext(options.profile, { optionalAuth: isLocalOnly });
        const explicitCollection = options.collection?.trim() || undefined;
        const collection = explicitCollection || ctx.config.defaultCollection;

        if (options.pruneCache) {
          const pruned = pruneOrphanMediaCache(ctx.cache, ctx.root);
          console.log(
            `🧹 Pruned ${pruned.deletedFiles} orphaned file(s) from media/_cache/ (${pruned.preservedFiles} valid cached file(s) kept).`,
          );
          return;
        }

        if (options.clear) {
          const cleared = clearWorkspaceSnapshot(ctx.cache, explicitCollection, ctx.root);
          const cacheMsg =
            cleared.cacheFilesDeleted > 0 || cleared.cacheFilesPreserved > 0
              ? ` | Media cache GC: ${cleared.cacheFilesDeleted} deleted, ${cleared.cacheFilesPreserved} preserved [MEDIA_CACHE_PRESERVED]`
              : '';
          const queriesMsg = cleared.queriesCleared ? ' | .emit/queries/ cleared' : '';
          console.log(
            `🗑️  Cleared snapshot for "${cleared.collection}" (${cleared.articlesCleared} article(s), ${cleared.mediaCleared} media record(s)${cacheMsg}${queriesMsg}).`,
          );
          return;
        }

        if (options.status) {
          const status = getWorkspaceSnapshotStatus(ctx.cache, explicitCollection, ctx.root);
          const cacheLine = formatMediaCacheStatusLine(status.mediaCache);
          if (status.metas) {
            if (status.metas.length === 0) {
              console.log(
                `📸 Snapshot (all): none (run "emit snapshot" to cache full remote metadata).`,
              );
              if (cacheLine) console.log(cacheLine);
              return;
            }
            for (const m of status.metas) {
              const iso = new Date(m.capturedAt).toISOString();
              const staleNote = isSnapshotStale(m.capturedAt)
                ? ' ⚠️ [STALE_SNAPSHOT: >7d old — run "emit snapshot"]'
                : '';
              console.log(
                `📸 Snapshot (${m.collection}): ${formatSnapshotTimestamp(iso)} (${formatSnapshotAge(iso)}) · ` +
                  `${m.articleCount} article(s) · ${m.mediaCount} media record(s)${staleNote}`,
              );
            }
            if (cacheLine) console.log(cacheLine);
            return;
          }
          if (!status.meta) {
            console.log(
              `📸 Snapshot (${collection}): none (run "emit snapshot" to cache full remote metadata).`,
            );
            if (cacheLine) {
              console.log(cacheLine);
            }
            return;
          }
          const iso = new Date(status.meta.capturedAt).toISOString();
          const staleNote = isSnapshotStale(status.meta.capturedAt)
            ? ' ⚠️ [STALE_SNAPSHOT: >7d old — run "emit snapshot"]'
            : '';
          console.log(
            `📸 Snapshot (${collection}): ${formatSnapshotTimestamp(iso)} (${formatSnapshotAge(iso)}) · ` +
              `${status.meta.articleCount} article(s) · ${status.meta.mediaCount} media record(s)${staleNote}`,
          );
          if (cacheLine) {
            console.log(cacheLine);
          }
          return;
        }

        const explicitIncludeMedia = resolveExplicitBooleanOption(command, 'includeMedia');
        if (explicitIncludeMedia !== undefined) {
          persistSnapshotMedia(ctx.root, explicitIncludeMedia);
        }

        const concurrency =
          options.concurrency !== undefined ? parseInt(options.concurrency, 10) : undefined;
        const mediaCacheLimit =
          options.mediaCacheLimit !== undefined ? parseInt(options.mediaCacheLimit, 10) : undefined;
        const mediaCacheMaxBytes =
          options.mediaCacheMaxBytes !== undefined
            ? parseInt(options.mediaCacheMaxBytes, 10)
            : undefined;

        const targetResolution = await resolveRemoteTargetCollections({
          explicitCollection,
          configCollections: ctx.config.collections,
          defaultCollection: ctx.config.defaultCollection,
          origin: ctx.origin,
          token: ctx.auth.token,
          refreshToken: ctx.auth.refreshToken,
        });
        if (targetResolution.warning) {
          console.warn(`⚠️ ${targetResolution.warning}`);
        }

        const result = await captureWorkspaceSnapshot({
          workspaceRoot: ctx.root,
          cache: ctx.cache,
          origin: ctx.origin,
          token: ctx.auth.token,
          refreshToken: ctx.auth.refreshToken,
          collection: targetResolution.collections[0],
          collections: targetResolution.collections,
          concurrency: Number.isFinite(concurrency) ? concurrency : undefined,
          includeMedia: explicitIncludeMedia,
          mediaCacheLimit: Number.isFinite(mediaCacheLimit) ? mediaCacheLimit : undefined,
          mediaCacheMaxBytes: Number.isFinite(mediaCacheMaxBytes) ? mediaCacheMaxBytes : undefined,
        });

        const iso = new Date(result.capturedAt).toISOString();
        const colLabel = (result.collectionsCaptured ?? [result.collection]).join(', ');
        const perColSuffix =
          result.perCollection && result.perCollection.length > 1
            ? ` [${result.perCollection.map((c) => `${c.collection}: ${c.articleCount}`).join(', ')}]`
            : '';
        console.log(
          `📸 Snapshot captured (${colLabel}) @ ${formatSnapshotTimestamp(iso)} (${result.durationMs}ms):\n` +
            `   • Articles: ${result.articleCount} cached${perColSuffix} (${result.articlesPruned} pruned, ${result.articleSingleGetCount} single-GET(s))\n` +
            `   • Media:    ${result.mediaCount} cached (${result.mediaPruned} pruned)\n` +
            `   • Terms:    ${result.categoriesSynced} categories, ${result.tagsSynced} tags ` +
            `(article terms: ${result.taxonomyFetchedCount} fetched, ${result.taxonomyReusedCount} reused)`,
        );
        if (result.mediaCached > 0 || result.mediaCacheSkipped > 0 || result.mediaCacheBudgetHit) {
          console.log(`   • ${formatMediaCacheSummary(result)}`);
        }
        if (result.taxonomyWarning) {
          console.log(`⚠️ ${result.taxonomyWarning}`);
        }
      } catch (err) {
        reportActionFailure(err);
      }
    });
}
