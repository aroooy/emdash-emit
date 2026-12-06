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
import type { CacheDatabase } from '../../db/cache.js';
import { pushArticle } from '../../sync/push/index.js';
import { pushAll } from '../../sync/orchestrator.js';
import { promoteAllDraftTerms } from '../../sync/taxonomies.js';
import { findSameUlidSiblingWarnings, getWorkspaceStatus } from '../../sync/status.js';
import {
  buildPublishGroupStatus,
  classifyPushOutcome,
  findTranslationGroupSlugMismatch,
  formatLiveVerificationLine,
  formatPushOutcomeLine,
  formatTranslationSlugMismatchNotice,
} from '../../presentation/article_report.js';
import { resolveArticleTarget } from '../../sync/diff.js';
import { isCanonicalUlid } from '../../utils/ulid.js';
import { resolveNoTaxonomyAuditOption } from '../../utils/config.js';
import { formatToolSuccess, formatToolTextWithMeta, withResolvedContext } from '../tool-errors.js';

const MAX_BATCH_ACTIONABLE = 10;
const MAX_BATCH_NOTICES = 10;

// Derived instead of imported: Axis 2 pins ALLOWED_LAYER_2_SYMBOLS to runtime symbols, and widening
// it for a type-only import would need owner approval. `pushAll` itself is already allow-listed.
type PushAllResult = Awaited<ReturnType<typeof pushAll>>;

/**
 * v0.2.6 R7 — summary-first batch push response. Counts, then at most 10 actionable items, folded
 * renames (`renamed: [{from,to}]` instead of 14 `Local file renamed` lines), and folded notices
 * (per-article ℹ️ lines with a `filePath: ` prefix plus the total, so R6/R12/R9 infos survive a
 * batch without dominating it). 0-HTTP: draft-vs-published classification reads the just-pushed
 * disk status items, never the remote.
 */
function buildPushBatchSummary(
  batch: PushAllResult,
  workspaceRoot: string,
  cache: CacheDatabase,
  collection: string,
): Record<string, unknown> {
  const items = getWorkspaceStatus(workspaceRoot, cache, collection).items;
  let pushed = 0;
  let stagedAsDraft = 0;
  let published = 0;
  let conflicts = 0;
  let failed = 0;
  const renamed: Array<{ from: string; to: string }> = [];
  const notices: string[] = [];
  const actionable: Array<{ filePath: string; id: string; reason: string }> = [];

  for (const r of batch.results) {
    if (r.previousFilePath) renamed.push({ from: r.previousFilePath, to: r.filePath });
    if (r.conflict) {
      conflicts += 1;
      actionable.push({
        filePath: r.filePath,
        id: r.id,
        reason: 'conflict — resolve with sync_conflicts',
      });
      continue;
    }
    if (!r.success) {
      failed += 1;
      actionable.push({
        filePath: r.filePath,
        id: r.id,
        reason: r.errors?.[0]?.message ?? 'push failed',
      });
      continue;
    }
    pushed += 1;
    const disk = items.find((it) => it.id === r.id);
    if (classifyPushOutcome(r, disk?.status) === 'published') published += 1;
    else stagedAsDraft += 1;
    for (const n of r.notices ?? []) notices.push(`${r.filePath}: ${n}`);
    const mismatch = findTranslationGroupSlugMismatch(items, r.id);
    if (mismatch) notices.push(`${r.filePath}: ${formatTranslationSlugMismatchNotice(mismatch)}`);
    if (r.warnings.length > 0) {
      actionable.push({
        filePath: r.filePath,
        id: r.id,
        reason: `warnings (${r.warnings.length}) — read them before trusting this push`,
      });
    }
  }
  for (const sw of findSameUlidSiblingWarnings(items)) {
    notices.push(sw.message);
  }

  const slowItems = batch.results
    .filter((r) => r.timingsMs && r.timingsMs.totalMs >= 5000)
    .map((r) => ({ id: r.id, filePath: r.filePath, timingsMs: r.timingsMs }));

  const publishedUrls = batch.results
    .filter((r) => {
      if (!r.success || r.conflict) return false;
      const disk = items.find((it) => it.id === r.id);
      return classifyPushOutcome(r, disk?.status) === 'published';
    })
    .map((r) => ({
      id: r.id,
      filePath: r.filePath,
      ...(r.liveUrl ? { liveUrl: r.liveUrl } : {}),
      ...(r.adminUrl ? { adminUrl: r.adminUrl } : {}),
    }));

  return {
    summary: {
      pushed,
      stagedAsDraft,
      published,
      conflicts,
      failed,
      skipped: batch.skipped,
      invalid: batch.invalid,
    },
    ...(publishedUrls.length > 0 ? { publishedUrls } : {}),
    ...(slowItems.length > 0 ? { slowItems } : {}),
    ...(renamed.length > 0 ? { renamed } : {}),
    ...(notices.length > 0
      ? { notices: notices.slice(0, MAX_BATCH_NOTICES), noticesTotal: notices.length }
      : {}),
    ...(actionable.length > 0
      ? {
          actionable: actionable.slice(0, MAX_BATCH_ACTIONABLE),
          ...(actionable.length > MAX_BATCH_ACTIONABLE ? { actionableTruncated: true } : {}),
        }
      : {}),
    message:
      batch.total === 0
        ? 'Nothing to push: no locally modified/untracked articles found.'
        : `Pushed ${pushed} of ${batch.total} pending article(s) (${stagedAsDraft} staged as draft, ${published} published). ${conflicts} conflict(s), ${failed} failure(s), ${batch.skipped} skipped.`,
  };
}

