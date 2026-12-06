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
  listConflicts,
  diffConflict,
  resolveConflict,
  pruneConflicts,
} from '../../sync/conflicts.js';
import { applyJsonOffload, type OffloadMode } from '../../presentation/mcp_offload.js';
import { formatToolError, formatToolSuccess, withResolvedContext } from '../tool-errors.js';
import { DEFAULT_COLLECTION } from '../../utils/config.js';

export function registerSyncConflictsTool(
  server: McpServer,
  resolveContext: ContextResolver,
): void {
  server.tool(
    'sync_conflicts',
    'Manage quarantined sync conflict copies (.conflict.md) and deletion rescue backups (.deleted.md) in content/<collection>/conflicts/. Actions: "list" (view quarantined files and types), "diff" (inspect line-by-line differences against canonical live article), "resolve" (strategy "accept-local" to restore/replace canonical article, or "accept-canonical" to discard quarantined copy), and "prune" (clean up eligible quarantined copies with safety checks).',
    {
      action: z
        .enum(['list', 'diff', 'resolve', 'prune'])
        .describe('Operation to perform: "list", "diff", "resolve", or "prune"'),
      filePath: z
        .string()
        .optional()
        .describe(
          'Target conflict file path or filename in content/<collection>/conflicts/ (required for diff and resolve)',
        ),
      strategy: z
        .enum(['accept-local', 'accept-canonical'])
        .optional()
        .describe(
          'Resolution strategy for action="resolve": "accept-local" (restore/apply quarantined copy) or "accept-canonical" (discard quarantined copy)',
        ),
      force: z
        .boolean()
        .optional()
        .describe('Force overwrite canonical article even if it has unpushed local modifications'),
      olderThan: z
        .string()
        .optional()
        .describe(
          'For action="prune": duration string (e.g. "7d", "24h") to prune only copies older than this age',
        ),
      dryRun: z
        .boolean()
        .optional()
        .describe('For action="prune": simulate pruning without deleting any files'),
      allowOrphanRescues: z
        .boolean()
        .optional()
        .describe(
          'For action="prune": allow pruning orphan deleted rescue copies (.deleted.md) without live canonical files',
        ),
      collection: z
        .string()
        .optional()
        .describe('Collection containing conflicts (defaults to "posts")'),
      offload: z
        .enum(['auto', 'never', 'always'])
        .optional()
        .describe(
          'Offload large list/diff payloads (>6KB) to .emit/queries/: "auto" (default), "never", or "always"',
        ),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, (ctx) => {
        const collection = args.collection || ctx.config.defaultCollection || DEFAULT_COLLECTION;
        const offloadMode: OffloadMode = args.offload ?? 'auto';

        if (args.action === 'list') {
          const items = listConflicts(ctx.root, collection);
          const fullPayload = {
            conflicts: items,
            count: items.length,
            collection,
          };
          const offloaded = applyJsonOffload({
            workspaceRoot: ctx.root,
            kind: 'conflicts-list',
            mode: offloadMode,
            fullPayload,
            hitCount: items.length,
            buildSummary: (offloadPath, offloadBytes) => ({
              count: items.length,
              collection,
              firstConflicts: items.slice(0, 5),
              offloadPath,
              offloadBytes,
              hint: `Full conflict list (${items.length} items) written to ${offloadPath}.`,
            }),
          });
          return formatToolSuccess(offloaded.payload, ctx.meta);
        }

        if (args.action === 'diff') {
          if (!args.filePath) {
            return formatToolError(
              new Error('action="diff" requires "filePath" parameter.'),
              ctx.meta,
            );
          }
          const diffResult = diffConflict({
            workspaceRoot: ctx.root,
            filePath: args.filePath,
            collection,
          });
          const fullPayload = diffResult as unknown as Record<string, unknown>;
          const offloaded = applyJsonOffload({
            workspaceRoot: ctx.root,
            kind: 'conflicts-diff',
            mode: offloadMode,
            fullPayload,
            buildSummary: (offloadPath, offloadBytes) => ({
              filePath: args.filePath,
              collection,
              offloadPath,
              offloadBytes,
              hint: `Large conflict diff written to ${offloadPath}. Use read_file or offload="never".`,
            }),
          });
          return formatToolSuccess(offloaded.payload, ctx.meta);
        }

        if (args.action === 'resolve') {
          if (!args.filePath) {
            return formatToolError(
              new Error('action="resolve" requires "filePath" parameter.'),
              ctx.meta,
            );
          }
          if (!args.strategy) {
            return formatToolError(
              new Error(
                'action="resolve" requires "strategy" parameter ("accept-local" or "accept-canonical").',
              ),
              ctx.meta,
            );
          }

          const res = resolveConflict({
            workspaceRoot: ctx.root,
            cache: ctx.cache,
            filePath: args.filePath,
            strategy: args.strategy,
            force: args.force,
            collection,
          });
          return formatToolSuccess(res as unknown as Record<string, unknown>, ctx.meta);
        }

        if (args.action === 'prune') {
          const res = pruneConflicts({
            workspaceRoot: ctx.root,
            cache: ctx.cache,
            collection,
            olderThan: args.olderThan,
            dryRun: args.dryRun,
            allowOrphanRescues: args.allowOrphanRescues,
          });
          return formatToolSuccess(res as unknown as Record<string, unknown>, ctx.meta);
        }

        return formatToolError(
          new Error(
            `Unknown action "${args.action}". Must be "list", "diff", "resolve", or "prune".`,
          ),
          ctx.meta,
        );
      }),
  );
}
