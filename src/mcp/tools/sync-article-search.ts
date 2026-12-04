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
import { searchRemoteArticles } from '../../sync/article_search/index.js';
import { buildSnapshotSearchFraming } from '../../presentation/article_report.js';
import {
  applyJsonOffload,
  compactArticleHit,
  writeBodyOffloadFile,
  type DetailMode,
  type OffloadMode,
} from '../../presentation/mcp_offload.js';
import type { ContextResolver } from '../context.js';
import { formatToolSuccess, withResolvedContext } from '../tool-errors.js';

export function registerSyncArticleSearchTool(
  server: McpServer,
  resolveContext: ContextResolver,
): void {
  server.tool(
    'sync_article_search',
    'Search articles across local + .emit/cache.db snapshot (0-HTTP: id, query, locale, missingLocale, ungrouped, tag, category, status, slug, translationGroup, since/until, showBody, bodyOut, facets), or live:true for keyword-only remote FTS. Defaults to detail:"compact" and offload:"auto" (.emit/queries/); use detail:"full" or offload:"never" for raw output. See sync_guide(topic:"search").',
    {
      id: z
        .string()
        .optional()
        .describe('Exact 26-char article ULID (0-HTTP; pair with showBody:true to read body)'),
      collection: z
        .string()
        .optional()
        .describe('Filter by collection slug (omit to search all local + snapshot collections)'),
      query: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Search keyword (matched on title, slug, excerpt, body). Omit to browse by recency (default mode only).',
        ),
      tag: z.string().optional().describe('Filter by tag slug (default mode only)'),
      category: z.string().optional().describe('Filter by category slug (default mode only)'),
      status: z
        .enum(['draft', 'published'])
        .optional()
        .describe('Filter by status: "draft" or "published" (default mode only)'),
      slug: z.string().optional().describe('Filter by article slug substring'),
      locale: z.string().optional().describe('Filter by article locale (e.g. "ja", "en")'),
      missingLocale: z
        .string()
        .optional()
        .describe(
          'Find articles lacking a translation in this locale across local + snapshot (default mode only)',
        ),
      ungrouped: z
        .boolean()
        .optional()
        .describe('Filter to articles without a translationGroup (default mode only)'),
      translationGroup: z
        .string()
        .optional()
        .describe('Filter by translationGroup ULID (default mode only)'),
      since: z
        .string()
        .optional()
        .describe(
          'Only articles created/published on or after this date: "today", "yesterday", or YYYY-MM-DD (local time; default mode only)',
        ),
      until: z
        .string()
        .optional()
        .describe(
          'Only articles created/published on or before this date (same formats as since; default mode only)',
        ),
      dateField: z
        .enum(['publishedAt', 'updatedAt', 'createdAt'])
        .optional()
        .describe(
          'Date field for comparison (default: publishedAt for published, createdAt for draft)',
        ),
      live: z
        .boolean()
        .optional()
        .describe(
          'Query remote EmDash FTS endpoint directly (keyword-only; rejects tag/category/date/status filters; trigram queries < 3 chars may miss)',
        ),
      limit: z
        .number()
        .optional()
        .describe('Max hits to return (default 20, max 50; 3/max 5 with showBody without id)'),
      showBody: z
        .boolean()
        .optional()
        .describe('Include verified Markdown body on returned hits (0-HTTP; default mode only)'),
      bodyOut: z
        .boolean()
        .optional()
        .describe(
          'Write bodies to .emit/queries/bodies/<id>.md instead of inlining (with showBody=true; raises cap to 10/max 20)',
        ),
      maxBodyChars: z
        .number()
        .optional()
        .describe('Max body characters per hit when showBody=true (default 8000, max 32000)'),
      facets: z
        .boolean()
        .optional()
        .describe(
          'Include 0-HTTP pre-limit counts (byCategory, byPresentLocales, byYear, byStatus); auto-enabled on offload',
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
      includeConflicts: z
        .boolean()
        .optional()
        .describe(
          'Include quarantined rescue copies from content/<collection>/conflicts/ in results',
        ),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, async (ctx) => {
        const isLive = Boolean(args.live);
        const detailMode: DetailMode = args.detail ?? 'compact';
        const offloadMode: OffloadMode = args.offload ?? 'auto';
        const wantBodyOut = Boolean(args.bodyOut);
        const wantFacets =
          !isLive && args.facets !== false && (Boolean(args.facets) || offloadMode !== 'never');

        const result = await searchRemoteArticles({
          id: args.id,
          collection: args.collection,
          query: args.query,
          tag: args.tag,
          category: args.category,
          status: args.status,
          slug: args.slug,
          locale: args.locale,
          missingLocale: args.missingLocale,
          ungrouped: Boolean(args.ungrouped),
          translationGroup: args.translationGroup,
          since: args.since,
          until: args.until,
          dateField: args.dateField,
          live: isLive,
          showBody: Boolean(args.showBody),
          bodyOut: wantBodyOut,
          maxBodyChars: args.maxBodyChars,
          facets: wantFacets,
          limit: args.limit,
          includeConflicts: Boolean(args.includeConflicts),
          workspaceRoot: ctx.root,
          origin: ctx.origin,
          token: ctx.auth.token,
          cache: ctx.cache,
        });

        const framing = buildSnapshotSearchFraming({
          snapshot: result.snapshot,
          hitCount: result.hits.length,
          totalCount: result.totalCount,
          truncated: result.truncated,
          walkComplete: result.walkComplete,
          isLive,
          query: args.query,
          kind: 'article',
          isMcp: true,
        });

        const bodyOutMap = new Map<string, { bodyPath: string; bodyChars: number }>();
        if (wantBodyOut && args.showBody) {
          for (const hit of result.hits) {
            if (hit.body !== undefined) {
              const written = writeBodyOffloadFile(ctx.root, hit.id, hit.body);
              bodyOutMap.set(hit.id, { bodyPath: written.relPath, bodyChars: written.chars });
            }
          }
        }

        const omitBrowseMatchedOn =
          !args.query &&
          result.hits.length > 0 &&
          result.hits.every((h) => h.matchedOn.length === 1 && h.matchedOn[0] === 'recency');

        const formattedHits =
          detailMode === 'full'
            ? result.hits.map((h) => {
                const bodyInfo = bodyOutMap.get(h.id);
                if (!bodyInfo) return h;
                const { body: _b, bodyTruncated: _bt, ...rest } = h;
                return { ...rest, ...bodyInfo };
              })
            : result.hits.map((h) =>
                compactArticleHit(h, {
                  omitBrowseMatchedOn,
                  bodyOutInfo: bodyOutMap.get(h.id),
                }),
              );

        const payload: Record<string, unknown> = {
          ...(detailMode === 'full' || args.query ? { query: args.query ?? null } : {}),
          searchMode: result.searchMode,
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
          payload.snapshotCount = result.snapshot.articleCount;
        }
        if (args.facets === true && result.facets) payload.facets = result.facets;
        if (typeof result.snapshotEnrichedCount === 'number') {
          payload.snapshotEnrichedCount = result.snapshotEnrichedCount;
        }
        if (args.since) payload.since = args.since;
        if (args.until) payload.until = args.until;
        if (args.tag) payload.tag = args.tag;
        if (args.category) payload.category = args.category;
        if (args.status) payload.status = args.status;

        const offloaded = applyJsonOffload({
          workspaceRoot: ctx.root,
          kind: 'article-search',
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
            hint: `Full results (${formattedHits.length} hits) written to ${offloadPath}. Narrow filters using facets or read the file.`,
            ...framing,
            ...(result.snapshot ? { snapshotCount: result.snapshot.articleCount } : {}),
          }),
        });

        return formatToolSuccess(offloaded.payload, ctx.meta);
      }),
  );
}
