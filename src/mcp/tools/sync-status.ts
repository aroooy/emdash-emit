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
import {
  getWorkspaceStatus,
  filterStatusItems,
  buildTranslationCoverage,
  findSameUlidSiblingWarnings,
  type WorkspaceStatusResult,
} from '../../sync/status.js';
import { formatToolError, formatToolSuccess, withResolvedContext } from '../tool-errors.js';
import { applyJsonOffload, type OffloadMode } from '../../presentation/mcp_offload.js';
import { resolvePostsSyncLimit } from '../../utils/sync-limit-precedence.js';
import { isSnapshotStale, snapshotAgeDays } from '../../utils/snapshot-freshness.js';
import { discoverLocalCollections } from '../../utils/workspace.js';

const MAX_ACTION_REQUIRED = 30;
const MAX_RECENT_SYNCED = 5;

export function registerSyncStatusTool(server: McpServer, resolveContext: ContextResolver): void {
  server.tool(
    'sync_status',
    'Inspect local workspace sync status with articles sorted newest-first (0-HTTP). Returns summary counts, SAME_ULID_SIBLING warnings, window coverage (postsSyncLimit, localTracked, snapshot localeBreakdown), and capped actionRequired items. Filter with search, slugFilter, translationGroup, status, or syncStatus; use i18n=true for translation coverage.',
    {
      collection: z
        .string()
        .optional()
        .describe('Collection name to inspect (omit to scan all discovered collections)'),
      search: z
        .string()
        .optional()
        .describe('Search query matching article title, slug, ID, or file path'),
      slugFilter: z.string().optional().describe('Filter articles by exact or partial slug'),
      status: z
        .enum(['draft', 'published'])
        .optional()
        .describe('Filter by article publication status (draft or published)'),
      syncStatus: z
        .enum(['synced', 'modified', 'untracked', 'invalid'])
        .optional()
        .describe('Filter by synchronization state'),
      translationGroup: z
        .string()
        .optional()
        .describe('Filter articles by translationGroup ULID (returns all locales in the group)'),
      i18n: z
        .boolean()
        .optional()
        .describe(
          'Include translation coverage across locales (summary-first: group counts + capped missing pairs; use coverageDetail for per-group articles)',
        ),
      coverageDetail: z
        .boolean()
        .optional()
        .describe('With i18n: true, include full per-group article details (larger payload)'),
      offload: z
        .enum(['auto', 'never', 'always'])
        .optional()
        .describe(
          'Offload large payloads (>6KB, e.g. coverageDetail:true) to .emit/queries/: "auto" (default), "never", or "always"',
        ),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, (ctx) => {
        const targetCollections = args.collection
          ? [args.collection]
          : discoverLocalCollections(ctx.root, ctx.config);
        const collection = targetCollections[0] || ctx.config.defaultCollection;
        let status: WorkspaceStatusResult;
        try {
          status = getWorkspaceStatus(
            ctx.root,
            ctx.cache,
            args.collection ? collection : targetCollections,
          );
        } catch (error) {
          return formatToolError(error);
        }

        const isFiltered = Boolean(
          args.search || args.slugFilter || args.status || args.syncStatus || args.translationGroup,
        );
        const filteredList = isFiltered
          ? filterStatusItems(status.items, {
              search: args.search,
              slugFilter: args.slugFilter,
              status: args.status,
              syncStatus: args.syncStatus,
              translationGroup: args.translationGroup,
            })
          : null;

        // Extract action-required items (modified, invalid, untracked)
        // Cap invalid items at 10 to prevent verbose error stack traces from blowing the token budget
        const MAX_INVALID_MCP_ITEMS = 10;
        let invalidSeen = 0;
        const cappedActionItems = status.items.filter((item) => {
          if (item.syncStatus === 'synced') return false;
          if (item.syncStatus === 'invalid') {
            invalidSeen++;
            return invalidSeen <= MAX_INVALID_MCP_ITEMS;
          }
          return true;
        });
        const invalidTruncated = Math.max(0, status.summary.invalid - MAX_INVALID_MCP_ITEMS);

        const actionRequired = cappedActionItems.slice(0, MAX_ACTION_REQUIRED);
        const rawActionRequiredCount = status.items.filter((i) => i.syncStatus !== 'synced').length;
        const actionRequiredTruncated =
          rawActionRequiredCount > MAX_ACTION_REQUIRED || invalidTruncated > 0;

        // Extract recent synced articles
        const allSynced = status.items.filter((item) => item.syncStatus === 'synced');
        const recentArticles = allSynced.slice(0, MAX_RECENT_SYNCED);
        const recentArticlesTruncated = allSynced.length > MAX_RECENT_SYNCED;

        const uncachedInvalid = status.items.filter(
          (item) => item.syncStatus === 'invalid' && item.cached === false,
        );
        const exampleUncachedId =
          uncachedInvalid.find((i) => i.id && i.id !== 'unknown')?.id || '<ULID>';

        const warnings: string[] = [];
        if (ctx.originWarning) warnings.push(ctx.originWarning);
        if (status.summary.conflicts > 0) {
          warnings.push(
            `⚠️ ${status.summary.conflicts} unreviewed quarantine copy(ies) in content/${collection}/conflicts/`,
          );
        }
        for (const sw of findSameUlidSiblingWarnings(status.items)) {
          warnings.push(`⚠️ ${sw.message}`);
        }

        const snapMeta = ctx.cache.getSnapshotMeta(collection);
        const snapAgeDays = snapMeta ? snapshotAgeDays(snapMeta.capturedAt) : null;

        const responsePayload = {
          summary: status.summary,
          hasUnpublishedDraftCount: status.summary.flags?.hasUnpublishedDraft || 0,
          actionRequired,
          actionRequiredTruncated,
          recentArticles,
          recentArticlesTruncated,
          total: status.summary.total,
          searchQuery: args.search || args.slugFilter || null,
          ...(isFiltered ? { filteredArticles: filteredList } : {}),
          // Fallback for callers expecting .items:
          items: isFiltered ? filteredList : [...actionRequired, ...recentArticles],
          ...(warnings.length > 0 ? { warnings } : {}),
          ...(invalidTruncated > 0
            ? {
                invalidTruncated,
                invalidNote: `...and ${invalidTruncated} more invalid frontmatter file(s) omitted to conserve context.`,
              }
            : {}),
          ...(actionRequiredTruncated && invalidTruncated === 0
            ? {
                actionRequiredNote: `...and ${rawActionRequiredCount - MAX_ACTION_REQUIRED} more action-required item(s) omitted. Use search or slugFilter to narrow down.`,
              }
            : {}),
          ...(status.summary.invalid > 0
            ? {
                healableInvalid: status.summary.healableInvalid,
                unrecoverableInvalid: status.summary.invalid - status.summary.healableInvalid,
                repairHint:
                  uncachedInvalid.length > 0
                    ? `Run sync_pull to automatically repair cached invalid frontmatter (syntax-only re-quoting; local body is strictly preserved). For ${uncachedInvalid.length} uncached file(s) outside the sliding window, run sync_pull with id: "${exampleUncachedId}" (or "emit pull ${exampleUncachedId}" in CLI).`
                    : status.summary.healableInvalid === status.summary.invalid
                      ? `Run sync_pull (or "emit pull" in CLI) to automatically repair all ${status.summary.invalid} invalid frontmatter file(s): cached articles whose remote revision is unchanged are healed locally with syntax-only re-quoting and no article fetch, so this stays fast even for large corpora. Healing changes only YAML quoting, not values, so the canonical file stays in sync and the remote content is left untouched.`
                      : `Run sync_pull (or "emit pull" in CLI) to automatically repair ${status.summary.healableInvalid} of ${status.summary.invalid} invalid file(s) with syntax-only re-quoting; the remaining ${status.summary.invalid - status.summary.healableInvalid} file(s) have unrecoverable frontmatter and must be edited manually.`,
              }
            : {}),
          ...(status.summary.conflicts > 0
            ? {
                conflictsNote: `${status.summary.conflicts} preserved local copy(ies) exist in content/<collection>/conflicts/ (sync conflicts and deletion rescue backups are both preserved here). Review each copy, merge valuable content manually, or use sync_conflicts (action: 'list' | 'diff' | 'resolve'). Preserved copies are never pushed or pruned automatically, and sync_push refuses a content/<collection>/conflicts/ path with QUARANTINED_COPY_NOT_PUSHABLE.`,
              }
            : {}),
          window: {
            postsSyncLimit: resolvePostsSyncLimit(ctx.config),
            localTracked: status.summary.total,
            ...(snapMeta
              ? {
                  remoteArticles: snapMeta.articleCount,
                  localeBreakdown: ctx.cache.getSnapshotLocaleCounts(collection),
                }
              : {}),
            note: 'localTracked counts all local Markdown files before filters (including draft-only and invalid), so it can differ from remoteArticles.',
          },
          ...(snapMeta
            ? {
                snapshot: {
                  capturedAt: snapMeta.capturedAt,
                  capturedAtIso: new Date(snapMeta.capturedAt).toISOString(),
                  ageDays: snapAgeDays,
                  stale: snapMeta ? isSnapshotStale(snapMeta.capturedAt) : false,
                  articleCount: snapMeta.articleCount,
                  mediaCount: snapMeta.mediaCount,
                },
              }
            : {}),
          ...(args.i18n
            ? {
                translationCoverage: buildTranslationCoverage(status.items, {
                  includeGroups: args.coverageDetail === true,
                }),
              }
            : {}),
        };

        const offloadMode: OffloadMode = args.offload ?? (args.coverageDetail ? 'auto' : 'never');
        const offloaded = applyJsonOffload({
          workspaceRoot: ctx.root,
          kind: 'status',
          mode: offloadMode,
          fullPayload: responsePayload,
          buildSummary: (offloadPath, offloadBytes) => ({
            summary: responsePayload.summary,
            window: responsePayload.window,
            ...(responsePayload.snapshot ? { snapshot: responsePayload.snapshot } : {}),
            ...(responsePayload.conflictsNote
              ? { conflictsNote: responsePayload.conflictsNote }
              : {}),
            ...(responsePayload.warnings ? { warnings: responsePayload.warnings } : {}),
            offloadPath,
            offloadBytes,
            hint: `Full status payload written to ${offloadPath}. Use read_file or offload="never".`,
          }),
        });

        return formatToolSuccess(offloaded.payload, ctx.meta);
      }),
  );
}
