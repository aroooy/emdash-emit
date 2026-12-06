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
import { inspectArticleDiff } from '../../sync/diff.js';
import { applyTextOffload, type OffloadMode } from '../../presentation/mcp_offload.js';
import { formatToolTextWithMeta, withResolvedContext } from '../tool-errors.js';

export function registerSyncDiffTool(server: McpServer, resolveContext: ContextResolver): void {
  server.tool(
    'sync_diff',
    'Display line-by-line differences between local article edits and the baseline snapshot/remote version before pushing. Useful for reviewing changes or diagnosing unpushed modifications. Note: Differences in <!--ec:block ... --> comment fences indicate modifications to preserved custom blocks or styled images. Safe image attribute edits, block removals, and reordering are permitted, while structural key changes (_key, asset, etc.) are blocked by Guard G9 unless bypassed.',
    {
      filePath: z
        .string()
        .optional()
        .describe(
          'Relative path to the markdown file to inspect (e.g. "content/posts/ja/draft/20261103_01...-my-article.md")',
        ),
      id: z.string().optional().describe('Article ID (ULID) to inspect'),
      canonical: z
        .boolean()
        .optional()
        .describe(
          'Normalize local media refs to canonical EmDash URLs before diffing (default true; pass false to inspect raw media path spelling differences)',
        ),
      offload: z
        .enum(['auto', 'never', 'always'])
        .optional()
        .describe(
          'Offload large diffs (>6KB) to .emit/queries/*.diff: "auto" (default), "never", or "always"',
        ),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, (ctx) => {
        const inspection = inspectArticleDiff({
          workspaceRoot: ctx.root,
          cache: ctx.cache,
          filePath: args.filePath,
          id: args.id,
          canonical: args.canonical,
        });
        const offloadMode: OffloadMode = args.offload ?? 'auto';
        const diffText = inspection.formattedOutput;
        const offloaded = applyTextOffload({
          workspaceRoot: ctx.root,
          kind: 'diff',
          ext: 'diff',
          mode: offloadMode,
          text: diffText,
          buildSummaryText: (offloadPath, bytes) => {
            const lines = diffText.split('\n');
            const added = lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length;
            const removed = lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length;
            return [
              `📄 Diff offloaded to ${offloadPath} (${bytes} bytes, ${lines.length} lines, +${added}/-${removed}).`,
              `Use read_file on "${offloadPath}" or pass offload="never" to inline.`,
            ].join('\n');
          },
        });
        return formatToolTextWithMeta(offloaded.text, ctx.meta);
      }),
  );
}
