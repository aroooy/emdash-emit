import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { registerPullCommands } from '../src/cli/commands/pull.js';
import { registerSyncStatusTool } from '../src/mcp/tools/sync-status.js';
import { registerSyncPullTools } from '../src/mcp/tools/sync-pull.js';
import { loadConfig } from '../src/utils/config.js';

describe('v0.2.9 S5: pull --limit / sync_pull(limit) & sync_status window visibility', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-win-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('emit pull --help mentions Maximum ARTICLES per status window', () => {
    const program = new Command();
    registerPullCommands(program, (() => ({}) as never) as never);
    const pullCmd = program.commands.find((c) => c.name() === 'pull')!;
    const helpText = pullCmd.helpInformation();
    expect(helpText).toContain('Maximum ARTICLES per status window');
  });

  it('sync_pull({ limit, fromSnapshot: true }) overrides postsSyncLimit without mutating .emit/config.json', async () => {
    const now = Date.now();
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: now,
      articleCount: 3,
      mediaCount: 0,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 1,
    });
    cache.upsertSnapshotArticlesBatch({
      collection: 'posts',
      walkComplete: true,
      records: [
        {
          id: '01M6WN00000000000000000001',
          collection: 'posts',
          slug: 'p1',
          title: 'P1',
          status: 'published',
          comparisonRev: '1@live:1',
          locale: 'ja',
          publishedAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-01T00:00:00Z',
          bodyMarkdown: 'Body\n',
          bodySource: 'list-live',
          categoriesJson: '[]',
          tagsJson: '[]',
          taxonomyVerified: 1,
          capturedAt: now,
        },
        {
          id: '01M6WN00000000000000000002',
          collection: 'posts',
          slug: 'p2',
          title: 'P2',
          status: 'published',
          comparisonRev: '1@live:1',
          locale: 'en',
          publishedAt: '2026-12-02T00:00:00Z',
          updatedAt: '2026-12-02T00:00:00Z',
          bodyMarkdown: 'Body\n',
          bodySource: 'list-live',
          categoriesJson: '[]',
          tagsJson: '[]',
          taxonomyVerified: 1,
          capturedAt: now,
        },
        {
          id: '01M6WN00000000000000000003',
          collection: 'posts',
          slug: 'p3',
          title: 'P3',
          status: 'published',
          comparisonRev: '1@live:1',
          locale: 'ja',
          publishedAt: '2026-12-03T00:00:00Z',
          updatedAt: '2026-12-03T00:00:00Z',
          bodyMarkdown: 'Body\n',
          bodySource: 'list-live',
          categoriesJson: '[]',
          tagsJson: '[]',
          taxonomyVerified: 1,
          capturedAt: now,
        },
      ],
    });

    let pullHandler!: (args: Record<string, unknown>) => Promise<{
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    }>;
    const server = {
      tool: (name: string, _d: string, _s: unknown, fn: typeof pullHandler) => {
        if (name === 'sync_pull') pullHandler = fn;
      },
    } as unknown as McpServer;
    registerSyncPullTools(server, () => ({
      root: tempDir,
      paths: {} as never,
      cache,
      config: loadConfig(tempDir),
      auth: { token: 'tok', origin: 'https://example.test', source: 'env' },
      origin: 'https://example.test',
      meta: {
        profile: 'test',
        workspace: tempDir,
        origin: 'https://example.test',
        resolvedBy: 'env',
      },
    }));

    const res = await pullHandler({ fromSnapshot: true, limit: 1, status: 'published' });
    expect(res.isError).toBeUndefined();
    expect(res.content[0]!.text).toContain('Restored 1 article(s) from snapshot');
    expect(fs.existsSync(path.join(tempDir, '.emit', 'config.json'))).toBe(false);
  });

  it('sync_status includes window.postsSyncLimit and omits remoteArticles when no snapshot exists, then includes localeBreakdown when captured', async () => {
    let statusHandler!: (args: Record<string, unknown>) => Promise<{
      content: Array<{ type: string; text: string }>;
    }>;
    const server = {
      tool: (name: string, _d: string, _s: unknown, fn: typeof statusHandler) => {
        if (name === 'sync_status') statusHandler = fn;
      },
    } as unknown as McpServer;
    registerSyncStatusTool(server, () => ({
      root: tempDir,
      paths: {} as never,
      cache,
      config: loadConfig(tempDir),
      auth: { token: 'tok', origin: 'https://example.test', source: 'env' },
      origin: 'https://example.test',
      meta: {
        profile: 'test',
        workspace: tempDir,
        origin: 'https://example.test',
        resolvedBy: 'env',
      },
    }));

    const before = JSON.parse((await statusHandler({})).content[0]!.text) as {
      window: { postsSyncLimit: number; localTracked: number; remoteArticles?: number };
    };
    expect(before.window.postsSyncLimit).toBe(30);
    expect(before.window.localTracked).toBe(0);
    expect(before.window.remoteArticles).toBeUndefined();

    const now = Date.now();
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: now,
      articleCount: 2,
      mediaCount: 0,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 1,
    });
    cache.upsertSnapshotArticlesBatch({
      collection: 'posts',
      walkComplete: true,
      records: [
        {
          id: '01M6WN00000000000000000011',
          collection: 'posts',
          slug: 'a1',
          title: 'A1',
          status: 'published',
          comparisonRev: '1@live:1',
          locale: 'ja',
          bodyMarkdown: 'Body\n',
          bodySource: 'list-live',
          categoriesJson: '[]',
          tagsJson: '[]',
          taxonomyVerified: 1,
          capturedAt: now,
        },
        {
          id: '01M6WN00000000000000000012',
          collection: 'posts',
          slug: 'a2',
          title: 'A2',
          status: 'published',
          comparisonRev: '1@live:1',
          locale: 'en',
          bodyMarkdown: 'Body\n',
          bodySource: 'list-live',
          categoriesJson: '[]',
          tagsJson: '[]',
          taxonomyVerified: 1,
          capturedAt: now,
        },
      ],
    });

    const after = JSON.parse((await statusHandler({})).content[0]!.text) as {
      window: {
        postsSyncLimit: number;
        localTracked: number;
        remoteArticles?: number;
        localeBreakdown?: Record<string, number>;
      };
    };
    expect(after.window.remoteArticles).toBe(2);
    expect(after.window.localeBreakdown).toEqual({ en: 1, ja: 1 });
  });

  it('sync_pull({ limit: 7 }) online batch path passes limit=7 to remote posts list API', async () => {
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        requestedUrls.push(url);
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    let pullHandler!: (args: Record<string, unknown>) => Promise<{
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    }>;
    const server = {
      tool: (name: string, _d: string, _s: unknown, fn: typeof pullHandler) => {
        if (name === 'sync_pull') pullHandler = fn;
      },
    } as unknown as McpServer;
    registerSyncPullTools(server, () => ({
      root: tempDir,
      paths: { root: tempDir } as never,
      cache,
      config: loadConfig(tempDir),
      auth: { token: 'tok', origin: 'https://example.test', source: 'env' },
      origin: 'https://example.test',
      meta: {
        profile: 'test',
        workspace: tempDir,
        origin: 'https://example.test',
        resolvedBy: 'env',
      },
    }));

    const res = await pullHandler({ limit: 7 });
    expect(res.isError).toBeUndefined();
    const postListUrls = requestedUrls.filter((u) => u.includes('/_emdash/api/content/posts'));
    expect(postListUrls.length).toBeGreaterThan(0);
    for (const url of postListUrls) {
      expect(new URL(url).searchParams.get('limit')).toBe('7');
    }
  });
});
