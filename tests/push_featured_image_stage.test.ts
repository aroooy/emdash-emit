/*
 * Copyright (C) 2026 SPORT-SERVICE RS★R
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to do so subject to the following
 * conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 */

/**
 * v0.2.6 R6/R12 — featuredImage staging decision tree through the real pushArticle path:
 *
 *  1. companion confirms the id          → silent
 *  2. companion confirms storageKey-derived ULID → normalized (notice, payload AND disk/frontmatter updated)
 *  3. snapshot confirms the id, no mirror → info notice (not a warning), actionable pull-media hint
 *  4. nothing confirms it                 → warning, without implying Emit can create records
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { pushArticle } from '../src/sync/push/index.js';
import { remediationFor } from '../src/sync/guards.js';
import {
  formatDatePrefix,
  parseMarkdown,
  serializeMarkdown,
  type Frontmatter,
} from '../src/utils/frontmatter.js';

describe('featuredImage staging notices (v0.2.6 R6/R12)', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  const articleId = '01M67MP2W0VKCK2DFWM166CR24';
  const remoteHeroUlid = '01M67P0MBMJQQXH2K95HHCYRYB'; // cached remote featured (different space target)
  const recordUlid = '01M6A7SJ82SMPWKTJ7GSSDC6VZ'; // companion-confirmed record id
  const storageKeyUlid = '01M6STRGKEYDTMTNAABBCCDD12'; // ULID inside a companion storageKey
  const unknownUlid = '01M6TNKNWNSTRTAABBCCDDEEXX';
  const snapshotOnlyUlid = '01M6SNAPMTADABYTESTAAAAAAA';
  const snapshotStorageKey = `uploads/2026/${snapshotOnlyUlid.toLowerCase()}.jpg`;
  const todayPrefix = formatDatePrefix(new Date());
  const options = { origin: 'https://aroooy.net', token: 'test-token' };

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-fi-stage-test-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  // Filename stem must equal sanitizeTitleForFilename(title): on case-insensitive filesystems
  // a stem differing only in case resolves to the same inode as the rename target and the
  // post-move unlink would remove the freshly written file.
  const articleRelPath = () => `content/posts/ja/draft/${todayPrefix}${articleId}-Staged-Hero.md`;

  function writeArticle(featuredImage: string): string {
    const fm: Frontmatter = {
      id: articleId,
      slug: 'staged-hero',
      title: 'Staged Hero',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
      featuredImage,
    };
    const relPath = articleRelPath();
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, serializeMarkdown(fm, 'Body.'), 'utf8');
    return relPath;
  }

  function seedTrackedArticle(): void {
    cache.saveEntry({
      id: articleId,
      collection: 'posts',
      slug: 'staged-hero',
      status: 'draft',
      title: 'Staged Hero',
      rev: 'rev_v1',
      rawJson: JSON.stringify({
        item: {
          id: articleId,
          collection: 'posts',
          slug: 'staged-hero',
          data: {
            featured_image: {
              provider: 'external',
              src: `/_emdash/api/media/file/${remoteHeroUlid}.jpg`,
            },
          },
        },
      }),
      updatedAt: Date.now(),
    });
    cache.saveSyncState({
      id: articleId,
      localFilePath: articleRelPath(),
      localHash: 'hash_old',
      remoteRev: 'rev_v1',
      status: 'draft',
      slug: 'staged-hero',
      lastSyncedAt: 1730500000,
    });
  }

  function writeCompanion(opts: { id: string; storageKey?: string }): void {
    const mediaDir = path.join(tempDir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    const lines = [`id: ${opts.id}`];
    if (opts.storageKey) lines.push(`storageKey: ${opts.storageKey}`);
    fs.writeFileSync(path.join(mediaDir, `hero--${opts.id}.yaml`), lines.join('\n') + '\n');
    fs.writeFileSync(path.join(mediaDir, `hero--${opts.id}.jpg`), 'binary');
  }

  function seedSnapshotRecord(mediaId: string, storageKey?: string): void {
    cache.upsertSnapshotMediaBatch({
      records: [
        {
          mediaId,
          storageKey: storageKey ?? null,
          filename: 'hero.jpg',
          capturedAt: Math.floor(Date.now() / 1000),
        },
      ],
      walkComplete: false,
    });
  }

  function pushMock() {
    let captured: Record<string, unknown> | null = null;
    const fetchFn = vi
      .fn()
      .mockImplementation((url: string, init: { method?: string; body?: string }) => {
        if (init.method === 'POST') {
          return Promise.resolve({
            ok: true,
            json: async () => ({ enabled: true, holder: null, heldByCaller: true }),
          });
        }
        if (init.method === 'PUT') {
          captured = JSON.parse(String(init.body));
          return Promise.resolve({
            ok: true,
            json: async () => ({ id: articleId, _rev: 'rev_v2' }),
          });
        }
        return Promise.resolve({ ok: true, json: async () => ({}) });
      });
    return { fetchFn, getPayload: () => captured };
  }

  it('stays silent when the companion confirms the record id', async () => {
    writeCompanion({ id: recordUlid });
    seedTrackedArticle();
    const relPath = writeArticle(recordUlid);
    const mock = pushMock();

    const res = await pushArticle(relPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mock.fetchFn as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    const data = (mock.getPayload() as Record<string, Record<string, unknown>>).data;
    expect((data.featured_image as Record<string, unknown>).id).toBe(recordUlid);
    expect(res.warnings.filter((w) => w.includes('featuredImage'))).toEqual([]);
    expect(res.notices).toBeUndefined();
  });

  it('normalizes a frontmatter storageKey-derived ULID to the record id and updates disk frontmatter (R12)', async () => {
    writeCompanion({
      id: recordUlid,
      storageKey: `uploads/2026/${storageKeyUlid.toLowerCase()}.png`,
    });
    seedTrackedArticle();
    const relPath = writeArticle(storageKeyUlid);
    const mock = pushMock();

    const res = await pushArticle(relPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mock.fetchFn as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    // payload carries the confirmed record id
    const data = (mock.getPayload() as Record<string, Record<string, unknown>>).data;
    expect((data.featured_image as Record<string, unknown>).id).toBe(recordUlid);
    // notice explains the substitution; no warning is emitted
    expect(res.warnings.filter((w) => w.includes('featuredImage'))).toEqual([]);
    expect(res.notices?.some((n) => n.includes('Normalized featuredImage'))).toBe(true);
    expect(res.notices?.some((n) => n.includes(storageKeyUlid) && n.includes(recordUlid))).toBe(
      true,
    );
    // disk frontmatter (Layer B) also holds the record id, so status won't see a spurious diff
    const diskText = fs.readFileSync(path.join(tempDir, res.filePath), 'utf8');
    expect(diskText).toContain(recordUlid);
    expect(diskText).not.toContain(storageKeyUlid);
  });

  it('reports an info (not a warning) when only the local snapshot knows the id (R6)', async () => {
    // A companion for an unrelated asset keeps the mirror cross-check active.
    writeCompanion({ id: recordUlid });
    seedSnapshotRecord(snapshotOnlyUlid, snapshotStorageKey);
    seedTrackedArticle();
    const relPath = writeArticle(snapshotOnlyUlid);
    const mock = pushMock();

    const res = await pushArticle(relPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mock.fetchFn as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    expect(res.warnings.filter((w) => w.includes('featuredImage'))).toEqual([]);
    expect(res.notices?.some((n) => n.includes('exists in the local media snapshot'))).toBe(true);
    expect(res.notices?.some((n) => n.includes(snapshotStorageKey))).toBe(true);
  });

  it('warns with the epistemic wording (no record-creation suggestion) when nothing confirms the id (R6)', async () => {
    writeCompanion({ id: recordUlid });
    seedTrackedArticle();
    const relPath = writeArticle(unknownUlid);
    const mock = pushMock();

    const res = await pushArticle(relPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mock.fetchFn as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    const fiWarnings = res.warnings.filter((w) => w.includes('featuredImage'));
    expect(fiWarnings.length).toBe(1);
    expect(fiWarnings[0]).toContain('nor in the local media snapshot');
    expect(fiWarnings[0]).toContain('without confirming it exists');
    expect(fiWarnings[0]).toContain('docs/media-id-spaces.md');
    expect(fiWarnings[0]).not.toContain('EmDash resolves it');
    // Never suggest that the user could get Emit to create the record
    expect(fiWarnings[0]).not.toContain('media_upload');
    expect(res.notices).toBeUndefined();
  });

  it('downgrades to info when a synced sibling in the same translationGroup has a non-external record id (v0.2.7 D3)', async () => {
    writeCompanion({ id: recordUlid });
    const groupUlid = '01HZZZZZZZZZZZZZZZZZZZZZ88';
    const siblingId = '01HZZZZZZZZZZZZZZZZZZZZZ77';
    cache.saveEntry({
      id: siblingId,
      collection: 'posts',
      slug: 'source-ja',
      status: 'published',
      title: 'Source',
      rev: 'rev_s1',
      rawJson: JSON.stringify({
        item: {
          id: siblingId,
          translationGroup: groupUlid,
          data: { featured_image: { provider: 'local', id: unknownUlid } },
        },
      }),
      updatedAt: 1700000000,
    });

    seedTrackedArticle();
    const relPath = path.join('posts', 'en', 'draft', `20261202_${articleId}-test-post.md`);
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(
      fullPath,
      [
        '---',
        `id: ${articleId}`,
        'slug: test-post',
        'title: "Test Post"',
        'collection: posts',
        'status: draft',
        'publishedAt: null',
        'locale: en',
        `translationGroup: ${groupUlid}`,
        `featuredImage: ${unknownUlid}`,
        '---',
        '',
        'Body',
        '',
      ].join('\n'),
      'utf8',
    );
    const mock = pushMock();

    const res = await pushArticle(relPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mock.fetchFn as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    expect(res.warnings.filter((w) => w.includes('featuredImage'))).toEqual([]);
    expect(res.notices?.some((n) => n.includes(siblingId))).toBe(true);
  });

  it('keeps warning when the synced sibling featured_image is provider: external (v0.2.7 D3)', async () => {
    writeCompanion({ id: recordUlid });
    const groupUlid = '01HZZZZZZZZZZZZZZZZZZZZZ88';
    const siblingId = '01HZZZZZZZZZZZZZZZZZZZZZ77';
    cache.saveEntry({
      id: siblingId,
      collection: 'posts',
      slug: 'source-ja',
      status: 'published',
      title: 'Source',
      rev: 'rev_s1',
      rawJson: JSON.stringify({
        item: {
          id: siblingId,
          translationGroup: groupUlid,
          data: {
            featured_image: {
              provider: 'external',
              id: '',
              src: `/_emdash/api/media/file/${unknownUlid}.jpg`,
            },
          },
        },
      }),
      updatedAt: 1700000000,
    });

    seedTrackedArticle();
    const relPath = path.join('posts', 'en', 'draft', `20261202_${articleId}-test-post.md`);
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(
      fullPath,
      [
        '---',
        `id: ${articleId}`,
        'slug: test-post',
        'title: "Test Post"',
        'collection: posts',
        'status: draft',
        'publishedAt: null',
        'locale: en',
        `translationGroup: ${groupUlid}`,
        `featuredImage: ${unknownUlid}`,
        '---',
        '',
        'Body',
        '',
      ].join('\n'),
      'utf8',
    );
    const mock = pushMock();

    const res = await pushArticle(relPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mock.fetchFn as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    expect(res.warnings.filter((w) => w.includes('featuredImage'))).toHaveLength(1);
    expect(res.notices).toBeUndefined();
  });

  it('normalizes a storageKey-derived ULID via fresh snapshot exact stem match when unmirrored (v0.2.9 S1)', async () => {
    const stemUlid = '01M6TNSTMAABBCCDDEEFFGGH01';
    const realRecordId = '01M6TNRCRDAABBCCDDEEFFGG01';
    cache.upsertSnapshotMediaBatch({
      walkComplete: true,
      records: [
        {
          mediaId: realRecordId,
          storageKey: `${stemUlid}.png`,
          filename: 'hero.png',
          capturedAt: Date.now(),
        },
      ],
    });
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: Date.now(),
      articleCount: 1,
      mediaCount: 1,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 1,
    });
    seedTrackedArticle();
    const relPath = writeArticle(stemUlid);
    const mock = pushMock();

    const res = await pushArticle(relPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mock.fetchFn as unknown as typeof fetch,
    });

    expect(res.success).toBe(true);
    const data = (mock.getPayload() as Record<string, Record<string, unknown>>).data;
    expect((data.featured_image as Record<string, unknown>).id).toBe(realRecordId);
    expect(res.notices?.some((n) => n.includes('local media snapshot exact match'))).toBe(true);
    const disk = parseMarkdown(fs.readFileSync(path.join(tempDir, relPath), 'utf8'));
    expect(disk.frontmatter.featuredImage).toBe(realRecordId);
  });

  it('does not match prefix-colliding storageKeys like <ULID>-append.png (v0.2.9 S1)', async () => {
    const stemUlid = '01M6TNSTMAABBCCDDEEFFGGH02';
    const otherRecordId = '01M6TNRCRDAABBCCDDEEFFGG02';
    cache.upsertSnapshotMediaBatch({
      walkComplete: true,
      records: [
        {
          mediaId: otherRecordId,
          storageKey: `${stemUlid}-append.png`,
          filename: 'append.png',
          capturedAt: Date.now(),
        },
      ],
    });
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: Date.now(),
      articleCount: 1,
      mediaCount: 1,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 1,
    });
    seedTrackedArticle();
    const relPath = writeArticle(stemUlid);
    const mock = pushMock();

    const res = await pushArticle(relPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mock.fetchFn as unknown as typeof fetch,
    });
    const data = (mock.getPayload() as Record<string, Record<string, unknown>>).data;
    expect((data.featured_image as Record<string, unknown>).id).toBe(stemUlid);
    expect(res.notices).toBeUndefined();
  });

  it('blocks with FEATURED_IMAGE_AMBIGUOUS_MEDIA_REFERENCE (409) when media_id and another storageKey stem both match, unless force: true (v0.2.9 S2)', async () => {
    const collidingUlid = '01M6TNAMBAABBCCDDEEFFGGH03';
    const secondRecordId = '01M6TNAM2AABBCCDDEEFFGGH03';
    cache.upsertSnapshotMediaBatch({
      walkComplete: true,
      records: [
        {
          mediaId: collidingUlid,
          storageKey: '01M6TNUNRAABBCCDDEEFFGGH99.png',
          filename: 'a.png',
          capturedAt: Date.now(),
        },
        {
          mediaId: secondRecordId,
          storageKey: `${collidingUlid}.jpg`,
          filename: 'b.jpg',
          capturedAt: Date.now(),
        },
      ],
    });
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: Date.now(),
      articleCount: 1,
      mediaCount: 2,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 1,
    });
    seedTrackedArticle();
    const relPath = writeArticle(collidingUlid);
    const mock = pushMock();

    await expect(
      pushArticle(relPath, {
        ...options,
        workspaceRoot: tempDir,
        cache,
        fetchFn: mock.fetchFn as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      code: 'FEATURED_IMAGE_AMBIGUOUS_MEDIA_REFERENCE',
      status: 409,
    });

    const rem = remediationFor('FEATURED_IMAGE_AMBIGUOUS_MEDIA_REFERENCE');
    expect(rem).toBeTruthy();
    expect(rem).toContain('--force');

    const forced = await pushArticle(relPath, {
      ...options,
      force: true,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mock.fetchFn as unknown as typeof fetch,
    });
    expect(forced.success).toBe(true);
    expect(
      forced.warnings.some((w) => w.includes('FEATURED_IMAGE_AMBIGUOUS_MEDIA_REFERENCE')),
    ).toBe(true);
  });

  it('does not auto-normalize when snapshot is stale (>= 7 days) and warns instead (v0.2.9 S1)', async () => {
    const stemUlid = '01M6TNSTLAABBCCDDEEFFGGH04';
    const realRecordId = '01M6TNRCRDAABBCCDDEEFFGG04';
    const eightDaysAgo = Date.now() - 8 * 86_400_000;
    cache.upsertSnapshotMediaBatch({
      walkComplete: true,
      records: [
        {
          mediaId: realRecordId,
          storageKey: `${stemUlid}.png`,
          filename: 'stale.png',
          capturedAt: eightDaysAgo,
        },
      ],
    });
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: eightDaysAgo,
      articleCount: 1,
      mediaCount: 1,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 1,
    });
    seedTrackedArticle();
    const relPath = writeArticle(stemUlid);
    const mock = pushMock();

    const res = await pushArticle(relPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mock.fetchFn as unknown as typeof fetch,
    });
    const data = (mock.getPayload() as Record<string, Record<string, unknown>>).data;
    expect((data.featured_image as Record<string, unknown>).id).toBe(stemUlid);
    expect(res.warnings.some((w) => w.includes('stale local snapshot'))).toBe(true);
  });

  it('preserves existing external-provider remote featured_image in Step 1 without normalizing (v0.2.9 S1)', async () => {
    const stemUlid = '01M6TNEXTAABBCCDDEEFFGGH05';
    const realRecordId = '01M6TNRCRDAABBCCDDEEFFGG05';
    const externalObj = {
      provider: 'external',
      id: '',
      src: `/_emdash/api/media/file/${stemUlid}.png`,
    };
    cache.upsertSnapshotMediaBatch({
      walkComplete: true,
      records: [
        {
          mediaId: realRecordId,
          storageKey: `${stemUlid}.png`,
          filename: 'ext.png',
          capturedAt: Date.now(),
        },
      ],
    });
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: Date.now(),
      articleCount: 1,
      mediaCount: 1,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 1,
    });
    seedTrackedArticle();
    cache.saveEntry({
      id: articleId,
      collection: 'posts',
      slug: 'test-post',
      status: 'draft',
      title: 'Test Post',
      rev: 'rev_v1',
      rawJson: JSON.stringify({ item: { id: articleId, data: { featured_image: externalObj } } }),
      updatedAt: 1700000000,
    });
    const relPath = writeArticle(stemUlid);
    const mock = pushMock();

    const res = await pushArticle(relPath, {
      ...options,
      workspaceRoot: tempDir,
      cache,
      fetchFn: mock.fetchFn as unknown as typeof fetch,
    });
    const data = (mock.getPayload() as Record<string, Record<string, unknown>>).data;
    expect(data.featured_image).toEqual(externalObj);
    expect(res.notices).toBeUndefined();
  });
});
