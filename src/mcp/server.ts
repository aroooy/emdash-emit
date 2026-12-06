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

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { resolveAuth } from '../client/auth.js';
import { CacheDatabase } from '../db/cache.js';
import { resolveOriginPriority } from '../cli/context.js';
import { DEFAULT_ORIGIN, getEnvOrigin, loadConfig } from '../utils/config.js';
import { findWorkspaceRoot, getWorkspacePaths, requireWorkspaceRoot } from '../utils/workspace.js';
import {
  findProfileByDirectory,
  loadProfilesFile,
  AmbiguousProfileError,
} from '../utils/profile.js';
import type { ServerContext, ContextResolver, McpMeta } from './context.js';
import { registerProfileTools } from './tools/profile.js';
import { registerSyncNewTool } from './tools/sync-new.js';
import { registerSyncNewTermTool } from './tools/sync-new-term.js';
import { registerSyncUpdateTermTool } from './tools/sync-update-term.js';
import { registerSyncDeleteTermTool } from './tools/sync-delete-term.js';
import { registerSyncPullTools } from './tools/sync-pull.js';
import { registerSyncPushTool } from './tools/sync-push.js';
import { registerSyncPublishTool } from './tools/sync-publish.js';
import { registerSyncDiscardDraftTool } from './tools/sync-discard-draft.js';
import { registerSyncStatusTool } from './tools/sync-status.js';
import { registerSyncDiffTool } from './tools/sync-diff.js';
import { registerSyncDeleteTool } from './tools/sync-delete.js';
import { registerSyncConflictsTool } from './tools/sync-conflicts.js';
import { registerSyncDoctorTool } from './tools/sync-doctor.js';
import { registerSyncMediaSearchTool } from './tools/sync-media-search.js';
import { registerSyncDeleteMediaTool } from './tools/sync-delete-media.js';
import { registerSyncArticleSearchTool } from './tools/sync-article-search.js';
import { registerSyncSnapshotTool } from './tools/sync-snapshot.js';
import { registerSyncPreviewTool } from './tools/sync-preview.js';
import { registerSyncGuideTool } from './tools/sync-guide.js';
import { getPackageVersion } from '../utils/version.js';
import { recordMcpHeartbeat } from './heartbeat.js';

export interface CreateMcpServerOptions {
  profile?: string;
  workspaceRoot?: string;
  cache?: CacheDatabase;
  /**
   * Optional custom profiles.yaml path. When provided, every profile lookup performed by this
   * server (explicit profile, cwd-matched profile, and auth resolution) reads only this file
   * instead of the user-level ~/.config/emit/profiles.yaml. This keeps embedded usage and CI
   * runs deterministic: results no longer depend on which sites happen to be configured on the
   * machine executing the process.
   */
  profilesPath?: string;
}

