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

import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import {
  collectLocalMirrorIndex,
  deleteMedia,
  pullMedia,
  pushMedia,
  runMediaDiff,
  searchLocalMirrorMedia,
} from '../../sync/media/index.js';
import { getLocalTaxonomiesSummary } from '../../sync/taxonomies.js';
import { buildSnapshotSearchFraming } from '../../presentation/article_report.js';
import {
  formatMediaDeleteReport,
  formatMediaSearchEmptyNotice,
  formatMediaSearchHeader,
  formatMediaSearchHit,
  formatMediaSearchUsageHint,
  formatTagSearchHints,
} from '../../presentation/media_report.js';
import type { CliContextResolver } from '../context.js';
import { reportActionFailure } from '../report-failure.js';
import { assertSafeCliOutPath } from '../out-path.js';

export function registerMediaSearchCommand(
  program: Command,
  resolveContext: CliContextResolver,
): void {
  program
    .command('media-search [query]')
    .description(
      'Search media across local workspace mirrors and .emit/cache.db snapshot (0-HTTP, exhaustive); omit the query to browse by recency',
    )
    .option('-l, --limit <number>', 'Max hits (default 20, max 50)')
    .option('--mirrored-only', 'Only assets Emit already mirrors (excludes snapshot-only records)')
    .option(
      '--since <date>',
      'Only assets created on or after this date: today, yesterday, or YYYY-MM-DD (local time)',
    )
    .option('--until <date>', 'Only assets created on or before this date (same formats)')
    .option('--suggest-keywords', 'Append the top local tag slugs as search hints')
    .option('--facets', 'Include 0-HTTP pre-limit facet counts (byMimeType, byMirrored, byYear)')
    .option('--sort <order>', 'Sort results by createdAt: "createdAt:desc" or "createdAt:asc"')
    .option(
      '--unused-only',
      'Return only media not referenced by any local article or snapshot article (0-HTTP)',
    )
    .option(
      '--out <path>',
      'Write full JSON search result to a file (relative to workspace or absolute)',
    )
    .option('-p, --profile <name>', 'Explicitly use a specific connection profile')
    .action(async (query: string | undefined, options) => {
      try {
        const limit = options.limit ? parseInt(options.limit, 10) : undefined;

        const ctx = resolveContext(options.profile, { optionalAuth: true });
        const mirrorIndex = collectLocalMirrorIndex(ctx.root, ctx.cache);

        const sortOption = options.sort as 'createdAt:desc' | 'createdAt:asc' | undefined;
        if (sortOption && sortOption !== 'createdAt:desc' && sortOption !== 'createdAt:asc') {
          throw new Error(
            `Invalid --sort value "${options.sort}". Use "createdAt:desc" or "createdAt:asc".`,
          );
        }

        const result = searchLocalMirrorMedia({
          query,
          since: options.since,
          until: options.until,
          limit,
          mirrorIndex,
          cache: ctx.cache,
          mirroredOnly: Boolean(options.mirroredOnly),
          facets: Boolean(options.facets),
          sort: sortOption,
          unusedOnly: Boolean(options.unusedOnly),
          workspaceRoot: ctx.root,
        });

        const rangeLabel = [
          options.since ? `since ${options.since}` : '',
          options.until ? `until ${options.until}` : '',
        ]
          .filter(Boolean)
          .join(' ');
        const subject = query ? `"${query}"` : rangeLabel || 'recency browse';

        console.log(formatMediaSearchHeader(result, { subject }));

        const emptyNotice = formatMediaSearchEmptyNotice(result);
        if (emptyNotice) {
          console.log(`\n${emptyNotice}`);
        } else {
          result.hits.forEach((hit, i) => {
            for (const line of formatMediaSearchHit(hit, i)) {
              console.log(line);
            }
          });
        }

        const framing = buildSnapshotSearchFraming({
          snapshot: result.snapshot,
          hitCount: result.hits.length,
          totalCount: result.totalCount,
          truncated: result.truncated,
          walkComplete: result.walkComplete,
          isLive: false,
          query,
          kind: 'media',
          isMcp: false,
        });

        if (framing.truncatedHint) {
          console.log(`\nℹ️ ${framing.truncatedHint}`);
        }
        if (result.facets) {
          console.log(
            `\n📊 Facets: mirrored=${JSON.stringify(result.facets.byMirrored)} | mime=${JSON.stringify(result.facets.byMimeType)} | years=${JSON.stringify(result.facets.byYear)}`,
          );
        }
        if (options.out) {
          const outPath = assertSafeCliOutPath(ctx.root, options.out);
          fs.mkdirSync(path.dirname(outPath), { recursive: true });
          fs.writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf8');
          console.log(`\n💾 Full results written to ${options.out}`);
        }
        if (result.unusedCoverageWarning) {
          console.log(`\n⚠️ ${result.unusedCoverageWarning}`);
        }
        if (framing.userNotice) {
          console.log(`\n⚠️ ${framing.userNotice}`);
        }
        if (framing.recommendedAction) {
          console.log(`💡 ${framing.recommendedAction}`);
        }

        if (result.hits.length > 0) {
          const usageLines = formatMediaSearchUsageHint().split('\n');
          console.log(`\n${usageLines[0]}`);
          for (const line of usageLines.slice(1)) {
            console.log(line);
          }
        }

        if (options.suggestKeywords) {
          try {
            const tax = getLocalTaxonomiesSummary(ctx.root);
            const tagHint = formatTagSearchHints(tax.tags);
            if (tagHint) {
              console.log(`\n${tagHint}`);
            }
          } catch {
            // Taxonomy reading failure is non-fatal for search
          }
        }
      } catch (err) {
        reportActionFailure(err);
      }
    });
}

