import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { runWorkspaceDoctor } from '../src/sync/doctor.js';
import { loadConfig } from '../src/utils/config.js';
import { serializeMarkdown, type Frontmatter } from '../src/utils/frontmatter.js';

describe('doctor --check-featured-images (v0.2.9 S4)', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-doc-fi-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function writePost(id: string, slug: string, featuredImage: string): void {
    const rel = `content/posts/ja/draft/20261203_${id}-${slug}.md`;
    const full = path.join(tempDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const fm: Frontmatter = {
      id,
      slug,
      title: slug,
      collection: 'posts',
      status: 'draft',
      publishedAt: null,
      locale: 'ja',
      featuredImage,
      taxonomies: { categories: [], tags: [] },
      bylines: [],
    };
    fs.writeFileSync(full, serializeMarkdown(fm, 'Body\n'), 'utf8');
  }

  it('detects fresh snapshot landmines, unverified IDs, and stale-snapshot landmines with 0 HTTP', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const stemUlid = '01M6DCSTMAABBCCDDEEFFGGH01';
    const recordId = '01M6DCRCRAABBCCDDEEFFGGH01';
    const okId = '01M6DCOK0AABBCCDDEEFFGGH02';
    const unverifiedId = '01M6DCUNVAABBCCDDEEFFGGH03';

    cache.upsertSnapshotMediaBatch({
      walkComplete: true,
      records: [
        {
          mediaId: recordId,
          storageKey: `${stemUlid}.png`,
          filename: 'hero.png',
          capturedAt: Date.now(),
        },
        {
          mediaId: okId,
          storageKey: '01M6DCST2AABBCCDDEEFFGGH02.png',
          filename: 'ok.png',
          capturedAt: Date.now(),
        },
      ],
    });
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: Date.now(),
      articleCount: 3,
      mediaCount: 2,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 1,
    });

    writePost('01M6DCART00000000000000001', 'landmine', stemUlid);
    writePost('01M6DCART00000000000000002', 'ok-post', okId);
    writePost('01M6DCART00000000000000003', 'unverified', unverifiedId);

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
      collection: 'posts',
      checkFeaturedImages: true,
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    const check = report.checks.find((c) => c.id === 'featured_images');
    expect(check).toBeDefined();
    expect(check!.status).toBe('warning');
    expect(check!.message).toContain('snapshotStatus: fresh');
    expect(check!.suggestion).toContain(`--storage-key ${stemUlid}.png`);
    const details = check!.details as {
      snapshotStatus: string;
      landmines: Array<{ kind: string; resolvedRecordId?: string }>;
      unverified: Array<{ featuredImage: string }>;
    };
    expect(details.landmines).toHaveLength(1);
    expect(details.landmines[0]!.kind).toBe('normalized');
    expect(details.landmines[0]!.resolvedRecordId).toBe(recordId);
    expect(details.unverified).toHaveLength(1);
    expect(details.unverified[0]!.featuredImage).toBe(unverifiedId);
  });

  it('tailors remediation to emit snapshot when snapshot is stale (>= 7 days)', async () => {
    const stemUlid = '01M6DCSTMAABBCCDDEEFFGGH11';
    const recordId = '01M6DCRCRAABBCCDDEEFFGGH11';
    const eightDaysAgo = Date.now() - 8 * 86_400_000;
    cache.upsertSnapshotMediaBatch({
      walkComplete: true,
      records: [
        {
          mediaId: recordId,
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
    writePost('01M6DCART00000000000000011', 'stale-landmine', stemUlid);

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
      collection: 'posts',
      checkFeaturedImages: true,
    });

    const check = report.checks.find((c) => c.id === 'featured_images')!;
    expect(check.message).toContain('snapshotStatus: stale');
    expect(check.suggestion).toContain('emit snapshot');
  });
});
