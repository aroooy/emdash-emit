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

import path from 'node:path';
import type { Command } from 'commander';
import {
  formatQuarantineNotice,
  pullFromSnapshot,
  type PullResult,
} from '../../sync/pull/index.js';
import { pullBatch, pullSingleArticle } from '../../sync/orchestrator.js';
import { resolveArticleTarget } from '../../sync/diff.js';
import { ApiError } from '../../client/error.js';
import { resolveRemoteTargetCollections } from '../../client/http.js';
import { CONTENT_DIR } from '../../utils/workspace.js';
import {
  pullTaxonomies,
  getLocalTaxonomiesSummary,
  formatTaxonomiesHint,
  type PullTaxonomiesResult,
} from '../../sync/taxonomies.js';
import { pullMedia } from '../../sync/media/index.js';
import {
  resolveConcurrency,
  resolveMediaSyncLimit,
  resolvePostsSyncLimit,
} from '../../utils/sync-limit-precedence.js';
import { toStorageKey, type StorageKey } from '../../utils/media-id.js';
import { setNetworkOfflineSuggestion } from '../../utils/network-policy.js';
import { isSnapshotStale } from '../../utils/snapshot-freshness.js';
import { isCanonicalUlid } from '../../utils/ulid.js';
import {
  resolveAndPersistLocalMediaRefs,
  resolveExplicitBooleanOption,
  type CliContextResolver,
} from '../context.js';
import { reportActionFailure } from '../report-failure.js';
import {
  formatOrphanMediaWarning,
  formatMediaCoverageLine,
  formatPruneSkippedArticlesNotice,
  formatPruneSkippedNotice,
  formatPrunedTaxonomiesNotice,
} from '../../presentation/article_report.js';
import {
  formatArticleMediaSummary,
  formatLocalFirstMediaSummary,
  formatPreservedBlocksHint,
  formatPullStatusBreakdown,
  formatPullWindowLabel,
  formatSnapshotFallbackNotice,
  formatTaxonomySyncFailure,
  formatTaxonomySyncSuccess,
} from '../../presentation/pull_report.js';

// 1. Re-exports from presentation/article_report.js (existing, required by tests/presentation_symmetry.test.ts)
export {
  formatOrphanMediaWarning,
  formatMediaCoverageLine,
  formatPruneSkippedArticlesNotice,
  formatPruneSkippedNotice,
  formatPrunedTaxonomiesNotice,
} from '../../presentation/article_report.js';

// 2. Re-exports from presentation/pull_report.js (new, required by tests/media.test.ts and tests/cli.test.ts)
export {
  formatArticleMediaSummary,
  formatPreservedBlocksHint,
  formatPullStatusBreakdown,
  formatPullWindowLabel,
  formatTaxonomySyncFailure,
  formatTaxonomySyncSuccess,
} from '../../presentation/pull_report.js';

/**
 * Reports body image references that neither a remote media record nor confirmed local mirror metadata
 * could resolve. Emit only knows that *its* lookups failed; it never claims the D1 record is absent,
 * because `GET /_emdash/api/media/{id}` keys on the primary key while the body URL carries the R2
 * storageKey, so a real record can 404 here. The advice is therefore "verify before you write": inspect
 * the media library by storageKey (or the migration mapping) and only then register anything, since a
 * blind INSERT risks a duplicate registration. Emit mirrors records and never repairs server data.
 */
function reportOrphanStorageKeys(orphanStorageKeys: string[] | undefined): void {
  const warning = formatOrphanMediaWarning(orphanStorageKeys);
  if (warning) console.warn(warning);
}

function printTaxonomySyncSummary(
  res: PullTaxonomiesResult & { error?: string },
  indent = '',
  successLabel = 'Taxonomies:',
  suffix = '',
): void {
  if (res.error || res.categoriesFailed || res.tagsFailed) {
    const failureMsg = formatTaxonomySyncFailure({
      categoriesFailed: res.categoriesFailed,
      tagsFailed: res.tagsFailed,
      error: res.error,
    });
    console.warn(`${indent}${failureMsg}`);
    return;
  }

  const successLine = formatTaxonomySyncSuccess(res, {
    label: successLabel.replace(/:$/, ''),
  });
  console.log(`${indent}${successLine}${suffix}`);
}

