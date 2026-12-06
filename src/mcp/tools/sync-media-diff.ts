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
import { runMediaDiff } from '../../sync/media/index.js';
import { applyJsonOffload, type OffloadMode } from '../../presentation/mcp_offload.js';
import { formatToolSuccess, withResolvedContext } from '../tool-errors.js';
import { DEFAULT_COLLECTION } from '../../utils/config.js';

export function registerSyncMediaDiffTool(
  server: McpServer,
  resolveContext: ContextResolver,
): void {
  server.tool(
    'sync_media_diff',
    'Compare Tier 1 Markdown image alt texts in local article(s) against mirrored media YAML / snapshot_media alt and caption metadata (0-HTTP, read-only; skips opaque ec:block fences). Reports only mismatched images. Defaults to offload:"auto" (.emit/queries/).',
    {
      filePath: z
        .string()
        .optional()
        .describe('Relative path to a single Markdown article to inspect'),
      id: z.string().optional().describe('Article ULID to inspect'),
      collection: z
        .string()
        .optional()
        .describe('Collection to scan when omitting filePath and id (defaults to "posts")'),
      locale: z
        .string()
        .optional()
        .describe('Filter mismatches to a specific article locale (e.g. "ja")'),
      reason: z
        .enum(['missing-media-alt', 'missing-article-alt', 'text-diff'])
        .optional()
        .describe(
          'Filter mismatches by reason ("missing-media-alt", "missing-article-alt", or "text-diff")',
        ),
      offload: z
        .enum(['auto', 'never', 'always'])
        .optional()
        .describe(
          'Offload large mismatch payloads (>6KB) to .emit/queries/: "auto" (default), "never", or "always"',
        ),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, (ctx) => {
        const offloadMode: OffloadMode = args.offload ?? 'auto';
        const collection = args.collection || ctx.config.defaultCollection || DEFAULT_COLLECTION;
        const result = runMediaDiff({
          workspaceRoot: ctx.root,
          cache: ctx.cache,
          filePath: args.filePath,
          id: args.id,
          collection,
          locale: args.locale,
          reason: args.reason,
        });

        const offloaded = applyJsonOffload({
          workspaceRoot: ctx.root,
          kind: 'media-diff',
          mode: offloadMode,
          fullPayload: result as unknown as Record<string, unknown>,
          buildSummary: (offloadPath, offloadBytes) => ({
            scannedArticles: result.scannedArticles,
            checkedImages: result.checkedImages,
            totalMismatchCount: result.totalMismatchCount,
            mismatchCount: result.mismatchCount,
            byReason: result.byReason,
            byLocale: result.byLocale,
            firstMismatches: result.mismatches.slice(0, 10),
            offloadPath,
            offloadBytes,
            hint: `Full media-diff (${result.mismatchCount} mismatch(es)) written to ${offloadPath}.`,
          }),
        });

        return formatToolSuccess(offloaded.payload, ctx.meta);
      }),
  );
}
