/**
 * v0.3.5 — S2 (--canonical diff), S4 (taxonomy/byline TTL cache & invalidation), S5 (openapi_max_limit cache).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { calculateHash } from '../src/sync/workspace/index.js';
import { inspectArticleDiff } from '../src/sync/diff.js';
import { createMcpServer } from '../src/mcp/server.js';
import { pullBatch, pushAll } from '../src/sync/orchestrator.js';
import { getRemoteMaxBatchLimit } from '../src/sync/pull/list.js';
import { initWorkspace } from '../src/utils/config.js';
import { setProfile } from '../src/utils/profile.js';
import { getCurrentNetworkStats, runWithNetworkContext } from '../src/utils/network-policy.js';
import { parseMarkdownLenient, serializeMarkdown } from '../src/utils/frontmatter.js';

type Handler = (
  args: Record<string, unknown>,
) => Promise<{ content: Array<{ type: string; text: string }> }>;

describe('v0.3.5 S2/S4/S5: canonical diff, taxonomy TTL cache, openapi limit cache', () => {
  let tempDir: string;
  let cache: CacheDatabase;
  let profilesPath: string;
  const origin = 'https://aroooy.net';

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-v035-test-'));
    initWorkspace(tempDir, { origin, defaultLocale: 'ja' });
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
    profilesPath = path.join(tempDir, 'profiles.yaml');
    setProfile('default', { origin, token: 'test-pat', workspace: tempDir }, profilesPath);
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('S2: inspectArticleDiff and MCP sync_diff with canonical:true normalize local media refs without modifying disk', async () => {
    const id = '01M94K4X2A9HCN8MRMG040RPV4';
    const storageKey = '01M94K4X2A9HCN8MRMG040RPV5.jpg';
    const relPath = `content/posts/ja/draft/20261206_${id}-canonical-test.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'media'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'media', storageKey), 'fake-jpg');

    const baseBody = `Hello\n\n![cover](/_emdash/api/media/file/${storageKey})\n`;
    const diskBody = `Hello edited\n\n![cover](../../../../media/${storageKey})\n\n![new](../../../../media/${storageKey})\n`;
    const seedContent = [
      '---',
      `id: ${id}`,
      'title: Canonical Test',
      'slug: canonical-test',
      'status: draft',
      'locale: ja',
      '---',
      '',
      diskBody,
    ].join('\n');
    const parsedDisk = parseMarkdownLenient(seedContent);
    if (!parsedDisk) throw new Error('Failed to parse seedContent');
    const diskContent = serializeMarkdown(parsedDisk.frontmatter, diskBody);

    fs.writeFileSync(fullPath, diskContent, 'utf8');
    const nowSec = Math.floor(Date.now() / 1000);
    cache.saveBaseSnapshot({
      id,
      rev: 'rev-1',
      hash: calculateHash(diskContent),
      frontmatterYaml: JSON.stringify(parsedDisk.frontmatter),
      bodyMarkdown: baseBody,
      savedAt: nowSec,
    });
    cache.saveSyncState({
      id,
      localHash: 'stale-hash',
      remoteRev: '1@draft:rev-1',
      localFilePath: relPath,
      status: 'draft',
      slug: 'canonical-test',
      lastSyncedAt: nowSec,
    });

    const localInspect = inspectArticleDiff({
      workspaceRoot: tempDir,
      cache,
      filePath: relPath,
      canonical: false,
    });
    expect(localInspect.ok).toBe(true);
    expect(localInspect.formattedOutput).toContain(`+![new](../../../../media/${storageKey})`);
    expect(localInspect.formattedOutput).toContain(
      `-![cover](/_emdash/api/media/file/${storageKey})`,
    );

    const canonicalInspect = inspectArticleDiff({
      workspaceRoot: tempDir,
      cache,
      filePath: relPath,
      canonical: true,
    });
    expect(canonicalInspect.ok).toBe(true);
    expect(canonicalInspect.formattedOutput).toContain('+Hello edited');
    expect(canonicalInspect.formattedOutput).toContain(
      `+![new](/_emdash/api/media/file/${storageKey})`,
    );
    expect(canonicalInspect.formattedOutput).not.toContain('![cover]');
    expect(canonicalInspect.formattedOutput).not.toContain(`../../../../media/${storageKey}`);

    // Also verify MCP sync_diff({ canonical: true }) and disk immutability
    const server = createMcpServer({ workspaceRoot: tempDir, cache, profilesPath });
    const syncDiff = (
      server as unknown as { _registeredTools: Record<string, { handler: Handler }> }
    )._registeredTools.sync_diff.handler;
    const mcpRes = await syncDiff({ filePath: relPath, canonical: true, offload: 'never' });
    expect(mcpRes.content[0].text).toContain(`+![new](/_emdash/api/media/file/${storageKey})`);
    expect(mcpRes.content[0].text).not.toContain(`../../../../media/${storageKey}`);
    expect(fs.readFileSync(fullPath, 'utf8')).toBe(diskContent);
  });

  it('S4: pullBatch and pushAll skip taxonomy/byline HTTP calls within TTL and bypass cache with refreshTaxonomies:true', async () => {
    fs.mkdirSync(path.join(tempDir, 'categories', 'ja'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'tags', 'ja'), { recursive: true });

    const fetchedUrls: string[] = [];
    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchedUrls.push(url);
      if (url.includes('openapi.json')) {
        return new Response(
          JSON.stringify({
            paths: {
              '/_emdash/api/content/{collection}': {
                get: { parameters: [{ name: 'limit', schema: { maximum: 50 } }] },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/_emdash/api/content/posts')) {
        return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
      }
      if (url.includes('/_emdash/api/taxonomies/')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url.includes('/_emdash/api/mcp')) {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    items: [
                      { id: '01M94BYLINE000000000000001', slug: 'editor', displayName: 'Editor' },
                    ],
                  }),
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    // 1st pullBatch populates taxonomies_synced_at, bylines_synced_at, openapi_max_limit
    await pullBatch({
      collection: 'posts',
      collections: ['posts'],
      workspaceRoot: tempDir,
      cache,
      origin,
      token: 'test-pat',
      mediaSync: false,
      taxonomyCacheTtlSeconds: 1800,
      fetchFn: mockFetch,
    });
    expect(fetchedUrls.some((u) => u.includes('/_emdash/api/taxonomies/category/terms'))).toBe(
      true,
    );
    expect(fetchedUrls.some((u) => u.includes('/_emdash/api/taxonomies/tag/terms'))).toBe(true);
    expect(fetchedUrls.some((u) => u.includes('/_emdash/api/mcp'))).toBe(true);
    expect(cache.getSyncMetadata(`taxonomies_synced_at:${origin}`)?.value).toBe('1');
    expect(cache.getSyncMetadata(`bylines_synced_at:${origin}`)?.value).toBe('1');

    // 2nd pullBatch within TTL skips categories, tags, bylines, and openapi.json
    fetchedUrls.length = 0;
    await pullBatch({
      collection: 'posts',
      collections: ['posts'],
      workspaceRoot: tempDir,
      cache,
      origin,
      token: 'test-pat',
      mediaSync: false,
      taxonomyCacheTtlSeconds: 1800,
      fetchFn: mockFetch,
    });
    expect(fetchedUrls.some((u) => u.includes('/_emdash/api/taxonomies/category/terms'))).toBe(
      false,
    );
    expect(fetchedUrls.some((u) => u.includes('/_emdash/api/taxonomies/tag/terms'))).toBe(false);
    expect(fetchedUrls.some((u) => u.includes('/_emdash/api/mcp'))).toBe(false);
    expect(fetchedUrls.some((u) => u.includes('openapi.json'))).toBe(false);

    // pushAll with 0 pending articles in offline mode succeeds with 0 HTTP requests
    const offlineStats = await runWithNetworkContext({ offline: true }, async () => {
      await pushAll({
        workspaceRoot: tempDir,
        cache,
        collection: 'posts',
        origin,
        token: 'test-pat',
        taxonomyCacheTtlSeconds: 1800,
        fetchFn: mockFetch,
      });
      return getCurrentNetworkStats();
    });
    expect(offlineStats?.httpRequests).toBe(0);

    // refreshTaxonomies: true forces remote fetch even within TTL
    fetchedUrls.length = 0;
    await pullBatch({
      collection: 'posts',
      collections: ['posts'],
      workspaceRoot: tempDir,
      cache,
      origin,
      token: 'test-pat',
      mediaSync: false,
      taxonomyCacheTtlSeconds: 1800,
      refreshTaxonomies: true,
      fetchFn: mockFetch,
    });
    expect(fetchedUrls.some((u) => u.includes('/_emdash/api/taxonomies/category/terms'))).toBe(
      true,
    );
    expect(fetchedUrls.some((u) => u.includes('/_emdash/api/taxonomies/tag/terms'))).toBe(true);
    expect(fetchedUrls.some((u) => u.includes('/_emdash/api/mcp'))).toBe(true);
  });

  it('S4: 4xx TaxonomySyncFailure invalidates taxonomies_synced_at, whereas network error preserves it', async () => {
    const id = '01M94K4X2A9HCN8MRMG040RPV6';
    const relPath = `content/posts/ja/draft/20261206_${id}-tax-invalidation.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'categories', 'ja'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'tags', 'ja'), { recursive: true });
    const termId = '01M94K4X2A9HCN8MRMG040RPV7';
    fs.writeFileSync(
      path.join(tempDir, 'tags', 'ja', `${termId}-stale-tag.yaml`),
      `id: ${termId}\nname: Stale Tag\nslug: stale-tag\nlocale: ja\n`,
    );

    const content = [
      '---',
      `id: ${id}`,
      'title: Tax Invalidation',
      'slug: tax-invalidation',
      'status: draft',
      'locale: ja',
      'taxonomies:',
      '  tags:',
      '    - stale-tag',
      '---',
      '',
      'Body text',
      '',
    ].join('\n');
    fs.writeFileSync(fullPath, content, 'utf8');

    const nowSec = Math.floor(Date.now() / 1000);
    cache.setSyncMetadata(`taxonomies_synced_at:${origin}`, '1', nowSec);
    cache.setSyncMetadata(`bylines_synced_at:${origin}`, '1', nowSec);

    // 1) Network error on taxonomy assign -> TTL preserved
    const netErrFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      if (
        url.includes('/_emdash/api/content/posts') &&
        !url.includes('/terms/') &&
        !url.includes('/lock') &&
        method === 'POST'
      ) {
        return new Response(
          JSON.stringify({ id, slug: 'tax-invalidation', version: 1, draftRevisionId: 'rev-1' }),
          { status: 201 },
        );
      }
      if (url.includes('/terms/tag') && method === 'POST') {
        throw new Error('Network timeout');
      }
      if (url.includes('/lock')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });

    await expect(
      pushAll({
        workspaceRoot: tempDir,
        cache,
        collection: 'posts',
        origin,
        token: 'test-pat',
        noTaxonomyAudit: true,
        taxonomyCacheTtlSeconds: 1800,
        fetchFn: netErrFetch,
      }),
    ).rejects.toThrow('Network timeout');
    expect(cache.getSyncMetadata(`taxonomies_synced_at:${origin}`)).not.toBeNull();

    // 2) 404 TaxonomySyncFailure on taxonomy assign -> TTL invalidated
    const id2 = '01M94K4X2A9HCN8MRMG040RPV8';
    const fullPath2 = path.join(
      tempDir,
      `content/posts/ja/draft/20261206_${id2}-tax-invalidation-404.md`,
    );
    fs.writeFileSync(
      fullPath2,
      content
        .replace(`id: ${id}`, `id: ${id2}`)
        .replace('slug: tax-invalidation', 'slug: tax-invalidation-404'),
      'utf8',
    );
    const http404Urls: string[] = [];
    const http404Fetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      http404Urls.push(`${method} ${url}`);
      if (
        url.includes('/_emdash/api/content/posts') &&
        !url.includes('/terms/') &&
        !url.includes('/lock') &&
        method === 'POST'
      ) {
        return new Response(
          JSON.stringify({
            id: id2,
            slug: 'tax-invalidation-404',
            status: 'draft',
            version: 1,
            draftRevisionId: 'rev-1',
            data: { title: 'Tax Invalidation', slug: 'tax-invalidation-404', locale: 'ja' },
          }),
          { status: 201 },
        );
      }
      if (url.includes('/terms/tag') && method === 'POST') {
        return new Response(JSON.stringify({ error: 'Term not found' }), { status: 404 });
      }
      if (url.includes('/lock')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });

    await expect(
      pushAll({
        workspaceRoot: tempDir,
        cache,
        collection: 'posts',
        origin,
        token: 'test-pat',
        noTaxonomyAudit: true,
        taxonomyCacheTtlSeconds: 1800,
        fetchFn: http404Fetch,
      }),
    ).rejects.toThrow('Failed to update tag terms on remote');
    expect(http404Urls.some((u) => u.includes('/terms/tag'))).toBe(true);
    expect(cache.getSyncMetadata(`taxonomies_synced_at:${origin}`)).toBeNull();
  });

  it('S5: getRemoteMaxBatchLimit caches openapi.json maximum on success and never caches fallback 100 on error', async () => {
    const failingFetch: typeof fetch = vi.fn(async () => {
      return new Response('Internal Server Error', { status: 500 });
    });

    const fallback = await getRemoteMaxBatchLimit({ origin, fetchFn: failingFetch, cache });
    expect(fallback).toBe(100);
    expect(cache.getSyncMetadata(`openapi_max_limit:${origin}`)).toBeNull();

    const okFetch: typeof fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          paths: {
            '/_emdash/api/content/{collection}': {
              get: { parameters: [{ name: 'limit', schema: { maximum: 75 } }] },
            },
          },
        }),
        { status: 200 },
      );
    });

    const liveLimit = await getRemoteMaxBatchLimit({ origin, fetchFn: okFetch, cache });
    expect(liveLimit).toBe(75);
    expect(cache.getSyncMetadata(`openapi_max_limit:${origin}`)?.value).toBe('75');
    expect(okFetch).toHaveBeenCalledTimes(1);

    // 2nd call hits cache with 0 HTTP requests
    const cachedLimit = await getRemoteMaxBatchLimit({ origin, fetchFn: okFetch, cache });
    expect(cachedLimit).toBe(75);
    expect(okFetch).toHaveBeenCalledTimes(1);
  });
});