export function registerPushMediaCommand(
  program: Command,
  resolveContext: CliContextResolver,
): void {
  program
    .command('push-media <targets...>')
    .description(
      'Upload local image file(s) to remote EmDash media library and/or sync alt/caption metadata from flags or local media/<stem>.yaml (Note: createdAt is server-assigned at upload time; Emit does not parse EXIF or sort uploads)',
    )
    .option(
      '--alt <text>',
      'Alt text to set on the remote media record(s) (pass "" to clear; omit to push alt from local media/<stem>.yaml)',
    )
    .option(
      '--caption <text>',
      'Caption text to set on the remote media record(s) (pass "" to clear; omit to push caption from local media/<stem>.yaml)',
    )
    .option('-p, --profile <name>', 'Explicitly use a specific connection profile')
    .action(
      async (targets: string[], options: { alt?: string; caption?: string; profile?: string }) => {
        try {
          const ctx = resolveContext(options.profile);
          const result = await pushMedia({
            workspaceRoot: ctx.root,
            origin: ctx.origin,
            token: ctx.auth.token,
            refreshToken: ctx.auth.refreshToken,
            targets,
            alt: options.alt,
            caption: options.caption,
            cache: ctx.cache,
          });

          for (const item of result.items) {
            if (item.action === 'uploaded') {
              console.log(
                `✅ Uploaded ${item.target} -> ${item.filePath ?? item.storageKey ?? item.mediaId} (mediaId: ${item.mediaId}, storageKey: ${item.storageKey ?? 'n/a'})`,
              );
            } else if (item.action === 'deduplicated') {
              console.log(
                `♻️  Deduplicated ${item.target} -> ${item.filePath ?? item.storageKey ?? item.mediaId} (mediaId: ${item.mediaId}, storageKey: ${item.storageKey ?? 'n/a'})`,
              );
            } else {
              console.log(
                `✅ Updated metadata for ${item.target} (mediaId: ${item.mediaId}${item.storageKey ? `, storageKey: ${item.storageKey}` : ''}${item.yamlPath ? `, yaml: ${item.yamlPath}` : ''})`,
              );
            }
          }
        } catch (err) {
          reportActionFailure(err);
        }
      },
    );
}

export function registerDeleteMediaCommand(
  program: Command,
  resolveContext: CliContextResolver,
): void {
  program
    .command('delete-media <targets...>')
    .description(
      'Safely delete media asset(s) from remote EmDash and local media/ mirror (enforces Guard G20 reference protection and backs up local mirror to media/_trash/)',
    )
    .option('--dry-run', 'Preview deletion and local reference checks without deleting anything')
    .option(
      '--no-backup',
      'Skip moving local mirror files into media/_trash/ after remote deletion',
    )
    .option(
      '-c, --collection <collection>',
      'Reference protection always scans every collection under content/; this only seeds discovery',
    )
    .option('-p, --profile <name>', 'Explicitly use a specific connection profile')
    .action(
      async (
        targets: string[],
        options: {
          dryRun?: boolean;
          backup?: boolean;
          noBackup?: boolean;
          collection?: string;
          profile?: string;
        },
      ) => {
        try {
          const isDryRun = Boolean(options.dryRun);
          const ctx = resolveContext(options.profile, { optionalAuth: isDryRun });
          const noBackup = options.backup === false || Boolean(options.noBackup);
          const result = await deleteMedia({
            workspaceRoot: ctx.root,
            origin: ctx.origin,
            token: ctx.auth?.token,
            refreshToken: ctx.auth?.refreshToken,
            targets,
            collection: options.collection || ctx.config.defaultCollection,
            dryRun: isDryRun,
            noBackup,
            cache: ctx.cache,
          });

          console.log(formatMediaDeleteReport(result));
        } catch (err: unknown) {
          reportActionFailure(err);
        }
      },
    );
}

