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
import { pushArticle } from '../../sync/push/index.js';
import { promoteAllDraftTerms } from '../../sync/taxonomies.js';
import { getWorkspaceStatus } from '../../sync/status.js';
import {
  findTranslationGroupSlugMismatch,
  formatTranslationSlugMismatchNotice,
} from '../../presentation/article_report.js';
import { resolveNoTaxonomyAuditOption } from '../../utils/config.js';
import { formatToolSuccess, formatToolTextWithMeta, withResolvedContext } from '../tool-errors.js';

export function registerSyncPushTool(server: McpServer, resolveContext: ContextResolver): void {
  server.tool(
    'sync_push',
    'Push local Markdown article modifications or new articles to remote EmDash CMS. Automatically uploads standalone draft images in media/drafts/<file>, rewrites body URLs to /_emdash/api/media/file/<storageKey>, and promotes (moves) files to media/ (the original file in media/drafts/ is removed upon promotion). Performs 3-way merge to protect remote edits. Requires allowPublish=true when transitioning status from draft to published. If conflict markers are inserted, resolve them locally before re-pushing. Paths under posts/conflicts/ are preserved rescue copies and are refused with QUARANTINED_COPY_NOT_PUSHABLE: merge their content into the canonical article first. Note: On <!--ec:block ... --> opaque fences, safe image layout/caption attributes (alignment, displayWidth, displayHeight, caption, title, alt), block removal, and reordering are permitted, while modifying structural keys (_key, asset, etc.) or unknown blocks is rejected by Guard G9 unless allowModifiedOpaqueBlocks=true.',
    {
      filePath: z
        .string()
        .optional()
        .describe(
          'Target markdown file path relative to workspace root (e.g. "posts/ja/draft/20261103_01...-my-article.md"). Required unless termsOnly=true.',
        ),
      termsOnly: z
        .boolean()
        .optional()
        .describe(
          'When true, promotes all staged offline draft taxonomy terms under drafts/ without pushing any articles.',
        ),
      allowPublish: z
        .boolean()
        .optional()
        .describe('Explicit confirmation required to change status from draft to published'),
      allowModifiedOpaqueBlocks: z
        .boolean()
        .optional()
        .describe(
          'Bypass Guard G9 when <!--ec:block ... --> opaque block JSON or structural keys were modified',
        ),
      resolveTaxonomy: z
        .enum(['union', 'local', 'remote'])
        .optional()
        .describe(
          'Taxonomy conflict resolution strategy: "union" (combine terms), "local" (keep local terms), or "remote" (keep remote terms)',
        ),
      allowWipeTaxonomies: z
        .boolean()
        .optional()
        .describe(
          'Explicit confirmation required when wiping all existing remote taxonomy assignments',
        ),
      allowUnappliedTaxonomies: z
        .boolean()
        .optional()
        .describe('Allow push even if previous taxonomy sync failed (bypasses Guard G17)'),
      noTaxonomyAudit: z
        .boolean()
        .optional()
        .describe('Skip remote taxonomy pre-audit check before pushing'),
      revive: z
        .boolean()
        .optional()
        .describe('Intentionally revive and push a delete-pending article'),
      force: z
        .boolean()
        .optional()
        .describe('Force push and overwrite conflicting taxonomy states'),
      localMediaRefs: z
        .boolean()
        .optional()
        .describe(
          'Keep mirrored body images as article-relative "../../../media/<storageKey>" references on disk while pushing the canonical URL. Defaults to the workspace setting in .emit/config.json.',
        ),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, async (ctx) => {
        const origin = ctx.origin;

        if (args.termsOnly) {
          if (args.filePath) {
            throw new Error('Cannot specify both filePath and termsOnly=true.');
          }
          const promoted = await promoteAllDraftTerms({
            workspaceRoot: ctx.root,
            origin,
            token: ctx.auth.token,
            refreshToken: ctx.auth.refreshToken,
            defaultLocale: ctx.config.defaultLocale,
          });
          return formatToolSuccess(
            {
              promotedCount: promoted.length,
              promoted,
              message:
                promoted.length === 0
                  ? 'No staged draft taxonomy terms pending under drafts/.'
                  : `Promoted ${promoted.length} draft taxonomy term(s) from drafts/.`,
            },
            ctx.meta,
          );
        }

        if (!args.filePath) {
          throw new Error('filePath is required unless termsOnly=true.');
        }

        const noTaxonomyAudit = resolveNoTaxonomyAuditOption({
          cliFlag: args.noTaxonomyAudit,
          configValue: ctx.config.noTaxonomyAudit,
        });

        const res = await pushArticle(args.filePath, {
          workspaceRoot: ctx.root,
          cache: ctx.cache,
          origin,
          token: ctx.auth.token,
          refreshToken: ctx.auth.refreshToken,
          allowPublish: args.allowPublish,
          allowModifiedOpaqueBlocks: args.allowModifiedOpaqueBlocks,
          resolveTaxonomy: args.resolveTaxonomy,
          allowWipeTaxonomies: args.allowWipeTaxonomies,
          allowUnappliedTaxonomies: args.allowUnappliedTaxonomies,
          noTaxonomyAudit,
          revive: args.revive,
          force: args.force,
          localMediaRefs:
            args.localMediaRefs === undefined ? ctx.config.localMediaRefs : args.localMediaRefs,
        });

        if (res.conflict) {
          const conflictDetails = res.taxonomyConflict
            ? [
                '⚠️ Taxonomy conflict detected: local and remote categories/tags diverged.',
                'Article body was cleanly merged without conflict markers.',
                'To resolve, call sync_push again with resolveTaxonomy="union" (recommended), "local", or "remote".',
              ]
            : [
                '⚠️ Conflict detected and could not be resolved automatically.',
                `Conflict markers (<<<<<<< LOCAL ... ======= ... >>>>>>> REMOTE) have been inserted into "${res.filePath}".`,
                'Please resolve the conflicting lines in the file and retry sync_push.',
              ];

          if (res.warnings && res.warnings.length > 0) {
            conflictDetails.push('', 'Warnings:');
            for (const w of res.warnings) {
              conflictDetails.push(`- ${w}`);
            }
          }

          return {
            content: [
              {
                type: 'text',
                text: conflictDetails.join('\n'),
              },
            ],
          };
        }

        const transitionLines: string[] = [];
        if (res.previousId) {
          transitionLines.push(
            `🆔 Server assigned canonical ULID: '${res.previousId}' -> '${res.id}'.`,
          );
        }
        if (res.previousFilePath) {
          transitionLines.push(
            `📄 Local file renamed: "${res.previousFilePath}" -> "${res.filePath}" (use the new path for subsequent edits/pushes).`,
          );
        }

        const taxonomyLines: string[] = [];
        if (res.resolvedTaxonomies) {
          for (const [tax, items] of Object.entries(res.resolvedTaxonomies)) {
            if (Array.isArray(items)) {
              for (const item of items) {
                if (item.input !== item.resolved) {
                  taxonomyLines.push(
                    `🏷️ Canonicalized ${tax}: '${item.input}' -> '${item.resolved}'.`,
                  );
                }
              }
            }
          }
        }

        // v0.2.6 R9: a same-translation-group slug mismatch is surfaced as an info line (0-HTTP,
        // local evidence only) — never a warning, guard, or block.
        const mismatch = findTranslationGroupSlugMismatch(
          getWorkspaceStatus(ctx.root, ctx.cache, ctx.config.defaultCollection).items,
          res.id,
        );
        const noticeLines = [
          ...(res.notices ?? []),
          ...(mismatch ? [formatTranslationSlugMismatchNotice(mismatch)] : []),
        ].map((n) => `ℹ️ ${n}`);

        const allWarnings = [
          ...(ctx.originWarning ? [ctx.originWarning] : []),
          ...(res.warnings || []),
        ];
        const warningLines =
          allWarnings.length > 0 ? ['', '⚠️ Warnings:', ...allWarnings.map((w) => `  - ${w}`)] : [];

        return formatToolTextWithMeta(
          [
            `✅ Successfully pushed '${res.id}' to remote (${res.filePath}, rev: ${res.rev}).`,
            ...(res.adminUrl ? [`🛠️ Admin: ${res.adminUrl}`] : []),
            ...transitionLines,
            ...taxonomyLines,
            ...noticeLines,
            ...warningLines,
          ].join('\n'),
          ctx.meta,
        );
      }),
  );
}
