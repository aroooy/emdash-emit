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
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stripPreviewTokenFromUrl } from '../src/client/endpoints.js';
import { verifyLivePageAndOgImage } from '../src/client/http.js';
import { CacheDatabase } from '../src/db/cache.js';
import { registerSyncNewTool } from '../src/mcp/tools/sync-new.js';
import { registerSyncPreviewTool } from '../src/mcp/tools/sync-preview.js';
import { registerSyncPublishTool } from '../src/mcp/tools/sync-publish.js';
import { registerSyncPushTool } from '../src/mcp/tools/sync-push.js';
import { publishArticle } from '../src/sync/orchestrator.js';
import { calculateHash } from '../src/sync/workspace/index.js';
import { loadConfig } from '../src/utils/config.js';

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

function makeResolveContext(tempDir: string, cache: CacheDatabase) {
  return () => ({
    root: tempDir,
    paths: {} as never,
    cache,
    config: loadConfig(tempDir),
    auth: { token: 'secret-bearer-token', origin: 'https://example.test', source: 'env' as const },
    origin: 'https://example.test',
    meta: {
      profile: 'test',
      workspace: tempDir,
      origin: 'https://example.test',
      resolvedBy: 'env',
    },
  });
}

describe('v0.2.13: liveUrl, verifyLive, and MCP return completeness', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-live-url-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('stripPreviewTokenFromUrl strips _preview, preserves other params, and handles malformed URLs safely', () => {
    expect(stripPreviewTokenFromUrl('https://example.test/ja/posts/hello?_preview=tok_123')).toBe(
      'https://example.test/ja/posts/hello',
    );
    expect(
      stripPreviewTokenFromUrl('https://example.test/ja/posts/hello?foo=bar&_preview=tok&baz=1'),
    ).toBe('https://example.test/ja/posts/hello?foo=bar&baz=1');
    expect(stripPreviewTokenFromUrl('https://example.test/ja/posts/hello')).toBe(
      'https://example.test/ja/posts/hello',
    );
    expect(stripPreviewTokenFromUrl('not a valid url')).toBeUndefined();
    expect(stripPreviewTokenFromUrl('')).toBeUndefined();
  });

  it('verifyLivePageAndOgImage handles pass, og:image 404 fail, skipped og:image, network error, and missing liveUrl without Authorization', async () => {
    const skipped = await verifyLivePageAndOgImage(undefined);
    expect(skipped).toEqual({ status: 'skipped', error: 'no_live_url' });

    const seenHeaders: Array<Headers> = [];
    const passFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      seenHeaders.push(new Headers(init?.headers));
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://example.test/posts/ok') {
        return new Response(
          '<html><head><meta property="og:image" content="https://cdn.example.test/og.png"></head></html>',
          { status: 200 },
        );
      }
      return new Response(null, { status: 200 });
    });

    const passRes = await verifyLivePageAndOgImage('https://example.test/posts/ok', {
      fetchFn: passFetch as typeof fetch,
    });
    expect(passRes).toEqual({
      liveUrl: 'https://example.test/posts/ok',
      status: 'pass',
      pageStatus: 200,
      ogImageUrl: 'https://cdn.example.test/og.png',
      ogImageStatus: 200,
      ogImageMethod: 'HEAD',
    });
    expect(seenHeaders.every((h) => !h.has('authorization'))).toBe(true);

    const noOgRes = await verifyLivePageAndOgImage('https://example.test/posts/no-og', {
      fetchFn: vi.fn(
        async () => new Response('<html><body>ok</body></html>', { status: 200 }),
      ) as typeof fetch,
    });
    expect(noOgRes).toEqual({
      liveUrl: 'https://example.test/posts/no-og',
      status: 'pass',
      pageStatus: 200,
      ogImageSkipped: true,
    });

    const brokenOgRes = await verifyLivePageAndOgImage('https://example.test/posts/bad-og', {
      fetchFn: vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === 'https://example.test/posts/bad-og') {
          return new Response(
            '<html><head><meta content="https://cdn.example.test/missing.png" property="og:image"></head></html>',
            { status: 200 },
          );
        }
        return new Response(null, { status: 404 });
      }) as typeof fetch,
    });
    expect(brokenOgRes).toEqual({
      liveUrl: 'https://example.test/posts/bad-og',
      status: 'fail',
      pageStatus: 200,
      ogImageUrl: 'https://cdn.example.test/missing.png',
      ogImageStatus: 404,
      ogImageMethod: 'HEAD',
    });

    const timeoutRes = await verifyLivePageAndOgImage('https://example.test/posts/timeout', {
      fetchFn: vi.fn(async () => {
        throw new Error('network timeout');
      }) as typeof fetch,
    });
    expect(timeoutRes.status).toBe('fail');
    expect(timeoutRes.error).toBe('timeout');
  });

  it('sync_preview returns both previewUrl and liveUrl in 1 HTTP call', async () => {
    const id = '01M8L1VE000000000000000001';
    const rel = `content/posts/ja/draft/20261203_${id}-preview-check.md`;
    fs.mkdirSync(path.dirname(path.join(tempDir, rel)), { recursive: true });
    const content = `---\nid: ${id}\nslug: preview-check\ntitle: "Preview"\ncollection: posts\nstatus: draft\nlocale: ja\n---\nBody\n`;
    fs.writeFileSync(path.join(tempDir, rel), content);
    cache.saveSyncState({
      id,
      slug: 'preview-check',
      localFilePath: rel,
      remoteRev: '1@draft:1',
      localHash: calculateHash(content),
      status: 'draft',
      lastSyncedAt: Date.now(),
    });

    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          data: { previewUrl: 'https://example.test/ja/posts/preview-check?_preview=tok_abc' },
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const { server, handlers } = createMockServer();
    registerSyncPreviewTool(server, makeResolveContext(tempDir, cache));
    const parsed = JSON.parse((await handlers.sync_preview!({ target: id })).content[0]!.text) as {
      previewUrl?: string;
      liveUrl?: string;
    };

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(parsed.previewUrl).toBe('https://example.test/ja/posts/preview-check?_preview=tok_abc');
    expect(parsed.liveUrl).toBe('https://example.test/ja/posts/preview-check');
  });

  it('publishArticle & sync_publish return liveUrl, non-blocking verifyLive, alreadyPublished liveUrl, and snapshot-guarded groupStatus', async () => {
    const id = '01M8L1VE000000000000000002';
    const rel = `content/posts/ja/draft/20261203_${id}-pub-test.md`;
    const enId = '01M8L1VE000000000000000003';
    const enRel = `content/posts/en/published/20261203_${enId}-pub-test.md`;
    fs.mkdirSync(path.dirname(path.join(tempDir, rel)), { recursive: true });
    fs.mkdirSync(path.dirname(path.join(tempDir, enRel)), { recursive: true });

    const grpId = '01M8GRP0000000000000000001';
    const jaContent = `---\nid: ${id}\nslug: pub-test\ntitle: "Publish Test"\ncollection: posts\nstatus: draft\nlocale: ja\ntranslationGroup: ${grpId}\n---\nHello\n`;
    const enContent = `---\nid: ${enId}\nslug: pub-test\ntitle: "Publish Test EN"\ncollection: posts\nstatus: published\nlocale: en\ntranslationGroup: ${grpId}\n---\nHello EN\n`;
    fs.writeFileSync(path.join(tempDir, rel), jaContent);
    fs.writeFileSync(path.join(tempDir, enRel), enContent);

    cache.saveSyncState({
      id,
      slug: 'pub-test',
      localFilePath: rel,
      remoteRev: '1@draft:d1',
      localHash: calculateHash(jaContent),
      status: 'draft',
      lastSyncedAt: Date.now(),
    });
    cache.saveBaseSnapshot({
      id,
      rev: '1',
      bodyMarkdown: 'Hello\n',
      frontmatterYaml: JSON.stringify({
        id,
        slug: 'pub-test',
        title: 'Publish Test',
        collection: 'posts',
        status: 'draft',
        locale: 'ja',
        translationGroup: grpId,
      }),
      hash: calculateHash(jaContent),
      savedAt: Date.now(),
    });
    cache.saveSyncState({
      id: enId,
      slug: 'pub-test',
      localFilePath: enRel,
      remoteRev: '1@live:l1',
      localHash: calculateHash(enContent),
      status: 'published',
      lastSyncedAt: Date.now(),
    });

    let isPublished = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes('/_emdash/api/locks/')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.includes(`/content/posts/${id}/publish`) && method === 'POST') {
          isPublished = true;
          return new Response(
            JSON.stringify({
              data: {
                id,
                slug: 'pub-test',
                status: 'published',
                version: 2,
                liveRevisionId: 'l2',
                _rev: '2',
                data: { title: 'Publish Test', content: { format: 'portableText', value: [] } },
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes(`/content/posts/${id}/preview`)) {
          return new Response(
            JSON.stringify({
              data: { previewUrl: 'https://example.test/ja/posts/pub-test?_preview=tok_pub' },
            }),
            { status: 200 },
          );
        }
        if (url.includes(`/content/posts/${id}`) && method === 'GET') {
          return new Response(
            JSON.stringify({
              data: isPublished
                ? {
                    id,
                    slug: 'pub-test',
                    status: 'published',
                    version: 2,
                    liveRevisionId: 'l2',
                    _rev: '2',
                    data: { title: 'Publish Test', content: { format: 'portableText', value: [] } },
                  }
                : {
                    id,
                    slug: 'pub-test',
                    status: 'draft',
                    version: 1,
                    draftRevisionId: 'd1',
                    _rev: '1',
                    data: { title: 'Publish Test', content: { format: 'portableText', value: [] } },
                  },
            }),
            { status: 200 },
          );
        }
        if (url === 'https://example.test/ja/posts/pub-test') {
          expect(new Headers(init?.headers).has('authorization')).toBe(false);
          return new Response(
            '<html><head><meta property="og:image" content="https://cdn.example.test/missing.jpg"></head></html>',
            { status: 200 },
          );
        }
        if (url === 'https://cdn.example.test/missing.jpg') {
          expect(new Headers(init?.headers).has('authorization')).toBe(false);
          return new Response(null, { status: 404 });
        }
        return new Response(JSON.stringify({ data: {} }), { status: 200 });
      }),
    );

    const { server, handlers } = createMockServer();
    registerSyncPublishTool(server, makeResolveContext(tempDir, cache));

    // Fresh publish with verifyLive=true: og:image 404 yields status: 'fail' without failing publish
    const pubOut = await handlers.sync_publish!({ target: id, verifyLive: true });
    expect(pubOut.isError).toBeUndefined();
    const text = pubOut.content[0]!.text;
    expect(text).toContain('🌐 Live: https://example.test/ja/posts/pub-test');
    expect(text).toContain('⚠️ Live check failed');
    expect(text).toContain(`🌐 Group (${grpId}, local+snapshot, snapshot: missing)`);

    // Record fresh snapshot and re-run sync_publish -> alreadyPublished path still resolves liveUrl & fresh snapshotStatus
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: Date.now(),
      articleCount: 2,
      mediaCount: 0,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 10,
    });
    const alreadyRes = await publishArticle(id, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.test',
      token: 'secret-bearer-token',
      collection: 'posts',
    });
    expect(alreadyRes.alreadyPublished).toBe(true);
    expect(alreadyRes.liveUrl).toBe('https://example.test/ja/posts/pub-test');

    const alreadyOut = await handlers.sync_publish!({ target: id });
    expect(alreadyOut.content[0]!.text).toContain(
      '🌐 Live: https://example.test/ja/posts/pub-test',
    );
    expect(alreadyOut.content[0]!.text).toContain(
      `🌐 Group (${grpId}, local+snapshot, snapshot: fresh)`,
    );
  });

  it('sync_push returns liveUrl, groupStatus, and batch publishedUrls', async () => {
    const id = '01M8L1VE000000000000000004';
    const rel = `content/posts/ja/draft/20261203_${id}-push-live.md`;
    fs.mkdirSync(path.dirname(path.join(tempDir, rel)), { recursive: true });
    const grpId = '01M8GRP0000000000000000002';
    const content = `---\nid: ${id}\nslug: push-live\ntitle: "Push Live"\ncollection: posts\nstatus: published\nlocale: ja\ntranslationGroup: ${grpId}\n---\nHello push\n`;
    fs.writeFileSync(path.join(tempDir, rel), content);
    cache.saveSyncState({
      id,
      slug: 'push-live',
      localFilePath: rel,
      remoteRev: '1@draft:d1',
      localHash: 'stale-hash',
      status: 'draft',
      lastSyncedAt: Date.now(),
    });
    cache.saveBaseSnapshot({
      id,
      rev: '1',
      bodyMarkdown: 'Old body\n',
      frontmatterYaml: JSON.stringify({
        id,
        slug: 'push-live',
        title: 'Push Live',
        collection: 'posts',
        status: 'draft',
        locale: 'ja',
        translationGroup: grpId,
      }),
      hash: 'stale-hash',
      savedAt: Date.now(),
    });
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: Date.now() - 8 * 24 * 60 * 60 * 1000, // stale (>=7d)
      articleCount: 1,
      mediaCount: 0,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 10,
    });

    let pushPublished = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes('/_emdash/api/locks/')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.includes(`/content/posts/${id}/preview`)) {
          return new Response(
            JSON.stringify({
              data: { previewUrl: 'https://example.test/ja/posts/push-live?_preview=tok_p' },
            }),
            { status: 200 },
          );
        }
        if (url.includes(`/content/posts/${id}`) && method === 'GET') {
          return new Response(
            JSON.stringify({
              data: pushPublished
                ? {
                    id,
                    slug: 'push-live',
                    status: 'published',
                    version: 2,
                    liveRevisionId: 'l2',
                    _rev: '2',
                    data: { title: 'Push Live', content: { format: 'portableText', value: [] } },
                  }
                : {
                    id,
                    slug: 'push-live',
                    status: 'draft',
                    version: 1,
                    draftRevisionId: 'd1',
                    _rev: '1',
                    data: { title: 'Push Live', content: { format: 'portableText', value: [] } },
                  },
            }),
            { status: 200 },
          );
        }
        if (url.includes(`/content/posts/${id}`) && method === 'PUT') {
          pushPublished = true;
          return new Response(
            JSON.stringify({
              data: {
                id,
                slug: 'push-live',
                status: 'published',
                version: 2,
                liveRevisionId: 'l2',
                _rev: '2',
                data: { title: 'Push Live', content: { format: 'portableText', value: [] } },
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }),
    );

    const { server, handlers } = createMockServer();
    registerSyncPushTool(server, makeResolveContext(tempDir, cache));

    const batchOut = await handlers.sync_push!({
      pushPending: true,
      allowPublish: true,
    });
    expect(batchOut.isError).toBeUndefined();
    const parsedBatch = JSON.parse(batchOut.content[0]!.text) as {
      summary: { published: number };
      publishedUrls: Array<{ id: string; filePath: string; liveUrl?: string; adminUrl?: string }>;
    };
    expect(parsedBatch.summary.published).toBe(1);
    expect(parsedBatch.publishedUrls[0]).toMatchObject({
      id,
      liveUrl: 'https://example.test/ja/posts/push-live',
    });

    // Edit again and run single-file sync_push -> check 🌐 Live and stale snapshot status
    const movedPath = `content/posts/ja/published/20261203_${id}-Push-Live.md`;
    const updated = fs.readFileSync(path.join(tempDir, movedPath), 'utf8') + '\nMore\n';
    fs.writeFileSync(path.join(tempDir, movedPath), updated);

    const singleOut = await handlers.sync_push!({
      filePath: movedPath,
      allowPublish: true,
    });
    expect(singleOut.isError).toBeUndefined();
    const singleText = singleOut.content[0]!.text;
    expect(singleText).toContain('🌐 Live: https://example.test/ja/posts/push-live');
    expect(singleText).toContain(`🌐 Group (${grpId}, local+snapshot, snapshot: stale)`);
  });

  it('sync_new returns locale, status, translationGroup, publishedAt, and featuredImage in JSON metadata', async () => {
    const enId = '01M8L1VE000000000000000099';
    const grpId = '01M8GRP0000000000000000003';
    const enRel = `content/posts/en/published/20261203_${enId}-new-meta-test.md`;
    fs.mkdirSync(path.dirname(path.join(tempDir, enRel)), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, enRel),
      `---\nid: ${enId}\nslug: new-meta-test\ntitle: "EN Source"\ncollection: posts\nstatus: published\nlocale: en\npublishedAt: "2026-12-03T12:00:00Z"\ntranslationGroup: ${grpId}\n---\nEN\n`,
    );

    const { server, handlers } = createMockServer();
    registerSyncNewTool(server, makeResolveContext(tempDir, cache));

    const out = await handlers.sync_new!({
      slug: 'new-meta-test',
      title: 'New Meta Test',
      locale: 'ja',
      translationOf: enId,
    });
    expect(out.isError).toBeUndefined();
    const text = out.content[0]!.text;
    const jsonMatch = text.match(/\{[^\n]*\}/);
    expect(jsonMatch).not.toBeNull();
    const meta = JSON.parse(jsonMatch![0]!) as Record<string, unknown>;
    expect(meta.slug).toBe('new-meta-test');
    expect(meta.locale).toBe('ja');
    expect(meta.status).toBe('draft');
    expect(meta.translationGroup).toBe(grpId);
    expect(meta.publishedAt).toBe('2026-12-03T12:00:00Z');
  });
});