export const EMIT_MCP_INSTRUCTIONS = `
# Emit - AI-First Local Workspace & Sync Engine for EmDash

Emit manages articles, taxonomies, and media as plain files on your local filesystem, backed by a local SQLite cache.

## Local Directory Structure
- content/<collection>/<locale>/published/YYYYMMDD_<ulid>-<title>.md : Published articles in Markdown (e.g. content/posts/ja/published/...)
- content/<collection>/<locale>/draft/YYYYMMDD_<ulid>-<title>.md : Draft articles in Markdown (e.g. content/posts/en/draft/...)
- content/<collection>/conflicts/<name>.conflict.md : Preserved divergent local copies (read-only rescue content; never an article)
- categories/<locale>/<id>-<name>.yaml : Category definitions
- tags/<locale>/<id>-<name>.yaml : Tag definitions
- media/<markdownRef>.<ext> & .yaml : Media assets & companion metadata (markdownRef derived from the storageKey)
- media/drafts/<filename> : Staging folder for offline draft images (auto-uploaded on sync_push)

## Rescue Copy Rule (content/<collection>/conflicts/)
- sync_pull moves a local file whose content diverged from the remote into content/<collection>/conflicts/ before overwriting it, so unpushed writing is never discarded.
- Read rescue copies and merge any valuable content into the canonical article, then delete the copy.
- Never pass a content/<collection>/conflicts/ path to sync_push: it is refused with QUARANTINED_COPY_NOT_PUSHABLE because it would overwrite the canonical article with stale content.

## Media & Image Rules (Two Distinct ID Spaces)
- Every EmDash asset has two unrelated ULIDs: the D1 media record id (used by GET /_emdash/api/media/{id}) and the R2 storageKey (served by /_emdash/api/media/file/{storageKey}). They never match for the same asset, so a local mirror named media/<yyyyMMdd>_<record-id>-<name> is never addressable by its own body URL. Full specification: sync_guide(topic: "media") or https://github.com/aroooy/emdash-emit/blob/main/docs/media-id-spaces.md.
- Frontmatter featuredImage uses the 26-character media record id (e.g. "01M67P0MBMJQQXH2K95HHCYRYB") or null.
- Markdown body images use the storageKey-based URL: ![alt](/_emdash/api/media/file/<storageKey>). Never put a media record id in /_emdash/api/media/file/.
- For new local images, place the file in media/drafts/<filename> and reference it on a standalone line: ![alt](../../../../media/drafts/<filename>). sync_push will automatically upload it, rewrite the Markdown URL, and promote the file into media/ (the file is moved from media/drafts/ to media/, keeping media/drafts/ clean).
- Never treat an unresolved body storageKey as proof that a media record is missing, and never create or register media records from Emit. GET /_emdash/api/media/{id} searches the record id, so querying it with a storageKey returns 401 without a bearer token and 404 for a record that does exist. The list operation GET /_emdash/api/media is the only endpoint that reports each record's own storageKey and exposes no key filter. Use sync_doctor with checkMediaLibrary:true to compare remote and local counts before investigating server-side.

## AI Workflow (The Golden Path)
1. [CHECK]: Use sync_status to inspect locally tracked articles. Returns a summary-first payload (actionRequired capped at 30 items, recentArticles 5 items). To locate specific articles across the full workspace, use search (title/slug/id/filePath) or slugFilter. If articles are already present locally, do NOT query remote CMS APIs (e.g. emdash MCP tools like content_list).
2. [PULL]: Use sync_pull to sync articles AND taxonomies (categories/tags) from EmDash remote. Batch mode automatically pulls both and returns available taxonomy hints (also returned with postsOnly:true). Use postsOnly:true to skip taxonomies. Set termHints:false to drop the hint block entirely (batch translation sessions). Use includeMedia:true to also pull media assets.
3. [READ & EDIT]: Read and edit the local Markdown files directly using your standard filesystem tools. Full article content and metadata (title, slug, status, bylines, taxonomies) are stored in the Markdown files.
4. [PUSH]: Use sync_push with filePath to sync your changes to the remote EmDash CMS. If transitioning status from draft to published, pass allowPublish: true. To push ALL locally modified/untracked articles at once, call sync_push with pushPending: true and no filePath — same candidate discovery as "emit push --all", summary-first response (counts + top actionable items).
5. [NEW]: Use sync_new to scaffold a new draft file in content/<collection>/<locale>/draft/ (it returns available categories/tags hints). Rejects duplicates if slug already exists locally or in cache.
6. [DELETE]: Use sync_delete to permanently delete an article from both local workspace and remote CMS. Strictly refuses deletion if unpushed local modifications exist. Requires allowDeletePublished: true for published articles. Automatically saves a rescue copy in content/<collection>/conflicts/<file>.deleted.md and preserves referenced media files in media/.
7. [CONFLICTS]: Use sync_conflicts to inspect, diff, resolve, or prune quarantined sync conflict copies (.conflict.md) and deletion rescue backups (.deleted.md) in content/<collection>/conflicts/ (action: 'list' | 'diff' | 'resolve' | 'prune', strategy: 'accept-local' | 'accept-canonical'). Overwriting canonical files with unpushed edits requires force: true (G13).
8. [DOCTOR]: Use sync_doctor to diagnose workspace health (version compatibility, origin consistency, frontmatter integrity, conflicts/quarantine, and media references). For a revoked or mis-scoped token, pass checkAuth: true — it makes exactly one authenticated request and reports whether the origin accepts your credentials (remediation: emit profile set-token).
9. [MEDIA]: Referenced media in articles is mirrored on-demand automatically by sync_pull. To upload standalone local images before writing an article or to update alt/caption metadata on existing media records (via flags or after editing media/<stem>.yaml), use sync_push_media (Note: createdAt is server-assigned at upload time; Emit never parses EXIF or sorts uploads). To delete an unreferenced media asset from remote and local media/ (with Guard G20 local reference protection and automatic rescue backup to media/_trash/), use sync_delete_media. If targeted media pull is needed for an article, use sync_pull_media with article: <ULID>. Do NOT use sync_pull_media with all: true in routine workflows (it downloads all binary files from remote and can overwhelm disk and bandwidth). If diagnosing unresolved media references, check sync_doctor with checkMediaLibrary: true first, and read sync_guide(topic: "media") / https://github.com/aroooy/emdash-emit/blob/main/docs/media-id-spaces.md before chasing a missing image.
10. [ARTICLE SEARCH]: Use sync_article_search to search local workspace files and the full-library .emit/cache.db snapshot (0-HTTP by default) by keyword, date range (since/until), status, slug, category, or tag. Returns matching articles with ULID and local mirror state, plus snapshotStatus framing. Pass live: true for remote keyword-only FTS via /_emdash/api/search (rejects filters). Use sync_pull(id: "...") to pull out-of-window articles.
All tool responses include "_meta" context describing profile, workspace directory, origin, and resolution mechanism.
`.trim();

