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
import { createArticleScaffold } from '../../sync/new.js';
import { getLocalTaxonomiesSummary, formatTaxonomiesHint } from '../../sync/taxonomies.js';
import { formatToolTextWithMeta, withResolvedContext } from '../tool-errors.js';
import { formatFeaturedImageNormalizedNotice } from '../../presentation/article_report.js';

export function registerSyncNewTool(server: McpServer, resolveContext: ContextResolver): void {
  server.tool(
    'sync_new',
    'Create a new article draft scaffold in content/<collection>/<locale>/draft/ with complete frontmatter (0-HTTP). Supports translationOf (inherits slug and publishedAt by default), featuredImage, and custom fields:, returning available categories/tags hints. Never create throwaway files (G18); edit the returned path directly before sync_push.',
    {
      slug: z
        .string()
        .optional()
        .describe('URL slug for the new article (optional when translationOf is specified)'),
      title: z.string().optional().describe('Article title'),
      collection: z
        .string()
        .optional()
        .describe('Target collection (defaults to "posts" or config)'),
      locale: z.string().optional().describe('Article locale (defaults to "ja")'),
      translationOf: z
        .string()
        .optional()
        .describe(
          'Source article file path or 26-char ULID to link this new draft as a translation',
        ),
      inheritTaxonomies: z
        .boolean()
        .optional()
        .describe(
          'Copy raw taxonomy slugs directly from the translationOf source article instead of auto-mapping by locale',
        ),
      noTaxonomies: z
        .boolean()
        .optional()
        .describe('Skip taxonomy auto-mapping when translationOf is specified'),
      byline: z
        .string()
        .optional()
        .describe('Author byline slug (defaults to first cached non-guest author by slug)'),
      categories: z
        .array(z.string())
        .or(z.string())
        .optional()
        .describe(
          'Array of category slugs (e.g. ["tech"] or ["news", "gadget"]). Valid slugs are defined in categories/<locale>/*.yaml. Can also be a comma-separated string.',
        ),
      tags: z
        .array(z.string())
        .or(z.string())
        .optional()
        .describe(
          'Array of tag slugs (e.g. ["typescript", "ai"]). Valid slugs are defined in tags/<locale>/*.yaml. Can also be a comma-separated string.',
        ),
      description: z
        .string()
        .optional()
        .describe('Article excerpt or SEO description (saved to seo.description in frontmatter).'),
      featuredImage: z
        .string()
        .optional()
        .describe(
          'Local draft image path (e.g. "../../../../media/drafts/cover.jpg" or "media/drafts/cover.jpg") ' +
            'or a 26-char remote media record ULID (e.g. "01M67P0MBMJQQXH2K95HHCYRYB"). ' +
            'If a local draft path is given, Emit will automatically upload it and resolve the canonical ULID on sync_push.',
        ),
      termHints: z
        .boolean()
        .optional()
        .describe(
          'Include the available categories/tags hint block in the response (default: true). Set false in batch translation sessions to keep responses small. When included, the list is scoped to the scaffold target locale.',
        ),
      inheritPublishedAt: z
        .boolean()
        .optional()
        .describe(
          'When translationOf is set, inherit publishedAt from the source article (default: true; first push renames the file to that date prefix). Set false to leave publishedAt: null.',
        ),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, (ctx) => {
        const collection = args.collection || ctx.config.defaultCollection;

        const res = createArticleScaffold({
          slug: args.slug,
          workspaceRoot: ctx.root,
          collection,
          title: args.title,
          locale: args.locale || ctx.config.defaultLocale,
          translationOf: args.translationOf,
          inheritTaxonomies: args.inheritTaxonomies,
          noTaxonomies: args.noTaxonomies,
          inheritPublishedAt: args.inheritPublishedAt,
          byline: args.byline,
          categories: args.categories,
          tags: args.tags,
          description: args.description,
          featuredImage: args.featuredImage,
          cache: ctx.cache,
        });

        const assignedParts: string[] = [];
        if (res.assigned.categories.length > 0) {
          assignedParts.push(`categories=[${res.assigned.categories.join(', ')}]`);
        }
        if (res.assigned.tags.length > 0) {
          assignedParts.push(`tags=[${res.assigned.tags.join(', ')}]`);
        }
        if (res.assigned.featuredImage) {
          assignedParts.push(`featuredImage=${res.assigned.featuredImage}`);
        }
        if (res.assigned.publishedAt) {
          assignedParts.push(`publishedAt=${res.assigned.publishedAt}`);
        }
        if (res.assigned.description) {
          assignedParts.push(`description="${res.assigned.description}"`);
        }
        const assignedBlock =
          assignedParts.length > 0 ? `\n- Assigned: ${assignedParts.join(', ')}` : '';

        const normalizedNoticeBlock =
          res.assigned.featuredImageNormalizedFrom && res.assigned.featuredImageSourceId
            ? `\n\n${formatFeaturedImageNormalizedNotice({
                normalizedFrom: res.assigned.featuredImageNormalizedFrom,
                recordId: res.assigned.featuredImage ?? '',
                sourceArticleId: res.assigned.featuredImageSourceId,
                storageKey: res.assigned.featuredImageStorageKey,
                via: res.assigned.featuredImageNormalizedVia,
              })}`
            : '';

        const warningBlock =
          res.warnings.length > 0
            ? `\n\n⚠️ Warnings:\n${res.warnings.map((w) => `  👉 ${w}`).join('\n')}`
            : '';

        // v0.2.6 R3: opt out via termHints:false; when shown, scope the list to the scaffold target locale.
        let hintBlock = '';
        if (args.termHints !== false) {
          const taxSummary = getLocalTaxonomiesSummary(ctx.root, {
            locale: args.locale || ctx.config.defaultLocale,
          });
          const taxHint = formatTaxonomiesHint(taxSummary, { maxTags: 60 });
          hintBlock = taxHint ? `\n\n${taxHint}` : '';
        }

        // v0.2.6 R9: an explicit slug that differs from the translation source is kept, but named
        // once as info (never a warning): cross-locale slug identity is a site convention.
        const slugMismatchBlock =
          args.slug &&
          res.translationSource?.slug &&
          args.slug.trim() !== res.translationSource.slug
            ? `\nℹ️ The ${res.translationSource.locale} source article uses slug "${res.translationSource.slug}". You set "${res.slug}" explicitly, so the mismatch is kept (omit slug to inherit from the source).`
            : '';

        const metaSummary = JSON.stringify({
          remoteId: null,
          note: 'remote ULID is assigned on first push',
          id: res.id,
          slug: res.slug,
          locale: args.locale || ctx.config.defaultLocale,
          status: 'draft',
          ...(res.translationSource?.translationGroup
            ? { translationGroup: res.translationSource.translationGroup }
            : {}),
          ...(res.assigned.publishedAt ? { publishedAt: res.assigned.publishedAt } : {}),
          ...(res.assigned.featuredImage ? { featuredImage: res.assigned.featuredImage } : {}),
        });

        return formatToolTextWithMeta(
          `✅ Created new draft article '${res.slug}' (ID: ${res.id}) at ${res.filePath}.${assignedBlock}${normalizedNoticeBlock}${slugMismatchBlock}${warningBlock}${hintBlock}\n\n${metaSummary}\n\nYou can now edit the file directly and sync it with sync_push.`,
          ctx.meta,
        );
      }),
  );
}
