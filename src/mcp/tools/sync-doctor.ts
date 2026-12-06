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
import { runWorkspaceDoctor } from '../../sync/doctor.js';
import { applyJsonOffload, type OffloadMode } from '../../presentation/mcp_offload.js';
import { formatToolSuccess, withResolvedContext } from '../tool-errors.js';
import { DEFAULT_COLLECTION } from '../../utils/config.js';

export function registerSyncDoctorTool(server: McpServer, resolveContext: ContextResolver): void {
  server.tool(
    'sync_doctor',
    'Run workspace diagnostics (0-HTTP by default): checks version compatibility, profile/origin consistency, frontmatter syntax, conflicts, sync state, and referenced media. Pass checkFeaturedImages=true for 0-HTTP hero ULID audit, or opt-in remote probes checkAuth / checkMediaUrls / checkMediaLibrary. See sync_guide(topic: "troubleshooting") for fixes.',
    {
      collection: z
        .string()
        .optional()
        .describe('Collection to diagnose (defaults to defaultCollection or "posts")'),
      profile: z.string().optional().describe('Target profile name for multi-site setups'),
      strictMedia: z
        .boolean()
        .optional()
        .describe(
          'Enforce strict media verification (fail on unpromoted or unverified references)',
        ),
      checkMediaUrls: z
        .boolean()
        .optional()
        .describe(
          'Probe the remote media file route (HEAD /_emdash/api/media/file/<key>) for references with no local mirror; legacy assets still served remotely are downgraded to informational notes',
        ),
      checkMediaLibrary: z
        .boolean()
        .optional()
        .describe(
          'Walk the whole remote media library via metadata only (GET /_emdash/api/media; no binary downloads) and report its record count against the number of assets this workspace mirrors, so a missing-file count reads as coverage instead of data loss',
        ),
      checkAuth: z
        .boolean()
        .optional()
        .describe(
          'Opt-in credential validity probe: one authenticated GET /_emdash/api/content/<collection>?limit=1 against the resolved origin. 2xx is accepted; 401/403 is reported as an error with a "emit profile set-token" remediation; any other status or an unreachable origin only says the token could not be verified. Without this flag the doctor performs no auth request',
        ),
      checkFeaturedImages: z
        .boolean()
        .optional()
        .describe(
          'Opt-in (0 HTTP): audit every local article featuredImage against local mirrors and snapshot_media to detect storageKey landmines before push',
        ),
      offload: z
        .enum(['auto', 'never', 'always'])
        .optional()
        .describe(
          'Offload large report details to .emit/queries/: "auto" (default, keeps summarized non-ok checks inline), "never", or "always"',
        ),
    },
    async (args) =>
      withResolvedContext(resolveContext, args, async (ctx) => {
        const collection = args.collection || ctx.config.defaultCollection || DEFAULT_COLLECTION;
        const offloadMode: OffloadMode = args.offload ?? 'auto';
        const report = await runWorkspaceDoctor({
          workspaceRoot: ctx.root,
          cache: ctx.cache,
          config: ctx.config,
          profileName: ctx.auth.profileName,
          profileOrigin: ctx.auth.origin,
          collection,
          strictMedia: Boolean(args.strictMedia),
          checkMediaUrls: Boolean(args.checkMediaUrls),
          checkMediaLibrary: Boolean(args.checkMediaLibrary),
          checkAuth: Boolean(args.checkAuth),
          checkFeaturedImages: Boolean(args.checkFeaturedImages),
          token: ctx.auth.token,
          refreshToken: ctx.auth.refreshToken,
        });

        const fullPayload = report as unknown as Record<string, unknown>;
        const offloaded = applyJsonOffload({
          workspaceRoot: ctx.root,
          kind: 'doctor',
          mode: offloadMode,
          fullPayload,
          buildSummary: (offloadPath, offloadBytes) => {
            const truncateArrayDetails = (
              details: unknown[] | Record<string, unknown> | undefined,
            ): unknown[] | Record<string, unknown> | undefined => {
              if (!details) return undefined;
              if (Array.isArray(details)) {
                return details.length > 10 ? details.slice(0, 10) : details;
              }
              const out: Record<string, unknown> = {};
              for (const [k, v] of Object.entries(details)) {
                if (Array.isArray(v) && v.length > 10) {
                  out[k] = v.slice(0, 10);
                  out[`${k}Truncated`] = { total: v.length, omitted: v.length - 10 };
                } else {
                  out[k] = v;
                }
              }
              return out;
            };
            const warningsAndErrors = report.checks
              .filter((c) => c.status !== 'ok')
              .map((c) => (c.details ? { ...c, details: truncateArrayDetails(c.details) } : c));
            const okCount = report.checks.length - warningsAndErrors.length;
            return {
              overallStatus: report.overallStatus,
              checkCounts: {
                total: report.checks.length,
                ok: okCount,
                nonOk: warningsAndErrors.length,
              },
              warningsAndErrors,
              offloadPath,
              offloadBytes,
              hint: `Full doctor report (${report.checks.length} checks, un-truncated details) written to ${offloadPath}. Non-ok checks are summarized inline above (arrays capped at 10).`,
            };
          },
        });

        return formatToolSuccess(offloaded.payload, ctx.meta);
      }),
  );
}
