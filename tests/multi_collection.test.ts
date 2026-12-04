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
import {
  CONTENT_DIR,
  collectionDir,
  discoverLocalCollections,
  getWorkspacePaths,
} from '../src/utils/workspace.js';
import { resolveRemoteTargetCollections } from '../src/client/http.js';
import { createArticleScaffold } from '../src/sync/new.js';
import { pullBatch } from '../src/sync/orchestrator.js';
import { pushArticle } from '../src/sync/push/index.js';
import { searchLocalArticles } from '../src/sync/article_search/index.js';
import { isQuarantinedRelativePath, CONFLICTS_SUBDIR } from '../src/sync/workspace/index.js';
import { collectPruneProtectionSets } from '../src/sync/media/prune_protect.js';
import { deleteMedia } from '../src/sync/media/delete_media.js';
import { deleteTaxonomyTerm } from '../src/sync/taxonomies.js';
import { runWorkspaceDoctor } from '../src/sync/doctor.js';
import { assertSafeCliOutPath } from '../src/cli/out-path.js';
import {
  captureWorkspaceSnapshot,
  clearWorkspaceSnapshot,
  getWorkspaceSnapshotStatus,
} from '../src/sync/snapshot/index.js';
import { pullFromSnapshot } from '../src/sync/pull/index.js';

