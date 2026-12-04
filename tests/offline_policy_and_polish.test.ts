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

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshAccessToken } from '../src/client/auth.js';
import { authenticatedFetch, fetchPublicWithTimeout } from '../src/client/http.js';
import { assertSafeCliOutPath } from '../src/cli/out-path.js';
import { CacheDatabase } from '../src/db/cache.js';
import { registerSyncPreviewTool } from '../src/mcp/tools/sync-preview.js';
import { registerSyncPullTools } from '../src/mcp/tools/sync-pull.js';
import { registerSyncStatusTool } from '../src/mcp/tools/sync-status.js';
import {
  compactArticleHit,
  MAX_QUERY_OFFLOAD_FILES,
  pruneQueryOffloadDir,
  writeQueryOffloadFile,
} from '../src/presentation/mcp_offload.js';
import { clearWorkspaceSnapshot } from '../src/sync/snapshot/index.js';
import { calculateHash } from '../src/sync/workspace/index.js';
import { loadConfig } from '../src/utils/config.js';
import {
  getCurrentNetworkStats,
  parseEnvOffline,
  resolveOfflineMode,
  runWithNetworkContext,
  setNetworkOfflineSuggestion,
} from '../src/utils/network-policy.js';

type ToolHandler = (args: Record<string, unknown>) => Promise<{
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}>;

function createMockServer(): { server: McpServer; handlers: Record<string, ToolHandler> } {
  const handlers: Record<string, ToolHandler> = {};
  const server = {
    tool: (name: string, _d: string, _s: unknown, fn: ToolHandler) => {
      handlers[name] = fn;
    },
  } as unknown as McpServer;
  return { server, handlers };
}

function makeResolveContext(tempDir: string, cache: CacheDatabase, offlineMode?: boolean) {
  return () => ({
    root: tempDir,
    paths: {} as never,
    cache,
    config: { ...loadConfig(tempDir), ...(offlineMode !== undefined ? { offlineMode } : {}) },
    auth: {
      token: 'tok',
      refreshToken: 'ref',
      origin: 'https://example.test',
      source: 'env' as const,
    },
    origin: 'https://example.test',
    meta: {
      profile: 'test',
      workspace: tempDir,
      origin: 'https://example.test',
      resolvedBy: 'env',
    },
  });
}

