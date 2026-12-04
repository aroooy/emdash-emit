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
import { pullBatch, pullSingleArticle, pushAll } from '../src/sync/orchestrator.js';
import { hybrid3WayMerge } from '../src/sync/merge.js';
import { pullArticle } from '../src/sync/pull/index.js';
import { calculateHash } from '../src/sync/workspace/index.js';
import { pushArticle, PushValidationError } from '../src/sync/push/index.js';
import { computeTaxonomyHash } from '../src/sync/terms.js';
import { getWorkspaceStatus } from '../src/sync/status.js';
import { inspectArticleDiff } from '../src/sync/diff.js';
import { createBaseSnapshot } from '../src/db/baseline.js';
import {
  formatDatePrefix,
  parseMarkdown,
  serializeMarkdown,
  type Frontmatter,
} from '../src/utils/frontmatter.js';

describe('Pull & Push Synchronization Engine', () => {
  let tempDir: string;
  let cache: CacheDatabase;
  const validUlid = '01M67MP2W0VKCK2DFWM166CR24';
  const todayPrefix = formatDatePrefix(new Date());

  const options = {
    origin: 'https://aroooy.net',
    token: 'test-token',
  };

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-sync-test-'));
    const dbPath = path.join(tempDir, '.emit', 'cache.db');
    cache = new CacheDatabase(dbPath);
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('pullArticle creates local markdown file and updates cache with path tracking', async () => {
    const remoteApiItem = {
      id: validUlid,
      slug: 'my-remote-post',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      _rev: 'rev_remote_101',
      data: {
        title: 'My Remote Post',
        body: [
          {
            _type: 'block',
            style: 'normal',
            children: [{ _type: 'span', text: 'Hello from remote' }],
          },
        ],
      },
    };

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => remoteApiItem,
    });

    const res = await pullArticle('posts', validUlid, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.id).toBe(validUlid);
    expect(res.filePath).toBe(
      `content/posts/ja/draft/${todayPrefix}${validUlid}-My-Remote-Post.md`,
    );

    const createdFilePath = path.join(tempDir, res.filePath);
    expect(fs.existsSync(createdFilePath)).toBe(true);

    const content = fs.readFileSync(createdFilePath, 'utf8');
    expect(content).toContain('title: "My Remote Post"');
    expect(content).toContain('Hello from remote');

    // Verify cache updates
    const syncState = cache.getSyncState(validUlid);
    expect(syncState?.remoteRev).toBe('rev_remote_101');
    expect(syncState?.localFilePath).toBe(res.filePath);
  });

  it('pushArticle runs preflight guards and blocks when invalid', async () => {
    const invalidFm: Frontmatter = {
      id: validUlid,
      slug: 'invalid-post',
      title: 'Invalid Post',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    // Include local image in body
    const invalidMd = serializeMarkdown(
      invalidFm,
      'Here is an image: ![Local](./images/photo.png)',
    );
    const targetFile = path.join(
      tempDir,
      'content',
      'posts',
      'ja',
      'draft',
      `${validUlid}-invalid-post.md`,
    );
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, invalidMd, 'utf8');

    await expect(
      pushArticle(targetFile, {
        ...options,
        workspaceRoot: tempDir,
        cache,
      }),
    ).rejects.toThrowError(PushValidationError);
  });

  it('pushArticle runs G4 guard and blocks when frontmatter contains invalid taxonomy slug', async () => {
    // Pre-create local category 'tech'
    const catDir = path.join(tempDir, 'categories');
    fs.mkdirSync(catDir, { recursive: true });
    fs.writeFileSync(
      path.join(catDir, '01M6CAT1-Tech.yaml'),
      'id: 01M6CAT1\nname: Tech\nslug: tech\n',
    );

    const invalidFm: Frontmatter = {
      id: validUlid,
      slug: 'invalid-tax-post',
      title: 'Invalid Taxonomy Post',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: { categories: ['nonexistent-category'] },
      bylines: [],
    };
    const invalidMd = serializeMarkdown(invalidFm, 'Valid body content');
    const targetFile = path.join(
      tempDir,
      'content',
      'posts',
      'ja',
      'draft',
      `${validUlid}-tax-post.md`,
    );
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, invalidMd, 'utf8');

    await expect(
      pushArticle(targetFile, {
        ...options,
        workspaceRoot: tempDir,
        cache,
      }),
    ).rejects.toThrowError(/Push blocked by Preflight Guards/);
  });

  it('pushArticle canonicalizes term ULIDs to slugs, passes G4 guard, and preserves exact ULIDs or resolves slugs deterministically', async () => {
    // Pre-create local categories with duplicate slug 'tech':
    // 01M6CAT1: count 5 (lower count)
    // 01M6CAT2: count 99 (deterministic winner for slug input)
    const catDir = path.join(tempDir, 'categories');
    const tagDir = path.join(tempDir, 'tags');
    fs.mkdirSync(catDir, { recursive: true });
    fs.mkdirSync(tagDir, { recursive: true });
    fs.writeFileSync(
      path.join(catDir, '01M6CAT1-Tech-old.yaml'),
      'id: 01M6CAT1\nname: Tech-old\nslug: tech\ncount: 5\n',
    );
    fs.writeFileSync(
      path.join(catDir, '01M6CAT2-Tech-new.yaml'),
      'id: 01M6CAT2\nname: Tech-new\nslug: tech\ncount: 99\n',
    );
    fs.writeFileSync(
      path.join(tagDir, '01M6TAG1-Nodejs.yaml'),
      'id: 01M6TAG1\nname: Nodejs\nslug: nodejs\n',
    );

    // Case 1: Frontmatter uses ULID for category ('01M6CAT1') and slug for tag ('nodejs')
    // M1 regression test: 01M6CAT1 must NOT be silently substituted by 01M6CAT2
    const validFm: Frontmatter = {
      id: validUlid,
      slug: 'valid-tax-post',
      title: 'Valid Taxonomy Post',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {
        categories: ['01M6CAT1'], // ULID: passes G4 guard, must retain 01M6CAT1
        tags: ['nodejs'], // Valid slug
      },
      bylines: [],
    };
    const validMd = serializeMarkdown(validFm, 'Valid body content');
    const targetFile = path.join(
      tempDir,
      'content',
      'posts',
      'ja',
      'draft',
      `${validUlid}-valid-tax-post.md`,
    );
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, validMd, 'utf8');

    let postedCalls: Array<{ url: string; body: any }> = [];
    const mockFetch = vi.fn().mockImplementation((url, init) => {
      if (init.method === 'POST') {
        postedCalls.push({
          url: String(url),
          body: init.body ? JSON.parse(init.body as string) : undefined,
        });
        return Promise.resolve({
          ok: true,
          json: async () => ({ id: validUlid, _rev: 'rev_v1' }),
        });
      }
      return Promise.reject(new Error(`Unexpected fetch call: ${url}`));
    });

    const res = await pushArticle(targetFile, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    expect(res.errors).toBeUndefined();

    // Verify remote term assignment preserved the exact ULID (01M6CAT1, not 01M6CAT2)
    const catPost = postedCalls.find((c) => c.url.includes('/terms/category'));
    expect(catPost).toBeDefined();
    expect(catPost?.body).toEqual({ termIds: ['01M6CAT1'] });

    const tagPost = postedCalls.find((c) => c.url.includes('/terms/tag'));
    expect(tagPost).toBeDefined();
    expect(tagPost?.body).toEqual({ termIds: ['01M6TAG1'] });

    // Case 2: Frontmatter uses slug 'tech'. M1' regression test:
    // Must deterministically resolve to 01M6CAT2 (the winner by count: 99)
    const slugFm: Frontmatter = {
      id: '01M6ZZZZZZZZZZZZZZZZZZZZZZ',
      slug: 'slug-tax-post',
      title: 'Slug Taxonomy Post',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {
        categories: ['tech'], // Slug: should resolve to highest-count winner 01M6CAT2
      },
      bylines: [],
    };
    const slugMd = serializeMarkdown(slugFm, 'Slug taxonomy body');
    const slugFile = path.join(
      tempDir,
      'content',
      'posts',
      'ja',
      'draft',
      `01M6ZZZZZZZZZZZZZZZZZZZZZZ-slug-tax-post.md`,
    );
    fs.writeFileSync(slugFile, slugMd, 'utf8');

    postedCalls = [];
    const resSlug = await pushArticle(slugFile, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(resSlug.success).toBe(true);
    const catPostSlug = postedCalls.find((c) => c.url.includes('/terms/category'));
    expect(catPostSlug).toBeDefined();
    expect(catPostSlug?.body).toEqual({ termIds: ['01M6CAT2'] });

    // Case 3: Mixed input where slug and ULID point to the SAME term ('tech' === 01M6CAT2).
    // Both entries resolve to 01M6CAT2, so the remote payload must assign it exactly once.
    const mixedFm: Frontmatter = {
      id: '01M6YYYYYYYYYYYYYYYYYYYYYY',
      slug: 'mixed-tax-post',
      title: 'Mixed Taxonomy Post',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {
        categories: ['tech', '01M6CAT2'],
      },
      bylines: [],
    };
    const mixedMd = serializeMarkdown(mixedFm, 'Mixed taxonomy body');
    const mixedFile = path.join(
      tempDir,
      'content',
      'posts',
      'ja',
      'draft',
      `01M6YYYYYYYYYYYYYYYYYYYYYY-mixed-tax-post.md`,
    );
    fs.writeFileSync(mixedFile, mixedMd, 'utf8');

    postedCalls = [];
    const resMixed = await pushArticle(mixedFile, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(resMixed.success).toBe(true);
    const catPostMixed = postedCalls.find((c) => c.url.includes('/terms/category'));
    expect(catPostMixed).toBeDefined();
    expect(catPostMixed?.body).toEqual({ termIds: ['01M6CAT2'] });
  });

  it('pushArticle acquires lock, sends PUT, and moves file when status changes (Path Tracking)', async () => {
    const draftFm: Frontmatter = {
      id: validUlid,
      slug: 'publishing-post',
      title: 'Publishing Post',
      collection: 'posts',
      status: 'published', // changed from draft to published
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    const draftMd = serializeMarkdown(draftFm, 'Great article body ready for publication.');

    const initialRelPath = `content/posts/ja/draft/${todayPrefix}${validUlid}-publishing-post.md`;
    const initialFullPath = path.join(tempDir, initialRelPath);
    fs.mkdirSync(path.dirname(initialFullPath), { recursive: true });
    fs.writeFileSync(initialFullPath, draftMd, 'utf8');

    // Initial cache state as draft
    cache.saveSyncState({
      id: validUlid,
      localFilePath: initialRelPath,
      localHash: 'hash_old',
      remoteRev: 'rev_v1',
      status: 'draft',
      slug: 'publishing-post',
      lastSyncedAt: 1730500000,
    });

    const mockFetch = vi.fn().mockImplementation((url, init) => {
      if (init.method === 'POST') {
        const urlStr = String(url);
        if (urlStr.includes('/publish')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ id: validUlid, _rev: 'rev_v3', status: 'published' }),
          });
        }
        // Lock acquisition
        return Promise.resolve({
          ok: true,
          json: async () => ({ enabled: true, holder: null, heldByCaller: true }),
        });
      }
      if (init.method === 'PUT') {
        // Successful update
        return Promise.resolve({
          ok: true,
          json: async () => ({ id: validUlid, _rev: 'rev_v2' }),
        });
      }
      if (init.method === 'DELETE') {
        // Lock release
        return Promise.resolve({ ok: true });
      }
      return Promise.reject(new Error('Unexpected fetch call'));
    });

    const res = await pushArticle(initialRelPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      allowPublish: true, // explicit permission
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    expect(res.rev).toBe('rev_v3');
    expect(res.filePath).toBe(
      `content/posts/ja/published/${todayPrefix}${validUlid}-Publishing-Post.md`,
    );

    // Path tracking check: Old draft file unlinked, new published file created
    expect(fs.existsSync(initialFullPath)).toBe(false);
    expect(fs.existsSync(path.join(tempDir, res.filePath))).toBe(true);

    // Sync state updated
    const updatedSync = cache.getSyncState(validUlid);
    expect(updatedSync?.status).toBe('published');
    expect(updatedSync?.localFilePath).toBe(res.filePath);
    expect(updatedSync?.remoteRev).toBe('rev_v3');
  });

  it('pushArticle renames file and updates sync_state when title is changed in frontmatter', async () => {
    const draftFm: Frontmatter = {
      id: validUlid,
      slug: 'my-article',
      title: 'New Renovated Title',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    const draftMd = serializeMarkdown(draftFm, 'Body content of renovated article.');

    const initialRelPath = `content/posts/ja/draft/${todayPrefix}${validUlid}-Old-Title.md`;
    const initialFullPath = path.join(tempDir, initialRelPath);
    fs.mkdirSync(path.dirname(initialFullPath), { recursive: true });
    fs.writeFileSync(initialFullPath, draftMd, 'utf8');

    // Initial cache state with old path and old hash
    cache.saveSyncState({
      id: validUlid,
      localFilePath: initialRelPath,
      localHash: 'hash_old_title',
      remoteRev: 'rev_v1',
      status: 'draft',
      slug: 'my-article',
      lastSyncedAt: 1730500000,
    });

    const mockFetch = vi.fn().mockImplementation((url, init) => {
      if (init.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ enabled: true, holder: null, heldByCaller: true }),
        });
      }
      if (init.method === 'PUT') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ id: validUlid, _rev: 'rev_v2' }),
        });
      }
      if (init.method === 'DELETE') {
        return Promise.resolve({ ok: true });
      }
      return Promise.reject(new Error('Unexpected fetch call'));
    });

    const res = await pushArticle(initialRelPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    expect(res.filePath).toBe(
      `content/posts/ja/draft/${todayPrefix}${validUlid}-New-Renovated-Title.md`,
    );

    // Old file with old title is deleted, new file exists
    expect(fs.existsSync(initialFullPath)).toBe(false);
    expect(fs.existsSync(path.join(tempDir, res.filePath))).toBe(true);

    // Sync state DB record is updated with new path and new hash
    const updatedSync = cache.getSyncState(validUlid);
    expect(updatedSync?.localFilePath).toBe(res.filePath);
    expect(updatedSync?.localHash).not.toBe('hash_old_title');
    expect(updatedSync?.remoteRev).toBe('rev_v2');

    // getWorkspaceStatus reports synced!
    const statusResult = getWorkspaceStatus(tempDir, cache);
    expect(statusResult.summary.synced).toBe(1);
    expect(statusResult.summary.modified).toBe(0);
  });

  it('pushArticle sends the edited slug to the server but does NOT rename when only slug changes (v0.2.6 R13: filename tracks title, canonical slug is frontmatter)', async () => {
    const draftFm: Frontmatter = {
      id: validUlid,
      slug: 'renovated-slug', // edited on disk
      title: 'Stable Title', // unchanged; filename stem mirrors the title
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    const draftMd = serializeMarkdown(draftFm, 'Body content with an edited slug only.');

    const initialRelPath = `content/posts/ja/draft/${todayPrefix}${validUlid}-Stable-Title.md`;
    const initialFullPath = path.join(tempDir, initialRelPath);
    fs.mkdirSync(path.dirname(initialFullPath), { recursive: true });
    fs.writeFileSync(initialFullPath, draftMd, 'utf8');

    cache.saveSyncState({
      id: validUlid,
      localFilePath: initialRelPath,
      localHash: 'hash_old_slug',
      remoteRev: 'rev_v1',
      status: 'draft',
      slug: 'old-slug',
      lastSyncedAt: 1730500000,
    });

    let putBody: Record<string, unknown> | undefined;
    const mockFetch = vi.fn().mockImplementation((url, init) => {
      if (init.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ enabled: true, holder: null, heldByCaller: true }),
        });
      }
      if (init.method === 'PUT') {
        putBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Promise.resolve({
          ok: true,
          json: async () => ({ id: validUlid, _rev: 'rev_v2' }),
        });
      }
      if (init.method === 'DELETE') {
        return Promise.resolve({ ok: true });
      }
      return Promise.reject(new Error('Unexpected fetch call'));
    });

    const res = await pushArticle(initialRelPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    // The edited slug reaches the remote payload (top-level in ContentUpdatePayload)…
    expect(putBody?.slug).toBe('renovated-slug');
    // …while the on-disk path stays unchanged: slug edits are not rename triggers
    // (the human-readable filename stem mirrors the title), so CLI and MCP behave
    // identically here.
    expect(res.previousFilePath).toBeUndefined();
    expect(res.filePath).toBe(initialRelPath);
    expect(fs.existsSync(initialFullPath)).toBe(true);

    const updatedSync = cache.getSyncState(validUlid);
    expect(updatedSync?.localFilePath).toBe(initialRelPath);
    expect(updatedSync?.slug).toBe('renovated-slug');
    expect(updatedSync?.remoteRev).toBe('rev_v2');
  });

  it('pushArticle handles 409 conflict, performs 3-way auto-merge, and repushes cleanly', async () => {
    const baseBody = '# Article Title\n\nBase intro paragraph.\n\nSection 1\n\nFooter.';
    const localBody =
      '# Article Title\n\nBase intro paragraph.\n\nSection 1 (Local edit)\n\nFooter.';
    const remoteBody = '# Article Title\n\nRemote updated intro paragraph.\n\nSection 1\n\nFooter.';

    const fm: Frontmatter = {
      id: validUlid,
      slug: 'conflict-post',
      title: 'Conflict Post',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };

    const targetRelPath = `content/posts/ja/draft/${todayPrefix}${validUlid}-Conflict-Post.md`;
    const targetFullPath = path.join(tempDir, targetRelPath);
    fs.mkdirSync(path.dirname(targetFullPath), { recursive: true });
    fs.writeFileSync(targetFullPath, serializeMarkdown(fm, localBody), 'utf8');

    // Setup base snapshot
    cache.saveBaseSnapshot({
      id: validUlid,
      rev: 'rev_v1',
      bodyMarkdown: baseBody,
      frontmatterYaml: JSON.stringify(fm),
      hash: 'hash_base',
      savedAt: 1730500000,
    });
    cache.saveSyncState({
      id: validUlid,
      localFilePath: targetRelPath,
      localHash: 'hash_local',
      remoteRev: 'rev_v1',
      status: 'draft',
      slug: 'conflict-post',
      lastSyncedAt: 1730500000,
    });

    let putCallCount = 0;
    const mockFetch = vi.fn().mockImplementation((url, init) => {
      if (init.method === 'POST') {
        return Promise.resolve({ ok: true, json: async () => ({ heldByCaller: true }) });
      }
      if (init.method === 'PUT') {
        putCallCount++;
        if (putCallCount === 1) {
          // First PUT fails with 409 CONFLICT
          return Promise.resolve({
            status: 409,
            json: async () => ({ error: { code: 'CONFLICT', message: 'Revision mismatch' } }),
          });
        }
        // Second PUT succeeds with auto-merged content
        return Promise.resolve({
          ok: true,
          json: async () => ({ id: validUlid, _rev: 'rev_v2' }),
        });
      }
      if (init.method === 'GET') {
        // Fetch remote latest
        return Promise.resolve({
          ok: true,
          json: async () => ({
            id: validUlid,
            slug: 'conflict-post',
            collection: 'posts',
            status: 'draft',
            _rev: 'rev_remote_latest',
            data: {
              title: 'Conflict Post',
              body: remoteBody,
            },
          }),
        });
      }
      if (init.method === 'DELETE') {
        return Promise.resolve({ ok: true });
      }
      return Promise.reject(new Error('Unexpected fetch call'));
    });

    const res = await pushArticle(targetRelPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    expect(res.conflict).toBe(false); // Cleanly auto-merged!
    expect(putCallCount).toBe(2);

    // Verify auto-merged content written to disk
    const contentOnDisk = fs.readFileSync(targetFullPath, 'utf8');
    expect(contentOnDisk).toContain('Remote updated intro paragraph.');
    expect(contentOnDisk).toContain('Section 1 (Local edit)');
  });

  it('pushArticle automatically resolves frontmatter bylines slug to ULID using DB cache', async () => {
    cache.saveBylines([
      {
        id: '01M67MY3691HMDHDPS4HF5GBB0',
        slug: 'aroooy',
        displayName: 'aroooy',
      },
    ]);

    const articleFm: Frontmatter = {
      id: validUlid,
      slug: 'byline-test-post',
      title: 'Byline Test Post',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: ['aroooy'],
    };
    const articleMd = serializeMarkdown(articleFm, 'Testing byline slug to ULID mapping.');
    const relPath = `content/posts/ja/draft/${todayPrefix}${validUlid}-Byline-Post.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, articleMd, 'utf8');

    // Existing article in sync state
    cache.saveSyncState({
      id: validUlid,
      localFilePath: relPath,
      localHash: 'hash_old',
      remoteRev: 'rev_v1',
      status: 'draft',
      slug: 'byline-test-post',
      lastSyncedAt: 1730500000,
    });

    let capturedPayload: any = null;
    const mockFetch = vi.fn().mockImplementation((url, init) => {
      const urlStr = String(url);
      if (init.method === 'POST') {
        if (!urlStr.includes('/terms/') && !urlStr.includes('/lock')) {
          try {
            capturedPayload = JSON.parse(init.body);
          } catch {
            // ignore
          }
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({
            enabled: true,
            holder: null,
            heldByCaller: true,
            id: validUlid,
            _rev: 'rev_v2',
          }),
        });
      }
      if (init.method === 'PUT') {
        capturedPayload = JSON.parse(init.body);
        return Promise.resolve({
          ok: true,
          json: async () => ({ id: validUlid, _rev: 'rev_v2' }),
        });
      }
      if (init.method === 'DELETE') {
        return Promise.resolve({ ok: true });
      }
      return Promise.reject(new Error('Unexpected fetch call'));
    });

    const res = await pushArticle(relPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    expect(capturedPayload).not.toBeNull();
    expect(capturedPayload.bylines).toEqual([
      { bylineId: '01M67MY3691HMDHDPS4HF5GBB0', roleLabel: null },
    ]);
  });

  it('pushArticle does not move draft file if publish endpoint fails', async () => {
    const draftFm: Frontmatter = {
      id: validUlid,
      slug: 'failing-publish-post',
      title: 'Failing Publish Post',
      collection: 'posts',
      status: 'published',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    const draftMd = serializeMarkdown(
      draftFm,
      'Ready for publish but remote publish endpoint fails.',
    );
    const relPath = `content/posts/ja/draft/${todayPrefix}${validUlid}-Failing-Post.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, draftMd, 'utf8');

    cache.saveSyncState({
      id: validUlid,
      localFilePath: relPath,
      localHash: 'hash_old',
      remoteRev: 'rev_v1',
      status: 'draft',
      slug: 'failing-publish-post',
      lastSyncedAt: 1730500000,
    });

    const mockFetch = vi.fn().mockImplementation((url, init) => {
      const urlStr = String(url);
      if (init.method === 'POST') {
        if (urlStr.includes('/publish')) {
          return Promise.resolve({
            ok: false,
            status: 500,
            statusText: 'Internal Server Error',
            text: async () => 'Publish failed',
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({ enabled: true, holder: null, heldByCaller: true }),
        });
      }
      if (init.method === 'PUT') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ id: validUlid, _rev: 'rev_v2' }),
        });
      }
      if (init.method === 'DELETE') {
        return Promise.resolve({ ok: true });
      }
      return Promise.reject(new Error('Unexpected fetch call'));
    });

    await expect(
      pushArticle(relPath, {
        ...options,
        workspaceRoot: tempDir,
        cache,
        allowPublish: true,
        fetchFn: mockFetch as unknown as typeof fetch,
      }),
    ).rejects.toThrow();

    // Verify local file is still in draft/ and NOT moved to published/
    expect(fs.existsSync(fullPath)).toBe(true);
    const publishedPath = path.join(
      tempDir,
      `content/posts/ja/published/${todayPrefix}${validUlid}-Failing-Post.md`,
    );
    expect(fs.existsSync(publishedPath)).toBe(false);
  });

  it('getWorkspaceStatus sorts items descending by filename date across draft and published', () => {
    const articles = [
      {
        sub: 'draft',
        file: '20240120_01M67N19JPWNGFZ0M6KBQ8FS01-Old-Draft.md',
        id: '01M67N19JPWNGFZ0M6KBQ8FS01',
        title: 'Old Draft',
        status: 'draft' as const,
      },
      {
        sub: 'published',
        file: '20250615_01M67N19JPWNGFZ0M6KBQ8FS02-Mid-Published.md',
        id: '01M67N19JPWNGFZ0M6KBQ8FS02',
        title: 'Mid Published',
        status: 'published' as const,
      },
      {
        sub: 'published',
        file: '20261105_01M67N19JPWNGFZ0M6KBQ8FS03-Newest-Published.md',
        id: '01M67N19JPWNGFZ0M6KBQ8FS03',
        title: 'Newest Published',
        status: 'published' as const,
      },
      {
        sub: 'draft',
        file: '20261106_01M67N19JPWNGFZ0M6KBQ8FS04-Newest-Draft.md',
        id: '01M67N19JPWNGFZ0M6KBQ8FS04',
        title: 'Newest Draft',
        status: 'draft' as const,
      },
    ];

    for (const a of articles) {
      const fullPath = path.join(tempDir, 'content', 'posts', 'ja', a.sub, a.file);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      const fm: Frontmatter = {
        id: a.id,
        slug: a.title.toLowerCase().replace(/\s+/g, '-'),
        title: a.title,
        collection: 'posts',
        status: a.status,
        locale: 'ja',
        taxonomies: {},
        bylines: [],
      };
      fs.writeFileSync(fullPath, serializeMarkdown(fm, 'Body content'), 'utf8');
    }

    const res = getWorkspaceStatus(tempDir, cache, 'posts');
    expect(res.items).toHaveLength(4);
    // Verifies newest date first, regardless of draft vs published directory
    expect(res.items[0].filePath).toBe(
      'content/posts/ja/draft/20261106_01M67N19JPWNGFZ0M6KBQ8FS04-Newest-Draft.md',
    );
    expect(res.items[1].filePath).toBe(
      'content/posts/ja/published/20261105_01M67N19JPWNGFZ0M6KBQ8FS03-Newest-Published.md',
    );
    expect(res.items[2].filePath).toBe(
      'content/posts/ja/published/20250615_01M67N19JPWNGFZ0M6KBQ8FS02-Mid-Published.md',
    );
    expect(res.items[3].filePath).toBe(
      'content/posts/ja/draft/20240120_01M67N19JPWNGFZ0M6KBQ8FS01-Old-Draft.md',
    );
  });

  it('getWorkspaceStatus surfaces invalid YAML frontmatter files and pushAll safely excludes them', async () => {
    const brokenId = '01M67N19JPWNGFZ0M6KBQ8FS99';
    const brokenRelPath = `content/posts/ja/published/20261107_${brokenId}-Broken-Post.md`;
    const brokenFullPath = path.join(tempDir, brokenRelPath);
    fs.mkdirSync(path.dirname(brokenFullPath), { recursive: true });

    // Unquoted %-prefixed taxonomy term (legacy serializer output)
    const brokenMarkdown = [
      '---',
      `id: ${brokenId}`,
      'slug: broken-post',
      'title: "Broken Post"',
      'collection: posts',
      'status: published',
      'locale: ja',
      'taxonomies:',
      '  categories:',
      '    - %e6%9c%aa%e5%88%86%e9%a1%9e',
      '  tags:',
      '    []',
      'bylines:',
      '  []',
      '---',
      '',
      'Broken body.',
    ].join('\n');
    fs.writeFileSync(brokenFullPath, brokenMarkdown, 'utf8');

    const status = getWorkspaceStatus(tempDir, cache, 'posts');
    expect(status.summary.total).toBe(1);
    expect(status.summary.invalid).toBe(1);
    expect(status.summary.healableInvalid).toBe(1);
    expect(status.items[0].syncStatus).toBe('invalid');
    expect(status.items[0].healable).toBe(true);
    expect(status.items[0].id).toBe(brokenId);
    expect(status.items[0].error).toBeDefined();

    // pushAll must NOT crash on the invalid file; it should skip it and report invalid: 1
    const pushAllRes = await pushAll({
      ...options,
      workspaceRoot: tempDir,
      cache,
    });
    expect(pushAllRes.total).toBe(0);
    expect(pushAllRes.pushed).toBe(0);
    expect(pushAllRes.invalid).toBe(1);
  });

  it('pullArticle self-heals a legacy broken YAML frontmatter file even when localHash matches disk', async () => {
    const brokenId = '01M67N19JPWNGFZ0M6KBQ8FS88';
    const relPath = `content/posts/ja/published/20261107_${brokenId}-Self-Heal.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    const brokenMarkdown = [
      '---',
      `id: ${brokenId}`,
      'slug: self-heal',
      'title: "Self Heal"',
      'collection: posts',
      'status: published',
      'publishedAt: "2026-11-07T00:00:00.000Z"',
      'locale: ja',
      'taxonomies:',
      '  categories:',
      '    - %e6%9c%aa%e5%88%86%e9%a1%9e',
      '  tags:',
      '    []',
      'bylines:',
      '  []',
      '---',
      '',
      'Self heal body.',
    ].join('\n');
    fs.writeFileSync(fullPath, brokenMarkdown, 'utf8');
    const brokenHash = calculateHash(brokenMarkdown);

    cache.saveSyncState({
      id: brokenId,
      localFilePath: relPath,
      localHash: brokenHash,
      remoteRev: 'rev_1',
      status: 'published',
      slug: 'self-heal',
      lastSyncedAt: 1730500000,
    });

    const rawItem = {
      id: brokenId,
      slug: 'self-heal',
      collection: 'posts',
      status: 'published',
      publishedAt: '2026-11-07T00:00:00.000Z',
      _rev: 'rev_1',
      data: {
        title: 'Self Heal',
        body: 'Self heal body.',
      },
    };

    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/terms/category')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            data: { terms: [{ id: '01M6CAT1', slug: '%e6%9c%aa%e5%88%86%e9%a1%9e' }] },
          }),
        });
      }
      if (url.includes('/terms/tag')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ data: { terms: [] } }),
        });
      }
      if (url.includes('/bylines')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ data: { bylines: [] } }),
        });
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    // Pull without --force: Fast-path detects parseMarkdown failure and falls through to re-serialize
    const res = await pullArticle('posts', brokenId, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      rawItem,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.updated).toBe(true);
    expect(res.skipped).toBeUndefined();
    expect(res.healed).toBe(true);
    expect(res.meaningChanged).toBe(false);

    const healedContent = fs.readFileSync(fullPath, 'utf8');
    expect(healedContent).toContain('    - 未分類');
    const parsed = parseMarkdown(healedContent);
    expect(parsed.frontmatter.taxonomies?.categories).toEqual(['未分類']);

    // Heal happens locally on the fast path: NO article/terms/bylines request is issued (H1)
    expect(mockFetch).not.toHaveBeenCalled();

    // The remote baseline stays untouched and sync_state re-tracks against the repaired hash, so the
    // file keeps reading as synced: healing is syntax-only and never fabricates a phantom local edit.
    const healedState = cache.getSyncState(brokenId)!;
    expect(healedState.localHash).toBe(calculateHash(healedContent));
    expect(cache.getBaseSnapshot(brokenId)).toBeNull();

    // Now getWorkspaceStatus sees it as synced (0 invalid)
    const status = getWorkspaceStatus(tempDir, cache, 'posts');
    expect(status.summary.invalid).toBe(0);
    expect(status.summary.synced).toBe(1);

    // A second pull is a clean no-op skip: the repaired file parses and its hash now matches
    const res2 = await pullArticle('posts', brokenId, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      rawItem,
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(res2.skipped).toBe(true);
    expect(res2.healed).toBeUndefined();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('pullBatch heals many hash-matched invalid files with only the article-list request (H3)', async () => {
    const brokenIds = ['01M6HEALBATCH000000000000A', '01M6HEALBATCH000000000000B'];
    const relPaths: string[] = [];

    for (const brokenId of brokenIds) {
      const relPath = `content/posts/ja/published/20261107_${brokenId}-Batch-Heal.md`;
      const fullPath = path.join(tempDir, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      const brokenMarkdown = [
        '---',
        `id: ${brokenId}`,
        'slug: batch-heal',
        'title: "Batch Heal"',
        'collection: posts',
        'status: published',
        'publishedAt: "2026-11-07T00:00:00.000Z"',
        'locale: ja',
        'taxonomies:',
        '  categories:',
        '    - %e6%9c%aa%e5%88%86%e9%a1%9e',
        '---',
        '',
        `Batch heal body for ${brokenId}.`,
      ].join('\n');
      fs.writeFileSync(fullPath, brokenMarkdown, 'utf8');
      relPaths.push(relPath);

      cache.saveSyncState({
        id: brokenId,
        localFilePath: relPath,
        localHash: calculateHash(brokenMarkdown),
        remoteRev: 'rev_1',
        status: 'published',
        slug: 'batch-heal',
        lastSyncedAt: 1730500000,
      });
    }

    const statusBefore = getWorkspaceStatus(tempDir, cache, 'posts');
    expect(statusBefore.summary.invalid).toBe(2);
    expect(statusBefore.summary.healableInvalid).toBe(2);

    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/_emdash/api/mcp')) {
        return Promise.resolve({
          ok: true,
          text: async () => JSON.stringify({ result: { content: [{ text: '{"items": []}' }] } }),
        });
      }
      if (url.includes('/openapi.json')) {
        return Promise.resolve({ ok: true, json: async () => ({ paths: {} }) });
      }
      if (url.includes('/content/posts?')) {
        const requested = new URL(url);
        const statusParam = requested.searchParams.get('status');
        return Promise.resolve({
          ok: true,
          json: async () => ({
            items:
              statusParam === 'published'
                ? brokenIds.map((brokenId) => ({
                    id: brokenId,
                    slug: 'batch-heal',
                    collection: 'posts',
                    status: 'published',
                    publishedAt: '2026-11-07T00:00:00.000Z',
                    _rev: 'rev_1',
                    data: { title: 'Batch Heal', body: `Batch heal body for ${brokenId}.` },
                  }))
                : [],
          }),
        });
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    const batchResult = await pullBatch({
      collection: 'posts',
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'test-token',
      limit: 100,
      status: 'all',
      concurrency: 2,
      // This test asserts healing costs only the article-list request; skip the default-ON local-first media
      // walk and taxonomy sync so its "Unexpected fetch" guard still isolates the heal path.
      mediaSync: false,
      postsOnly: true,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(batchResult.total).toBe(2);
    expect(batchResult.skipped).toBe(0);

    // Only the bylines sync, batch-limit probe, and paginated article-list requests happened;
    // no per-article/terms fetches were issued for the 2 healed articles
    expect(mockFetch).toHaveBeenCalledTimes(4);
    const requestedUrls = mockFetch.mock.calls.map((call) => String(call[0]));
    expect(requestedUrls.filter((u) => u.includes('/content/posts?'))).toHaveLength(2);
    expect(requestedUrls.filter((u) => u.includes('/_emdash/api/mcp'))).toHaveLength(1);
    expect(requestedUrls.filter((u) => u.includes('/openapi.json'))).toHaveLength(1);

    for (const [index, brokenId] of brokenIds.entries()) {
      const healedContent = fs.readFileSync(path.join(tempDir, relPaths[index]), 'utf8');
      expect(healedContent).toContain('    - 未分類');
      expect(parseMarkdown(healedContent).body.trim()).toBe(`Batch heal body for ${brokenId}.`);
      expect(cache.getSyncState(brokenId)!.localHash).toBe(calculateHash(healedContent));
    }

    const statusAfter = getWorkspaceStatus(tempDir, cache, 'posts');
    expect(statusAfter.summary.invalid).toBe(0);
    // Fast heal is a pure syntax re-quote: the file stays tracked against its own repaired hash,
    // so it reports synced (no phantom "modified") and a bare push remains safely blocked.
    expect(statusAfter.summary.synced).toBe(2);
    expect(statusAfter.summary.modified).toBe(0);
  });

  it('pullBatch mirrors only the assets referenced by pulled article bodies, reusing the library walk', async () => {
    // Local-first media mirroring is default-ON. A body carries a canonical storageKey URL; after the
    // article lands, Emit walks the library once (JSON) and downloads exactly that asset — never the whole
    // library, and never a per-asset id fetch. localMediaRefs then spells it as an article-relative mirror.
    const articleId = '01M6MEDIAREFARTICLEAAAAAAAA1';
    // A migrated body bakes a ULID-bearing R2 storageKey into the canonical file route. collectArticleStorageKeys
    // harvests exactly this shape, so the mirror stage can resolve and download it.
    const storageKey = '01M67STRGKEYX0000000123456.jpg';

    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/_emdash/api/mcp')) {
        return {
          ok: true,
          text: async () => JSON.stringify({ result: { content: [{ text: '{"items": []}' }] } }),
        };
      }
      if (url.includes('/openapi.json')) {
        return { ok: true, status: 200, json: async () => ({ paths: {} }) };
      }
      if (url.includes('/content/posts?')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              {
                id: articleId,
                slug: 'media-ref',
                collection: 'posts',
                status: 'draft',
                title: 'Media Ref',
                _rev: '1',
                data: {
                  title: 'Media Ref',
                  body: `Intro paragraph.\n\n![hero](/_emdash/api/media/file/${storageKey})\n`,
                },
              },
            ],
          }),
        };
      }
      if (url.includes('/_emdash/api/media?')) {
        // The lightweight library walk: JSON records only, carrying the metadata a mirror needs.
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              totalCount: 1,
              items: [
                {
                  id: '01M6WALKEDRECORDAAAAAAAAAA01',
                  filename: 'referenced-photo.jpg',
                  mimeType: 'image/jpeg',
                  size: 5,
                  storageKey,
                  url: `/_emdash/api/media/file/${storageKey}`,
                },
              ],
            },
          }),
        };
      }
      if (url.includes(`/_emdash/api/media/file/${storageKey}`)) {
        const buf = Buffer.from('photo');
        return { ok: true, status: 200, arrayBuffer: async () => buf.buffer };
      }
      // Any per-asset id lookup would mean the mirror stage re-fetched instead of reusing the walk.
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    const batchResult = await pullBatch({
      collection: 'posts',
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'test-token',
      limit: 100,
      status: 'draft',
      concurrency: 2,
      localMediaRefs: true,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(batchResult.total).toBe(1);
    expect(batchResult.media).toBeDefined();
    expect(batchResult.media?.walkedCount).toBe(1);
    expect(batchResult.media?.downloaded).toBe(1);
    expect(batchResult.media?.mirroredStorageKeys).toEqual([storageKey]);
    expect(batchResult.media?.orphanStorageKeys).toEqual([]);

    // The binary mirror exists under the storageKey-derived stem (never the record id).
    const mediaFiles = fs.readdirSync(path.join(tempDir, 'media'));
    expect(mediaFiles).toContain('01M67STRGKEYX0000000123456.jpg');

    // No per-asset id lookup was paid: only bylines probe, openapi, article list, library walk, binary GET.
    const requestedUrls = mockFetch.mock.calls.map((call) => String(call[0]));
    expect(requestedUrls.filter((u) => /\/_emdash\/api\/media\//.test(u))).toHaveLength(1);

    // With localMediaRefs ON and the mirror present, the body is spelled as an article-relative reference.
    const articlePath = batchResult.items.find((r) => r.id === articleId)!.filePath;
    const diskBody = fs.readFileSync(path.join(tempDir, articlePath), 'utf8');
    expect(diskBody).toContain('![hero](../../../../media/01M67STRGKEYX0000000123456.jpg)');
  });

  it('pullBatch with mediaSync disabled skips the library walk and downloads nothing', async () => {
    const articleId = '01M6NOMEDIARTICLEAAAAAAAAAA1';
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/_emdash/api/mcp')) {
        return {
          ok: true,
          text: async () => JSON.stringify({ result: { content: [{ text: '{"items": []}' }] } }),
        };
      }
      if (url.includes('/openapi.json')) {
        return { ok: true, status: 200, json: async () => ({ paths: {} }) };
      }
      if (url.includes('/content/posts?')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              {
                id: articleId,
                slug: 'no-media',
                collection: 'posts',
                status: 'draft',
                title: 'No Media',
                _rev: '1',
                data: {
                  title: 'No Media',
                  body: '![hero](/_emdash/api/media/file/uploads/2026/skip-me.jpg)\n',
                },
              },
            ],
          }),
        };
      }
      if (url.includes('/_emdash/api/media')) {
        return Promise.reject(
          new Error(`Media walk should not run when mediaSync is disabled: ${url}`),
        );
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    const batchResult = await pullBatch({
      collection: 'posts',
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'test-token',
      limit: 100,
      status: 'draft',
      concurrency: 2,
      mediaSync: false,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(batchResult.media).toBeUndefined();
    const requestedUrls = mockFetch.mock.calls.map((call) => String(call[0]));
    expect(requestedUrls.filter((u) => u.includes('/_emdash/api/media'))).toHaveLength(0);
  });

  it('pushArticle reports previousId and previousFilePath when initial POST assigns a new server ULID', async () => {
    const provisionalId = '01M60000000000000000000001';
    const assignedServerId = '01M6SERVERASSIGNEDULID9999';
    const fm: Frontmatter = {
      id: provisionalId,
      slug: 'new-post-ulid-swap',
      title: 'New Post ULID Swap',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    const relPath = `content/posts/ja/draft/20261108_${provisionalId}-New-Post-ULID-Swap.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, serializeMarkdown(fm, 'Initial draft body.'), 'utf8');

    const mockFetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && !url.includes('/terms/')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            data: {
              id: assignedServerId,
              slug: 'new-post-ulid-swap',
              createdAt: '2026-11-08T00:00:00.000Z',
              _rev: '1',
            },
          }),
        });
      }
      if (url.includes('/bylines')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ data: { bylines: [] } }),
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });

    const res = await pushArticle(relPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    expect(res.id).toBe(assignedServerId);
    expect(res.previousId).toBe(provisionalId);
    expect(res.previousFilePath).toBe(relPath);
    expect(res.filePath).toBe(
      `content/posts/ja/draft/20261108_${assignedServerId}-New-Post-ULID-Swap.md`,
    );
  });

  it('pushArticle reports specific suggestion when initial POST fails with 422 SLUG_CONFLICT', async () => {
    const provisionalId = '01M60000000000000000000002';
    const fm: Frontmatter = {
      id: provisionalId,
      slug: 'slug-conflict-test',
      title: 'Slug Conflict Test',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    const relPath = `content/posts/ja/draft/20261108_${provisionalId}-Slug-Conflict-Test.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, serializeMarkdown(fm, 'Conflict draft body.'), 'utf8');

    const mockFetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return Promise.resolve({
          ok: false,
          status: 422,
          statusText: 'Unprocessable Entity',
          text: async () =>
            JSON.stringify({
              error: {
                code: 'SLUG_CONFLICT',
                message: "Slug 'slug-conflict-test' already exists in collection 'posts'",
                details: { slug: 'slug-conflict-test' },
              },
            }),
        });
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    await expect(
      pushArticle(relPath, {
        ...options,
        workspaceRoot: tempDir,
        cache,
        fetchFn: mockFetch as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      code: 'PUSH_CREATE_FAILED',
      status: 422,
      suggestion: expect.stringContaining(
        'An article with slug "slug-conflict-test" already exists on remote.',
      ),
    });
  });

  it('pushArticle keeps the generic suggestion when POST fails with an explicit non-conflict code that mentions slug', async () => {
    const provisionalId = '01M60000000000000000000003';
    const fm: Frontmatter = {
      id: provisionalId,
      slug: 'bad-slug-format',
      title: 'Bad Slug Format',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    const relPath = `content/posts/ja/draft/20261108_${provisionalId}-Bad-Slug-Format.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, serializeMarkdown(fm, 'Bad slug draft body.'), 'utf8');

    // A slug *format* complaint carries an explicit VALIDATION_ERROR code: it must never be
    // reported as a collision, or the guidance would send the agent down the wrong path.
    const mockFetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return Promise.resolve({
          ok: false,
          status: 422,
          statusText: 'Unprocessable Entity',
          text: async () =>
            JSON.stringify({
              error: { code: 'VALIDATION_ERROR', message: 'slug must be lowercase ascii' },
            }),
        });
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    await expect(
      pushArticle(relPath, {
        ...options,
        workspaceRoot: tempDir,
        cache,
        fetchFn: mockFetch as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      code: 'PUSH_CREATE_FAILED',
      status: 422,
      suggestion:
        'Check if an article with this slug already exists or if token has create permissions.',
    });
  });

  it('pushArticle treats a body-less 409 on create as contention, not a slug conflict', async () => {
    const provisionalId = '01M60000000000000000000004';
    const fm: Frontmatter = {
      id: provisionalId,
      slug: 'locked-create-attempt',
      title: 'Locked Create Attempt',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    const relPath = `content/posts/ja/draft/20261108_${provisionalId}-Locked-Create-Attempt.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, serializeMarkdown(fm, 'Contended draft body.'), 'utf8');

    const mockFetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return Promise.resolve({
          ok: false,
          status: 409,
          statusText: 'Conflict',
          text: async () => '',
        });
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    await expect(
      pushArticle(relPath, {
        ...options,
        workspaceRoot: tempDir,
        cache,
        fetchFn: mockFetch as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      code: 'PUSH_CREATE_FAILED',
      status: 409,
      suggestion:
        'Check if an article with this slug already exists or if token has create permissions.',
    });
  });

  it('pushArticle still detects a slug conflict from message text when the server sends no structured code', async () => {
    const provisionalId = '01M60000000000000000000005';
    const fm: Frontmatter = {
      id: provisionalId,
      slug: 'legacy-server-conflict',
      title: 'Legacy Server Conflict',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    const relPath = `content/posts/ja/draft/20261108_${provisionalId}-Legacy-Server-Conflict.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, serializeMarkdown(fm, 'Legacy conflict draft body.'), 'utf8');

    // EmDash builds that predate `SLUG_CONFLICT` return a plain 422 with only message text.
    const mockFetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return Promise.resolve({
          ok: false,
          status: 422,
          statusText: 'Unprocessable Entity',
          text: async () =>
            JSON.stringify({ message: "Slug 'legacy-server-conflict' already exists" }),
        });
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    await expect(
      pushArticle(relPath, {
        ...options,
        workspaceRoot: tempDir,
        cache,
        fetchFn: mockFetch as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      code: 'PUSH_CREATE_FAILED',
      status: 422,
      suggestion: expect.stringContaining(
        'An article with slug "legacy-server-conflict" already exists on remote.',
      ),
    });
  });

  it('pullArticle repairs an uncached invalid file and cleans up stale duplicate filenames for the same ULID', async () => {
    const uncachedId = '01M67N0TNFS6F3PJX4T96NKPKT';
    // Uncached legacy file with lowercased title slug and 20190405_ prefix (no entry in sync_state)
    const oldBrokenRelPath = `content/posts/ja/published/20190405_${uncachedId}-old-post.md`;
    const oldBrokenFullPath = path.join(tempDir, oldBrokenRelPath);
    fs.mkdirSync(path.dirname(oldBrokenFullPath), { recursive: true });
    fs.writeFileSync(
      oldBrokenFullPath,
      [
        '---',
        `id: ${uncachedId}`,
        'slug: old-post',
        'title: "Old Post"',
        'collection: posts',
        'status: published',
        'locale: ja',
        'taxonomies:',
        '  categories:',
        '    - %e6%9c%aa%e5%88%86%e9%a1%9e',
        '---',
        '',
        'Old post body.',
      ].join('\n'),
      'utf8',
    );

    const statusBefore = getWorkspaceStatus(tempDir, cache, 'posts');
    expect(statusBefore.summary.invalid).toBe(1);
    expect(statusBefore.items[0].cached).toBe(false);

    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (url.endsWith(`/content/posts/${uncachedId}`)) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            id: uncachedId,
            slug: 'old-post',
            collection: 'posts',
            status: 'published',
            _rev: 'rev_1',
            data: {
              title: 'Repaired Old Post',
              body: 'Old post body.',
            },
          }),
        });
      }
      if (url.includes('/terms/category')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            data: { terms: [{ id: '01M6CAT1', slug: '%e6%9c%aa%e5%88%86%e9%a1%9e' }] },
          }),
        });
      }
      if (url.includes('/terms/tag')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ data: { terms: [] } }),
        });
      }
      if (url.includes('/bylines')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ data: { bylines: [] } }),
        });
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    // Repair via single-article pull (emit pull <ULID>)
    const res = await pullArticle('posts', uncachedId, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    // Preserves 20190405_ prefix from existing disk file and writes canonical title filename
    expect(res.filePath).toBe(
      `content/posts/ja/published/20190405_${uncachedId}-Repaired-Old-Post.md`,
    );
    // Old broken file ("-old-post.md") is removed so no duplicate remains
    expect(fs.existsSync(oldBrokenFullPath)).toBe(false);
    expect(fs.existsSync(path.join(tempDir, res.filePath))).toBe(true);
    expect(fs.readdirSync(path.join(tempDir, 'content/posts/ja/published'))).toEqual([
      `20190405_${uncachedId}-Repaired-Old-Post.md`,
    ]);

    const statusAfter = getWorkspaceStatus(tempDir, cache, 'posts');
    expect(statusAfter.summary.total).toBe(1);
    expect(statusAfter.summary.synced).toBe(1);
    expect(statusAfter.summary.invalid).toBe(0);
  });

  it('pullArticle performs non-destructive frontmatter heal on local files with unpushed edits, preserving local body', async () => {
    const articleId = '01M6TESTHEALBODY0000000000';
    const relPath = `content/posts/ja/draft/20261108_${articleId}-Heal-Test.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    const brokenLocalContent = [
      '---',
      `id: ${articleId}`,
      'slug: heal-test',
      'title: "Heal Test"',
      'status: draft',
      'taxonomies:',
      '  categories:',
      '    - %e6%9c%aa%e5%88%86%e9%a1%9e', // unquoted %
      '---',
      '',
      'Valuable local modifications that have not been pushed.',
    ].join('\n');

    fs.writeFileSync(fullPath, brokenLocalContent, 'utf8');

    // Baseline cache exists with matching remoteRev
    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: 'baseline_different_hash',
      remoteRev: 'rev_1',
      status: 'draft',
      slug: 'heal-test',
      lastSyncedAt: Math.floor(Date.now() / 1000),
    });

    const statusBefore = getWorkspaceStatus(tempDir, cache, 'posts');
    expect(statusBefore.summary.invalid).toBe(1);

    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/terms/category')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            data: { terms: [{ id: '01CAT', slug: '%e6%9c%aa%e5%88%86%e9%a1%9e' }] },
          }),
        });
      }
      if (url.includes('/terms/tag')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            data: { terms: [{ id: '01TAG', slug: 'travel' }] },
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ data: {} }),
      });
    });

    const res = await pullArticle('posts', articleId, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      rawItem: {
        id: articleId,
        slug: 'heal-test',
        status: 'draft',
        _rev: 'rev_1',
        data: { title: 'Heal Test' },
      },
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.updated).toBe(true);
    expect(res.healed).toBe(true);
    expect(res.meaningChanged).toBe(false);

    // The file on disk now has valid frontmatter AND strictly preserves the local body
    const diskContentAfter = fs.readFileSync(fullPath, 'utf8');
    expect(diskContentAfter).toContain('    - "%e6%9c%aa%e5%88%86%e9%a1%9e"');
    expect(diskContentAfter).toContain('Valuable local modifications that have not been pushed.');

    const parsed = parseMarkdown(diskContentAfter);
    expect(parsed.frontmatter.taxonomies?.categories).toEqual(['%e6%9c%aa%e5%88%86%e9%a1%9e']);
    expect(parsed.body.trim()).toBe('Valuable local modifications that have not been pushed.');

    // Base snapshot contains remote taxonomy assignments (NEW-1)
    const baseSnapshot = cache.getBaseSnapshot(articleId);
    expect(baseSnapshot).not.toBeNull();
    const baseFm = JSON.parse(baseSnapshot!.frontmatterYaml);
    expect(baseFm.taxonomies?.categories).toEqual(['%e6%9c%aa%e5%88%86%e9%a1%9e']);
    expect(baseFm.taxonomies?.tags).toEqual(['travel']);

    const statusAfter = getWorkspaceStatus(tempDir, cache, 'posts');
    expect(statusAfter.summary.invalid).toBe(0);
    expect(statusAfter.summary.modified).toBe(1); // correctly identified as modified local edits!

    // Subsequent pull with same rev cleanly preserves local edits without quarantine or false conflict
    const res2 = await pullArticle('posts', articleId, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      rawItem: {
        id: articleId,
        slug: 'heal-test',
        status: 'draft',
        _rev: 'rev_1',
        data: { title: 'Heal Test' },
      },
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(res2.skipped).toBe(true);
    expect(res2.localEditsPreserved).toBe(true);
    expect(res2.quarantined).toBeUndefined();
  });

  it('pullArticle performs non-destructive frontmatter heal on single-article pull fetched via HTTP (D5)', async () => {
    const singleHealId = '01M67SINGLEHEAL00000000001';
    const relPath = `content/posts/ja/draft/20261109_${singleHealId}-Single-Heal.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    // Local file with unquoted percent-encoded category and unpushed body edits
    const brokenContent = [
      '---',
      `id: ${singleHealId}`,
      'slug: single-heal',
      'title: "Single Heal"',
      'status: draft',
      'taxonomies:',
      '  categories:',
      '    - %e6%9c%aa%e5%88%86%e9%a1%9e',
      '---',
      '',
      'Unique local body edits that must be preserved.',
    ].join('\n');
    fs.writeFileSync(fullPath, brokenContent, 'utf8');

    cache.saveSyncState({
      id: singleHealId,
      localFilePath: relPath,
      localHash: 'baseline_hash_orig',
      remoteRev: 'rev_remote_1',
      status: 'draft',
      slug: 'single-heal',
      lastSyncedAt: Math.floor(Date.now() / 1000),
    });

    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes(`/posts/${singleHealId}`)) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            id: singleHealId,
            slug: 'single-heal',
            collection: 'posts',
            status: 'draft',
            locale: 'ja',
            _rev: 'rev_remote_1',
            data: { title: 'Single Heal', body: 'Remote body content' },
          }),
        });
      }
      if (url.includes(`/terms/category`)) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            data: { terms: [{ id: 'cat1', slug: '%e6%9c%aa%e5%88%86%e9%a1%9e' }] },
          }),
        });
      }
      if (url.includes(`/terms/tag`)) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ data: { terms: [] } }),
        });
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    // Invoke pullArticle WITHOUT rawItem (simulates `emit pull <id>`)
    const res = await pullArticle('posts', singleHealId, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.healed).toBe(true);
    expect(res.updated).toBe(true);
    expect(res.quarantined).toBeUndefined();

    // Verify local body was preserved
    const diskContentAfter = fs.readFileSync(fullPath, 'utf8');
    expect(diskContentAfter).toContain('Unique local body edits that must be preserved.');
    expect(diskContentAfter).toContain('"%e6%9c%aa%e5%88%86%e9%a1%9e"');
  });

  it('pullArticle falls through to quarantine when frontmatter cannot be leniently healed without altering meaning (M-3)', async () => {
    const unhealableId = '01M6UNHEALABLE00000000000';
    const relPath = `content/posts/ja/draft/20261108_${unhealableId}-Unhealable.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    // Severely corrupted frontmatter (mismatched brackets, invalid syntax) that lenient repair refuses
    const unhealableContent = [
      '---',
      `id: ${unhealableId}`,
      'slug: unhealable-post',
      'title: "Unhealable Post"',
      'status: draft',
      'taxonomies: {[[[corrupted syntax that cannot be healed safely]]]}',
      '---',
      '',
      'Valuable local content that must be rescued in conflicts/.',
    ].join('\n');

    fs.writeFileSync(fullPath, unhealableContent, 'utf8');

    cache.saveSyncState({
      id: unhealableId,
      localFilePath: relPath,
      localHash: 'baseline_hash_1',
      remoteRev: 'rev_1',
      status: 'draft',
      slug: 'unhealable-post',
      lastSyncedAt: Math.floor(Date.now() / 1000),
    });

    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (
        url.includes(`/terms/category`) ||
        url.includes(`/terms/tag`) ||
        url.includes(`/bylines`)
      ) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ data: { terms: [], bylines: [] } }),
        });
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    const res = await pullArticle('posts', unhealableId, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mockFetch as unknown as typeof fetch,
      rawItem: {
        id: unhealableId,
        slug: 'unhealable-post',
        status: 'draft',
        _rev: 'rev_1',
        data: { title: 'Unhealable Post' },
      },
    });

    // Full pull executed with canonical write and quarantine preservation
    expect(res.updated).toBe(true);
    expect(res.quarantined).toBeDefined();
    expect(res.quarantined!.length).toBe(1);
    expect(res.quarantined![0].sourceFilePath).toBe(relPath);

    // Verify rescue copy preserved under content/posts/conflicts/ with valuable unpushed content
    const conflictRel = res.quarantined![0].quarantineFilePath;
    const conflictFull = path.join(tempDir, conflictRel);
    expect(fs.existsSync(conflictFull)).toBe(true);
    expect(fs.readFileSync(conflictFull, 'utf8')).toContain(
      'Valuable local content that must be rescued in conflicts/.',
    );
  });

  it('pullArticle heal maintains correct base snapshot taxonomy terms for subsequent 3-way merge when remote rev advances (NEW-1)', async () => {
    const articleId = '01M67HEAL3WAY0000000000001';
    const relPath = `content/posts/ja/draft/20261108_${articleId}-Heal-3Way.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    // 1. Broken local file with unquoted % category, plus local body edits
    const brokenLocalContent = [
      '---',
      `id: ${articleId}`,
      'slug: heal-3way',
      'title: "Heal 3Way"',
      'status: draft',
      'taxonomies:',
      '  categories:',
      '    - %e6%9c%aa%e5%88%86%e9%a1%9e',
      '---',
      '',
      'Local valuable body edits.',
    ].join('\n');
    fs.writeFileSync(fullPath, brokenLocalContent, 'utf8');

    // Baseline cache exists with matching remoteRev rev_1
    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: 'baseline_different_hash',
      remoteRev: 'rev_1',
      status: 'draft',
      slug: 'heal-3way',
      lastSyncedAt: Math.floor(Date.now() / 1000),
    });

    // Mock fetch for rev_1
    let remoteTags = ['travel'];
    let remoteRev = 'rev_1';
    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/terms/category')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            data: { terms: [{ id: '01CAT', slug: '%e6%9c%aa%e5%88%86%e9%a1%9e' }] },
          }),
        });
      }
      if (url.includes('/terms/tag')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            data: { terms: remoteTags.map((t) => ({ id: `id-${t}`, slug: t })) },
          }),
        });
      }
      if (url.includes(`/posts/${articleId}`)) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            id: articleId,
            slug: 'heal-3way',
            collection: 'posts',
            status: 'draft',
            locale: 'ja',
            _rev: remoteRev,
            data: { title: 'Heal 3Way', body: 'Remote body content' },
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ data: {} }),
      });
    });

    // 1. Heal fast-path runs
    const healRes = await pullArticle('posts', articleId, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      rawItem: {
        id: articleId,
        slug: 'heal-3way',
        collection: 'posts',
        status: 'draft',
        locale: 'ja',
        _rev: 'rev_1',
        data: { title: 'Heal 3Way', body: 'Remote body content' },
      },
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(healRes.healed).toBe(true);

    // Verify base snapshot contains remote taxonomy terms (NEW-1)
    const baseSnapshot = cache.getBaseSnapshot(articleId);
    expect(baseSnapshot).not.toBeNull();
    const baseFm = JSON.parse(baseSnapshot!.frontmatterYaml);
    expect(baseFm.taxonomies?.categories).toEqual(['%e6%9c%aa%e5%88%86%e9%a1%9e']);
    expect(baseFm.taxonomies?.tags).toEqual(['travel']);

    // 2. Perform 3-way merge using baseSnapshot when remote adds a tag
    const localParsed = parseMarkdown(fs.readFileSync(fullPath, 'utf8'));
    const remoteState = {
      frontmatter: {
        ...baseFm,
        taxonomies: {
          categories: ['%e6%9c%aa%e5%88%86%e9%a1%9e'],
          tags: ['travel', 'japan'], // Remote added 'japan'
        },
      },
      body: 'Remote body content',
    };

    const mergeResult = hybrid3WayMerge(
      localParsed,
      {
        frontmatter: baseFm,
        body: baseSnapshot!.bodyMarkdown,
      },
      remoteState,
    );

    expect(mergeResult.hasConflict).toBe(false);
    expect(mergeResult.frontmatter.taxonomies?.categories).toEqual(['%e6%9c%aa%e5%88%86%e9%a1%9e']);
    expect(mergeResult.frontmatter.taxonomies?.tags).toEqual(['travel', 'japan']);
    expect(mergeResult.body.trim()).toBe('Local valuable body edits.');
  });

  it('preserves local unpushed edits across rev formats (Base64 token vs numeric rev)', async () => {
    const articleId = '01M6TESTB64REV000000000001';
    const relPath = 'content/posts/ja/draft/20261109_01M6TESTB64REV000000000001-test.md';
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    // Local content with unpushed edits
    const localContent = `---
id: ${articleId}
slug: test
title: test
collection: posts
status: draft
publishedAt: null
locale: ja
---

My valuable unpushed local edits
`;
    fs.writeFileSync(fullPath, localContent, 'utf8');

    // Simulate previous push or single pull that saved Base64 encoded rev token ("1:...")
    const b64Rev = Buffer.from('1:2026-10-31T00:16:28.950Z').toString('base64');
    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: 'hash-of-original', // differs from localContent hash (unpushed edits)
      remoteRev: b64Rev,
      status: 'draft',
      slug: 'test',
      lastSyncedAt: 1000,
    });
    cache.saveBaseSnapshot({
      id: articleId,
      rev: b64Rev,
      bodyMarkdown: 'Original body',
      frontmatterYaml: JSON.stringify({
        id: articleId,
        slug: 'test',
        title: 'test',
        collection: 'posts',
        status: 'draft',
        locale: 'ja',
      }),
      hash: 'hash-of-original',
      savedAt: 1000,
    });

    // Mock API returning numeric rev ("1")
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/posts?')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              {
                id: articleId,
                slug: 'test',
                status: 'draft',
                title: 'test',
                _rev: '1',
              },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    const res = await pullBatch({
      workspaceRoot: tempDir,
      cache,
      origin: 'https://test.emdash.local',
      token: 'test-token',
      collection: 'posts',
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const itemRes = res.items.find((r) => r.id === articleId);
    expect(itemRes).toBeDefined();
    expect(itemRes?.localEditsPreserved).toBe(true);

    // Verify canonical file still has local edits and conflicts/ is empty
    expect(fs.readFileSync(fullPath, 'utf8')).toBe(localContent);
    const conflictsDir = path.join(tempDir, 'content', 'posts', 'conflicts');
    const conflictFiles = fs.existsSync(conflictsDir) ? fs.readdirSync(conflictsDir) : [];
    expect(conflictFiles).toHaveLength(0);
  });

  it('single pull preserves local unpushed edits when rev is Base64 token on disk and numeric on remote', async () => {
    const articleId = '01M6TESTSNGLPULLB640000001';
    const relPath = 'content/posts/ja/draft/20261109_01M6TESTSNGLPULLB640000001-test.md';
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    const localContent = `---
id: ${articleId}
slug: test
title: test
collection: posts
status: draft
publishedAt: null
locale: ja
---

Valuable local unpushed content for single pull
`;
    fs.writeFileSync(fullPath, localContent, 'utf8');

    const b64Rev = Buffer.from('1:2026-10-31T00:16:28.950Z').toString('base64');
    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: 'hash-of-original',
      remoteRev: b64Rev,
      status: 'draft',
      slug: 'test',
      lastSyncedAt: 1000,
    });
    cache.saveBaseSnapshot({
      id: articleId,
      rev: b64Rev,
      bodyMarkdown: 'Original body',
      frontmatterYaml: JSON.stringify({
        id: articleId,
        slug: 'test',
        title: 'test',
        collection: 'posts',
        status: 'draft',
        locale: 'ja',
      }),
      hash: 'hash-of-original',
      savedAt: 1000,
    });

    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes(`/posts/${articleId}`)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: articleId,
            slug: 'test',
            status: 'draft',
            title: 'test',
            _rev: '1',
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    const res = await pullArticle('posts', articleId, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://test.emdash.local',
      token: 'test-token',
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.localEditsPreserved).toBe(true);
    expect(fs.readFileSync(fullPath, 'utf8')).toBe(localContent);
    const conflictsDir = path.join(tempDir, 'content', 'posts', 'conflicts');
    const conflictFiles = fs.existsSync(conflictsDir) ? fs.readdirSync(conflictsDir) : [];
    expect(conflictFiles).toHaveLength(0);
  });

  it('pushArticle blocks with DELETE_PENDING_ARTICLE when article has delete_pending: 1 unless revive: true is passed', async () => {
    const articleId = '01M6TESTDELPEND00000000001';
    const relPath = `content/posts/ja/draft/20261109_${articleId}-del-pending.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    const content = `---
id: ${articleId}
slug: del-pending
title: Delete Pending
collection: posts
status: draft
publishedAt: null
locale: ja
---

Content
`;
    fs.writeFileSync(fullPath, content, 'utf8');
    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: calculateHash(content),
      remoteRev: '1',
      status: 'draft',
      slug: 'del-pending',
      lastSyncedAt: 1000,
      deletePending: 1,
    });

    // Push without revive or force should be blocked
    try {
      await pushArticle(relPath, {
        workspaceRoot: tempDir,
        cache,
        origin: 'https://test.emdash.local',
        token: 'test-token',
        fetchFn: (async () => ({})) as unknown as typeof fetch,
      });
      expect.fail('Expected DELETE_PENDING_ARTICLE error');
    } catch (err: any) {
      expect(err.code).toBe('DELETE_PENDING_ARTICLE');
      expect(err.message).toMatch(/is marked as delete-pending/);
    }

    // Push with revive: true should pass the guard
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      return {
        ok: true,
        status: 200,
        json: async () => ({ id: articleId, _rev: '2' }),
      };
    });

    const res = await pushArticle(relPath, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://test.emdash.local',
      token: 'test-token',
      revive: true,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    const updatedSync = cache.getSyncState(articleId);
    expect(updatedSync?.deletePending).toBe(0);
  });

  it('pushArticle converts server 400/422 on taxonomy union into TAXONOMY_UNION_REJECTED', async () => {
    const articleId = '01M6TESTUNIONREJ0000000001';
    const relPath = `content/posts/ja/draft/20261109_${articleId}-union-reject.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    const localContent = `---
id: ${articleId}
slug: union-reject
title: Union Reject
collection: posts
status: draft
publishedAt: null
locale: ja
taxonomies:
  categories:
    - news
    - cat-local
---

Shared Body
`;
    fs.writeFileSync(fullPath, localContent, 'utf8');

    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: 'hash-orig',
      remoteRev: '1',
      status: 'draft',
      slug: 'union-reject',
      lastSyncedAt: 1000,
    });
    cache.saveBaseSnapshot({
      id: articleId,
      rev: '1',
      bodyMarkdown: 'Shared Body',
      frontmatterYaml: JSON.stringify({
        id: articleId,
        slug: 'union-reject',
        title: 'Union Reject',
        collection: 'posts',
        status: 'draft',
        locale: 'ja',
        taxonomies: { categories: ['news'] },
      }),
      hash: 'hash-orig',
      savedAt: 1000,
    });

    // Mock API: PUT initially returns 409 conflict
    // GET returns remote with different category (e.g. ['tech'])
    // Retried PUT returns 422 (e.g. single category limit)
    let putAttempts = 0;
    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        putAttempts++;
        return {
          ok: false,
          status: 422,
          statusText: 'Unprocessable Entity',
          text: async () => 'Only one category allowed per post',
          json: async () => ({ message: 'Only one category allowed per post' }),
        };
      }
      if (url.includes(`/content/posts/${articleId}`) && !url.includes('/terms/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: articleId,
            slug: 'union-reject',
            status: 'draft',
            title: 'Union Reject',
            _rev: '2',
            data: { title: 'Union Reject', body: 'Shared Body' },
          }),
        };
      }
      if (url.includes(`/terms/category`)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { terms: [{ id: 'cat2', slug: 'tech' }] },
          }),
        };
      }
      if (url.includes(`/terms/tag`)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { terms: [] },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    await expect(
      pushArticle(relPath, {
        workspaceRoot: tempDir,
        cache,
        origin: 'https://test.emdash.local',
        token: 'test-token',
        fetchFn: mockFetch as unknown as typeof fetch,
      }),
    ).rejects.toThrowError(/Remote server rejected the merged taxonomy union/);
  });

  it('R1: detects out-of-band remote taxonomy changes before PUT, synthesizes 409, and merges cleanly', async () => {
    const articleId = '01M6TESTAUDIT0000000000001';
    const relPath = `content/posts/ja/draft/20261109_${articleId}-audit-diverge.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    const localContent = `---
id: ${articleId}
slug: audit-diverge
title: Audit Diverge
collection: posts
status: draft
publishedAt: null
locale: ja
taxonomies:
  categories:
    - news
    - local-cat
---

Audit body
`;
    fs.writeFileSync(fullPath, localContent, 'utf8');

    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: 'hash-orig',
      remoteRev: '1',
      status: 'draft',
      slug: 'audit-diverge',
      lastSyncedAt: 1000,
      remoteTaxonomyHash: computeTaxonomyHash(['news'], []),
    });
    cache.saveBaseSnapshot({
      id: articleId,
      rev: '1',
      bodyMarkdown: 'Audit body',
      frontmatterYaml: JSON.stringify({
        id: articleId,
        slug: 'audit-diverge',
        title: 'Audit Diverge',
        collection: 'posts',
        status: 'draft',
        locale: 'ja',
        taxonomies: { categories: ['news'] },
      }),
      hash: 'hash-orig',
      savedAt: 1000,
    });

    let putPayloadCaptured: Record<string, unknown> | null = null;
    let termsGetCalled = false;

    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/terms/category') && method === 'GET') {
        termsGetCalled = true;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { terms: [{ id: 'cat-remote', slug: 'remote-cat' }] },
          }),
        };
      }
      if (url.includes('/terms/tag') && method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { terms: [] } }),
        };
      }
      if (url.includes(`/content/posts/${articleId}`) && method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: articleId,
            slug: 'audit-diverge',
            status: 'draft',
            title: 'Audit Diverge',
            _rev: '1',
            data: { title: 'Audit Diverge', body: 'Audit body' },
          }),
        };
      }
      if (method === 'PUT') {
        putPayloadCaptured = JSON.parse(String(init?.body || '{}'));
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: articleId, _rev: '2' }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    const res = await pushArticle(relPath, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://test.emdash.local',
      token: 'test-token',
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    expect(termsGetCalled).toBe(true);
    expect(putPayloadCaptured).not.toBeNull();
    const updatedBase = cache.getBaseSnapshot(articleId);
    expect(updatedBase).not.toBeNull();
    const baseFm = JSON.parse(updatedBase!.frontmatterYaml);
    expect(baseFm.taxonomies.categories).toContain('local-cat');
    expect(baseFm.taxonomies.categories).toContain('remote-cat');
  });

  it('R1: skips pre-PUT taxonomy audit when noTaxonomyAudit is passed', async () => {
    const articleId = '01M6TESTNOAUDIT00000000001';
    const relPath = `content/posts/ja/draft/20261109_${articleId}-no-audit.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    const localContent = `---
id: ${articleId}
slug: no-audit
title: No Audit
collection: posts
status: draft
publishedAt: null
locale: ja
taxonomies:
  categories:
    - news
---

No audit body
`;
    fs.writeFileSync(fullPath, localContent, 'utf8');

    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: 'hash-orig',
      remoteRev: '1',
      status: 'draft',
      slug: 'no-audit',
      lastSyncedAt: 1000,
      remoteTaxonomyHash: computeTaxonomyHash(['news'], []),
    });
    cache.saveBaseSnapshot({
      id: articleId,
      rev: '1',
      bodyMarkdown: 'No audit body',
      frontmatterYaml: JSON.stringify({
        id: articleId,
        slug: 'no-audit',
        title: 'No Audit',
        collection: 'posts',
        status: 'draft',
        locale: 'ja',
        taxonomies: { categories: ['news'] },
      }),
      hash: 'hash-orig',
      savedAt: 1000,
    });

    let termsGetCalled = false;
    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/terms/') && method === 'GET') {
        termsGetCalled = true;
      }
      if (method === 'PUT') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: articleId, _rev: '2' }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    const res = await pushArticle(relPath, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://test.emdash.local',
      token: 'test-token',
      noTaxonomyAudit: true,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    expect(termsGetCalled).toBe(false);
  });

  it('R2: handles taxonomy update partial failure, sets taxonomyApplyPending = 1, reverts baseline taxonomy, and enforces Guard G17 until bypassed', async () => {
    const articleId = '01M6TESTPARTIAL00000000001';
    const relPath = `content/posts/ja/draft/20261109_${articleId}-partial.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    const localContent = `---
id: ${articleId}
slug: partial
title: partial
collection: posts
status: draft
publishedAt: null
locale: ja
taxonomies:
  categories:
    - news-new
---

Partial body
`;
    fs.writeFileSync(fullPath, localContent, 'utf8');

    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: 'hash-orig',
      remoteRev: '1',
      status: 'draft',
      slug: 'partial',
      lastSyncedAt: 1000,
      conflictPending: 0,
      remoteTaxonomyHash: computeTaxonomyHash(['news-old'], []),
    });
    cache.saveBaseSnapshot({
      id: articleId,
      rev: '1',
      bodyMarkdown: 'Partial body',
      frontmatterYaml: JSON.stringify({
        id: articleId,
        slug: 'partial',
        title: 'partial',
        collection: 'posts',
        status: 'draft',
        locale: 'ja',
        taxonomies: { categories: ['news-old'] },
      }),
      hash: 'hash-orig',
      savedAt: 1000,
    });

    // Mock where article PUT succeeds (200), but POST /terms/category fails (500)
    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/terms/category') && method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { terms: [{ id: 'cat-old', slug: 'news-old' }] },
          }),
        };
      }
      if (url.includes('/terms/tag') && method === 'GET') {
        return { ok: true, status: 200, json: async () => ({ data: { terms: [] } }) };
      }
      if (method === 'PUT') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: articleId, _rev: '2' }),
        };
      }
      if (url.includes('/terms/category') && method === 'POST') {
        return {
          ok: false,
          status: 500,
          statusText: 'Internal Server Error',
          text: async () => 'DB connection lost',
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    // Initial push must throw TAXONOMY_UPDATE_FAILED
    await expect(
      pushArticle(relPath, {
        workspaceRoot: tempDir,
        cache,
        origin: 'https://test.emdash.local',
        token: 'test-token',
        fetchFn: mockFetch as unknown as typeof fetch,
      }),
    ).rejects.toThrowError(/Failed to update category terms on remote/);

    // Verify sync_state recorded taxonomy_apply_pending = 1
    const syncState = cache.getSyncState(articleId);
    expect(syncState?.taxonomyApplyPending).toBe(1);

    // Verify baseline snapshot taxonomies rolled back to news-old
    const baseSnap = cache.getBaseSnapshot(articleId);
    expect(baseSnap).not.toBeNull();
    const baseFm = JSON.parse(baseSnap!.frontmatterYaml);
    expect(baseFm.taxonomies.categories).toEqual(['news-old']);

    // Next bare push must be blocked by Guard G17
    try {
      await pushArticle(syncState!.localFilePath, {
        workspaceRoot: tempDir,
        cache,
        origin: 'https://test.emdash.local',
        token: 'test-token',
        fetchFn: mockFetch as unknown as typeof fetch,
      });
      expect.fail('Expected TAXONOMY_APPLY_PENDING error');
    } catch (err: any) {
      expect(err.code).toBe('TAXONOMY_APPLY_PENDING');
      expect(err.message).toMatch(
        /has an unconfirmed taxonomy assignment from a previous failed update/,
      );
    }

    // Push with allowUnappliedTaxonomies = true bypasses Guard G17
    // Mock fetch for successful retry
    const mockFetchRetry = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'PUT') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: articleId, _rev: '3' }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    const resBypass = await pushArticle(syncState!.localFilePath, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://test.emdash.local',
      token: 'test-token',
      allowUnappliedTaxonomies: true,
      noTaxonomyAudit: true,
      fetchFn: mockFetchRetry as unknown as typeof fetch,
    });

    expect(resBypass.success).toBe(true);
    expect(cache.getSyncState(articleId)?.taxonomyApplyPending).toBe(0);
  });

  // --- v0.1.14 Specific Test Cases (R1, R2, R3) ---

  it('T1-1 & T1-2: pushArticle honors resolveTaxonomy local and remote during 409 conflict', async () => {
    const articleId = '01M6TESTSTRAT0000000000001';
    const relPath = `content/posts/ja/draft/20261109_${articleId}-strategy.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    // Local content: categories: [local-cat]
    const localContent = `---
id: ${articleId}
slug: strat-test
title: Strategy Test
collection: posts
status: draft
publishedAt: null
locale: ja
taxonomies:
  categories:
    - local-cat
---

Local body
`;
    fs.writeFileSync(fullPath, localContent, 'utf8');

    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: calculateHash(localContent),
      remoteRev: '1',
      status: 'draft',
      slug: 'strat-test',
      lastSyncedAt: 1700000000,
    });
    cache.saveBaseSnapshot({
      id: articleId,
      rev: '1',
      frontmatterYaml: JSON.stringify({
        id: articleId,
        slug: 'strat-test',
        title: 'Strategy Test',
        collection: 'posts',
        status: 'draft',
        taxonomies: { categories: ['base-cat'] },
      }),
      bodyMarkdown: 'Base body\n',
      hash: calculateHash(localContent),
      savedAt: 1700000000,
    });

    let putCount = 0;

    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'PUT') {
        putCount++;
        if (putCount === 1) {
          // Trigger 409 conflict on first PUT
          return {
            ok: false,
            status: 409,
            statusText: 'Conflict',
            json: async () => ({ error: 'Revision conflict' }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: articleId, _rev: '2' }),
        };
      }
      if (
        method === 'GET' &&
        url.includes(`/content/posts/${articleId}`) &&
        !url.includes('/terms/')
      ) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: articleId,
            slug: 'strat-test',
            status: 'draft',
            title: 'Strategy Test',
            _rev: 'remote-rev',
            data: {
              title: 'Strategy Test',
              body: 'Base body\n',
              categories: [{ id: 'cat-remote', slug: 'remote-cat' }],
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    const res = await pushArticle(relPath, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://test.emdash.local',
      token: 'test-token',
      resolveTaxonomy: 'local',
      noTaxonomyAudit: true,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    const updatedBase = cache.getBaseSnapshot(articleId);
    expect(updatedBase).not.toBeNull();
    const baseFm = JSON.parse(updatedBase!.frontmatterYaml);
    // With resolveTaxonomy: 'local', only local-cat is in base snapshot categories
    expect(baseFm.taxonomies.categories).toEqual(['local-cat']);
  });

  it('T1-5: TAXONOMY_UNION_REJECTED provides strategy-tailored guidance when strategy is used', async () => {
    const articleId = '01M6TESTSTRATREJ0000000001';
    const relPath = `content/posts/ja/draft/20261109_${articleId}-strategy-rej.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    const localContent = `---
id: ${articleId}
slug: strat-rej
title: Strategy Rejection
collection: posts
status: draft
publishedAt: null
locale: ja
taxonomies:
  categories:
    - local-cat
---

Body
`;
    fs.writeFileSync(fullPath, localContent, 'utf8');

    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: calculateHash(localContent),
      remoteRev: '1',
      status: 'draft',
      slug: 'strat-rej',
      lastSyncedAt: 1700000000,
    });
    cache.saveBaseSnapshot({
      id: articleId,
      rev: '1',
      frontmatterYaml: JSON.stringify({
        id: articleId,
        slug: 'strat-rej',
        title: 'Strategy Rejection',
        collection: 'posts',
        status: 'draft',
        taxonomies: { categories: ['base-cat'] },
      }),
      bodyMarkdown: 'Base body\n',
      hash: calculateHash(localContent),
      savedAt: 1700000000,
    });

    let putCount = 0;
    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'PUT') {
        putCount++;
        if (putCount === 1) {
          return { ok: false, status: 409, statusText: 'Conflict', json: async () => ({}) };
        }
        // Server rejects with 422
        return {
          ok: false,
          status: 422,
          statusText: 'Unprocessable Entity',
          text: async () => 'Constraint error',
        };
      }
      if (
        method === 'GET' &&
        url.includes(`/content/posts/${articleId}`) &&
        !url.includes('/terms/')
      ) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: articleId,
            slug: 'strat-rej',
            status: 'draft',
            title: 'Strategy Rejection',
            _rev: 'remote-rev',
            data: {
              title: 'Strategy Rejection',
              body: 'Base body\n',
            },
          }),
        };
      }
      if (method === 'GET' && url.includes('/terms/category')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { terms: [{ id: 'cat-remote', slug: 'remote-cat' }] },
          }),
        };
      }
      if (method === 'GET' && url.includes('/terms/tag')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { terms: [] },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    try {
      await pushArticle(relPath, {
        workspaceRoot: tempDir,
        cache,
        origin: 'https://test.emdash.local',
        token: 'test-token',
        resolveTaxonomy: 'local',
        noTaxonomyAudit: true,
        fetchFn: mockFetch as unknown as typeof fetch,
      });
      expect.fail('Expected TAXONOMY_UNION_REJECTED error');
    } catch (err: any) {
      expect(err.code).toBe('TAXONOMY_UNION_REJECTED');
      expect(err.suggestion).toContain(
        'The remote server rejected the taxonomy adopted by your strategy',
      );
    }
  });

  it('T1-6: explicit resolveTaxonomy bypasses DESTRUCTIVE_TAXONOMY_WIPE guard', async () => {
    const articleId = '01M6TESTWIPESTRAT000000001';
    const relPath = `content/posts/ja/draft/20261109_${articleId}-wipe-strat.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    // Local content with empty categories
    const localContent = `---
id: ${articleId}
slug: wipe-strat
title: Wipe Strategy
collection: posts
status: draft
publishedAt: null
locale: ja
taxonomies:
  categories: []
---

Body
`;
    fs.writeFileSync(fullPath, localContent, 'utf8');

    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: calculateHash(localContent),
      remoteRev: '1',
      status: 'draft',
      slug: 'wipe-strat',
      lastSyncedAt: 1700000000,
    });
    // Remote has existing categories
    cache.saveBaseSnapshot({
      id: articleId,
      rev: '1',
      frontmatterYaml: JSON.stringify({
        id: articleId,
        slug: 'wipe-strat',
        title: 'Wipe Strategy',
        collection: 'posts',
        status: 'draft',
        taxonomies: { categories: ['cat1', 'cat2'] },
      }),
      bodyMarkdown: 'Body\n',
      hash: calculateHash(localContent),
      savedAt: 1700000000,
    });

    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'PUT') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: articleId, _rev: '2' }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    // Pushing with resolveTaxonomy: 'local' succeeds without DESTRUCTIVE_TAXONOMY_WIPE
    const res = await pushArticle(relPath, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://test.emdash.local',
      token: 'test-token',
      resolveTaxonomy: 'local',
      noTaxonomyAudit: true,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
  });

  it('T2-1: conflict markers trigger UNRESOLVED_CONFLICT_MARKERS (G6) before G15 taxonomy conflict check', async () => {
    const articleId = '01M6TESTG6FIRST00000000001';
    const relPath = `content/posts/ja/draft/20261109_${articleId}-g6-first.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    // File with conflict markers AND taxonomyConflictPending = 1 in cache
    const conflictedContent = `---
id: ${articleId}
slug: g6-first
title: G6 First
collection: posts
status: draft
publishedAt: null
locale: ja
taxonomies:
  categories:
    - news
---

<<<<<<< LOCAL
Local line
=======
Remote line
>>>>>>> REMOTE
`;
    fs.writeFileSync(fullPath, conflictedContent, 'utf8');

    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: calculateHash(conflictedContent),
      remoteRev: '1',
      status: 'draft',
      slug: 'g6-first',
      lastSyncedAt: 1700000000,
      conflictPending: 1,
      bodyConflictPending: 1,
      taxonomyConflictPending: 1,
    });

    try {
      await pushArticle(relPath, {
        workspaceRoot: tempDir,
        cache,
        origin: 'https://test.emdash.local',
        token: 'test-token',
        noTaxonomyAudit: true,
      });
      expect.fail('Expected Preflight PushValidationError');
    } catch (err: any) {
      expect(err.errors).toBeDefined();
      expect(err.errors.some((e: any) => e.code === 'UNRESOLVED_CONFLICT_MARKERS')).toBe(true);
    }
  });

  it('T2-2: manual body marker cleanup allows bare push and clears bodyConflictPending while retaining taxonomyConflictPending', async () => {
    const articleId = '01M6TESTT22CLEAN0000000001';
    const relPath = `content/posts/ja/draft/20261109_${articleId}-t22.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    // Cleaned body (no markers)
    const cleanedContent = `---
id: ${articleId}
slug: t22-clean
title: T22 Clean
collection: posts
status: draft
publishedAt: null
locale: ja
taxonomies:
  categories:
    - news
---

Resolved clean body
`;
    fs.writeFileSync(fullPath, cleanedContent, 'utf8');

    // Initially bodyConflictPending = 1 and taxonomyConflictPending = 0
    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: calculateHash(cleanedContent),
      remoteRev: '1',
      status: 'draft',
      slug: 't22-clean',
      lastSyncedAt: 1700000000,
      conflictPending: 1,
      bodyConflictPending: 1,
      taxonomyConflictPending: 0,
    });

    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'PUT') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: articleId, _rev: '2' }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    const res = await pushArticle(relPath, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://test.emdash.local',
      token: 'test-token',
      noTaxonomyAudit: true,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    const updated = cache.getSyncState(articleId);
    expect(updated?.bodyConflictPending).toBe(0);
    expect(updated?.conflictPending).toBe(0);
  });

  it('T2-4: taxonomy-only conflict triggers G15 TAXONOMY_CONFLICT_PENDING on bare push', async () => {
    const articleId = '01M6TESTT24TAXONLY00000001';
    const relPath = `content/posts/ja/draft/20261109_${articleId}-t24.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    const cleanContent = `---
id: ${articleId}
slug: t24-tax-only
title: T24 Tax Only
collection: posts
status: draft
publishedAt: null
locale: ja
taxonomies:
  categories:
    - news
---

Clean body with no markers
`;
    fs.writeFileSync(fullPath, cleanContent, 'utf8');

    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: calculateHash(cleanContent),
      remoteRev: '1',
      status: 'draft',
      slug: 't24-tax-only',
      lastSyncedAt: 1700000000,
      conflictPending: 1,
      bodyConflictPending: 0,
      taxonomyConflictPending: 1,
    });

    try {
      await pushArticle(relPath, {
        workspaceRoot: tempDir,
        cache,
        origin: 'https://test.emdash.local',
        token: 'test-token',
        noTaxonomyAudit: true,
      });
      expect.fail('Expected TAXONOMY_CONFLICT_PENDING error');
    } catch (err: any) {
      expect(err.code).toBe('TAXONOMY_CONFLICT_PENDING');
    }
  });

  it('T2-composite: composite conflict (body + taxonomy) halts at G15 when markers are clean until resolve-taxonomy is passed', async () => {
    const articleId = '01M6TESTCOMPOSITE000000001';
    const relPath = `content/posts/ja/draft/20261109_${articleId}-composite.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    // Cleaned body (no conflict markers), but taxonomy divergence remains pending
    const cleanContent = `---
id: ${articleId}
slug: composite-test
title: Composite Test
collection: posts
status: draft
publishedAt: null
locale: ja
taxonomies:
  categories:
    - news
---

Clean body after manual marker resolution
`;
    fs.writeFileSync(fullPath, cleanContent, 'utf8');

    // Both body_conflict_pending and taxonomy_conflict_pending are 1
    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: calculateHash(cleanContent),
      remoteRev: '1',
      status: 'draft',
      slug: 'composite-test',
      lastSyncedAt: 1700000000,
      conflictPending: 1,
      bodyConflictPending: 1,
      taxonomyConflictPending: 1,
    });

    // 1. Bare push without resolveTaxonomy must halt at Guard G15 (TAXONOMY_CONFLICT_PENDING)
    try {
      await pushArticle(relPath, {
        workspaceRoot: tempDir,
        cache,
        origin: 'https://test.emdash.local',
        token: 'test-token',
        noTaxonomyAudit: true,
      });
      expect.fail('Expected TAXONOMY_CONFLICT_PENDING error');
    } catch (err: any) {
      expect(err.code).toBe('TAXONOMY_CONFLICT_PENDING');
      expect(err.suggestion).toContain('--resolve-taxonomy');
    }

    // 2. Re-push with resolveTaxonomy: 'local' succeeds and clears both conflict pendings
    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'PUT') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: articleId, _rev: '2' }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    const res = await pushArticle(relPath, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://test.emdash.local',
      token: 'test-token',
      resolveTaxonomy: 'local',
      noTaxonomyAudit: true,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    const updated = cache.getSyncState(articleId);
    expect(updated?.conflictPending).toBe(0);
    expect(updated?.bodyConflictPending).toBe(0);
    expect(updated?.taxonomyConflictPending).toBe(0);
  });

  it('T3-1: initial PUT 404 throws REMOTE_ARTICLE_DELETED with 3 escape suggestions', async () => {
    const articleId = '01M6TESTT31DEL000000000001';
    const relPath = `content/posts/ja/draft/20261109_${articleId}-t31.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    const content = `---
id: ${articleId}
slug: t31-deleted
title: T31 Deleted
collection: posts
status: draft
publishedAt: null
locale: ja
taxonomies: {}
---

Body
`;
    fs.writeFileSync(fullPath, content, 'utf8');

    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: calculateHash(content),
      remoteRev: '1',
      status: 'draft',
      slug: 't31-deleted',
      lastSyncedAt: 1700000000,
    });

    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/lock')) {
        return { ok: true, status: 200, json: async () => ({ success: true }) };
      }
      if (method === 'PUT') {
        return {
          ok: false,
          status: 404,
          statusText: 'Not Found',
          text: async () => 'Article not found',
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    try {
      await pushArticle(relPath, {
        workspaceRoot: tempDir,
        cache,
        origin: 'https://test.emdash.local',
        token: 'test-token',
        noTaxonomyAudit: true,
        fetchFn: mockFetch as unknown as typeof fetch,
      });
      expect.fail('Expected REMOTE_ARTICLE_DELETED error');
    } catch (err: any) {
      expect(err.code).toBe('REMOTE_ARTICLE_DELETED');
      expect(err.status).toBe(404);
      expect(err.suggestion).toContain('emit pull');
      expect(err.suggestion).toContain('emit delete');
      expect(err.suggestion).toContain('emit push');
    }
  });

  it('T3-4 & T3-5: 404 in conflict fetch or retry PUT translates to REMOTE_ARTICLE_DELETED', async () => {
    const articleId = '01M6TESTT34DEL000000000001';
    const relPath = `content/posts/ja/draft/20261109_${articleId}-t34.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    const content = `---
id: ${articleId}
slug: t34-deleted
title: T34 Deleted
collection: posts
status: draft
publishedAt: null
locale: ja
taxonomies: {}
---

Body
`;
    fs.writeFileSync(fullPath, content, 'utf8');

    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: calculateHash(content),
      remoteRev: '1',
      status: 'draft',
      slug: 't34-deleted',
      lastSyncedAt: 1700000000,
    });

    // 1st PUT returns 409, then GET returns 404
    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'PUT') {
        return { ok: false, status: 409, statusText: 'Conflict', json: async () => ({}) };
      }
      if (method === 'GET') {
        return { ok: false, status: 404, statusText: 'Not Found', text: async () => 'Gone' };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    try {
      await pushArticle(relPath, {
        workspaceRoot: tempDir,
        cache,
        origin: 'https://test.emdash.local',
        token: 'test-token',
        noTaxonomyAudit: true,
        fetchFn: mockFetch as unknown as typeof fetch,
      });
      expect.fail('Expected REMOTE_ARTICLE_DELETED error');
    } catch (err: any) {
      expect(err.code).toBe('REMOTE_ARTICLE_DELETED');
    }
  });

  it('keeps legacy percent-encoded taxonomy disk files clean in status and diff, preventing phantom diffs', () => {
    const articleId = '01M67LEGACYSTAT00000000001';
    const relPath = `content/posts/ja/draft/20261114_${articleId}-legacy-status.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    const fm: Frontmatter = {
      id: articleId,
      slug: 'legacy-status',
      title: 'Legacy Status',
      collection: 'posts',
      status: 'draft',
      publishedAt: null,
      locale: 'ja',
      taxonomies: { categories: ['%e6%9c%aa%e5%88%86%e9%a1%9e'] },
      bylines: [],
    };

    // Untouched disk file serialized in legacy percent-encoded taxonomy spelling
    const legacyContent = serializeMarkdown(fm, 'Initial body content.\n', undefined, {
      preferEncodedTaxonomy: true,
    });
    fs.writeFileSync(fullPath, legacyContent, 'utf8');

    const legacyHash = calculateHash(legacyContent);
    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: legacyHash,
      remoteRev: 'rev_1',
      status: 'draft',
      slug: 'legacy-status',
      lastSyncedAt: 1730000000,
    });

    cache.saveBaseSnapshot(
      createBaseSnapshot({
        id: articleId,
        rev: 'rev_1',
        bodyMarkdown: 'Initial body content.\n',
        frontmatter: fm,
        hash: legacyHash,
      }),
    );

    // 1. Untouched article reads clean in status
    const statusBefore = getWorkspaceStatus(tempDir, cache, 'posts');
    expect(statusBefore.summary.total).toBe(1);
    expect(statusBefore.summary.synced).toBe(1);
    expect(statusBefore.summary.modified).toBe(0);

    // 2. Diff on untouched article is completely clean
    const diffUntouched = inspectArticleDiff({
      workspaceRoot: tempDir,
      cache,
      filePath: relPath,
    });
    expect(diffUntouched.diff?.hasChanges).toBe(false);

    // 3. User edits only body before running pull: diff only reports body change, no taxonomy diff!
    const editedBodyContent = legacyContent.replace(
      'Initial body content.',
      'Initial body content.\nNew paragraph.',
    );
    fs.writeFileSync(fullPath, editedBodyContent, 'utf8');

    const diffEdited = inspectArticleDiff({
      workspaceRoot: tempDir,
      cache,
      filePath: relPath,
    });
    expect(diffEdited.diff?.hasChanges).toBe(true);
    expect(diffEdited.diff?.unifiedDiff).toContain('+New paragraph.');
    expect(diffEdited.diff?.unifiedDiff).not.toContain('未分類'); // No phantom taxonomy diff!
  });
});

describe('v0.1.29 Batch Pull Invariants & Media Dedup (T7-T9)', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-batch-pull-media-'));
    fs.mkdirSync(path.join(tempDir, 'content', 'posts', 'ja', 'draft'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'content', 'posts', 'ja', 'published'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'media'), { recursive: true });
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('T7: batch pull mirrors featuredImage from shared RemoteStorageKeyIndex without extra GET', async () => {
    const featuredId = '01M67P0MBMJQQXH2K95HHCYRYB';
    const featuredKey = '01M67P0MBMJQQXH2K95HHCYRYB.jpg';
    const detailGetMock = vi.fn();
    const listScanMock = vi.fn();

    const fetchFn = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/api/media?')) {
        listScanMock();
        return new Response(
          JSON.stringify({
            items: [
              {
                id: featuredId,
                filename: 'featured.jpg',
                storageKey: featuredKey,
                mimeType: 'image/jpeg',
                size: 4,
                url: `/_emdash/api/media/file/${featuredKey}`,
              },
            ],
            nextCursor: null,
            totalCount: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes(`/_emdash/api/media/${featuredId}`)) {
        detailGetMock();
        return new Response('Not found', { status: 404 });
      }
      if (url.includes(`/_emdash/api/media/file/${featuredKey}`)) {
        return new Response(Buffer.from('feat'), { status: 200 });
      }
      if (url.includes('/_emdash/api/content/posts')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: '01M6ARTICLE111111111111111',
                slug: 'batch-post-1',
                status: 'draft',
                title: 'Batch Post 1',
                version: 1,
                _rev: 'rev_1',
                featured_image: featuredId,
                data: {
                  title: 'Batch Post 1',
                  featuredImage: featuredId,
                  content: 'No body image, just text.',
                },
              },
            ],
            totalCount: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true, terms: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const res = await pullBatch({
      collection: 'posts',
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'fake-token',
      fetchFn,
      mediaSync: true,
    });

    expect(listScanMock).toHaveBeenCalledTimes(1);
    expect(detailGetMock).toHaveBeenCalledTimes(0);
    expect(res.media).toBeDefined();
    expect(res.media?.downloaded).toBe(1);
    expect(fs.existsSync(path.join(tempDir, 'media', featuredKey))).toBe(true);
  });

  it('bounds the shared batch library walk at mediaSyncLimit instead of scanning the whole library', async () => {
    // A fleet-scale library must not make a handful of articles pay for thousands of list requests. Each page
    // returns a full batch, so a bounded walk stops after its window and reports itself as incomplete.
    const sharedKey = '01M6B0UNDEDKEY000000000000.jpg';
    let listScanCalls = 0;

    const fetchFn = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/api/media?')) {
        listScanCalls++;
        return new Response(
          JSON.stringify({
            items: Array.from({ length: 100 }, (_unused, i) => ({
              id: `01M6WALKPAGE0000000000${String(i).padStart(2, '0')}`,
              filename: `filler-${i}.jpg`,
              mimeType: 'image/jpeg',
              size: 3,
              storageKey: `01M6FILLERKEY000000000${String(i).padStart(3, '0')}.jpg`,
            })),
            nextCursor: 'next-page',
            totalCount: 5000,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/_emdash/api/content/posts')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: '01M6ARTICLEBOUND0000000001',
                slug: 'bounded-walk',
                status: 'draft',
                title: 'Bounded Walk',
                version: 1,
                _rev: 'rev_1',
                data: {
                  title: 'Bounded Walk',
                  body: `![Img](/_emdash/api/media/file/${sharedKey})`,
                },
              },
            ],
            totalCount: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true, terms: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const res = await pullBatch({
      collection: 'posts',
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'fake-token',
      concurrency: 2,
      fetchFn,
      mediaSync: true,
      mediaSyncLimit: 100,
    });

    // Exactly one page of `mediaSyncLimit` records was fetched — the walk never paginates to the end.
    expect(listScanCalls).toBe(1);
    expect(res.media?.walkedCount).toBe(100);
    // The referenced key sits outside the window: it is reported, never asserted absent.
    expect(res.media?.orphanStorageKeys).toEqual([sharedKey]);
  });

  it('skips the individual featuredImage GET when a complete library walk already covered the library (R2)', async () => {
    const articleId = '01M6FEATWALKARTICLE000000001';
    const featuredId = '01M6FEATMISSINGID00000000001';
    let detailGetCalls = 0;

    const fetchFn = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/api/media?')) {
        // A complete walk (nextCursor: null) that does not contain the featured record.
        return new Response(
          JSON.stringify({
            items: [
              {
                id: '01M6WALKEDOTHER0000000000001',
                filename: 'walked.jpg',
                mimeType: 'image/jpeg',
                size: 3,
                storageKey: '01M6WALKEDSTKKEY0000000001.jpg',
              },
            ],
            nextCursor: null,
            totalCount: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes(`/_emdash/api/media/${featuredId}`)) {
        detailGetCalls++;
        return new Response('Not found', { status: 404 });
      }
      if (url.includes('/_emdash/api/content/posts')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: articleId,
                slug: 'feat-walk',
                status: 'draft',
                title: 'Feat Walk',
                version: 1,
                _rev: 'rev_1',
                data: {
                  title: 'Feat Walk',
                  featuredImage: featuredId,
                  body: `![hero](/_emdash/api/media/file/01M6WALKEDSTKKEY0000000001.jpg)`,
                },
              },
            ],
            totalCount: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/_emdash/api/media/file/01M6WALKEDSTKKEY0000000001.jpg')) {
        return new Response(Buffer.from('jpg'), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    }) as unknown as typeof fetch;

    const res = await pullBatch({
      collection: 'posts',
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'fake-token',
      concurrency: 2,
      fetchFn,
      mediaSync: true,
    });

    expect(res.items[0].updated).toBe(true);
    // The walk proved the id is not in the library, so no doomed individual GET was paid for.
    expect(detailGetCalls).toBe(0);
  });

  it('T8: deduplicates in-flight media downloads and counts correctly across parallel articles', async () => {
    const sharedKey = '01M6SHARED0000000000000000.jpg';
    let binaryDownloadCalls = 0;
    let listScanCalls = 0;

    const fetchFn = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/api/media?')) {
        listScanCalls++;
        return new Response(
          JSON.stringify({
            items: [
              {
                id: '01M6RECORD0000000000000000',
                filename: 'shared.jpg',
                storageKey: sharedKey,
                mimeType: 'image/jpeg',
                size: 6,
                url: `/_emdash/api/media/file/${sharedKey}`,
              },
            ],
            nextCursor: null,
            totalCount: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes(`/_emdash/api/media/file/${sharedKey}`)) {
        binaryDownloadCalls++;
        return new Response(Buffer.from('shared'), { status: 200 });
      }
      if (url.includes('/_emdash/api/content/posts')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: '01M6ARTICLEA11111111111111',
                slug: 'article-a',
                status: 'draft',
                title: 'Article A',
                version: 1,
                _rev: 'rev_1',
                data: {
                  title: 'Article A',
                  content: `![Img](/_emdash/api/media/file/${sharedKey})`,
                },
              },
              {
                id: '01M6ARTICLEB22222222222222',
                slug: 'article-b',
                status: 'draft',
                title: 'Article B',
                version: 1,
                _rev: 'rev_1',
                data: {
                  title: 'Article B',
                  content: `![Img](/_emdash/api/media/file/${sharedKey})`,
                },
              },
            ],
            totalCount: 2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true, terms: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const res = await pullBatch({
      collection: 'posts',
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'fake-token',
      concurrency: 4,
      fetchFn,
      localMediaRefs: true,
      mediaSync: true,
    });

    expect(listScanCalls).toBe(1);
    expect(binaryDownloadCalls).toBe(1);
    expect(res.media).toBeDefined();
    expect(res.media?.downloaded).toBe(1);

    // Both files on disk are localized to ../../../../media/<sharedKey>
    for (const item of res.items) {
      const disk = fs.readFileSync(path.join(tempDir, item.filePath), 'utf8');
      expect(disk).toContain(`../../../../media/${sharedKey}`);
    }
  });

  it('T9: always returns batchResult.media even when batch has 0 media references (compatibility invariant)', async () => {
    const fetchFn = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/api/media?')) {
        return new Response(
          JSON.stringify({
            items: [],
            nextCursor: null,
            totalCount: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/_emdash/api/content/posts')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: '01M6NOIMAGE111111111111111',
                slug: 'no-image-post',
                status: 'draft',
                title: 'No Image Post',
                version: 1,
                _rev: 'rev_1',
                data: {
                  title: 'No Image Post',
                  content: 'Plain text body.',
                },
              },
            ],
            totalCount: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true, terms: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const res = await pullBatch({
      collection: 'posts',
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'fake-token',
      fetchFn,
      mediaSync: true,
    });

    expect(res.media).toBeDefined();
    expect(res.media?.downloaded).toBe(0);
    expect(res.media?.mirroredStorageKeys).toEqual([]);
  });

  it('T11: single-article pull triggers on-demand bylines sync when rawItem contains unknown byline ID', async () => {
    const articleId = '01M6ARTICLEBYLINE000000001';
    const knownBylineId = '01M6BYLINE0000000000000000';
    const unknownBylineId = '01M6BYLINE9999999999999999';

    // Seed cache with known byline only
    cache.saveBylines([
      {
        id: knownBylineId,
        slug: 'author-one',
        displayName: 'Author One',
      },
    ]);

    let bylinesSyncCalled = 0;

    const fetchFn = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/_emdash/api/mcp')) {
        const bodyStr = String(init?.body || '');
        if (bodyStr.includes('byline_list')) {
          bylinesSyncCalled++;
          return new Response(
            JSON.stringify({
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      items: [
                        { id: knownBylineId, slug: 'author-one', displayName: 'Author One' },
                        { id: unknownBylineId, slug: 'author-new', displayName: 'Author New' },
                      ],
                    }),
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
      }
      if (url.includes(`/_emdash/api/content/posts/${articleId}`)) {
        return new Response(
          JSON.stringify({
            id: articleId,
            slug: 'byline-test-post',
            collection: 'posts',
            status: 'draft',
            version: 1,
            _rev: 'rev_1',
            data: {
              title: 'Byline Test Post',
              body: 'Content by new author.',
            },
            bylines: [{ bylineId: unknownBylineId }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true, terms: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const res = await pullArticle('posts', articleId, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'fake-token',
      fetchFn,
      mediaSync: false,
    });

    expect(bylinesSyncCalled).toBe(1);
    const content = fs.readFileSync(path.join(tempDir, res.filePath), 'utf8');
    expect(content).toContain('bylines:\n  - author-new');
  });

  it('does not trigger on-demand bylines sync when rawItem contains already-cached byline slug or ID (R6)', async () => {
    const articleId = '01M6ARTICLEBYLINE000000002';
    const knownBylineId = '01M6BYLINE0000000000000000';

    // Seed cache with known byline
    cache.saveBylines([
      {
        id: knownBylineId,
        slug: 'author-one',
        displayName: 'Author One',
      },
    ]);

    let bylinesSyncCalled = 0;

    const fetchFn = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/_emdash/api/mcp')) {
        bylinesSyncCalled++;
        return new Response(
          JSON.stringify({ result: { content: [{ type: 'text', text: '{}' }] } }),
          {
            status: 200,
          },
        );
      }
      if (url.includes(`/_emdash/api/content/posts/${articleId}`)) {
        return new Response(
          JSON.stringify({
            id: articleId,
            slug: 'cached-byline-post',
            collection: 'posts',
            status: 'draft',
            version: 1,
            _rev: 'rev_1',
            data: {
              title: 'Cached Byline Post',
              body: 'Content by known author.',
            },
            // EmDash response can carry both bylineId and byline.slug
            bylines: [{ bylineId: knownBylineId, byline: { slug: 'author-one' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true, terms: [] }), { status: 200 });
    });

    const res = await pullArticle('posts', articleId, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'fake-token',
      fetchFn: fetchFn as unknown as typeof fetch,
      mediaSync: false,
    });

    // Known bylines (both id and slug) must NOT trigger syncRemoteBylines
    expect(bylinesSyncCalled).toBe(0);
    const content = fs.readFileSync(path.join(tempDir, res.filePath), 'utf8');
    expect(content).toContain('bylines:\n  - author-one');
  });

  it('T3: pullSingleArticle orchestrates taxonomy sync, article pull, and optional media library pull (v0.1.30)', async () => {
    const articleId = '01M6ARTICLEFACADE000000001';

    let taxCalled = 0;
    let mediaListCalled = 0;

    const fetchFn = vi.fn(async (input: string | URL) => {
      const url = String(input);

      // Taxonomies
      if (url.includes('/_emdash/api/taxonomies/')) {
        taxCalled++;
        return new Response(
          JSON.stringify({
            data: [
              {
                id: '01CAT000000000000000000001',
                name: 'Tech',
                slug: 'tech',
                taxonomy: 'category',
                count: 1,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      // Media list (for includeMedia)
      if (url.includes('/_emdash/api/media')) {
        mediaListCalled++;
        return new Response(
          JSON.stringify({
            items: [],
            totalCount: 0,
            nextCursor: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      // Article GET
      if (url.includes(`/_emdash/api/content/posts/${articleId}`)) {
        return new Response(
          JSON.stringify({
            id: articleId,
            slug: 'facade-test-post',
            collection: 'posts',
            status: 'draft',
            version: 1,
            _rev: 'rev_facade_1',
            data: {
              title: 'Facade Test Post',
              body: 'Hello world',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const result = await pullSingleArticle({
      collection: 'posts',
      targetId: articleId,
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.com',
      token: 'fake-token',
      fetchFn: fetchFn as unknown as typeof fetch,
      postsOnly: false,
      includeMedia: true,
      mediaSync: false,
    });

    expect(taxCalled).toBe(2); // categories and tags
    expect(mediaListCalled).toBe(1); // includeMedia called pullMedia
    expect(result.article.slug).toBe('facade-test-post');
    expect(result.taxonomies).toBeUndefined(); // clean sync without failures
    expect(result.libraryMedia).toBeDefined();
    expect(result.libraryMedia?.total).toBe(0);
    expect(fs.existsSync(path.join(tempDir, result.article.filePath))).toBe(true);
  });
});
