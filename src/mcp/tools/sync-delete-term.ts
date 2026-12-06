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
import { deleteTaxonomyTerm } from '../../sync/taxonomies.js';
import { formatToolSuccess, withResolvedContext } from '../tool-errors.js';

export function registerSyncDeleteTermTool(
  server: McpServer,
  resolveContext: ContextResolver,
): void {
  server.tool(
    'sync_delete_term',
    'Delete a category or tag term (0-HTTP for offline drafts/ terms; Remote DELETE for synced terms, single locale variant). Enforces TERM_HAS_CHILDREN_PROTECTION (ULID parentId check) and TERM_IN_USE_PROTECTION (local article scan, no bypass). Rescues deleted YAML to categories/_trash/ or tags/_trash/ unless noBackup=true; pass dryRun=true for 0-HTTP preview.',
    {
      taxonomy: z.enum(['category', 'tag']).describe('Taxonomy type: "category" or "tag"'),
      target: z
        .string()
        .min(1)
        .describe('Term ULID, workspace-relative YAML path, or slug (decoded or percent-encoded)'),
      locale: z
        .string()
        .optional()
        .describe('Locale selector when multiple locales share the same slug'),
      dryRun: z
        .boolean()
        .optional()
        .describe('Preview deletion, child check, and local references without deleting (0-HTTP)'),
      noBackup: z
        .boolean()
        .optional()
        .describe('Skip moving deleted YAML into categories/_trash/ or tags/_trash/'),
      collection: z
        .string()
        .optional()
        .describe('Collection to scan for local article references (defaults to "posts")'),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, async (ctx) => {
        const result = await deleteTaxonomyTerm({
          workspaceRoot: ctx.root,
          taxonomy: args.taxonomy,
          target: args.target,
          locale: args.locale,
          collection: args.collection || ctx.config.defaultCollection,
          dryRun: args.dryRun,
          noBackup: args.noBackup,
          origin: ctx.origin,
          token: ctx.auth?.token,
          refreshToken: ctx.auth?.refreshToken,
          cache: ctx.cache,
        });
        if (!result.dryRun && !result.isDraft) {
          ctx.cache.deleteSyncMetadata(
            `taxonomies_synced_at:${ctx.origin.trim().replace(/\/+$/, '')}`,
          );
        }
        return formatToolSuccess(result as unknown as Record<string, unknown>, ctx.meta);
      }),
  );
}