describe('v0.2.16: offline fail-closed, httpRequests accounting, and v0.2.15 polish', () => {
  let tempDir: string;
  let cache: CacheDatabase;
  const origEnvOffline = process.env.EMIT_OFFLINE;

  beforeEach(() => {
    delete process.env.EMIT_OFFLINE;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-v0216-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    if (origEnvOffline === undefined) delete process.env.EMIT_OFFLINE;
    else process.env.EMIT_OFFLINE = origEnvOffline;
    cache.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('S1: parseEnvOffline & resolveOfflineMode handle "0"/"false" vs "1"/"true" and precedence', () => {
    expect(parseEnvOffline(undefined)).toBeUndefined();
    expect(parseEnvOffline('0')).toBe(false);
    expect(parseEnvOffline('false')).toBe(false);
    expect(parseEnvOffline('1')).toBe(true);
    expect(parseEnvOffline('TRUE')).toBe(true);

    // EMIT_OFFLINE="0" overrides configOfflineMode: true
    process.env.EMIT_OFFLINE = '0';
    expect(resolveOfflineMode({ configOfflineMode: true })).toBe(false);
    // CLI --offline overrides EMIT_OFFLINE="0"
    expect(resolveOfflineMode({ cliOffline: true, configOfflineMode: false })).toBe(true);
    // Config offlineMode works when env unset
    delete process.env.EMIT_OFFLINE;
    expect(resolveOfflineMode({ configOfflineMode: true })).toBe(true);
    // Uninitialized ALS store is undefined when env unset (tests stay no-op)
    expect(getCurrentNetworkStats()).toBeUndefined();
  });

  it('S1: authenticatedFetch, fetchPublicWithTimeout, and refreshAccessToken block in offline mode with 0 fetch calls', async () => {
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));

    await runWithNetworkContext({ offline: true }, async () => {
      await expect(
        authenticatedFetch('https://example.test/_emdash/api/content/posts', {
          token: 'tok',
          fetchFn: fetchSpy as typeof fetch,
        }),
      ).rejects.toThrow(/offline mode/i);

      await expect(
        fetchPublicWithTimeout(
          'https://example.test/posts/hello',
          {},
          1000,
          fetchSpy as typeof fetch,
        ),
      ).rejects.toThrow(/offline mode/i);

      await expect(
        refreshAccessToken(
          { source: 'env', token: 'tok', refreshToken: 'ref', origin: 'https://example.test' },
          path.join(tempDir, 'auth.json'),
          fetchSpy as typeof fetch,
        ),
      ).rejects.toThrow(/offline mode/i);
    });

    expect(fetchSpy).not.toHaveBeenCalled();

    // Verify ALS-free fallback suggestion works when EMIT_OFFLINE=1 (CLI path)
    process.env.EMIT_OFFLINE = '1';
    setNetworkOfflineSuggestion('Run "emit pull 01M8TEST --from-snapshot" (0-HTTP).');
    await expect(
      authenticatedFetch('https://example.test/_emdash/api/content/posts/01M8TEST', {
        token: 'tok',
        fetchFn: fetchSpy as typeof fetch,
      }),
    ).rejects.toMatchObject({
      code: 'OFFLINE_MODE_NETWORK_FORBIDDEN',
      suggestion: 'Run "emit pull 01M8TEST --from-snapshot" (0-HTTP).',
    });
    setNetworkOfflineSuggestion(undefined);
    delete process.env.EMIT_OFFLINE;
  });

  it('S2: MCP _meta includes httpRequests (0 offline/local, >=1 remote), offline error includes --from-snapshot suggestion, and online pull nudges on fresh snapshot', async () => {
    const id = '01M8NUD0000000000000000001';
    const rel = `content/posts/ja/draft/20261204_${id}-offline-nudge.md`;
    fs.mkdirSync(path.dirname(path.join(tempDir, rel)), { recursive: true });
    const content = `---\nid: ${id}\nslug: offline-nudge\ntitle: "Offline Nudge"\ncollection: posts\nstatus: draft\nlocale: ja\n---\nBody\n`;
    fs.writeFileSync(path.join(tempDir, rel), content);
    cache.saveSyncState({
      id,
      slug: 'offline-nudge',
      localFilePath: rel,
      remoteRev: '1@draft:d1',
      localHash: calculateHash(content),
      status: 'draft',
      lastSyncedAt: Date.now(),
    });
    const now = Date.now();
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: now,
      articleCount: 1,
      mediaCount: 0,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 5,
    });
    cache.upsertSnapshotArticlesBatch({
      collection: 'posts',
      walkComplete: true,
      records: [
        {
          id,
          collection: 'posts',
          slug: 'offline-nudge',
          title: 'Offline Nudge',
          status: 'draft',
          createdAt: '2026-12-04T00:00:00Z',
          updatedAt: '2026-12-04T00:00:00Z',
          publishedAt: null,
          comparisonRev: '1@draft:d1',
          excerpt: null,
          bodyMarkdown: 'Body\n',
          bodySource: 'single-get',
          categoriesJson: '[]',
          tagsJson: '[]',
          taxonomyVerified: 1,
          featuredImage: null,
          seoJson: '{}',
          locale: 'ja',
          bylinesJson: '[]',
          translationGroup: null,
          capturedAt: now,
        },
      ],
    });

    // 1. 0-HTTP tool reports _meta.httpRequests: 0
    const { server, handlers } = createMockServer();
    registerSyncStatusTool(server, makeResolveContext(tempDir, cache));
    registerSyncPreviewTool(server, makeResolveContext(tempDir, cache));
    registerSyncPullTools(server, makeResolveContext(tempDir, cache));

    const statusOut = await handlers.sync_status!({});
    const statusJson = JSON.parse(statusOut.content[0]!.text) as {
      _meta: { httpRequests: number; offline?: boolean };
    };
    expect(statusJson._meta.httpRequests).toBe(0);
    expect(statusJson._meta.offline).toBeUndefined();

    // 2. Offline mode blocks sync_pull({ id }) with contextual fromSnapshot suggestion & _meta.httpRequests: 0
    const { server: offServer, handlers: offHandlers } = createMockServer();
    registerSyncPullTools(offServer, makeResolveContext(tempDir, cache, true));
    const offlinePull = await offHandlers.sync_pull!({ id });
    expect(offlinePull.isError).toBe(true);
    expect(offlinePull.content[0]!.text).toContain('OFFLINE_MODE_NETWORK_FORBIDDEN');
    expect(offlinePull.content[0]!.text).toContain(`fromSnapshot: true`);
    expect(offlinePull.content[0]!.text).toContain('"httpRequests":0,"offline":true');

    // 3. Online sync_preview counts 1 HTTP request in _meta
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/preview')) {
          return new Response(
            JSON.stringify({ data: { previewUrl: 'https://example.test/p?_preview=t' } }),
            { status: 200 },
          );
        }
        if (url.includes(`/content/posts/${id}`)) {
          return new Response(
            JSON.stringify({
              data: {
                id,
                slug: 'offline-nudge',
                status: 'draft',
                version: 1,
                draftRevisionId: 'd1',
                _rev: '1',
                data: { title: 'Offline Nudge', content: { format: 'portableText', value: [] } },
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }),
    );

    const previewOut = await handlers.sync_preview!({ target: id });
    const previewJson = JSON.parse(previewOut.content[0]!.text) as {
      _meta: { httpRequests: number };
    };
    expect(previewJson._meta.httpRequests).toBe(1);

    // 4. Online sync_pull({ id }) on fresh snapshot article includes 1-line nudge & httpRequests > 0
    const onlinePull = await handlers.sync_pull!({ id, postsOnly: true });
    expect(onlinePull.isError).toBeUndefined();
    expect(onlinePull.content[0]!.text).toContain(
      'Tip: This article is already in your fresh snapshot',
    );
    expect(onlinePull.content[0]!.text).toMatch(/"httpRequests":[1-9]/);
  });

  it('S3: .emit/queries/.gitignore auto-created & preserved by GC, unique stamps, assertSafeCliOutPath, queriesCleared, and mixed matchedOn', () => {
    // 1. Auto-creates .emit/queries/.gitignore & keeps unique same-ms filenames & preserves .gitignore across GC
    const writtenPaths = new Set<string>();
    for (let i = 0; i < MAX_QUERY_OFFLOAD_FILES + 5; i++) {
      writtenPaths.add(writeQueryOffloadFile(tempDir, 'search', 'json', `{"i":${i}}`).relPath);
    }
    expect(writtenPaths.size).toBe(MAX_QUERY_OFFLOAD_FILES + 5);
    const gitignorePath = path.join(tempDir, '.emit', 'queries', '.gitignore');
    expect(fs.readFileSync(gitignorePath, 'utf8')).toBe('*\n');
    pruneQueryOffloadDir(tempDir);
    expect(fs.existsSync(gitignorePath)).toBe(true);

    // Verify git check-ignore honors .emit/queries/.gitignore even without .emit/.gitignore
    const repoDir = path.join(tempDir, 'git-repo');
    fs.mkdirSync(repoDir);
    spawnSync('git', ['init', '-q', repoDir], { stdio: 'ignore' });
    const written = writeQueryOffloadFile(repoDir, 'check', 'json', '{}');
    const checkStatus = spawnSync('git', ['check-ignore', '-q', written.relPath], {
      cwd: repoDir,
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });
    expect(checkStatus.status).toBe(0);

    // 2. assertSafeCliOutPath blocks traversal and media/ or posts/ while allowing .emit/queries/
    expect(() => assertSafeCliOutPath(tempDir, '../outside.json')).toThrow(
      /outside the workspace/i,
    );
    expect(() => assertSafeCliOutPath(tempDir, 'media/queries.json')).toThrow(/media\//i);
    expect(() => assertSafeCliOutPath(tempDir, 'content/posts/out.json')).toThrow(/content\//i);
    const safe = assertSafeCliOutPath(tempDir, '.emit/queries/custom.json');
    expect(safe).toContain(path.join('.emit', 'queries', 'custom.json'));

    // 3. clearWorkspaceSnapshot reports queriesCleared: true when .emit/queries/ existed, false when absent
    const firstClear = clearWorkspaceSnapshot(cache, 'posts', tempDir);
    expect(firstClear.queriesCleared).toBe(true);
    const secondClear = clearWorkspaceSnapshot(cache, 'posts', tempDir);
    expect(secondClear.queriesCleared).toBeUndefined();

    // 4. compactArticleHit preserves matchedOn when hit is not pure browse-only recency
    const keywordHit = compactArticleHit(
      {
        id: '01M8MIX0000000000000000001',
        slug: 'mix',
        title: 'Mixed Hit',
        isLocal: false,
        localPath: null,
        matchedOn: ['title'],
      },
      { omitBrowseMatchedOn: true },
    );
    expect(keywordHit.matchedOn).toEqual(['title']);
  });
});