describe('v0.3.0 Multi-Collection First-Class Support & content/<collection>/ Layout', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-v030-multicol-'));
    initWorkspace(tempDir, {
      origin: 'https://example.com',
      defaultLocale: 'ja',
    });
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('S1: initWorkspace creates content/posts/<locale>/{draft,published}/, loadConfig reads collections & offlineMode, and fresh cache has zero legacy sync_state rows', () => {
    const paths = getWorkspacePaths(tempDir);
    expect(paths.contentDir).toBe(path.join(tempDir, CONTENT_DIR));
    expect(fs.existsSync(path.join(collectionDir(tempDir, 'posts'), 'ja', 'draft'))).toBe(true);
    expect(fs.existsSync(path.join(collectionDir(tempDir, 'posts'), 'ja', 'published'))).toBe(true);
    expect(cache.getAllSyncStates()).toHaveLength(0);

    initWorkspace(tempDir, {
      collections: ['posts', 'pages', 'reviews'],
      offlineMode: true,
    });
    const loaded = loadConfig(tempDir);
    expect(loaded.collections).toEqual(['posts', 'pages', 'reviews']);
    expect(loaded.offlineMode).toBe(true);
  });

  it('S1/A2: isQuarantinedRelativePath matches content/<collection>/conflicts/ only and rejects legacy posts/conflicts/', () => {
    expect(isQuarantinedRelativePath(`content/posts/${CONFLICTS_SUBDIR}/x.conflict.md`)).toBe(true);
    expect(isQuarantinedRelativePath(`content/notes/${CONFLICTS_SUBDIR}/x.conflict.md`)).toBe(true);
    expect(isQuarantinedRelativePath('posts/conflicts/x.conflict.md')).toBe(false);
    expect(isQuarantinedRelativePath('content/posts/ja/draft/x-conflicts.md')).toBe(false);
  });

  it('S1: discoverLocalCollections finds posts, pages, and custom reviews under content/ while ignoring media/, categories/, tags/, .emit/', () => {
    fs.mkdirSync(path.join(tempDir, 'content', 'pages', 'ja', 'published'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'content', 'reviews', 'ja', 'draft'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'media'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'categories', 'ja'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'tags', 'ja'), { recursive: true });

    const discovered = discoverLocalCollections(tempDir, { defaultCollection: 'posts' });
    expect(discovered).toEqual(['posts', 'pages', 'reviews']);
  });

  it('S2/B3: config.collections takes priority over remote discovery with 0 HTTP requests', async () => {
    const mockFetch = vi.fn();
    const res = await resolveRemoteTargetCollections({
      configCollections: ['posts', 'pages'],
      defaultCollection: 'posts',
      origin: 'https://example.com',
      token: 'tok',
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(res.source).toBe('config');
    expect(res.collections).toEqual(['posts', 'pages']);
    expect(res.warning).toBeUndefined();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('S2/B3: 401/403 from GET /_emdash/api/schema/collections emits actionable schema:read + config.collections warning and falls back', async () => {
    for (const status of [401, 403]) {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: false,
        status,
        json: async () => ({ error: { code: 'FORBIDDEN', message: 'Missing schema:read' } }),
      });
      const res = await resolveRemoteTargetCollections({
        defaultCollection: 'posts',
        origin: 'https://example.com',
        token: 'tok',
        fetchFn: mockFetch as unknown as typeof fetch,
      });
      expect(res.source).toBe('fallback');
      expect(res.collections).toEqual(['posts']);
      expect(res.warning).toContain('schema:read');
      expect(res.warning).toContain('.emit/config.json');
      expect(res.warning).toContain(String(status));
    }
  });

  it('S2/B3: 404 or 200 with unexpected JSON shape emits epistemic warning and falls back to [defaultCollection]', async () => {
    const fetch404 = vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
    const res404 = await resolveRemoteTargetCollections({
      defaultCollection: 'posts',
      origin: 'https://example.com',
      token: 'tok',
      fetchFn: fetch404 as unknown as typeof fetch,
    });
    expect(res404.source).toBe('fallback');
    expect(res404.collections).toEqual(['posts']);
    expect(res404.warning).toContain('HTTP 404');

    const fetchWeird = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ unexpected: true }),
    });
    const resWeird = await resolveRemoteTargetCollections({
      defaultCollection: 'posts',
      origin: 'https://example.com',
      token: 'tok',
      fetchFn: fetchWeird as unknown as typeof fetch,
    });
    expect(resWeird.source).toBe('fallback');
    expect(resWeird.collections).toEqual(['posts']);
    expect(resWeird.warning).toContain('Unexpected response shape');
  });

  it('S2/B3: parses live EmDash { success: true, data: { items: [...] } } envelope and excludes hidden collections', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          items: [
            { id: '01M64ZZGBB4FMP74JR671JY9WA', slug: 'pages', hidden: false },
            { id: '01M64ZZG68XGM7R62HPKQPMGYX', slug: 'posts', hidden: false },
            { id: '01M64ZZG68XGM7R62HPKQPZZZZ', slug: '_internal', hidden: true },
          ],
        },
      }),
    });
    const res = await resolveRemoteTargetCollections({
      defaultCollection: 'posts',
      origin: 'https://aroooy.net',
      token: 'tok',
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(res.source).toBe('remote');
    expect(res.collections).toEqual(['pages', 'posts']);
    expect(res.warning).toBeUndefined();
  });

  it('S2/B2: remote 200 discovery pulls posts + reviews in one pullBatch while syncing taxonomies ONCE', async () => {
    let categoryTaxCalls = 0;
    const mockFetch = vi.fn().mockImplementation(async (urlStr: string) => {
      const url = new URL(urlStr);
      if (url.pathname === '/_emdash/api/schema/collections') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [{ slug: 'posts' }, { slug: 'reviews' }],
          }),
        };
      }
      if (url.pathname === '/_emdash/api/taxonomies/category/terms') {
        categoryTaxCalls++;
        return { ok: true, status: 200, json: async () => ({ data: [] }) };
      }
      if (url.pathname === '/_emdash/api/taxonomies/tag/terms') {
        return { ok: true, status: 200, json: async () => ({ data: [] }) };
      }
      if (url.pathname === '/_emdash/api/bylines') {
        return { ok: true, status: 200, json: async () => ({ data: [] }) };
      }
      if (url.pathname === '/_emdash/api/content/posts') {
        const status = url.searchParams.get('status');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items:
              status === 'published'
                ? [
                    {
                      id: '01M8POST000000000000000001',
                      slug: 'hello-post',
                      status: 'published',
                      locale: 'ja',
                      publishedAt: '2026-12-01T00:00:00.000Z',
                      data: { title: 'Hello Post', content: [] },
                    },
                  ]
                : [],
          }),
        };
      }
      if (url.pathname === '/_emdash/api/content/reviews') {
        const status = url.searchParams.get('status');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items:
              status === 'published'
                ? [
                    {
                      id: '01M8REVW000000000000000001',
                      slug: 'sony-lens-review',
                      status: 'published',
                      locale: 'ja',
                      publishedAt: '2026-12-02T00:00:00.000Z',
                      data: { title: 'Sony Lens Review', content: [] },
                    },
                  ]
                : [],
          }),
        };
      }
      if (url.pathname.includes('/terms/')) {
        return { ok: true, status: 200, json: async () => ({ data: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    });

    const discovery = await resolveRemoteTargetCollections({
      defaultCollection: 'posts',
      origin: 'https://example.com',
      token: 'tok',
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(discovery.source).toBe('remote');
    expect(discovery.collections).toEqual(['posts', 'reviews']);

    const batch = await pullBatch({
      collection: discovery.collections[0]!,
      collections: discovery.collections,
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'tok',
      mediaSync: false,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(batch.total).toBe(2);
    expect(batch.collectionsPulled).toEqual(['posts', 'reviews']);
    expect(categoryTaxCalls).toBe(1);
    expect(batch.items.some((i) => i.filePath.startsWith('content/posts/ja/published/'))).toBe(
      true,
    );
    expect(batch.items.some((i) => i.filePath.startsWith('content/reviews/ja/published/'))).toBe(
      true,
    );
  });

  it('S3: custom collection scaffold -> push -> cross-collection & filtered article-search', async () => {
    const scaffold = createArticleScaffold({
      workspaceRoot: tempDir,
      slug: 'camera-review',
      title: 'Camera Review',
      collection: 'reviews',
      locale: 'ja',
    });
    expect(scaffold.filePath).toMatch(/^content\/reviews\/ja\/draft\//);

    const postEndpoints: string[] = [];
    const mockFetch = vi.fn().mockImplementation(async (urlStr: string, init?: RequestInit) => {
      const url = new URL(urlStr);
      if (init?.method === 'POST' && url.pathname.startsWith('/_emdash/api/content/')) {
        postEndpoints.push(url.pathname);
        return {
          ok: true,
          status: 201,
          json: async () => ({
            data: {
              id: scaffold.id,
              slug: 'camera-review',
              status: 'draft',
              locale: 'ja',
              _rev: 'rev-1',
              data: { title: 'Camera Review', content: [] },
            },
          }),
        };
      }
      if (url.pathname.includes('/terms/') || url.pathname.includes('/bylines')) {
        return { ok: true, status: 200, json: async () => ({ data: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    });

    const pushed = await pushArticle(scaffold.filePath, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'tok',
      noTaxonomyAudit: true,
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(pushed.id).toBe(scaffold.id);
    expect(postEndpoints).toContain('/_emdash/api/content/reviews');

    // Cross-collection search finds reviews even when collection is omitted
    const allHits = searchLocalArticles({
      workspaceRoot: tempDir,
      origin: 'https://example.com',
      query: 'Camera Review',
      cache,
    });
    expect(allHits.hits).toHaveLength(1);
    expect(allHits.hits[0]?.collection).toBe('reviews');

    // Filtered to posts excludes reviews
    const postsOnlyHits = searchLocalArticles({
      workspaceRoot: tempDir,
      origin: 'https://example.com',
      collection: 'posts',
      query: 'Camera Review',
      cache,
    });
    expect(postsOnlyHits.hits).toHaveLength(0);
  });

  it('S3: cross-collection protection blocks Guard G20 delete-media and delete-term for references only in content/reviews/', async () => {
    const mediaId = '01M8MEDA000000000000000001';
    const storageKey = '01M8STKY000000000000000001.jpg';
    const mediaDir = path.join(tempDir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.writeFileSync(path.join(mediaDir, storageKey), 'img-bytes', 'utf8');
    fs.writeFileSync(
      path.join(mediaDir, '01M8STKY000000000000000001.yaml'),
      `id: ${mediaId}\nstorageKey: ${storageKey}\nfilename: lens.jpg\n`,
      'utf8',
    );

    const tagsDir = path.join(tempDir, 'tags', 'ja');
    fs.mkdirSync(tagsDir, { recursive: true });
    fs.writeFileSync(
      path.join(tagsDir, '01M8TAG0000000000000000001-optics.yaml'),
      'id: 01M8TAG0000000000000000001\nslug: optics\nname: Optics\nlocale: ja\n',
      'utf8',
    );

    const reviewDir = path.join(tempDir, 'content', 'reviews', 'ja', 'draft');
    fs.mkdirSync(reviewDir, { recursive: true });
    fs.writeFileSync(
      path.join(reviewDir, '20261204_01M8REVW000000000000000002-optics.md'),
      `---\nid: 01M8REVW000000000000000002\nslug: optics-review\ntitle: Optics Review\ncollection: reviews\nstatus: draft\nlocale: ja\ntaxonomies:\n  tags:\n    - optics\n---\n\n![lens](../../../../media/${storageKey})\n`,
      'utf8',
    );

    // 1. Prune protection set includes storageKey referenced only in content/reviews/
    const prot = collectPruneProtectionSets(tempDir, 'posts');
    expect(prot.protectedStems.has('01M8STKY000000000000000001')).toBe(true);

    // 2. Guard G20 delete-media blocks deleting the image referenced only in content/reviews/
    await expect(
      deleteMedia({
        workspaceRoot: tempDir,
        cache,
        origin: 'https://example.com',
        token: 'tok',
        targets: [mediaId],
        dryRun: false,
        fetchFn: vi.fn() as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/MEDIA_IN_USE_PROTECTION/);

    // 3. delete-term blocks deleting the tag referenced only in content/reviews/
    await expect(
      deleteTaxonomyTerm({
        workspaceRoot: tempDir,
        cache,
        origin: 'https://example.com',
        token: 'tok',
        taxonomy: 'tag',
        target: 'optics',
        dryRun: false,
        fetchFn: vi.fn() as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'TERM_IN_USE_PROTECTION' });
  });

  it('S3/A1: doctor warns on legacy root posts/ directory or stale non-content/ sync_state.local_file_path row', async () => {
    cache.saveSyncState({
      id: '01M8STAL000000000000000001',
      localFilePath: 'posts/ja/draft/20261204_01M8STAL000000000000000001-stale.md',
      localHash: 'abc',
      remoteRev: 'rev-1',
      status: 'draft',
      slug: 'stale',
      lastSyncedAt: Math.floor(Date.now() / 1000),
    });

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
      collection: 'posts',
    });
    const legacyCheck = report.checks.find((c) => c.id === 'legacy_flat_layout');
    expect(legacyCheck).toBeDefined();
    expect(legacyCheck?.status).toBe('warning');
    expect(legacyCheck?.message).toContain('stale sync_state row(s)');
  });

  it('S1: assertSafeCliOutPath blocks content/<custom>/ and media/ while allowing .emit/queries/', () => {
    expect(() => assertSafeCliOutPath(tempDir, 'content/reviews/out.json')).toThrow(/content\//i);
    expect(() => assertSafeCliOutPath(tempDir, 'media/out.json')).toThrow(/media\//i);
    const okPath = assertSafeCliOutPath(tempDir, '.emit/queries/reviews.json');
    expect(okPath).toContain(path.join('.emit', 'queries', 'reviews.json'));
  });

  it('v0.3.2: captureWorkspaceSnapshot shares 1 taxonomy + 1 media walk across collections, and status/clear/from-snapshot cover all captured collections', async () => {
    let categoryCalls = 0;
    let mediaCalls = 0;
    const mockFetch = vi.fn().mockImplementation(async (urlStr: string) => {
      const url = new URL(urlStr);
      if (url.pathname === '/_emdash/api/taxonomies/category/terms') {
        categoryCalls++;
        return { ok: true, status: 200, json: async () => ({ data: [] }) };
      }
      if (url.pathname === '/_emdash/api/taxonomies/tag/terms') {
        return { ok: true, status: 200, json: async () => ({ data: [] }) };
      }
      if (url.pathname === '/_emdash/api/bylines') {
        return { ok: true, status: 200, json: async () => ({ data: [] }) };
      }
      if (url.pathname === '/_emdash/api/media') {
        mediaCalls++;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              {
                id: '01M8MEDA000000000000000099',
                storageKey: '01M8STKY000000000000000099.jpg',
                filename: 'hero.jpg',
              },
            ],
          }),
        };
      }
      if (url.pathname === '/_emdash/api/content/posts') {
        const status = url.searchParams.get('status');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items:
              status === 'published'
                ? [
                    {
                      id: '01M8SNAP000000000000000001',
                      slug: 'snap-post',
                      status: 'published',
                      locale: 'ja',
                      publishedAt: '2026-12-01T00:00:00.000Z',
                      data: { title: 'Snap Post', content: [] },
                    },
                  ]
                : [],
          }),
        };
      }
      if (url.pathname === '/_emdash/api/content/pages') {
        const status = url.searchParams.get('status');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items:
              status === 'published'
                ? [
                    {
                      id: '01M8SNAP000000000000000002',
                      slug: 'about-page',
                      status: 'published',
                      locale: 'ja',
                      publishedAt: '2026-12-01T00:00:00.000Z',
                      data: { title: 'About Page', content: [] },
                    },
                  ]
                : [],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    });

    const snap = await captureWorkspaceSnapshot({
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'tok',
      collections: ['posts', 'pages'],
      includeMedia: false,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(categoryCalls).toBe(1);
    expect(mediaCalls).toBe(1);
    expect(snap.collectionsCaptured).toEqual(['posts', 'pages']);
    expect(snap.articleCount).toBe(2);
    expect(snap.mediaCount).toBe(1);

    // Status without collection returns all captured metas
    const statusAll = getWorkspaceSnapshotStatus(cache, undefined, tempDir);
    expect(statusAll.collection).toBe('all');
    expect(statusAll.metas?.map((m) => m.collection)).toEqual(['pages', 'posts']);

    // Restoring each captured collection writes into content/<collection>/
    const restoredCols = cache.listSnapshotMetas().map((m) => m.collection);
    for (const col of restoredCols) {
      const res = pullFromSnapshot({ workspaceRoot: tempDir, cache, collection: col });
      expect(res.total).toBe(1);
      expect(res.items[0]?.filePath.startsWith(`content/${col}/ja/published/`)).toBe(true);
    }

    // Missing-collection --from-snapshot throws SNAPSHOT_NOT_AVAILABLE with status guidance
    expect(() =>
      pullFromSnapshot({ workspaceRoot: tempDir, cache, collection: 'reviews' }),
    ).toThrow(/No captured snapshot found for collection "reviews"/);

    // Partial clear (single collection) preserves remaining collection meta & snapshot_media
    const partialClear = clearWorkspaceSnapshot(cache, 'pages', tempDir);
    expect(partialClear.collection).toBe('pages');
    expect(partialClear.mediaCleared).toBe(0);
    expect(cache.listSnapshotMetas().map((m) => m.collection)).toEqual(['posts']);
    expect(cache.listSnapshotMedia()).toHaveLength(1);

    // Clear without collection clears all remaining captured collections & snapshot_media
    const cleared = clearWorkspaceSnapshot(cache, undefined, tempDir);
    expect(cleared.collection).toBe('all');
    expect(cleared.articlesCleared).toBe(1);
    expect(cleared.mediaCleared).toBe(1);
    expect(cache.listSnapshotMetas()).toHaveLength(0);
  });
});