/**
 * The subset of a batch pull result that the presentation helpers below need. Declared structurally
 * rather than imported because `PullBatchResult` is a Layer 2 internal type that `tests/layering.test.ts`
 * deliberately keeps out of the consumer allowlist; `pullBatch()`'s return value satisfies this shape, so
 * the CLI still renders every field without widening that boundary.
 */
interface BatchPullSummary {
  total: number;
  updated: number;
  skipped: number;
  deleted?: number;
  preserved?: number;
  pruneSkipped?: Array<{ id: string; slug: string; filePath: string }>;
  windowLimit?: number;
  items: PullResult[];
  media?: {
    walkedCount: number;
    remoteTotalCount: number | null;
    complete: boolean;
    downloaded: number;
    skipped: number;
    mirroredStorageKeys: string[];
    verifiedStorageKeys: string[];
    orphanStorageKeys: string[];
  };
}

/** Per-article progress line for a batch pull, keyed on the item's terminal state. */
function printBatchPullProgress(progress: {
  current: number;
  total: number;
  item: PullResult;
}): void {
  const { current, total, item } = progress;
  if (item.deleted) {
    console.log(`  [${current}/${total}] 🗑️  Pruned ${item.slug} -> ${item.filePath}`);
  } else if (item.healed) {
    if (item.prunedTaxonomies) {
      const notice = formatPrunedTaxonomiesNotice(item.prunedTaxonomies);
      console.log(
        `  [${current}/${total}] ${notice ?? `🛠️  Repaired frontmatter for ${item.slug}`}`,
      );
    } else {
      console.log(
        `  [${current}/${total}] 🛠️  Repaired frontmatter syntax for ${item.slug} (${item.filePath}, local body preserved). Push the file to apply changes to the server.`,
      );
    }
  } else if (item.localEditsPreserved) {
    console.log(
      `\n  [${current}/${total}] 🛡️  Kept local edits for ${item.slug} (${item.filePath}; remote changes NOT applied)`,
    );
    const hint = formatPreservedBlocksHint(item.preservedBlocks, '    ');
    if (hint) console.log(hint);
  } else if (!item.skipped) {
    console.log(`  [${current}/${total}] ✅ Pulled ${item.slug} -> ${item.filePath}`);
    const hint = formatPreservedBlocksHint(item.preservedBlocks, '    ');
    if (hint) console.log(hint);
  } else if (current % 50 === 0 || current === total) {
    process.stdout.write(`  [${current}/${total}] Synced...\r`);
  }
}

/** Taxonomy sync summary plus the local term hint that follows it in batch mode (v0.2.6 R3: hint is opt-out). */
function printBatchTaxonomyHint(
  taxResult: PullTaxonomiesResult & { error?: string },
  workspaceRoot: string,
  showHint = true,
): void {
  printTaxonomySyncSummary(taxResult, '  ', 'Taxonomies:');
  if (!showHint) return;
  const taxSummary = getLocalTaxonomiesSummary(workspaceRoot);
  const taxHint = formatTaxonomiesHint(taxSummary);
  if (taxHint) {
    console.log(`\n${taxHint}\n`);
  }
}

/** Final counts, preserved-edit guidance, quarantine notices and the local-first media line. */
function printBatchPullSummary(
  status: 'all' | 'draft' | 'published',
  result: BatchPullSummary,
): void {
  const deletedMsg = result.deleted ? `, ${result.deleted} pruned` : '';
  const statusBreakdown = formatPullStatusBreakdown(status, result.items);
  console.log(
    `\n🎉 Articles: ${result.total} total${statusBreakdown} (${result.updated} updated, ${result.skipped} skipped/up-to-date${deletedMsg})`,
  );

  if (result.preserved && result.preserved > 0) {
    console.log(
      `🛡️  ${result.preserved} article(s) had unpushed local edits: Emit kept your local version (remote changes were NOT applied). ` +
        `Push them with "emit push <filePath>", or re-run with --force to accept the remote version.`,
    );
  }

  if (result.pruneSkipped && result.pruneSkipped.length > 0) {
    console.log(formatPruneSkippedArticlesNotice(result.pruneSkipped, result.windowLimit));
  }

  for (const item of result.items) {
    const notice = formatQuarantineNotice(item.quarantined);
    if (notice) console.log(`\n${notice}`);
  }

  // Local-first media mirror summary. The walk is JSON-only; only assets referenced by pulled
  // article bodies were downloaded. Report the coverage honestly and never claim a record is absent.
  if (result.media) {
    console.log(`\n${formatLocalFirstMediaSummary(result.media, '🖼️  ')}`);
    if (result.media.orphanStorageKeys.length > 0) {
      reportOrphanStorageKeys(result.media.orphanStorageKeys);
    }
  }
}

