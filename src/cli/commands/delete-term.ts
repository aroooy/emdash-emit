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
import { deleteTaxonomyTerm } from '../../sync/taxonomies.js';
import type { CliContextResolver } from '../context.js';
import { reportActionFailure } from '../report-failure.js';

export function registerDeleteTermCommand(
  program: Command,
  resolveContext: CliContextResolver,
): void {
  program
    .command('delete-term <taxonomy> <target>')
    .description(
      'Safely delete a category or tag term (0-HTTP for drafts/ terms; Remote DELETE for synced terms, rescues YAML to _trash/)',
    )
    .option('--locale <locale>', 'Locale selector when multiple locales share a slug')
    .option('--dry-run', 'Preview deletion, child check, and local references without deleting')
    .option('-y, --yes', 'Confirm deletion (without --yes, runs as dry-run preview)')
    .option('--no-backup', 'Skip moving deleted YAML into categories/_trash/ or tags/_trash/')
    .option(
      '-c, --collection <collection>',
      'Collection to scan for references (defaults to "posts")',
    )
    .option('-p, --profile <name>', 'Explicitly use a specific connection profile')
    .action(
      async (
        taxonomyRaw: string,
        target: string,
        options: {
          locale?: string;
          dryRun?: boolean;
          yes?: boolean;
          backup?: boolean;
          noBackup?: boolean;
          collection?: string;
          profile?: string;
        },
      ) => {
        try {
          const taxonomy = taxonomyRaw.trim().toLowerCase();
          if (taxonomy !== 'category' && taxonomy !== 'tag') {
            throw new Error(`Invalid taxonomy "${taxonomyRaw}". Must be "category" or "tag".`);
          }
          const isDryRun = Boolean(options.dryRun || !options.yes);
          const normalizedTarget = target.trim().replace(/\\/g, '/');
          const isDraftPath = /^(?:categories|tags)\/drafts\/|^drafts\//.test(normalizedTarget);
          const ctx = resolveContext(options.profile, { optionalAuth: isDryRun || isDraftPath });
          const noBackup = options.backup === false || Boolean(options.noBackup);

          const result = await deleteTaxonomyTerm({
            workspaceRoot: ctx.root,
            taxonomy,
            target,
            locale: options.locale,
            collection: options.collection || ctx.config.defaultCollection,
            dryRun: isDryRun,
            noBackup,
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

          if (result.dryRun) {
            console.log(`\n🔍 [DRY-RUN PREVIEW] ${result.taxonomy} "${result.slug}"`);
            console.log(`   ID:         ${result.id}`);
            console.log(`   Name:       ${result.name}`);
            console.log(`   Locale:     ${result.locale ?? '(unspecified)'}`);
            console.log(
              `   Mode:       ${result.isDraft ? 'offline draft (0-HTTP)' : 'synced remote term'}`,
            );
            console.log(`   File Path:  ${result.filePath}`);
            if (result.children.length > 0) {
              console.log(
                `   ❌ Children (${result.children.length} — blocks deletion): ${result.children.join(', ')}`,
              );
            }
            if (result.referencedBy.length > 0) {
              console.log(
                `   ❌ Referenced by (${result.referencedBy.length} local article(s) — blocks deletion): ${result.referencedBy.join(', ')}`,
              );
            }
            for (const w of result.warnings) {
              console.log(`   ⚠️  ${w}`);
            }
            const locFlag = options.locale ? ` --locale ${options.locale}` : '';
            console.log(`\n⚠️  To delete this term, run again with --yes:`);
            console.log(`   emit delete-term ${taxonomy} ${target}${locFlag} --yes\n`);
            return;
          }

          const actionLabel =
            result.action === 'deleted-draft'
              ? '✅ Deleted offline draft'
              : result.action === 'already-deleted'
                ? 'ℹ️ Term was already deleted on remote; cleaned local mirror for'
                : '✅ Deleted';
          console.log(
            `\n${actionLabel} ${result.taxonomy} "${result.slug}" (${result.id})${result.backupPath ? `\n   Backup: ${result.backupPath}` : ''}`,
          );
          for (const w of result.warnings) {
            console.log(`   ⚠️  ${w}`);
          }
          console.log('');
        } catch (err: unknown) {
          reportActionFailure(err);
        }
      },
    );
}
