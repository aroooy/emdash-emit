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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { initWorkspace, loadConfig } from '../src/utils/config.js';
import { discoverCollectionLocales, discoverWorkspaceLocales } from '../src/utils/workspace.js';
import { pullBatch } from '../src/sync/orchestrator.js';

function makeRawPost(
  id: string,
  slug: string,
  locale: string,
  status: 'published' | 'draft' = 'published',
) {
  return {
    id,
    slug,
    status,
    locale,
    _rev: '1',
    data: {
      title: `Title ${slug}`,
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: `Body ${slug}` }] }],
      },
    },
  };
}

function createMockFetch(options: {
  postsByLocale?: Record<string, ReturnType<typeof makeRawPost>[]>;
  unfilteredPosts?: ReturnType<typeof makeRawPost>[];
  taxonomies?: Array<{ id: string; slug: string; name: string; locale: string }>;
  rejectLocaleWith400?: boolean;
}) {
  const listUrls: string[] = [];

  const fetchFn = vi.fn(async (input: string | URL | Request) => {
    const urlStr = String(input);
    const url = new URL(urlStr);

    if (url.pathname === '/_emdash/api/taxonomies/category/terms') {
      return new Response(
        JSON.stringify({
          terms: options.taxonomies ?? [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.pathname === '/_emdash/api/taxonomies/tag/terms') {
      return new Response(JSON.stringify({ terms: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.pathname === '/_emdash/api/bylines') {
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.pathname === '/_emdash/api/content/posts') {
      // Probe call from getRemoteMaxBatchLimit uses limit=100 & no status param
      const statusParam = url.searchParams.get('status');
      if (!statusParam) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      listUrls.push(urlStr);
      const localeParam = url.searchParams.get('locale');

      if (localeParam && options.rejectLocaleWith400) {
        return new Response(JSON.stringify({ error: 'Unknown query parameter: locale' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const pool = localeParam
        ? (options.postsByLocale?.[localeParam] ?? [])
        : (options.unfilteredPosts ?? Object.values(options.postsByLocale ?? {}).flat());
      const filtered = pool.filter((p) => p.status === statusParam);
      return new Response(JSON.stringify({ items: filtered, nextCursor: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const singleMatch = url.pathname.match(/^\/_emdash\/api\/content\/posts\/([^/]+)$/);
    if (singleMatch) {
      const targetId = singleMatch[1];
      const allPosts = [
        ...(options.unfilteredPosts ?? []),
        ...Object.values(options.postsByLocale ?? {}).flat(),
      ];
      const found = allPosts.find((p) => p.id === targetId);
      if (found) {
        return new Response(JSON.stringify(found), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    }

    return new Response(JSON.stringify({ items: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;

  return { fetchFn, listUrls };
}

describe('Per-Locale Sliding Window (v0.3.3)', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-per-locale-test-'));
    initWorkspace(tempDir, { origin: 'https://example.com' });
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('normalizes config.locales and ignores reserved subdirs in workspace locale discovery', () => {
    const configPath = path.join(tempDir, '.emit', 'config.json');
    const rawConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    rawConfig.locales = [' JA ', 'en', 'ja', '', 'TH'];
    fs.writeFileSync(configPath, JSON.stringify(rawConfig, null, 2));

    const loaded = loadConfig(tempDir);
    expect(loaded.locales).toEqual(['ja', 'en', 'th']);

    // Create valid locale dirs + reserved dirs under categories/ and content/posts/
    fs.mkdirSync(path.join(tempDir, 'categories', 'ja'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'categories', 'drafts'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'categories', '_trash'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'content', 'posts', 'en', 'published'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'content', 'posts', 'conflicts'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'content', 'posts', 'published'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'content', 'posts', '.hidden'), { recursive: true });

    // initWorkspace creates content/posts/ja/ by default; adding en yields ['en', 'ja']
    expect(discoverCollectionLocales(tempDir, 'posts')).toEqual(['en', 'ja']);
    expect(discoverWorkspaceLocales(tempDir, ['posts'])).toEqual(['en', 'ja']);
  });

  it('uses unfiltered fast path with zero ?locale= requests when only 1 locale exists', async () => {
    const { fetchFn, listUrls } = createMockFetch({
      taxonomies: [{ id: '01TAX000000000000000000001', slug: 'news', name: 'News', locale: 'ja' }],
      unfilteredPosts: [makeRawPost('01POST00000000000000000001', 'hello-ja', 'ja', 'published')],
    });

    const res = await pullBatch({
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'tok',
      collection: 'posts',
      mediaSync: false,
      fetchFn,
    });

    expect(res.localesPulled).toBeUndefined();
    expect(res.total).toBe(1);
    expect(listUrls.length).toBe(2); // draft + published unfiltered
    expect(listUrls.every((u) => !new URL(u).searchParams.has('locale'))).toBe(true);
  });

  it('auto-discovers multiple locales from pullTaxonomies() on a fresh workspace and pulls each locale window', async () => {
    const { fetchFn, listUrls } = createMockFetch({
      taxonomies: [
        { id: '01TAX000000000000000000001', slug: 'news-ja', name: 'News JA', locale: 'ja' },
        { id: '01TAX000000000000000000002', slug: 'news-en', name: 'News EN', locale: 'en' },
        { id: '01TAX000000000000000000003', slug: 'news-th', name: 'News TH', locale: 'th' },
      ],
      postsByLocale: {
        ja: [makeRawPost('01POST00000000000000000001', 'post-ja', 'ja', 'published')],
        en: [makeRawPost('01POST00000000000000000002', 'post-en', 'en', 'published')],
        th: [makeRawPost('01POST00000000000000000003', 'post-th', 'th', 'published')],
      },
    });

    const res = await pullBatch({
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'tok',
      collection: 'posts',
      mediaSync: false,
      fetchFn,
    });

    expect(res.localesPulled).toEqual(['en', 'ja', 'th']);
    expect(res.total).toBe(3);
    // --status all (default) issues 2 statuses × 3 locales = 6 list calls
    expect(listUrls.length).toBe(6);
    expect(fs.existsSync(path.join(tempDir, 'content', 'posts', 'ja', 'published'))).toBe(true);
    expect(fs.existsSync(path.join(tempDir, 'content', 'posts', 'en', 'published'))).toBe(true);
    expect(fs.existsSync(path.join(tempDir, 'content', 'posts', 'th', 'published'))).toBe(true);
  });

  it('executes only 1 list request for --status published --locale ja', async () => {
    const { fetchFn, listUrls } = createMockFetch({
      postsByLocale: {
        ja: [makeRawPost('01POST00000000000000000001', 'only-ja', 'ja', 'published')],
        en: [makeRawPost('01POST00000000000000000002', 'only-en', 'en', 'published')],
      },
    });

    const res = await pullBatch({
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'tok',
      collection: 'posts',
      status: 'published',
      locale: 'JA',
      postsOnly: true,
      mediaSync: false,
      fetchFn,
    });

    expect(res.localesPulled).toEqual(['ja']);
    expect(res.total).toBe(1);
    expect(listUrls.length).toBe(1);
    const calledUrl = new URL(listUrls[0]);
    expect(calledUrl.searchParams.get('status')).toBe('published');
    expect(calledUrl.searchParams.get('locale')).toBe('ja');
  });

  it('merges config.locales with local collection folders and stays unfiltered when union has <= 1 locale', async () => {
    // 1) config.locales: ['ja'] with no other local folder -> unfiltered fast path
    const singleMock = createMockFetch({
      unfilteredPosts: [makeRawPost('01POST00000000000000000001', 'ja-1', 'ja', 'published')],
    });
    const singleRes = await pullBatch({
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'tok',
      collection: 'posts',
      locales: ['ja'],
      postsOnly: true,
      mediaSync: false,
      fetchFn: singleMock.fetchFn,
    });
    expect(singleRes.localesPulled).toBeUndefined();
    expect(singleMock.listUrls.every((u) => !new URL(u).searchParams.has('locale'))).toBe(true);

    // 2) Add local content/posts/en/published/ -> union ['ja', 'en'] triggers per-locale mode
    fs.mkdirSync(path.join(tempDir, 'content', 'posts', 'en', 'published'), { recursive: true });
    const multiMock = createMockFetch({
      postsByLocale: {
        ja: [makeRawPost('01POST00000000000000000001', 'ja-1', 'ja', 'published')],
        en: [makeRawPost('01POST00000000000000000002', 'en-1', 'en', 'published')],
      },
    });
    const multiRes = await pullBatch({
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'tok',
      collection: 'posts',
      locales: ['ja'],
      postsOnly: true,
      mediaSync: false,
      fetchFn: multiMock.fetchFn,
    });
    expect(multiRes.localesPulled).toEqual(['ja', 'en']);
  });

  it('scopes pruning to pulled (collection, locale) paths so --locale ja never prunes en articles', async () => {
    const jaId1 = '01POST00000000000000000011';
    const jaId2 = '01POST00000000000000000012';
    const enId1 = '01POST00000000000000000021';

    // Initial pull of both ja and en
    const initMock = createMockFetch({
      postsByLocale: {
        ja: [
          makeRawPost(jaId1, 'ja-keep', 'ja', 'published'),
          makeRawPost(jaId2, 'ja-stale', 'ja', 'published'),
        ],
        en: [makeRawPost(enId1, 'en-keep', 'en', 'published')],
      },
    });
    await pullBatch({
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'tok',
      collection: 'posts',
      locales: ['ja', 'en'],
      postsOnly: true,
      mediaSync: false,
      fetchFn: initMock.fetchFn,
    });

    const jaStaleState = cache.getSyncState(jaId2)!;
    const enKeepState = cache.getSyncState(enId1)!;
    expect(fs.existsSync(path.join(tempDir, jaStaleState.localFilePath))).toBe(true);
    expect(fs.existsSync(path.join(tempDir, enKeepState.localFilePath))).toBe(true);

    // Pull only --locale ja where jaId2 is outside window
    const jaOnlyMock = createMockFetch({
      postsByLocale: {
        ja: [makeRawPost(jaId1, 'ja-keep', 'ja', 'published')],
      },
    });
    const res = await pullBatch({
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'tok',
      collection: 'posts',
      locale: 'ja',
      postsOnly: true,
      mediaSync: false,
      fetchFn: jaOnlyMock.fetchFn,
    });

    expect(res.deleted).toBe(1);
    expect(fs.existsSync(path.join(tempDir, jaStaleState.localFilePath))).toBe(false);
    expect(fs.existsSync(path.join(tempDir, enKeepState.localFilePath))).toBe(true);
  });

  it('deduplicates identical ULIDs across locales (first-wins) and warns on duplicate & locale mismatch', async () => {
    const sharedId = '01POST00000000000000000099';
    const mismatchId = '01POST00000000000000000098';
    const { fetchFn } = createMockFetch({
      postsByLocale: {
        ja: [
          makeRawPost(sharedId, 'shared-post', 'ja', 'published'),
          makeRawPost(mismatchId, 'mismatch-post', 'en', 'published'),
        ],
        en: [makeRawPost(sharedId, 'shared-post', 'ja', 'published')],
      },
    });

    const res = await pullBatch({
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'tok',
      collection: 'posts',
      status: 'published',
      locales: ['ja', 'en'],
      postsOnly: true,
      mediaSync: false,
      fetchFn,
    });

    expect(res.total).toBe(2);
    expect(
      res.localeWarnings?.some(
        (w) => w.includes('Skipped duplicate article') && w.includes('"en"'),
      ),
    ).toBe(true);
    expect(
      res.localeWarnings?.some((w) => w.includes('?locale=ja') && w.includes('remote locale "en"')),
    ).toBe(true);
  });

  it('falls back once without ?locale= and emits warning when server returns HTTP 400 for ?locale=', async () => {
    const { fetchFn } = createMockFetch({
      rejectLocaleWith400: true,
      unfilteredPosts: [
        makeRawPost('01POST00000000000000000077', 'fallback-post', 'ja', 'published'),
      ],
    });

    const res = await pullBatch({
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'tok',
      collection: 'posts',
      status: 'published',
      locales: ['ja', 'en'],
      postsOnly: true,
      mediaSync: false,
      fetchFn,
    });

    expect(res.total).toBe(1);
    expect(res.localesPulled).toBeUndefined();
    expect(
      res.localeWarnings?.some((w) => w.includes('HTTP 400') && w.includes('falling back')),
    ).toBe(true);
  });
});