/** Full remote media library stage, only reached under `--media`. */
async function runBatchIncludeMediaStage(
  ctx: Awaited<ReturnType<CliContextResolver>>,
  metadataOnly: boolean | undefined,
): Promise<void> {
  const mediaLimit = resolveMediaSyncLimit(ctx.config);
  const downloadFiles = metadataOnly !== true;
  console.log(
    `\nPulling media from remote (limit: ${mediaLimit}${downloadFiles ? '' : ', metadata only'})...`,
  );
  const mediaResult = await pullMedia({
    workspaceRoot: ctx.root,
    origin: ctx.origin,
    token: ctx.auth.token,
    refreshToken: ctx.auth.refreshToken,
    limit: mediaLimit,
    downloadFiles,
    cache: ctx.cache,
  });
  console.log(
    `  ✅ Media: ${mediaResult.total} items (${mediaResult.downloaded} downloaded, ${mediaResult.skipped} up-to-date)`,
  );
}

/** Batch mode: taxonomies + articles (+ full media library under `--media`). */
async function runBatchPull(
  ctx: Awaited<ReturnType<CliContextResolver>>,
  args: {
    explicitCollection?: string;
    collection: string;
    status: 'all' | 'draft' | 'published';
    locale?: string;
    concurrencyOption?: string;
    limitOverride?: number;
    force?: boolean;
    prune: boolean;
    postsOnly: boolean;
    localMediaRefs: boolean | undefined;
    includeMedia: boolean;
    metadataOnly?: boolean;
    /** v0.2.6 R3: --no-term-hints suppresses only the hint block (taxonomy sync still runs). */
    termHints?: boolean;
    /** v0.3.5 S4: Bypass taxonomy/byline TTL cache. */
    refreshTaxonomies?: boolean;
  },
): Promise<void> {
  const { explicitCollection, collection, status, postsOnly, localMediaRefs } = args;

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
  const targetCollections = targetResolution.collections;

  if (!postsOnly) {
    console.log('Syncing categories and tags...');
  }

  // Pull articles and taxonomies via orchestrator facade
  const limit = resolvePostsSyncLimit(ctx.config, { postsSyncLimit: args.limitOverride });

  const concurrency = resolveConcurrency(ctx.config, {
    concurrency: args.concurrencyOption ? parseInt(args.concurrencyOption, 10) : undefined,
  });

  const windowLabel = formatPullWindowLabel(status, limit);
  const collectionLabel = targetCollections.join(', ');
  console.log(
    `Fetching articles from remote (${collectionLabel}, status: ${status}, window: ${windowLabel} per collection, concurrency: ${concurrency})...`,
  );
  const batchResult = await pullBatch({
    collection: targetCollections[0] || collection,
    collections: targetCollections,
    workspaceRoot: ctx.root,
    cache: ctx.cache,
    origin: ctx.origin,
    token: ctx.auth.token,
    refreshToken: ctx.auth.refreshToken,
    limit,
    status,
    locale: args.locale,
    locales: ctx.config.locales,
    force: args.force,
    localMediaRefs,
    concurrency,
    prune: args.prune,
    postsOnly,
    taxonomyCacheTtlSeconds: ctx.config.taxonomyCacheTtlSeconds,
    refreshTaxonomies: args.refreshTaxonomies,
    onTaxonomySync: (taxResult) =>
      printBatchTaxonomyHint(taxResult, ctx.root, args.termHints !== false),
    // Local-first media mirroring is default-ON for a batch pull. `--posts-only` skips it entirely;
    // the full-library walk stays on the dedicated `emit pull-media --all` command below. The shared
    // walk is bounded by `mediaSyncLimit`, so a fleet-scale library never costs an unbounded scan.
    mediaSync: !postsOnly,
    mediaSyncLimit: resolveMediaSyncLimit(ctx.config),
    onProgress: printBatchPullProgress,
  });

  for (const warning of batchResult.localeWarnings ?? []) {
    console.warn(`⚠️ ${warning}`);
  }

  if (batchResult.total === 0 && (!batchResult.deleted || batchResult.deleted === 0)) {
    console.log('No remote articles found.');
    return;
  }

  printBatchPullSummary(status, batchResult);
  if (batchResult.localesPulled && batchResult.localesPulled.length > 0) {
    console.log(`🌐 Locales pulled: ${batchResult.localesPulled.join(', ')}`);
  }

  if (args.includeMedia) {
    await runBatchIncludeMediaStage(ctx, args.metadataOnly);
  }
}

