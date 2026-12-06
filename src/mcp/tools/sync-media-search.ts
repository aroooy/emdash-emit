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

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  collectLocalMirrorIndex,
  pushMedia,
  searchLocalMirrorMedia,
} from '../../sync/media/index.js';
import { getLocalTaxonomiesSummary } from '../../sync/taxonomies.js';
import { buildSnapshotSearchFraming } from '../../presentation/article_report.js';
import {
  applyJsonOffload,
  compactMediaHit,
  type DetailMode,
  type OffloadMode,
} from '../../presentation/mcp_offload.js';
import type { ContextResolver } from '../context.js';
import { formatToolSuccess, withResolvedContext } from '../tool-errors.js';

export function registerSyncMediaSearchTool(
  server: McpServer,
  resolveContext: ContextResolver,
): void {
  server.tool(
    'sync_media_search',
    'Search media across local media/ mirrors and .emit/cache.db snapshot (0-HTTP exhaustive) by keyword or since/until date, or omit query to browse newest assets. Defaults to detail:"compact" and offload:"auto" (.emit/queries/); supports facets:true and detail:"full"/offload:"never". Set mirroredOnly=true for local binaries; if snapshotStatus is missing/stale, run sync_snapshot(capture).',
    {
      query: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Literal keyword (case-insensitive substring). Regex is not supported. Omit to browse by recency.',
        ),
      limit: z.number().optional().describe('Max hits to return (default 20, capped at 50)'),
      mirroredOnly: z
        .boolean()
        .optional()
        .describe(
          'Restrict output to assets already mirrored locally (excludes snapshot-only records)',
        ),
      since: z
        .string()
        .optional()
        .describe(
          'Only assets created on or after this date: "today", "yesterday", or YYYY-MM-DD (local time)',
        ),
      until: z
        .string()
        .optional()
        .describe('Only assets created on or before this date (same formats as since)'),
      suggestKeywords: z
        .boolean()
        .optional()
        .describe('Append top local tag slugs as extra search hints'),
      facets: z
        .boolean()
        .optional()
        .describe(
          'Include 0-HTTP pre-limit counts (byMimeType, byMirrored, byYear); auto-enabled on offload',
        ),
      sort: z
        .enum(['createdAt:desc', 'createdAt:asc'])
        .optional()
        .describe(
          'Sort results by createdAt ("createdAt:desc" for newest first, or "createdAt:asc")',
        ),
      unusedOnly: z
        .boolean()
        .optional()
        .describe(
          'Return only media not referenced by local articles or snapshot_articles (0-HTTP, with snapshotStatus framing)',
        ),
      detail: z
        .enum(['compact', 'full'])
        .optional()
        .describe(
          'Response detail level: "compact" (default, omits nulls/redundant meta) or "full"',
        ),
      offload: z
        .enum(['auto', 'never', 'always'])
        .optional()
        .describe(
          'Offload large payloads (>6KB or >10 hits) to .emit/queries/: "auto" (default), "never", or "always"',
        ),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, async (ctx) => {
        const detailMode: DetailMode = args.detail ?? 'compact';
        const offloadMode: OffloadMode = args.offload ?? 'auto';
        const wantFacets =
          args.facets !== false && (Boolean(args.facets) || offloadMode !== 'never');

        const mirrorIndex = collectLocalMirrorIndex(ctx.root, ctx.cache);
        const result = searchLocalMirrorMedia({
          query: args.query,
          since: args.since,
          until: args.until,
          limit: args.limit,
          mirrorIndex,
          cache: ctx.cache,
          mirroredOnly: Boolean(args.mirroredOnly),
          facets: wantFacets,
          sort: args.sort,
          unusedOnly: Boolean(args.unusedOnly),
          workspaceRoot: ctx.root,
        });

        const framing = buildSnapshotSearchFraming({
          snapshot: result.snapshot,
          hitCount: result.hits.length,
          totalCount: result.totalCount,
          truncated: result.truncated,
          walkComplete: result.walkComplete,
          isLive: false,
          query: args.query,
          kind: 'media',
          isMcp: true,
        });

        let tagHints: string[] | undefined = undefined;
        if (args.suggestKeywords) {
          try {
            const tax = getLocalTaxonomiesSummary(ctx.root);
            if (tax.tags.length > 0) {
              tagHints = tax.tags.slice(0, 10).map((t) => t.slug);
            }
          } catch {
            // Taxonomy reading failure is non-fatal
          }
        }

        const formattedHits =
          detailMode === 'full' ? result.hits : result.hits.map((h) => compactMediaHit(h));

        const payload: Record<string, unknown> = {
          ...(detailMode === 'full' || args.query ? { query: args.query ?? null } : {}),
          scannedCount: result.scannedCount,
          walkComplete: result.walkComplete,
          totalCount: result.totalCount,
          truncated: result.truncated,
          hits: formattedHits,
          ...framing,
        };
        if (detailMode === 'full') {
          if (result.snapshot) payload.snapshot = result.snapshot;
        } else if (result.snapshot) {
          payload.snapshotCount = result.snapshot.mediaCount;
        }
        if (args.facets === true && result.facets) payload.facets = result.facets;
        if (args.since) payload.since = args.since;
        if (args.until) payload.until = args.until;
        if (tagHints) payload.tagHints = tagHints;
        if (result.articleSnapshotStatus) {
          payload.articleSnapshotStatus = result.articleSnapshotStatus;
        }
        if (result.unusedCoverageWarning) {
          payload.unusedCoverageWarning = result.unusedCoverageWarning;
        }

        const offloaded = applyJsonOffload({
          workspaceRoot: ctx.root,
          kind: 'media-search',
          mode: offloadMode,
          fullPayload: {
            ...payload,
            ...(result.facets ? { facets: result.facets } : {}),
          },
          hitCount: result.hits.length,
          buildSummary: (offloadPath, offloadBytes) => ({
            totalCount: result.totalCount,
            scannedCount: result.scannedCount,
            truncated: result.truncated,
            ...(result.facets ? { facets: result.facets } : {}),
            firstHits: formattedHits.slice(0, 5),
            offloadPath,
            offloadBytes,
            hint: `Full results (${formattedHits.length} hits) written to ${offloadPath}. Narrow filters or read the file.`,
            ...framing,
            ...(result.articleSnapshotStatus
              ? { articleSnapshotStatus: result.articleSnapshotStatus }
              : {}),
            ...(result.unusedCoverageWarning
              ? { unusedCoverageWarning: result.unusedCoverageWarning }
              : {}),
            ...(result.snapshot ? { snapshotCount: result.snapshot.mediaCount } : {}),
          }),
        });

        return formatToolSuccess(offloaded.payload, ctx.meta);
      }),
  );

  server.tool(
    'sync_push_media',
    'Upload local image file(s) to EmDash and/or update alt/caption metadata on existing media records (Remote). Accepts media/drafts/* or external paths (promoted to media/<markdownRef>.<ext>), companion media/*.yaml paths, or a 26-char mediaId/storageKey. Pass alt="" or caption="" to clear existing metadata.',
    {
      targets: z
        .array(z.string().min(1))
        .min(1)
        .describe(
          'One or more local image paths (e.g. "media/drafts/hero.jpg"), companion YAML paths ("media/<stem>.yaml"), storageKeys, or 26-char mediaIds.',
        ),
      alt: z
        .string()
        .optional()
        .describe(
          'Alt text to set on the media record(s) (pass "" to clear). Omit when pushing edits from a local media/<stem>.yaml file.',
        ),
      caption: z
        .string()
        .optional()
        .describe(
          'Caption text to set on the media record(s) (pass "" to clear). Omit when pushing edits from a local media/<stem>.yaml file.',
        ),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, async (ctx) => {
        const result = await pushMedia({
          workspaceRoot: ctx.root,
          origin: ctx.origin,
          token: ctx.auth.token,
          refreshToken: ctx.auth.refreshToken,
          targets: args.targets,
          alt: args.alt,
          caption: args.caption,
          cache: ctx.cache,
        });

        return formatToolSuccess(
          {
            total: result.items.length,
            items: result.items,
          },
          ctx.meta,
        );
      }),
  );
}
