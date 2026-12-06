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

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ContextResolver } from '../context.js';
import { formatQuarantineNotice, pullFromSnapshot } from '../../sync/pull/index.js';
import {
  pullBatch,
  pullSingleArticle,
  type PullSingleArticleResult,
} from '../../sync/orchestrator.js';
import {
  pullTaxonomies,
  getLocalTaxonomiesSummary,
  formatTaxonomiesHint,
} from '../../sync/taxonomies.js';
import { pullMedia } from '../../sync/media/index.js';
import {
  formatMediaCoverageLine,
  formatOrphanMediaWarning,
  formatPruneSkippedArticlesNotice,
  formatPruneSkippedNotice,
  formatPrunedTaxonomiesNotice,
} from '../../presentation/article_report.js';
import { setNetworkOfflineSuggestion } from '../../utils/network-policy.js';
import { isSnapshotStale } from '../../utils/snapshot-freshness.js';
import {
  formatLocalFirstMediaSummary,
  formatPreservedBlocksHint,
  formatSnapshotFallbackNotice,
  formatTaxonomySyncFailure,
  formatTaxonomySyncSuccess,
} from '../../presentation/pull_report.js';
import { resolveArticleTarget } from '../../sync/diff.js';
import { compareArticleFilenameDesc } from '../../utils/naming.js';
import { formatToolError, formatToolTextWithMeta, withResolvedContext } from '../tool-errors.js';
import { toStorageKey } from '../../utils/media-id.js';
import {
  resolveConcurrency,
  resolveMediaSyncLimit,
  resolvePostsSyncLimit,
} from '../../utils/sync-limit-precedence.js';
import { resolveLocalMediaRefsOption } from '../../utils/media-ref-precedence.js';
import { resolveRemoteTargetCollections } from '../../client/http.js';
import { CONTENT_DIR } from '../../utils/workspace.js';