export function registerPullCommands(program: Command, resolveContext: CliContextResolver): void {
  // emit pull [target]
  program
    .command('pull [target]')
    .description(
      'Pull articles and taxonomies from remote EmDash into workspace (or specific article by ID or file path)',
    )
    .option(
      '-c, --collection <collection>',
      'Collection name (omit to sync config.collections or auto-discovered collections)',
    )
    .option('-s, --status <status>', 'Filter by status: "all", "draft", or "published"', 'all')
    .option('--locale <locale>', 'Pull only articles matching a single locale (e.g., ja, en)')
    .option('--no-prune', 'Do not prune local articles outside the sync window')
    .option(
      '-l, --limit <number>',
      'Maximum ARTICLES per status window (default: 30 or config.postsSyncLimit in .emit/config.json; one-shot override)',
    )
    .option(
      '--concurrency <number>',
      'Number of parallel article processing tasks (default: 8 or config)',
    )
    .option('--force', 'Force overwrite local files and bypass differential skip')
    .option('--posts-only', 'Skip automatic taxonomy (categories/tags) sync. Pull articles only.')
    .option(
      '--refresh-taxonomies',
      'Force remote categories/tags/bylines sync even within cache TTL',
    )
    .option(
      '--no-term-hints',
      'Skip the available categories/tags hint block after batch pull (taxonomies still sync)',
    )
    .option('--no-media', 'Skip automatic on-demand media mirroring')
    .option(
      '--media',
      'Additionally pull the FULL remote media library into media/ (not just assets referenced by pulled articles). Local-first mirroring of referenced assets is already default-ON.',
    )
    .option(
      '--metadata-only',
      'With --media: download only metadata YAML, skip binary file downloads.',
    )
    .option(
      '--local-media-refs',
      'Write mirrored body images as article-relative "../../../../media/<storageKey>" references so Markdown preview resolves them locally. Remembered in .emit/config.json.',
    )
    .option(
      '--no-local-media-refs',
      'Disable a remembered local-media-ref preference and store canonical EmDash URLs on disk again.',
    )
    .option(
      '--from-snapshot',
      'Restore article(s) offline from the local .emit/cache.db snapshot catalog (no network calls)',
    )
    .option(
      '--no-media-restore',
      'With --from-snapshot: skip materializing referenced media from media/_cache/',
    )
    .option(
      '--stale-threshold-days <days>',
      'Snapshot staleness warning threshold in days when using --from-snapshot (default: 30)',
    )
    .option('-p, --profile <name>', 'Explicitly use a specific connection profile')
    .action(async (target, options, command) => {
      const fromSnapshot = Boolean(options.fromSnapshot);
      const ctx = resolveContext(options.profile, { optionalAuth: fromSnapshot });
      const explicitCollection: string | undefined = options.collection?.trim() || undefined;
      let collection = explicitCollection || ctx.config.defaultCollection;
      if (!explicitCollection && target) {
        const normTarget = String(target).split(path.sep).join('/');
        const contentMatch = normTarget.match(new RegExp(`^${CONTENT_DIR}/([^/]+)/`));
        if (contentMatch?.[1]) {
          collection = contentMatch[1];
        } else if (isCanonicalUlid(String(target))) {
          const cachedCol =
            ctx.cache.getEntry(String(target))?.collection ??
            ctx.cache.getSnapshotArticle(String(target))?.collection;
          if (cachedCol) collection = cachedCol;
        }
      }
      const postsOnly = options.postsOnly === true;

      // Distinguish explicit --no-media vs --media.
      // Note: options.media is intentionally unreferenced; resolveExplicitBooleanOption(command, 'media')
      // is the single source of truth to avoid Commander's synthetic boolean defaults on --no-* options.
      const explicitMedia = resolveExplicitBooleanOption(command, 'media');
      let mediaSync = !postsOnly;
      let includeMedia = false;
      if (explicitMedia === false) {
        mediaSync = false;
        includeMedia = false;
      } else if (explicitMedia === true) {
        mediaSync = !postsOnly;
        includeMedia = true;
      }

      const localMediaRefs = resolveAndPersistLocalMediaRefs(ctx, options.localMediaRefs);

      try {
        let targetId: string | undefined = undefined;
        if (target) {
          const isUlid = isCanonicalUlid(target.trim());
          const isPathLike =
            !isUlid &&
            (target.includes('/') || target.includes(path.sep) || target.endsWith('.md'));
          const resolved = resolveArticleTarget({
            workspaceRoot: ctx.root,
            filePath: isPathLike ? target : undefined,
            id: !isPathLike ? target.trim() : undefined,
            cache: ctx.cache,
          });
          if (!resolved.id) {
            throw new ApiError({
              message: `Could not resolve article target: "${target}"`,
              code: 'ARTICLE_TARGET_UNRESOLVED',
              status: 400,
              suggestion: `Verify that target "${target}" is a valid 26-character ULID or a path to an existing article file.`,
            });
          }
          targetId = resolved.id;
        }

        if (fromSnapshot) {
          const staleThresholdDays =
            options.staleThresholdDays !== undefined
              ? Number(options.staleThresholdDays)
              : undefined;
          if (
            staleThresholdDays !== undefined &&
            (!Number.isFinite(staleThresholdDays) || staleThresholdDays < 0)
          ) {
            throw new ApiError({
              message: `Invalid --stale-threshold-days value: "${options.staleThresholdDays}"`,
              code: 'ARTICLE_PULL_FAILED',
              status: 400,
              suggestion: 'Provide a non-negative integer for --stale-threshold-days.',
            });
          }

          if (targetId) {
            const res = pullFromSnapshot({
              workspaceRoot: ctx.root,
              cache: ctx.cache,
              collection,
              id: targetId,
              force: options.force,
              localMediaRefs,
              restoreMedia: options.mediaRestore !== false,
              staleThresholdDays,
            });

            if (res.localEditsPreserved) {
              console.log(
                `🛡️ Kept local edits for ${res.slug} (${res.filePath}; snapshot changes NOT applied).`,
              );
            } else if (res.skipped) {
              console.log(`ℹ️ Article ${res.slug} is already up-to-date (${res.filePath})`);
            } else {
              console.log(`✅ Restored from snapshot: ${res.slug} -> ${res.filePath}`);
            }
            if (res.mediaRestored && res.mediaRestored > 0) {
              console.log(
                `🖼️ Restored ${res.mediaRestored} referenced media asset(s) to media/ from local cache (0 network calls).`,
              );
            }

            const notice = formatSnapshotFallbackNotice({
              snapshotCapturedAt: res.snapshotCapturedAt,
              warnings: res.warnings,
              degradedFields: res.degradedFields,
            });
            if (notice) console.log(notice);

            const hint = formatPreservedBlocksHint(res.preservedBlocks, '  ');
            if (hint) console.log(hint);

            const quarantineNotice = formatQuarantineNotice(res.quarantined);
            if (quarantineNotice) console.log(`\n${quarantineNotice}`);
            return;
          }

          const limitOverride =
            options.limit !== undefined ? Number.parseInt(String(options.limit), 10) : undefined;
          if (
            limitOverride !== undefined &&
            (!Number.isFinite(limitOverride) || limitOverride <= 0)
          ) {
            throw new Error(
              `Invalid --limit value "${options.limit}": expected a positive integer.`,
            );
          }
          const limit = resolvePostsSyncLimit(ctx.config, { postsSyncLimit: limitOverride });
          const capturedCollections = ctx.cache.listSnapshotMetas().map((m) => m.collection);
          const snapCollections = explicitCollection
            ? [explicitCollection]
            : capturedCollections.length > 0
              ? capturedCollections
              : [collection];

          for (const snapCol of snapCollections) {
            const batchRes = pullFromSnapshot({
              workspaceRoot: ctx.root,
              cache: ctx.cache,
              collection: snapCol,
              status: options.status,
              limit,
              force: options.force,
              localMediaRefs,
              restoreMedia: options.mediaRestore !== false,
              staleThresholdDays,
            });

            const statusBreakdown = formatPullStatusBreakdown(options.status, batchRes.items);
            console.log(
              `\n🎉 Snapshot restore (${snapCol}): ${batchRes.total} total${statusBreakdown} (${batchRes.updated} updated, ${batchRes.skipped} skipped/up-to-date)`,
            );
            if (batchRes.mediaRestored > 0) {
              console.log(
                `🖼️ Restored ${batchRes.mediaRestored} referenced media asset(s) to media/ from local cache (0 network calls).`,
              );
            }
            if (batchRes.preserved > 0) {
              console.log(
                `🛡️  ${batchRes.preserved} article(s) had unpushed local edits: Emit kept your local version. Push them with "emit push <filePath>", or re-run with --force to accept the snapshot version.`,
              );
            }

            const degradedUnion = Array.from(
              new Set(batchRes.items.flatMap((i) => i.degradedFields)),
            );
            const notice = formatSnapshotFallbackNotice({
              snapshotCapturedAt: batchRes.snapshotCapturedAt,
              warnings: batchRes.warnings,
              degradedFields: degradedUnion,
            });
            if (notice) console.log(`\n${notice}`);

            for (const item of batchRes.items) {
              const qNotice = formatQuarantineNotice(item.quarantined);
              if (qNotice) console.log(`\n${qNotice}`);
            }
          }
          return;
        }

        if (!targetId) {
          const limitOverride =
            options.limit !== undefined ? Number.parseInt(String(options.limit), 10) : undefined;
          if (
            limitOverride !== undefined &&
            (!Number.isFinite(limitOverride) || limitOverride <= 0)
          ) {
            throw new Error(
              `Invalid --limit value "${options.limit}": expected a positive integer.`,
            );
          }
          await runBatchPull(ctx, {
            explicitCollection,
            collection,
            status: options.status,
            locale: options.locale,
            concurrencyOption: options.concurrency,
            limitOverride,
            force: options.force,
            prune: options.prune,
            postsOnly,
            localMediaRefs,
            includeMedia,
            metadataOnly: options.metadataOnly,
            termHints: options.termHints,
            refreshTaxonomies: options.refreshTaxonomies === true,
          });
        } else {
          // Single article mode: pull article and synchronize taxonomies (unless --posts-only)
          const snapArticle = ctx.cache.getSnapshotArticle(targetId);
          const snapMeta = ctx.cache.getSnapshotMeta(collection);
          const isFreshSnapHit = Boolean(
            snapArticle &&
            snapArticle.collection === collection &&
            snapMeta &&
            !isSnapshotStale(snapMeta.capturedAt),
          );
          if (snapArticle) {
            setNetworkOfflineSuggestion(
              `Article ${targetId} is available in your local snapshot. Run "emit pull ${targetId} --from-snapshot" (0-HTTP) or "emit article-search --id ${targetId} --show-body".`,
            );
          }

          if (includeMedia) {
            console.log('Pulling media library assets...');
          }

          const singlePull = await pullSingleArticle({
            collection,
            targetId,
            workspaceRoot: ctx.root,
            cache: ctx.cache,
            origin: ctx.origin,
            token: ctx.auth.token,
            refreshToken: ctx.auth.refreshToken,
            force: options.force,
            postsOnly,
            localMediaRefs,
            mediaSync,
            includeMedia,
            metadataOnly: options.metadataOnly === true,
            mediaSyncLimit: resolveMediaSyncLimit(ctx.config),
          });

          if (singlePull.taxonomies) {
            if (
              singlePull.taxonomies.error ||
              singlePull.taxonomies.categoriesFailed ||
              singlePull.taxonomies.tagsFailed
            ) {
              console.warn(formatTaxonomySyncFailure(singlePull.taxonomies));
            }
          }

          const res = singlePull.article;
          if (res.deleted) {
            console.log(`🗑️ Remote article was deleted. Pruned local file: ${res.filePath}`);
          } else if (res.healed) {
            if (res.prunedTaxonomies) {
              const notice = formatPrunedTaxonomiesNotice(res.prunedTaxonomies);
              console.log(notice ?? `🛠️ Repaired frontmatter for ${res.slug}`);
              console.log(
                `   Push the file to apply changes to the server: "emit push ${res.filePath}"`,
              );
            } else {
              console.log(
                `🛠️ Repaired frontmatter syntax for ${res.slug} (${res.filePath}; unpushed local body was strictly preserved).`,
              );
              console.log(
                `   Push the file to apply changes to the server: "emit push ${res.filePath}"`,
              );
            }
          } else if (res.localEditsPreserved) {
            console.log(
              `🛡️ Kept 1 local edit(s); 1 remote change(s) NOT applied (${res.filePath}).`,
            );
            console.log(
              `   Push them with "emit push ${res.filePath}", or re-run with --force to accept remote.`,
            );
            const hint = formatPreservedBlocksHint(res.preservedBlocks, '  ');
            if (hint) console.log(hint);
          } else if (res.skipped) {
            console.log(`ℹ️ Article ${res.slug} is already up-to-date (${res.filePath})`);
            const hint = formatPreservedBlocksHint(res.preservedBlocks, '  ');
            if (hint) console.log(hint);
          } else {
            console.log(`✅ Pulled ${res.slug} -> ${res.filePath}`);
            const hint = formatPreservedBlocksHint(res.preservedBlocks, '  ');
            if (hint) console.log(hint);
          }

          if (res.media && res.media.total > 0) {
            console.log(
              `  ✅ Media: ${res.media.total} item(s) (${res.media.downloaded} downloaded, ${res.media.skipped} up-to-date)`,
            );
            const orphanWarning = formatOrphanMediaWarning(res.media.orphanStorageKeys);
            if (orphanWarning) {
              console.log(`\n${orphanWarning}`);
            }
          }

          if (singlePull.libraryMedia) {
            console.log(
              `  ✅ Media library: ${singlePull.libraryMedia.total} items (${singlePull.libraryMedia.downloaded} downloaded, ${singlePull.libraryMedia.skipped} up-to-date)`,
            );
          }

          const quarantineNotice = formatQuarantineNotice(res.quarantined);
          if (quarantineNotice) console.log(`\n${quarantineNotice}`);
          if (isFreshSnapHit && !res.deleted) {
            console.log(
              `\nℹ️ Tip: This article is in your fresh snapshot. Next time use "emit pull ${targetId} --from-snapshot" (0-HTTP, saves D1 reads) or "emit article-search --id ${targetId} --show-body".`,
            );
          }
        }
      } catch (error) {
        reportActionFailure(error);
      }
    });

  // emit pull-taxonomies (standalone; taxonomies are also pulled automatically by emit pull)
  program
    .command('pull-taxonomies')
    .description(
      'Pull remote categories and tags into local categories/ and tags/ YAML definitions (also pulled automatically by emit pull)',
    )
    .option('-p, --profile <name>', 'Explicitly use a specific connection profile')
    .action(async (options) => {
      const ctx = resolveContext(options.profile);
      try {
        console.log('Pulling categories and tags from remote...');
        const res = await pullTaxonomies({
          workspaceRoot: ctx.root,
          origin: ctx.origin,
          token: ctx.auth.token,
          refreshToken: ctx.auth.refreshToken,
        });
        if (!res.categoriesFailed && !res.tagsFailed) {
          const normalizedOrigin = ctx.origin.trim().replace(/\/+$/, '');
          ctx.cache.setSyncMetadata(
            `taxonomies_synced_at:${normalizedOrigin}`,
            '1',
            Math.floor(Date.now() / 1000),
          );
        }
        printTaxonomySyncSummary(res, '', 'Successfully synced taxonomies:', '.');
        const taxSummary = getLocalTaxonomiesSummary(ctx.root);
        const taxHint = formatTaxonomiesHint(taxSummary);
        if (taxHint) {
          console.log(`\n${taxHint}`);
        }
        if (res.categoriesFailed && res.tagsFailed) {
          process.exit(1);
        }
      } catch (error) {
        reportActionFailure(error);
      }
    });

  // emit pull-media
  program
    .command('pull-media')
    .description('Pull remote media files and metadata YAML into local media/ directory')
    .option(
      '-a, --article <id-or-path>',
      'Target specific article ID (ULID) or Markdown file path to pull only referenced media',
    )
    .option(
      '-c, --collection <collection>',
      'Collection name when using --article (defaults to "posts")',
    )
    .option('-l, --limit <number>', 'Maximum media items to fetch (default: 100 or config)')
    .option(
      '--storage-key <key>',
      'Target specific storageKey to mirror (can be specified multiple times)',
      (val: string, prev: string[] = []) => [...prev, val],
    )
    .option(
      '--all',
      'Download ALL remote media binaries into media/ (heavy backup/maintenance only; for library discovery use "emit snapshot" + "emit media-search" + "--storage-key", and "emit prune-media" to reset)',
    )
    .option(
      '--no-prune',
      'Do not prune local media outside the sync window when library walk is complete',
    )
    .option(
      '--prune',
      'Prune local media whose companion .yaml names a deleted remote record (enabled by default when walk is complete)',
    )
    .option('--metadata-only', 'Do not download binary files, only metadata YAML')
    .option('-p, --profile <name>', 'Explicitly use a specific connection profile')
    .action(async (options) => {
      if (options.storageKey && options.storageKey.length > 0) {
        if (options.article || options.all) {
          console.error('❌ Error: --storage-key cannot be combined with --article or --all.');
          process.exit(1);
        }
      }

      const ctx = resolveContext(options.profile);
      if (options.limit !== undefined) {
        console.warn(
          '⚠️ [DEPRECATED] --limit is deprecated. Configure "mediaSyncLimit" in .emit/config.json instead.',
        );
      }
      const limit = options.all
        ? undefined
        : options.limit
          ? parseInt(options.limit, 10)
          : resolveMediaSyncLimit(ctx.config);

      try {
        if (options.storageKey && options.storageKey.length > 0) {
          const keys: StorageKey[] = [];
          for (const raw of options.storageKey as string[]) {
            const parsed = toStorageKey(raw);
            if (!parsed) {
              console.error(`❌ Error: Invalid storageKey format: "${raw}"`);
              process.exit(1);
            }
            keys.push(parsed);
          }
          console.log(`Pulling ${keys.length} targeted media asset(s)...`);
          const res = await pullMedia({
            workspaceRoot: ctx.root,
            origin: ctx.origin,
            token: ctx.auth.token,
            refreshToken: ctx.auth.refreshToken,
            storageKeys: keys,
            downloadFiles: !options.metadataOnly,
            cache: ctx.cache,
          });

          if (res.total === 0 && res.orphanStorageKeys && res.orphanStorageKeys.length > 0) {
            console.error(
              `❌ Error: Could not resolve targeted storageKey(s) on remote: ${res.orphanStorageKeys.join(', ')}`,
            );
            reportOrphanStorageKeys(res.orphanStorageKeys);
            process.exit(1);
          }

          // Nothing was (re)downloaded and nothing failed either: the walk left the key outside its window, or
          // local mirror metadata already confirms it. Report that instead of claiming a successful sync.
          if (res.total === 0) {
            const reason =
              res.verifiedStorageKeys && res.verifiedStorageKeys.length > 0
                ? 'confirmed by local mirror metadata already in media/'
                : 'not found within the bounded library walk';
            console.log(
              `ℹ️ Targeted storageKey(s) not downloaded: ${keys.join(', ')} (${reason}). Run "emit pull-media --all" (or configure a larger "mediaSyncLimit" in .emit/config.json) for a complete library pass.`,
            );
            return;
          }

          console.log(
            `✅ Media sync complete: ${res.total} total items (${res.downloaded} downloaded, ${res.skipped} skipped/up-to-date).`,
          );
          reportOrphanStorageKeys(res.orphanStorageKeys);
          return;
        }

        if (options.article) {
          console.log(`Pulling media referenced by article '${options.article}'...`);
          const res = await pullMedia({
            workspaceRoot: ctx.root,
            origin: ctx.origin,
            token: ctx.auth.token,
            refreshToken: ctx.auth.refreshToken,
            article: options.article,
            collection: options.collection || ctx.config.defaultCollection,
            downloadFiles: !options.metadataOnly,
            cache: ctx.cache,
          });

          console.log(
            formatArticleMediaSummary({ ...res, articleId: res.articleId || options.article }),
          );
          reportOrphanStorageKeys(res.orphanStorageKeys);
          return;
        }

        console.log(`Pulling media from remote (${options.all ? 'all' : `limit: ${limit}`})...`);
        const res = await pullMedia({
          workspaceRoot: ctx.root,
          origin: ctx.origin,
          token: ctx.auth.token,
          refreshToken: ctx.auth.refreshToken,
          limit,
          all: options.all,
          prune: options.all ? true : options.noPrune ? false : true,
          downloadFiles: !options.metadataOnly,
          cache: ctx.cache,
        });

        const deletedMsg = res.deleted ? `, ${res.deleted} pruned` : '';
        console.log(
          `✅ Media sync complete: ${res.total} total items (${res.downloaded} downloaded, ${res.skipped} skipped/up-to-date${deletedMsg}).${formatMediaCoverageLine(res)}`,
        );
        // A bounded walk proves nothing about records past its window, so pruning silently declined. Say so
        // explicitly — silence would read as "nothing to prune", which is the claim this run cannot make.
        if (res.pruneSkippedReason === 'incomplete_walk') {
          console.log(formatPruneSkippedNotice(limit));
        }
      } catch (error) {
        reportActionFailure(error);
      }
    });
}
