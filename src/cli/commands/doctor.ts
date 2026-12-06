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
import { runWorkspaceDoctor } from '../../sync/doctor.js';
import type { CliContextResolver } from '../context.js';
import { reportActionFailure } from '../report-failure.js';
import { loadProfilesFile } from '../../utils/profile.js';
import { DEFAULT_COLLECTION } from '../../utils/config.js';

export function registerDoctorCommand(program: Command, resolveContext: CliContextResolver): void {
  program
    .command('doctor')
    .description(
      'Run comprehensive diagnostics on workspace configuration, cache, and content integrity',
    )
    .option('-c, --collection <collection>', 'Target collection (defaults to "posts")')
    .option('-p, --profile <name>', 'Explicitly use a specific connection profile')
    .option(
      '--strict-media',
      'Enforce strict media verification (fail on unpromoted or unverified references)',
    )
    .option(
      '--check-media-urls',
      'Probe the remote media file route for references with no local mirror, downgrading legacy assets that are still served remotely to informational notes',
    )
    .option(
      '--check-media-library',
      'Walk the whole remote media library page by page via metadata only (no binary downloads) and report its record count against local mirrors',
    )
    .option(
      '--check-auth',
      'Opt-in: probe credential validity with one authenticated GET /_emdash/api/content/<collection>?limit=1 and report the HTTP status (plain doctor stays offline without this flag)',
    )
    .option(
      '--check-featured-images',
      'Opt-in (0 HTTP): audit every local article featuredImage against local mirrors and snapshot_media to detect storageKey landmines',
    )
    .option('--details', 'Print full check details JSON (e.g. full missing media lists)')
    .action(async (options) => {
      try {
        const ctx = resolveContext(options.profile, { optionalAuth: true });
        const collection = options.collection || ctx.config.defaultCollection || DEFAULT_COLLECTION;

        const report = await runWorkspaceDoctor({
          workspaceRoot: ctx.root,
          cache: ctx.cache,
          config: ctx.config,
          profileName: ctx.auth?.profileName,
          profileOrigin: ctx.auth?.origin,
          profileWorkspace: ctx.auth?.profileName
            ? loadProfilesFile().profiles[ctx.auth.profileName]?.workspace
            : undefined,
          collection,
          strictMedia: Boolean(options.strictMedia),
          checkMediaUrls: Boolean(options.checkMediaUrls),
          checkMediaLibrary: Boolean(options.checkMediaLibrary),
          checkAuth: Boolean(options.checkAuth),
          checkFeaturedImages: Boolean(options.checkFeaturedImages),
          token: ctx.auth?.token,
          refreshToken: ctx.auth?.refreshToken,
        });

        console.log(`🩺 Emit Workspace Doctor`);
        console.log(`   Workspace: ${report.workspace}`);
        console.log(
          `   Version:   v${report.emitVersion}${report.createdWithVersion ? ` (created with v${report.createdWithVersion})` : ''}\n`,
        );

        for (const check of report.checks) {
          const badge =
            check.status === 'ok'
              ? '✅ [PASS]'
              : check.status === 'warning'
                ? '⚠️  [WARN]'
                : '❌ [FAIL]';
          console.log(`  ${badge} ${check.name}: ${check.message}`);
          if (check.suggestion) {
            console.log(`       💡 Suggestion: ${check.suggestion}`);
          }
          if (options.details && check.details) {
            console.log(`       📋 Details: ${JSON.stringify(check.details)}`);
          }
        }

        console.log('');
        if (report.overallStatus === 'healthy') {
          console.log('🎉 Overall Status: HEALTHY — Workspace is in good condition.');
        } else if (report.overallStatus === 'warnings') {
          console.log(
            '⚠️  Overall Status: WARNINGS — Workspace is functional but has items to review.',
          );
        } else {
          console.log('❌ Overall Status: ERRORS — Issues detected that need attention.');
          process.exit(1);
        }
      } catch (err) {
        reportActionFailure(err);
      }
    });
}