export function registerPruneMediaCommand(
  program: Command,
  resolveContext: CliContextResolver,
): void {
  // emit prune-media
  program
    .command('prune-media')
    .description(
      'Reset local media/ by quarantining attributable mirrors not referenced by any workspace article into media/_trash/ (0-HTTP, requires clean article tree)',
    )
    .option(
      '-c, --collection <collection>',
      'Reference scan always covers every collection under content/; this only seeds discovery',
    )
    .option('-p, --profile <name>', 'Explicitly use a specific connection profile')
    .action(async (options: { collection?: string; profile?: string }) => {
      try {
        const ctx = resolveContext(options.profile, { optionalAuth: true });
        const collection = options.collection || ctx.config.defaultCollection;
        const res = await pullMedia({
          workspaceRoot: ctx.root,
          cache: ctx.cache,
          origin: ctx.origin,
          token: ctx.auth.token,
          collection,
          forcePrune: true,
        });
        const count = res.quarantinedStems?.length ?? 0;
        const keptRef = res.keptReferenced ?? 0;
        const keptUnattr = res.keptUnattributable ?? 0;
        console.log(
          `✅ Pruned ${count} unreferenced media stem(s) to media/_trash/ (${keptRef} kept-referenced, ${keptUnattr} kept-unattributable). Recover from media/_trash/ if needed.`,
        );
      } catch (err: unknown) {
        reportActionFailure(err);
      }
    });

  // emit media-diff [filePath]
  program
    .command('media-diff [filePath]')
    .description(
      'Compare Tier 1 Markdown image alt texts in local article(s) against mirrored media YAML / snapshot_media alt and caption metadata (0-HTTP; skips opaque ec:block fences)',
    )
    .option('-i, --id <ulid>', 'Article ULID to inspect')
    .option(
      '-c, --collection <collection>',
      'Collection to scan when omitting filePath and --id (defaults to defaultCollection)',
    )
    .option('-l, --locale <locale>', 'Filter mismatches to a specific article locale (e.g. "ja")')
    .option(
      '--reason <reason>',
      'Filter mismatches by reason ("missing-media-alt" | "missing-article-alt" | "text-diff")',
    )
    .option('--out <path>', 'Write full JSON diff result to a file')
    .option('-p, --profile <name>', 'Explicitly use a specific connection profile')
    .action(
      (
        filePath: string | undefined,
        options: {
          id?: string;
          collection?: string;
          locale?: string;
          reason?: string;
          out?: string;
          profile?: string;
        },
      ) => {
        try {
          const reason = options.reason as
            'missing-media-alt' | 'missing-article-alt' | 'text-diff' | undefined;
          if (
            reason &&
            reason !== 'missing-media-alt' &&
            reason !== 'missing-article-alt' &&
            reason !== 'text-diff'
          ) {
            throw new Error(
              `Invalid --reason value "${options.reason}". Use "missing-media-alt", "missing-article-alt", or "text-diff".`,
            );
          }

          const ctx = resolveContext(options.profile, { optionalAuth: true });
          const collection = options.collection || ctx.config.defaultCollection;
          const result = runMediaDiff({
            workspaceRoot: ctx.root,
            cache: ctx.cache,
            filePath,
            id: options.id,
            collection,
            locale: options.locale,
            reason,
          });

          console.log(
            `🔍 Media ALT diff (${result.scannedArticles} article(s), ${result.checkedImages} image(s) checked, ${result.mismatchCount} shown / ${result.totalMismatchCount} total mismatch(es)):`,
          );
          if (result.totalMismatchCount > 0) {
            console.log(
              `   By reason: missing-media-alt=${result.byReason['missing-media-alt']}, missing-article-alt=${result.byReason['missing-article-alt']}, text-diff=${result.byReason['text-diff']}`,
            );
            console.log(`   By locale: ${JSON.stringify(result.byLocale)}`);
          }
          if (result.mismatchCount === 0) {
            console.log('✨ No matching alt text mismatches found.');
          } else {
            for (const m of result.mismatches) {
              console.log(
                `  - [${m.reason}${m.locale ? ` | ${m.locale}` : ''}] ${m.filePath}:${m.line} (${m.storageKey})`,
              );
              console.log(`      article alt: ${JSON.stringify(m.articleAlt)}`);
              console.log(`      media alt:   ${JSON.stringify(m.mediaAlt ?? '')}`);
              if (m.mediaCaption) {
                console.log(`      caption:     ${JSON.stringify(m.mediaCaption)}`);
              }
            }
          }

          if (options.out) {
            const outPath = assertSafeCliOutPath(ctx.root, options.out);
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf8');
            console.log(`\n💾 Full results written to ${options.out}`);
          }
        } catch (err: unknown) {
          reportActionFailure(err);
        }
      },
    );
}