export function registerSyncPushTool(server: McpServer, resolveContext: ContextResolver): void {
  server.tool(
    'sync_push',
    'Push local Markdown article edits or new drafts to remote EmDash (Remote). Supports single-article push (filePath/id), explicit filePaths, or batch pushPending=true; auto-uploads media/drafts/* images and 3-way merges remote edits. Requires allowPublish=true to publish live; refuses content/<collection>/conflicts/ (G12) and structural edits on <!--ec:block ... --> (G9). On client timeout, call sync_status({ search: "<ULID or slug>" }) before retrying; see sync_guide for full rules.',
    {
      filePath: z
        .string()
        .optional()
        .describe(
          'Target markdown file path relative to workspace root (e.g. "content/posts/ja/draft/20261103_01...-my-article.md") or a 26-char article ULID. Required unless id, filePaths, termsOnly=true, or pushPending=true.',
        ),
      id: z
        .string()
        .optional()
        .describe(
          'Target 26-char article ULID (alternative to filePath — avoids long Unicode filename truncation).',
        ),
      filePaths: z
        .array(z.string())
        .optional()
        .describe(
          'Push an explicit list of relative file paths and/or 26-char article ULIDs in one batch (summary-first response; no glob/exclusion patterns).',
        ),
      termsOnly: z
        .boolean()
        .optional()
        .describe(
          'When true, promotes all staged offline draft taxonomy terms under drafts/ without pushing any articles.',
        ),
      pushPending: z
        .boolean()
        .optional()
        .describe(
          'When true, pushes ALL locally modified/untracked articles in one batch — the same candidate discovery as "emit push --all". Do not pass filePath. The response is summary-first: { pushed, stagedAsDraft, published, conflicts, skipped } counts plus up to 10 actionable items, renamed paths, and folded notices, so a 14-article batch stays one small response. Per-article entry locks and 7-min lock behavior are unchanged.',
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
      refreshTaxonomies: z
        .boolean()
        .optional()
        .describe('Force remote taxonomy sync before pushing even within cache TTL'),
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
          'Keep mirrored body images as article-relative "../../../../media/<storageKey>" references on disk while pushing the canonical URL. Defaults to the workspace setting in .emit/config.json.',
        ),
      verifyLive: z
        .boolean()
        .optional()
        .describe(
          'Opt-in post-publish smoke check: GET liveUrl and verify og:image when live-published (non-blocking; default false)',
        ),
      verbose: z
        .boolean()
        .optional()
        .describe('Expand full lists in push warnings (e.g. all reused media asset paths)'),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, async (ctx) => {
        const origin = ctx.origin;

        const noTaxonomyAudit = resolveNoTaxonomyAuditOption({
          cliFlag: args.noTaxonomyAudit,
          configValue: ctx.config.noTaxonomyAudit,
        });

        if (args.termsOnly) {
          if (args.filePath) {
            throw new Error('Cannot specify both filePath and termsOnly=true.');
          }
          if (args.pushPending) {
            throw new Error('Cannot specify both pushPending=true and termsOnly=true.');
          }
        }
        if (args.pushPending && args.filePath) {
          throw new Error('Cannot specify both filePath and pushPending=true.');
        }
        const modeCount = [
          Boolean(args.termsOnly),
          Boolean(args.pushPending),
          Boolean(args.filePath),
          Boolean(args.id),
          args.filePaths !== undefined,
        ].filter(Boolean).length;
        if (modeCount > 1) {
          throw new Error(
            'Specify only one of filePath, id, filePaths, pushPending=true, or termsOnly=true.',
          );
        }

        if (args.termsOnly) {
          const promoted = await promoteAllDraftTerms({
            workspaceRoot: ctx.root,
            origin,
            token: ctx.auth.token,
            refreshToken: ctx.auth.refreshToken,
            defaultLocale: ctx.config.defaultLocale,
          });
          if (promoted.length > 0) {
            ctx.cache.deleteSyncMetadata(
              `taxonomies_synced_at:${origin.trim().replace(/\/+$/, '')}`,
            );
          }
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

        // v0.2.6 R7: batch mode calls `pushAll()` (Layer 2, already allow-listed) with the same
        // candidate discovery as `emit push --all`; MCP and CLI symmetry comes for free because no
        // candidate arguments are invented here. Per-article locks stay inside pushArticle.
        if (args.pushPending) {
          const batch = await pushAll({
            workspaceRoot: ctx.root,
            cache: ctx.cache,
            collection: ctx.config.defaultCollection,
            origin,
            token: ctx.auth.token,
            refreshToken: ctx.auth.refreshToken,
            allowPublish: args.allowPublish,
            allowModifiedOpaqueBlocks: args.allowModifiedOpaqueBlocks,
            noTaxonomyAudit,
            localMediaRefs:
              args.localMediaRefs === undefined ? ctx.config.localMediaRefs : args.localMediaRefs,
            taxonomyCacheTtlSeconds: ctx.config.taxonomyCacheTtlSeconds,
            refreshTaxonomies: args.refreshTaxonomies,
            verbose: args.verbose,
          });
          return formatToolSuccess(
            buildPushBatchSummary(batch, ctx.root, ctx.cache, ctx.config.defaultCollection),
            ctx.meta,
          );
        }

        const resolveTargetOrThrow = (targetInput: { filePath?: string; id?: string }): string => {
          const rawPath = targetInput.filePath?.trim();
          const isUlidTarget =
            Boolean(targetInput.id) || (rawPath ? isCanonicalUlid(rawPath) : false);
          if (!isUlidTarget && targetInput.filePath) {
            return targetInput.filePath;
          }
          const resolved = resolveArticleTarget({
            workspaceRoot: ctx.root,
            cache: ctx.cache,
            collection: ctx.config.defaultCollection,
            filePath: targetInput.filePath,
            id: targetInput.id,
          });
          if (!resolved.filePath) {
            const label = targetInput.id ?? targetInput.filePath ?? '';
            throw new Error(
              `Could not resolve article "${label}" to a local file. Run sync_status with "search" to locate it.`,
            );
          }
          return resolved.filePath;
        };

        // v0.2.8 P4: selective batch push over an explicit list of paths/ULIDs. Resolve every
        // target before pushing any article so a bad reference fails before side effects.
        if (args.filePaths !== undefined) {
          if (args.filePaths.length === 0) {
            throw new Error('filePaths must contain at least one file path or article ULID.');
          }
          const resolvedPaths = [
            ...new Set(args.filePaths.map((p) => resolveTargetOrThrow({ filePath: p }))),
          ];
          const results: PushAllResult['results'] = [];
          for (const relPath of resolvedPaths) {
            results.push(
              await pushArticle(relPath, {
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
                verifyLive: Boolean(args.verifyLive),
                verbose: args.verbose,
                localMediaRefs:
                  args.localMediaRefs === undefined
                    ? ctx.config.localMediaRefs
                    : args.localMediaRefs,
              }),
            );
          }
          const batch: PushAllResult = {
            total: resolvedPaths.length,
            pushed: results.filter((r) => r.success && !r.conflict).length,
            skipped: 0,
            invalid: 0,
            results,
          };
          return formatToolSuccess(
            buildPushBatchSummary(batch, ctx.root, ctx.cache, ctx.config.defaultCollection),
            ctx.meta,
          );
        }

        if (!args.filePath && !args.id) {
          throw new Error(
            'filePath (or id) is required unless filePaths, termsOnly=true, or pushPending=true.',
          );
        }

        const resolvedFilePath = resolveTargetOrThrow({ filePath: args.filePath, id: args.id });
        const res = await pushArticle(resolvedFilePath, {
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
          verifyLive: Boolean(args.verifyLive),
          verbose: args.verbose,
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

        // v0.2.6 R9 & v0.2.8 P1: single status scan serves both outcome classification and
        // translation-group slug mismatch info.
        const statusItems = getWorkspaceStatus(
          ctx.root,
          ctx.cache,
          ctx.config.defaultCollection,
        ).items;
        const diskStatus = statusItems.find((it) => it.id === res.id)?.status;
        const outcome = classifyPushOutcome(res, diskStatus);
        const outcomeLine = formatPushOutcomeLine(outcome, {
          prefix: 'ℹ️ ',
        });
        const groupStatus =
          outcome === 'published'
            ? buildPublishGroupStatus(statusItems, ctx.cache, ctx.config.defaultCollection, res.id)
            : undefined;
        const mismatch = findTranslationGroupSlugMismatch(statusItems, res.id);
        const noticeLines = [
          ...(res.notices ?? []),
          ...(mismatch ? [formatTranslationSlugMismatchNotice(mismatch)] : []),
        ].map((n) => `ℹ️ ${n}`);

        const siblingWarnings = findSameUlidSiblingWarnings(statusItems, [res.id]).map(
          (sw) => sw.message,
        );
        const allWarnings = [
          ...(ctx.originWarning ? [ctx.originWarning] : []),
          ...(res.warnings || []),
          ...siblingWarnings,
        ];
        const warningLines =
          allWarnings.length > 0 ? ['', '⚠️ Warnings:', ...allWarnings.map((w) => `  - ${w}`)] : [];

        const timingParts = res.timingsMs
          ? Object.entries(res.timingsMs)
              .filter(([k, v]) => k !== 'totalMs' && typeof v === 'number' && v > 0)
              .map(([k, v]) => `${k}=${v}ms`)
          : [];
        const timingLine = res.timingsMs
          ? `⏱️ Timings: total=${res.timingsMs.totalMs}ms${timingParts.length > 0 ? ` (${timingParts.join(', ')})` : ''}`
          : null;

        return formatToolTextWithMeta(
          [
            `✅ Successfully pushed '${res.id}' to remote (${res.filePath}, rev: ${res.rev}).`,
            outcomeLine,
            ...(res.liveUrl ? [`🌐 Live: ${res.liveUrl}`] : []),
            ...(res.liveCheck ? [formatLiveVerificationLine(res.liveCheck)] : []),
            ...(groupStatus
              ? [
                  `🌐 Group (${groupStatus.translationGroup}, ${groupStatus.source}, snapshot: ${groupStatus.snapshotStatus}): ${JSON.stringify(groupStatus.locales)}`,
                ]
              : []),
            ...(timingLine ? [timingLine] : []),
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
