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
import { previewArticle } from '../../sync/orchestrator.js';
import { getWorkspaceStatus } from '../../sync/status.js';
import type { ContextResolver } from '../context.js';
import { formatToolSuccess, withResolvedContext } from '../tool-errors.js';

export function registerSyncPreviewTool(server: McpServer, resolveContext: ContextResolver): void {
  server.tool(
    'sync_preview',
    'Resolve and return the tokenized previewUrl, canonical token-free liveUrl, and adminUrl for an article (Remote). Use after sync_push to share a preview or public URL without hardcoding site routes. Never launches a browser; omits target only when 1 draft/published* article exists.',
    {
      target: z
        .string()
        .optional()
        .describe(
          'Target article ULID or relative file path (optional only when exactly 1 draft or published* article exists)',
        ),
      collection: z
        .string()
        .optional()
        .describe('Collection name (defaults to workspace defaultCollection, usually "posts")'),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, async (ctx) => {
        const collection = args.collection || ctx.config.defaultCollection;
        let resolvedTarget = args.target;
        if (!resolvedTarget) {
          const status = getWorkspaceStatus(ctx.root, ctx.cache, collection);
          const candidates = status.items.filter(
            (item) => item.hasUnpublishedDraft || item.status === 'draft',
          );
          if (candidates.length === 1) {
            resolvedTarget = candidates[0]!.filePath;
          } else {
            throw new Error(
              candidates.length === 0
                ? 'No draft or unpublished-draft articles found. Specify target (file path or ULID).'
                : `Found ${candidates.length} draft/staged articles. Specify target (file path or ULID).`,
            );
          }
        }

        const res = await previewArticle(resolvedTarget, {
          workspaceRoot: ctx.root,
          cache: ctx.cache,
          origin: ctx.origin,
          token: ctx.auth.token,
          refreshToken: ctx.auth.refreshToken,
          collection,
        });

        return formatToolSuccess(
          {
            id: res.id,
            filePath: res.filePath,
            url: res.url,
            ...(res.previewUrl ? { previewUrl: res.previewUrl } : {}),
            ...(res.liveUrl ? { liveUrl: res.liveUrl } : {}),
            adminUrl: res.adminUrl,
          },
          ctx.meta,
        );
      }),
  );
}