export function registerSyncPullTools(server: McpServer, resolveContext: ContextResolver): void {
  // sync_pull: Pull remote article(s) and taxonomies
  server.tool(
    'sync_pull',
    'Pull remote articles and taxonomies from EmDash into local content/<collection>/ Markdown and YAML definitions (Remote, or 0-HTTP with fromSnapshot=true). Batch mode resolves collections via config.collections -> GET /_emdash/api/schema/collections -> defaultCollection, syncs the per-collection sliding window + taxonomies once, and mirrors referenced media on demand. Protects unpushed local edits (quarantines divergent copies to content/<collection>/conflicts/). Keep <!--ec:block ... --> keys intact; see sync_guide.',
    {
      collection: z
        .string()
        .optional()
        .describe(
          'Single collection slug to pull (omit in batch mode to pull config.collections or auto-discovered collections)',
        ),
      id: z.string().optional().describe('Specific article ID to pull'),
      filePath: z
        .string()
        .optional()
        .describe('Specific article file path (relative to workspace root) to pull'),
      status: z
        .enum(['all', 'draft', 'published'])
        .optional()
        .describe('Filter articles by status (batch mode, defaults to "all")'),
      locale: z
        .string()
        .optional()
        .describe('Pull only articles matching a single locale (e.g., "ja", "en")'),
      force: z
        .boolean()
        .optional()
        .describe('Force overwrite local files and bypass differential hash checking'),
      localMediaRefs: z
        .boolean()
        .optional()
        .describe(
          'Write mirrored body images as article-relative "../../../../media/<storageKey>" references so Markdown preview resolves them locally. Defaults to the workspace setting in .emit/config.json.',
        ),
      noPrune: z
        .boolean()
        .optional()
        .describe(
          'Escape hatch: do not prune local articles outside the sync window (not needed for routine use)',
        ),
      prune: z
        .boolean()
        .optional()
        .describe(
          'Explicitly control whether to prune articles outside the sync window (unpushed-edit candidates are kept and reported as a warning, not an error)',
        ),
      postsOnly: z
        .boolean()
        .optional()
        .describe('Skip taxonomy (categories/tags) sync. Pull articles only.'),
      termHints: z
        .boolean()
        .optional()
        .describe(
          'Include the available categories/tags hint block in batch responses (default: true). Set false in batch translation sessions to conserve tokens.',
        ),
      noMedia: z
        .boolean()
        .optional()
        .describe('Skip automatic on-demand media mirroring (defaults to false)'),
      includeMedia: z
        .boolean()
        .optional()
        .describe(
          'Also pull media assets and companion metadata into media/ (bounded by mediaSyncLimit, default 100; referenced media in pulled articles is mirrored on-demand automatically without this flag).',
        ),
      metadataOnly: z
        .boolean()
        .optional()
        .describe('With includeMedia: download only metadata YAML, skip binary file downloads.'),
      fromSnapshot: z
        .boolean()
        .optional()
        .describe(
          'Restore article(s) offline from the local .emit/cache.db snapshot catalog (no network calls)',
        ),
      restoreMedia: z
        .boolean()
        .optional()
        .describe(
          'With fromSnapshot: materialize referenced media from media/_cache/ (defaults to true when manifest exists)',
        ),
      staleThresholdDays: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe(
          'Snapshot staleness warning threshold in days when using fromSnapshot (default: 30)',
        ),
      limit: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'One-shot override for maximum ARTICLES per status window (defaults to config.postsSyncLimit or 30; does not mutate .emit/config.json)',
        ),
      refreshTaxonomies: z
        .boolean()
        .optional()
        .describe('Force remote categories/tags/bylines sync even within cache TTL'),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, async (ctx) => {
        const explicitCollection = args.collection?.trim() || undefined;
        let collection = explicitCollection || ctx.config.defaultCollection;
        if (!explicitCollection) {
          if (args.filePath) {
            const norm = args.filePath.replace(/\\/g, '/');
            const m = norm.match(new RegExp(`^${CONTENT_DIR}/([^/]+)/`));
            if (m?.[1]) collection = m[1];
          } else if (args.id) {
            const cachedCol =
              ctx.cache.getEntry(args.id)?.collection ??
              ctx.cache.getSnapshotArticle(args.id)?.collection;
            if (cachedCol) collection = cachedCol;
          }
        }
        const origin = ctx.origin;
        // An explicit MCP argument wins over the remembered workspace setting, matching the CLI flag precedence.
        const localMediaRefs = resolveLocalMediaRefsOption(args.localMediaRefs, ctx.config);

        const { id: targetId } = resolveArticleTarget({
          workspaceRoot: ctx.root,
          collection,
          filePath: args.filePath,
          id: args.id,
        });

        if (args.fromSnapshot) {
          if (targetId) {
            const res = pullFromSnapshot({
              workspaceRoot: ctx.root,
              cache: ctx.cache,
              collection,
              id: targetId,
              force: args.force,
              localMediaRefs,
              restoreMedia: args.restoreMedia,
              staleThresholdDays: args.staleThresholdDays,
            });
            const actionText = res.localEditsPreserved
              ? 'ℹ️ Local edits preserved (snapshot changes were NOT applied)'
              : res.skipped
                ? 'ℹ️ Article is already up-to-date'
                : '✅ Successfully restored article from snapshot';
            const titleText = res.title ? ` "${res.title}"` : '';
            const mediaLine =
              res.mediaRestored && res.mediaRestored > 0
                ? `\nMedia: 🖼️ Restored ${res.mediaRestored} referenced media asset(s) to media/ from local cache (0 network calls).`
                : '';
            const notice = formatSnapshotFallbackNotice({
              snapshotCapturedAt: res.snapshotCapturedAt,
              warnings: res.warnings,
              degradedFields: res.degradedFields,
            });
            const quarantineNotice = formatQuarantineNotice(res.quarantined);
            return formatToolTextWithMeta(
              `${actionText}${titleText} (${res.slug})\nFile path: ${res.filePath}\nStatus: ${res.status}${mediaLine}\n\n${notice}${quarantineNotice ? `\n\n${quarantineNotice}` : ''}`,
              ctx.meta,
              'Offline snapshot restore complete. Run sync_pull when back online before pushing.',
            );
          }

          const limit = resolvePostsSyncLimit(ctx.config, { postsSyncLimit: args.limit });
          const capturedCollections = ctx.cache.listSnapshotMetas().map((m) => m.collection);
          const snapCollections = explicitCollection
            ? [explicitCollection]
            : capturedCollections.length > 0
              ? capturedCollections
              : [collection];

          const batchResults = snapCollections.map((snapCol) =>
            pullFromSnapshot({
              workspaceRoot: ctx.root,
              cache: ctx.cache,
              collection: snapCol,
              status: args.status,
              limit,
              force: args.force,
              localMediaRefs,
              restoreMedia: args.restoreMedia,
              staleThresholdDays: args.staleThresholdDays,
            }),
          );
          const allItems = batchResults.flatMap((r) => r.items);
          const totalCount = batchResults.reduce((s, r) => s + r.total, 0);
          const updatedCount = batchResults.reduce((s, r) => s + r.updated, 0);
          const skippedCount = batchResults.reduce((s, r) => s + r.skipped, 0);
          const preservedCount = batchResults.reduce((s, r) => s + r.preserved, 0);
          const mediaRestoredCount = batchResults.reduce((s, r) => s + r.mediaRestored, 0);
          const latestCapturedAt = Math.max(...batchResults.map((r) => r.snapshotCapturedAt));
          const allWarnings = Array.from(new Set(batchResults.flatMap((r) => r.warnings)));
          const degradedUnion = Array.from(new Set(allItems.flatMap((i) => i.degradedFields)));
          const notice = formatSnapshotFallbackNotice({
            snapshotCapturedAt: latestCapturedAt,
            warnings: allWarnings,
            degradedFields: degradedUnion,
          });
          const mediaLine =
            mediaRestoredCount > 0
              ? `\nMedia: 🖼️ Restored ${mediaRestoredCount} referenced media asset(s) to media/ from local cache (0 network calls).`
              : '';
          const sampleLines = allItems
            .slice(0, 10)
            .map((i) => `  - [${i.status}] ${i.filePath}${i.title ? ` (${i.title})` : ''}`);
          const detailBlock =
            sampleLines.length > 0 ? `\n\nRestored Articles:\n${sampleLines.join('\n')}` : '';
          return formatToolTextWithMeta(
            `✅ Restored ${totalCount} article(s) from snapshot (${snapCollections.join(', ')}; ${updatedCount} updated, ${skippedCount} skipped/up-to-date, ${preservedCount} preserved).${mediaLine}\n\n${notice}${detailBlock}`,
            ctx.meta,
            'Offline snapshot restore complete. Run sync_pull when back online before pushing.',
          );
        }

        if (targetId) {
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
              `Article ${targetId} is available in your local snapshot. Run sync_pull({ id: "${targetId}", fromSnapshot: true }) (0-HTTP) or sync_article_search({ id: "${targetId}", showBody: true }).`,
            );
          }

          let singlePull: PullSingleArticleResult;
          let taxonomiesMsg = '';
          const mediaSync = args.noMedia ? false : !args.postsOnly;
          try {
            singlePull = await pullSingleArticle({
              collection,
              targetId,
              workspaceRoot: ctx.root,
              cache: ctx.cache,
              origin,
              token: ctx.auth.token,
              refreshToken: ctx.auth.refreshToken,
              force: args.force,
              postsOnly: args.postsOnly,
              localMediaRefs,
              mediaSync,
              includeMedia: args.includeMedia,
              metadataOnly: args.metadataOnly === true,
              mediaSyncLimit: resolveMediaSyncLimit(ctx.config),
            });
          } catch (error) {
            return formatToolError(error, ctx.meta);
          }

          if (singlePull.taxonomies) {
            if (
              singlePull.taxonomies.error ||
              singlePull.taxonomies.categoriesFailed ||
              singlePull.taxonomies.tagsFailed
            ) {
              taxonomiesMsg = `\n${formatTaxonomySyncFailure(singlePull.taxonomies)}`;
            }
          }

          const res = singlePull.article;
          let mediaMsg = '';
          if (res.media && res.media.total > 0) {
            mediaMsg = `\nMedia: ${res.media.total} item(s) (${res.media.downloaded} downloaded, ${res.media.skipped} up-to-date)`;
            const orphanWarning = formatOrphanMediaWarning(res.media.orphanStorageKeys);
            if (orphanWarning) {
              mediaMsg += `\n\n${orphanWarning}`;
            }
          }

          if (singlePull.libraryMedia) {
            mediaMsg += `\nMedia library: ${singlePull.libraryMedia.total} items (${singlePull.libraryMedia.downloaded} downloaded, ${singlePull.libraryMedia.skipped} up-to-date).`;
            const orphanWarning = formatOrphanMediaWarning(
              singlePull.libraryMedia.orphanStorageKeys,
            );
            if (orphanWarning) {
              mediaMsg += `\n\n${orphanWarning}`;
            }
          }

          const actionText = res.healed
            ? res.prunedTaxonomies
              ? (formatPrunedTaxonomiesNotice(res.prunedTaxonomies) ??
                '🛠️ Repaired frontmatter (deleted taxonomy terms pruned)')
              : '🛠️ Repaired frontmatter syntax (unpushed local body was strictly preserved)'
            : res.localEditsPreserved
              ? 'ℹ️ Local edits preserved (remote changes were NOT applied)'
              : res.skipped
                ? 'ℹ️ Article is already up-to-date'
                : '✅ Successfully pulled article';
          const titleText = res.title ? ` "${res.title}"` : '';
          const preservedHint = formatPreservedBlocksHint(res.preservedBlocks);
          const preservedLine = preservedHint ? `\n${preservedHint}` : '';
          const warnLine = ctx.originWarning ? `\n\n${ctx.originWarning}` : '';
          const quarantineNotice = formatQuarantineNotice(res.quarantined);
          const quarantineLine = quarantineNotice ? `\n\n${quarantineNotice}` : '';
          const freshSnapNudge =
            isFreshSnapHit && !res.deleted
              ? `\n\nℹ️ Tip: This article is already in your fresh snapshot. Next time use fromSnapshot: true (0-HTTP, saves D1 reads) or sync_article_search({ id: "${targetId}", showBody: true }).`
              : '';
          const nextStep = res.localEditsPreserved
            ? '\n\nYour local version is intact. Push it with sync_push to publish your edits, ' +
              'or re-run sync_pull with force: true to accept the remote version instead.'
            : '\n\nYou can now read or edit this local Markdown file directly.';

          return formatToolTextWithMeta(
            `${actionText}${titleText} (${res.slug})\nFile path: ${res.filePath}\nStatus: ${res.status}${preservedLine}${mediaMsg}${taxonomiesMsg}${quarantineLine}${warnLine}${freshSnapNudge}${nextStep}`,
            ctx.meta,
          );
        }

        // Batch sync mode: resolve collections (config-first -> remote discovery -> fallback)
        const targetResolution = await resolveRemoteTargetCollections({
          explicitCollection,
          configCollections: ctx.config.collections,
          defaultCollection: ctx.config.defaultCollection,
          origin,
          token: ctx.auth.token,
          refreshToken: ctx.auth.refreshToken,
        });
        const targetCollections = targetResolution.collections;

        const limit = resolvePostsSyncLimit(ctx.config, { postsSyncLimit: args.limit });
        const shouldPrune =
          args.prune !== undefined ? args.prune : args.noPrune ? false : undefined;
        const postsOnly = args.postsOnly === true;
        const includeMedia = args.includeMedia === true;

        // Pull articles and taxonomies via orchestrator facade
        const batchResult = await pullBatch({
          collection: targetCollections[0] || collection,
          collections: targetCollections,
          workspaceRoot: ctx.root,
          cache: ctx.cache,
          origin,
          token: ctx.auth.token,
          refreshToken: ctx.auth.refreshToken,
          limit,
          status: args.status,
          locale: args.locale,
          locales: ctx.config.locales,
          force: args.force,
          concurrency: resolveConcurrency(ctx.config),
          prune: shouldPrune,
          localMediaRefs,
          postsOnly,
          taxonomyCacheTtlSeconds: ctx.config.taxonomyCacheTtlSeconds,
          refreshTaxonomies: args.refreshTaxonomies,
          // Local-first media mirroring is default-ON for a batch pull; postsOnly skips it, matching the CLI.
          // The shared walk is bounded by `mediaSyncLimit`, matching the CLI too.
          mediaSync: !postsOnly,
          mediaSyncLimit: resolveMediaSyncLimit(ctx.config),
        });
        const discoveryWarnLine = targetResolution.warning
          ? `\n⚠️ ${targetResolution.warning}`
          : '';

        let taxonomiesMsg = '';
        if (batchResult.taxonomies) {
          const taxResult = batchResult.taxonomies;
          if (taxResult.error || taxResult.categoriesFailed || taxResult.tagsFailed) {
            taxonomiesMsg = `\n${formatTaxonomySyncFailure(taxResult)}`;
          } else {
            taxonomiesMsg = `\n${formatTaxonomySyncSuccess(taxResult)}.`;
          }
        }

        // v0.2.6 R3: termHints:false drops the hint block (batch token budget), taxonomies still sync.
        if (args.termHints !== false) {
          const taxSummary = getLocalTaxonomiesSummary(ctx.root);
          const taxHint = formatTaxonomiesHint(taxSummary);
          if (taxHint) {
            taxonomiesMsg += `\n\n${taxHint}`;
          }
        }

        const deletedMsg = batchResult.deleted ? `, ${batchResult.deleted} pruned` : '';
        // Sort items descending by filename (YYYYMMDD_ prefix / ULID) so newest articles appear first
        const sortedItems = [...batchResult.items].sort((a, b) =>
          compareArticleFilenameDesc(a.filePath, b.filePath),
        );
        const updatedItems = sortedItems.filter((i) => i.updated);
        const sampleItems = (updatedItems.length > 0 ? updatedItems : sortedItems).slice(0, 10);
        const listLines = sampleItems.map((item) => {
          const mainLine = `  - [${item.status}] ${item.filePath}${item.title ? ` (${item.title})` : ''}`;
          const hint = formatPreservedBlocksHint(item.preservedBlocks, '    ');
          return hint ? `${mainLine}\n${hint}` : mainLine;
        });
        const headerLabel =
          updatedItems.length > 0 ? 'Updated Articles' : 'Recent Articles in Workspace';
        const detailBlock =
          listLines.length > 0 ? `\n\n${headerLabel}:\n${listLines.join('\n')}` : '';

        const preservedMsg =
          batchResult.preserved && batchResult.preserved > 0
            ? `\n🛡️ ${batchResult.preserved} article(s) had unpushed local edits; Emit kept your local version (remote changes were NOT applied). Push them with sync_push, or re-run with force: true to accept the remote version instead.`
            : '';

        const pruneSkippedMsg =
          batchResult.pruneSkipped && batchResult.pruneSkipped.length > 0
            ? `\n${formatPruneSkippedArticlesNotice(batchResult.pruneSkipped, batchResult.windowLimit)}`
            : '';

        const quarantineNotices = sortedItems
          .map((item) => formatQuarantineNotice(item.quarantined))
          .filter((notice) => notice.length > 0);
        const quarantineMsg =
          quarantineNotices.length > 0 ? `\n\n${quarantineNotices.join('\n\n')}` : '';

        // 3. Pull media if includeMedia
        let mediaMsg = '';
        if (batchResult.media) {
          mediaMsg += `\n${formatLocalFirstMediaSummary(batchResult.media)}`;
          const orphanWarning = formatOrphanMediaWarning(batchResult.media.orphanStorageKeys);
          if (orphanWarning) mediaMsg += `\n${orphanWarning}`;
        }
        if (includeMedia) {
          const mediaLimit = resolveMediaSyncLimit(ctx.config);
          const mediaResult = await pullMedia({
            workspaceRoot: ctx.root,
            origin,
            token: ctx.auth.token,
            refreshToken: ctx.auth.refreshToken,
            limit: mediaLimit,
            downloadFiles: args.metadataOnly !== true,
            cache: ctx.cache,
          });
          mediaMsg += `\nMedia (library pass, limit ${mediaLimit}): ${mediaResult.total} items (${mediaResult.downloaded} downloaded, ${mediaResult.skipped} up-to-date).`;
        }

        const localesNote =
          batchResult.localesPulled && batchResult.localesPulled.length > 0
            ? `; locales: ${batchResult.localesPulled.join(', ')}`
            : '';
        const localeWarnMsg =
          batchResult.localeWarnings && batchResult.localeWarnings.length > 0
            ? `\n${batchResult.localeWarnings.map((w) => `⚠️ ${w}`).join('\n')}`
            : '';
        const warnLine = ctx.originWarning ? `\n\n${ctx.originWarning}` : '';
        return formatToolTextWithMeta(
          `✅ Synced ${batchResult.total} articles (${targetCollections.join(', ')}; ${batchResult.updated} updated, ${batchResult.skipped} up-to-date/skipped${deletedMsg}${localesNote}).${discoveryWarnLine}${localeWarnMsg}${taxonomiesMsg}${mediaMsg}${preservedMsg}${pruneSkippedMsg}${quarantineMsg}${detailBlock}${warnLine}`,
          ctx.meta,
          'You can now read or edit these local Markdown files directly.',
        );
      }),
  );

  // sync_pull_taxonomies
  server.tool(
    'sync_pull_taxonomies',
    'Pull remote categories and tags into local YAML definitions (categories/<locale>/<id>-<name>.yaml and tags/<locale>/<id>-<name>.yaml) and return a concise taxonomy summary. Use categories/<locale>/ and tags/<locale>/ to inspect valid category and tag IDs/slugs.',
    {
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, async (ctx) => {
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

        const taxSummary = getLocalTaxonomiesSummary(ctx.root);
        const taxHint = formatTaxonomiesHint(taxSummary);
        const hintBlock = taxHint ? `\n\n${taxHint}` : '';

        const statusLine =
          res.categoriesFailed || res.tagsFailed
            ? formatTaxonomySyncFailure(res)
            : `✅ Successfully pulled taxonomies (${res.categoriesCount} categories, ${res.tagsCount} tags) into categories/ and tags/.`;

        return formatToolTextWithMeta(`${statusLine}${hintBlock}`, ctx.meta);
      }),
  );

  // sync_pull_media
  server.tool(
    'sync_pull_media',
    'Download remote media assets and companion YAMLs into media/ (Remote). Supports targeted media referenced by an article ("article"), specific storageKeys, or full library ("all", heavy full-binary maintenance/backup only). Golden Path: use sync_snapshot + sync_media_search (0-HTTP) for discovery, sync_pull for article assets, and sync_prune_media to reset oversized media/. Unresolved body keys report as orphanStorageKeys and are never downloaded.',
    {
      article: z
        .string()
        .optional()
        .describe(
          'Target article ULID or Markdown file path to pull only media referenced by that article',
        ),
      storageKey: z
        .string()
        .optional()
        .describe(
          'Target a specific storageKey to mirror individually (e.g. chosen from sync_media_search)',
        ),
      collection: z
        .string()
        .optional()
        .describe('Collection name when using article (defaults to "posts")'),
      limit: z
        .number()
        .optional()
        .describe(
          'Maximum number of media items to pull (defaults to 100; bounded batch, routine workflows mirror referenced assets on-demand automatically)',
        ),
      all: z
        .boolean()
        .optional()
        .describe(
          'Maintenance/backup only (⚠️ NOT for routine use). Pull ALL media binaries from remote (can download thousands of files). Routine workflows do not need this because sync_pull mirrors referenced assets automatically. Reserve strictly for complete offline backups or migration diagnostics (defaults to false).',
        ),
      downloadFiles: z.boolean().optional().describe('Download binary files (defaults to true)'),
      noPrune: z
        .boolean()
        .optional()
        .describe('Do not prune local media when library walk is complete'),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, async (ctx) => {
        const metaSuffix = `\n\n_meta: ${JSON.stringify(ctx.meta)}`;

        if (args.storageKey) {
          const key = toStorageKey(args.storageKey);
          if (!key) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ Error: Invalid storageKey format: "${args.storageKey}". Storage keys must be formatted as <ulid>.<ext> or <ulid1>.<ulid2>.<ext>.`,
                },
              ],
            };
          }
          const res = await pullMedia({
            workspaceRoot: ctx.root,
            origin: ctx.origin,
            token: ctx.auth.token,
            refreshToken: ctx.auth.refreshToken,
            storageKeys: [key],
            downloadFiles: args.downloadFiles,
            cache: ctx.cache,
          });

          const orphanWarning = formatOrphanMediaWarning(res.orphanStorageKeys);
          if (res.total === 0 && res.orphanStorageKeys && res.orphanStorageKeys.length > 0) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `❌ Could not resolve targeted storageKey '${args.storageKey}' on remote.${orphanWarning ? `\n\n${orphanWarning}` : ''}${metaSuffix}`,
                },
              ],
            };
          }

          // Nothing was (re)downloaded, yet the key is not an orphan: the library walk left it outside its
          // window or local mirror metadata already confirms it. Say which, instead of claiming a pull.
          if (res.total === 0) {
            return formatToolTextWithMeta(
              `ℹ️ Targeted storageKey '${args.storageKey}' was not downloaded: ${
                res.verifiedStorageKeys && res.verifiedStorageKeys.length > 0
                  ? 'confirmed by local mirror metadata already in media/'
                  : 'not found within the bounded library walk'
              }. Run "emit pull-media --all" (or configure a larger "mediaSyncLimit" in .emit/config.json) for a complete library pass.${metaSuffix}`,
              ctx.meta,
            );
          }

          return formatToolTextWithMeta(
            `✅ Successfully pulled targeted media asset '${args.storageKey}': ${res.total} items (${res.downloaded} downloaded, ${res.skipped} skipped/up-to-date).${orphanWarning ? `\n\n${orphanWarning}` : ''}`,
            ctx.meta,
          );
        }

        const res = await pullMedia({
          workspaceRoot: ctx.root,
          origin: ctx.origin,
          token: ctx.auth.token,
          refreshToken: ctx.auth.refreshToken,
          article: args.article,
          collection: args.collection || ctx.config.defaultCollection,
          limit: resolveMediaSyncLimit(ctx.config, { mediaSyncLimit: args.limit }),
          all: args.all,
          prune: args.all ? true : !args.noPrune,
          downloadFiles: args.downloadFiles,
          cache: ctx.cache,
        });

        const orphanWarning = formatOrphanMediaWarning(res.orphanStorageKeys);
        if (args.article) {
          const failedMsg = res.failed ? `, ${res.failed} unresolved` : '';
          const verifiedCount = res.verifiedStorageKeys?.length ?? 0;
          const verifiedMsg = verifiedCount > 0 ? `, ${verifiedCount} verified/mirrored` : '';
          const idNote =
            res.unresolvedIds && !res.failed
              ? ` (${res.unresolvedIds} body ULID(s) are R2 storageKeys, not media record ids, so no id lookup was expected to match)`
              : '';
          const idsList =
            res.mediaIds && res.mediaIds.length > 0
              ? `\nMedia IDs: ${res.mediaIds.join(', ')}`
              : '';
          const keysList =
            res.orphanStorageKeys && res.orphanStorageKeys.length > 0
              ? `\nUnresolved Storage Keys (no matching record or local mirror): ${res.orphanStorageKeys.join(', ')}`
              : '';
          return formatToolTextWithMeta(
            `✅ Successfully pulled media for article '${res.articleId || args.article}': ${res.total} referenced item(s) (${res.downloaded} downloaded, ${res.skipped} skipped/up-to-date${verifiedMsg}${failedMsg}).${idNote}${idsList}${keysList}${orphanWarning ? `\n\n${orphanWarning}` : ''}`,
            ctx.meta,
          );
        }

        const deletedMsg = res.deleted ? `, ${res.deleted} pruned` : '';
        let pruneNotice = '';
        // A bounded walk proves nothing about records past its window, so pruning silently declined. Say so
        // explicitly — silence would read as "nothing to prune", which is the claim this run cannot make.
        if (res.pruneSkippedReason === 'incomplete_walk') {
          pruneNotice = `\n\n${formatPruneSkippedNotice(args.limit)}`;
        }
        return formatToolTextWithMeta(
          `✅ Successfully pulled media: ${res.total} items (${res.downloaded} downloaded, ${res.skipped} skipped/up-to-date${deletedMsg}).${formatMediaCoverageLine(res)}${pruneNotice}`,
          ctx.meta,
        );
      }),
  );

  // sync_prune_media
  server.tool(
    'sync_prune_media',
    'Emergency/cleanup local reset (0-HTTP): quarantines every attributable mirror in media/ (and unreferenced staged files in media/drafts/) not referenced by any current workspace article into media/_trash/. Requires a clean article tree (Guard G25: no modified/untracked/invalid articles). Unattributable files without a companion ULID are never touched.',
    {
      collection: z
        .string()
        .optional()
        .describe('Collection name to scan for article references (reference scan covers all)'),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, async (ctx) => {
        const collection = args.collection || ctx.config.defaultCollection;
        const res = await pullMedia({
          workspaceRoot: ctx.root,
          cache: ctx.cache,
          origin: ctx.origin,
          token: ctx.auth.token,
          collection,
          forcePrune: true,
        });
        const quarantined = res.quarantinedStems ?? [];
        const preview = quarantined.slice(0, 20);
        const extraCount = quarantined.length - preview.length;
        const stemsBlock =
          preview.length > 0
            ? `\nQuarantined stems (${quarantined.length}): ${preview.join(', ')}${extraCount > 0 ? ` (+${extraCount} more)` : ''}`
            : '';
        return formatToolTextWithMeta(
          `✅ Pruned ${quarantined.length} unreferenced media stem(s) to media/_trash/ (${res.keptReferenced ?? 0} kept-referenced, ${res.keptUnattributable ?? 0} kept-unattributable). Recover from media/_trash/ if needed.${stemsBlock}`,
          ctx.meta,
        );
      }),
  );
}
