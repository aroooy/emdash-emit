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

import type { Command } from 'commander';
import { createArticleScaffold } from '../../sync/new.js';
import { getLocalTaxonomiesSummary, formatTaxonomiesHint } from '../../sync/taxonomies.js';
import type { CliContextResolver } from '../context.js';
import { reportActionFailure } from '../report-failure.js';
import { formatFeaturedImageNormalizedNotice } from '../../presentation/article_report.js';

export function registerNewCommand(program: Command, resolveContext: CliContextResolver): void {
  program
    .command('new [slug]')
    .description(
      'Create a new draft article template with an auto-generated ULID and taxonomy hints',
    )
    .option('-t, --title <title>', 'Article title')
    .option('-c, --collection <collection>', 'Target collection (defaults to "posts")')
    .option('-l, --locale <locale>', 'Article locale (defaults to "ja")')
    .option(
      '--translation-of <fileOrId>',
      'Create a localized translation linked to an existing article (file path or 26-char ULID)',
    )
    .option(
      '--inherit-taxonomies',
      'Copy raw taxonomy slugs directly from the --translation-of source article',
    )
    .option('--no-taxonomies', 'Skip taxonomy auto-mapping when using --translation-of')
    .option(
      '--no-inherit-published-at',
      'Do not inherit publishedAt from the --translation-of source article (leave null)',
    )
    .option(
      '-b, --byline <slug>',
      'Author byline slug (defaults to first cached non-guest author by slug)',
    )
    .option('-C, --categories <categories...>', 'Category slugs (comma-separated or multiple)')
    .option('-T, --tags <tags...>', 'Tag slugs (comma-separated or multiple)')
    .option('-d, --description <desc>', 'Article excerpt or SEO description')
    .option(
      '-f, --featured-image <pathOrId>',
      'Featured image (local draft path like "../../../../media/drafts/cover.jpg" or 26-char media ULID)',
    )
    .option(
      '--no-term-hints',
      'Suppress the 1-line taxonomy summary after scaffolding (deprecated no-op compatible flag)',
    )
    .option('-p, --profile <name>', 'Explicitly use a specific connection profile')
    .action(async (slug, options) => {
      try {
        const ctx = resolveContext(options.profile);
        const collection = options.collection || ctx.config.defaultCollection;
        const locale = options.locale || ctx.config.defaultLocale;

        const res = createArticleScaffold({
          slug,
          title: options.title,
          collection,
          locale,
          translationOf: options.translationOf,
          inheritTaxonomies: options.inheritTaxonomies,
          noTaxonomies: options.taxonomies === false,
          inheritPublishedAt: options.inheritPublishedAt !== false,
          byline: options.byline,
          categories: options.categories,
          tags: options.tags,
          description: options.description,
          featuredImage: options.featuredImage,
          workspaceRoot: ctx.root,
          cache: ctx.cache,
        });

        console.log(`✅ Created new article scaffold (ID: ${res.id})`);
        console.log(`   Slug: ${res.slug}`);
        console.log(`   Path: ${res.filePath}`);

        // v0.2.6 R9: mirror of MCP sync_new — an explicit slug differing from the translation source
        // is kept but named once as info (never a warning): cross-locale slug identity is a site convention.
        if (slug && res.translationSource?.slug && slug.trim() !== res.translationSource.slug) {
          console.log(
            `   ℹ️ The ${res.translationSource.locale} source article uses slug "${res.translationSource.slug}". You set "${res.slug}" explicitly, so the mismatch is kept (omit the slug argument to inherit from the source).`,
          );
        }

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
        if (assignedParts.length > 0) {
          console.log(`   Assigned: ${assignedParts.join(', ')}`);
        }

        if (res.assigned.featuredImageNormalizedFrom && res.assigned.featuredImageSourceId) {
          console.log(
            `\n${formatFeaturedImageNormalizedNotice({
              normalizedFrom: res.assigned.featuredImageNormalizedFrom,
              recordId: res.assigned.featuredImage ?? '',
              sourceArticleId: res.assigned.featuredImageSourceId,
              storageKey: res.assigned.featuredImageStorageKey,
              via: res.assigned.featuredImageNormalizedVia,
            })}`,
          );
        }

        if (res.warnings.length > 0) {
          console.log(`\n⚠️ Warnings:`);
          for (const w of res.warnings) {
            console.log(`   👉 ${w}`);
          }
        }

        // v0.2.6 R3: --no-term-hints skips the block; when shown, scoped to the scaffold target locale.
        if (options.termHints !== false) {
          const taxSummary = getLocalTaxonomiesSummary(ctx.root, { locale });
          const taxHint = formatTaxonomiesHint(taxSummary);
          if (taxHint) {
            console.log(`\n${taxHint}`);
          }
        }

        console.log(`\nNext: Write your content in Markdown, then run:`);
        console.log(`   emit push ${res.filePath}`);
      } catch (error) {
        reportActionFailure(error);
      }
    });
}