export function createMcpServer(options?: CreateMcpServerOptions): McpServer {
  let activeProfileOverride: string | undefined;

  // Helper to resolve workspace context based on optional profile
  const resolveContext: ContextResolver = (targetProfile?: string): ServerContext => {
    const profileToUse = targetProfile || activeProfileOverride;
    const profilesData = loadProfilesFile(options?.profilesPath);
    const explicitProf = profileToUse ? profilesData.profiles[profileToUse] : undefined;
    const cwdProf = !profileToUse
      ? findProfileByDirectory(process.cwd(), options?.profilesPath)
      : null;
    const nearestEmitRoot = !profileToUse ? findWorkspaceRoot(process.cwd()) : null;
    const envOrigin = getEnvOrigin();

    const preResolvedWorkspace =
      options?.workspaceRoot ||
      explicitProf?.workspace ||
      cwdProf?.config.workspace ||
      nearestEmitRoot ||
      process.env.EMDASH_WORKSPACE;

    const preConfig = preResolvedWorkspace ? loadConfig(preResolvedWorkspace) : undefined;
    const preConfiguredOrigin =
      preConfig && preConfig.origin !== DEFAULT_ORIGIN ? preConfig.origin : undefined;
    // An explicit EMDASH_ORIGIN is also a valid disambiguation hint for multi-profile setups.
    const preOriginHint = preConfiguredOrigin || envOrigin;

    let auth;
    try {
      auth = resolveAuth({
        profile: profileToUse,
        cwd: preResolvedWorkspace || process.cwd(),
        origin: preOriginHint,
        customProfilesPath: options?.profilesPath,
      });
      if (!auth) {
        throw new Error(
          'No authentication token found. Please run emit profile add or set EMDASH_TOKEN.',
        );
      }
    } catch (err: unknown) {
      if (err instanceof AmbiguousProfileError) {
        // v0.2.6 R11: name the cwd and the three real remedies; the old text told agents to
        // "specify a profile" without saying the session switch or the directory fix exist.
        const cwd = preResolvedWorkspace || process.cwd();
        throw new Error(
          [
            `Multiple site profiles exist and the current directory (${cwd}) does not match any profile workspace.`,
            '  1. Pass "profile" on this tool call, or',
            '  2. Call profile_switch to set it for the session, or',
            "  3. Point the MCP server's working directory (or EMDASH_WORKSPACE) at a workspace.",
            `Available profiles: ${err.availableProfiles.join(', ')}`,
          ].join('\n'),
        );
      }
      throw err;
    }

    const resolvedProf =
      explicitProf ||
      (auth.profileName ? profilesData.profiles[auth.profileName] : undefined) ||
      cwdProf?.config;
    // An auto-resolved profile may only override the workspace config when none was requested.
    const autoProf = profileToUse ? undefined : resolvedProf;

    const workspaceRoot =
      preResolvedWorkspace || resolvedProf?.workspace || auth.workspace || requireWorkspaceRoot();

    const paths = getWorkspacePaths(workspaceRoot);
    const cache = options?.cache || new CacheDatabase(paths.dbPath);
    const config =
      preConfig && preResolvedWorkspace === workspaceRoot ? preConfig : loadConfig(workspaceRoot);
    const configuredOrigin = config.origin !== DEFAULT_ORIGIN ? config.origin : undefined;
    const resolution = resolveOriginPriority({
      explicitProfileName: profileToUse,
      explicitProfileOrigin: explicitProf?.origin,
      envOrigin,
      configuredOrigin,
      autoProfileOrigin: autoProf?.origin,
      autoProfileName: auth.profileName || cwdProf?.name,
      authOrigin: auth.origin,
    });

    let resolvedBy = 'default';
    if (auth.source === 'env') {
      resolvedBy = 'env';
    } else if (profileToUse) {
      // v0.2.6 R10: name the true source — an explicit tool argument and a profile_switch session
      // override are both explicit, but they are not the same thing.
      resolvedBy = targetProfile ? 'explicit-profile-argument' : 'mcp-session-profile-switch';
    } else if (cwdProf) {
      resolvedBy = 'workspace-directory-match';
    } else if (auth.workspace) {
      resolvedBy = 'workspace-origin-match';
    } else if (auth.source === 'profile') {
      resolvedBy = 'single-profile-fallback';
    } else {
      resolvedBy = auth.source;
    }

    const meta: McpMeta = {
      profile: auth.profileName || activeProfileOverride || 'default',
      workspace: workspaceRoot,
      origin: resolution.origin,
      resolvedBy,
    };

    recordMcpHeartbeat({
      origin: resolution.origin,
      profile: auth.profileName,
      workspaceRoot,
    });

    return {
      root: workspaceRoot,
      paths,
      cache,
      config,
      auth,
      origin: resolution.origin,
      originWarning: resolution.warning || undefined,
      meta,
    };
  };

  const server = new McpServer(
    {
      name: 'emit',
      version: getPackageVersion(),
    },
    {
      instructions: EMIT_MCP_INSTRUCTIONS,
    },
  );

  // Register modular tools
  registerProfileTools(server, {
    getActiveOverride: () => activeProfileOverride,
    setActiveOverride: (name) => {
      activeProfileOverride = name;
    },
    profilesPath: options?.profilesPath,
  });
  registerSyncNewTool(server, resolveContext);
  registerSyncNewTermTool(server, resolveContext);
  registerSyncUpdateTermTool(server, resolveContext);
  registerSyncDeleteTermTool(server, resolveContext);
  registerSyncPullTools(server, resolveContext);
  registerSyncPushTool(server, resolveContext);
  registerSyncPublishTool(server, resolveContext);
  registerSyncDiscardDraftTool(server, resolveContext);
  registerSyncStatusTool(server, resolveContext);
  registerSyncDiffTool(server, resolveContext);
  registerSyncDeleteTool(server, resolveContext);
  registerSyncConflictsTool(server, resolveContext);
  registerSyncDoctorTool(server, resolveContext);
  registerSyncMediaSearchTool(server, resolveContext);
  registerSyncDeleteMediaTool(server, resolveContext);
  registerSyncArticleSearchTool(server, resolveContext);
  registerSyncSnapshotTool(server, resolveContext);
  registerSyncPreviewTool(server, resolveContext);
  registerSyncGuideTool(server);

  return server;
}

/**
 * Runs the MCP server via stdio transport.
 */
export async function runMcpServer(options?: CreateMcpServerOptions): Promise<void> {
  recordMcpHeartbeat({ profile: options?.profile, workspaceRoot: options?.workspaceRoot });
  const server = createMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// Auto-run if executed directly as entrypoint
if (import.meta.url === `file://${process.argv[1]}`) {
  runMcpServer().catch((err) => {
    console.error('Fatal MCP Server error:', err);
    process.exit(1);
  });
}
