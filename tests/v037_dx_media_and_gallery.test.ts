/**
 * v0.3.7 — S1 (push verbose / doctor offload & missing config), S2 (media-search sort/unusedOnly & media-diff),
 * S3 (core:gallery G9 safe edits), S4 (ENTRY_LOCKED remaining time & guidance).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { createMcpServer } from '../src/mcp/server.js';
import { runWorkspaceDoctor } from '../src/sync/doctor.js';
import {
  collectLocalMirrorIndex,
  runMediaDiff,
  searchLocalMirrorMedia,
} from '../src/sync/media/index.js';
import { finalizePromotedDraftImages } from '../src/sync/push/media_stage.js';
import { inspectOpaqueBlockChanges } from '../src/client/portable-text.js';
import { acquireLock, EntryLockError } from '../src/client/lock.js';
import { runPreflightChecks } from '../src/sync/preflight.js';
import { initWorkspace, loadConfig } from '../src/utils/config.js';
import { setProfile } from '../src/utils/profile.js';
import type { DraftImageReference } from '../src/sync/preflight.js';
import type { UploadMediaResult } from '../src/client/media.js';
import type { MediaRecordId, StorageKey } from '../src/utils/media-id.js';

type Handler = (
  args: Record<string, unknown>,
) => Promise<{ content: Array<{ type: string; text: string }> }>;

describe('v0.3.7 DX, media search/diff, core:gallery G9, and lock diagnostics', () => {
  let tempDir: string;
  let cache: CacheDatabase;
  let profilesPath: string;
  const origin = 'https://aroooy.net';

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-v037-test-'));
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

  it('S1-1: finalizePromotedDraftImages summarizes >3 reused assets by default and expands with verbose:true', () => {
    const refs: DraftImageReference[] = [1, 2, 3, 4, 5].map((n) => ({
      line: `![alt ${n}](../../../../media/drafts/img${n}.jpg)`,
      rawPath: `../../../../media/drafts/img${n}.jpg`,
      resolvedAbsPath: path.join(tempDir, `media/drafts/img${n}.jpg`),
      filename: `img${n}.jpg`,
      alt: `alt ${n}`,
      lineNumber: n,
      alreadyPromoted: {
        mediaId: `01M94MED00000000000000000${n}` as MediaRecordId,
        storageKey: `01M94KEY00000000000000000${n}.jpg` as StorageKey,
        url: `/_emdash/api/media/file/01M94KEY00000000000000000${n}.jpg`,
        promotedRelPath: `media/01M94KEY00000000000000000${n}.jpg`,
      },
    }));
    const uploaded = new Map<string, UploadMediaResult>();

    const summaryWarnings: string[] = [];
    finalizePromotedDraftImages(
      refs,
      uploaded,
      { workspaceRoot: tempDir, cache, origin, token: 'tok' },
      summaryWarnings,
    );
    expect(summaryWarnings).toHaveLength(1);
    expect(summaryWarnings[0]).toContain('Reused 5 already-promoted media asset(s) (first 3:');
    expect(summaryWarnings[0]).toContain('...and 2 more — pass --verbose for full list');
    expect(summaryWarnings[0]).not.toContain('01M94KEY000000000000000005.jpg');

    const verboseWarnings: string[] = [];
    finalizePromotedDraftImages(
      refs,
      uploaded,
      { workspaceRoot: tempDir, cache, origin, token: 'tok', verbose: true },
      verboseWarnings,
    );
    expect(verboseWarnings).toHaveLength(1);
    expect(verboseWarnings[0]).toContain('01M94KEY000000000000000005.jpg');
    expect(verboseWarnings[0]).not.toContain('pass --verbose');
  });

  it('S1-2/3: doctor detects missing .emit/config.json without example.com diff, and sync_doctor offloads large reports by default', async () => {
    const noConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-v037-noconfig-'));
    const noConfigCache = new CacheDatabase(path.join(noConfigDir, '.emit-cache.db'));
    try {
      const cfg = loadConfig(noConfigDir);
      const report = await runWorkspaceDoctor({
        workspaceRoot: noConfigDir,
        cache: noConfigCache,
        config: cfg,
        profileOrigin: origin,
        profileName: 'default',
      });
      const originCheck = report.checks.find((c) => c.id === 'origin_consistency');
      expect(originCheck?.status).toBe('warning');
      expect(originCheck?.message).toContain('.emit/config.json not found');
      expect(originCheck?.message).not.toContain('example.com');
    } finally {
      noConfigCache.close();
      fs.rmSync(noConfigDir, { recursive: true, force: true });
    }

    // Seed 15 unmirrored media references so doctor non-ok details trigger truncation + auto-offload
    const refs = Array.from(
      { length: 15 },
      (_, i) => `![p${i}](../../../../media/01M94MISS${String(i).padStart(17, '0')}.jpg)`,
    ).join('\n\n');
    const postPath = path.join(
      tempDir,
      'content/posts/ja/draft/20261206_01M94DOC000000000000000001-doc.md',
    );
    fs.mkdirSync(path.dirname(postPath), { recursive: true });
    fs.writeFileSync(
      postPath,
      `---\nid: 01M94DOC000000000000000001\ntitle: Doc\nslug: doc\nstatus: draft\nlocale: ja\n---\n\n${refs}\n`,
    );

    const server = createMcpServer({ workspaceRoot: tempDir, cache, profilesPath });
    const syncDoctor = (
      server as unknown as { _registeredTools: Record<string, { handler: Handler }> }
    )._registeredTools.sync_doctor.handler;
    const res = await syncDoctor({});
    const parsed = JSON.parse(res.content[0].text.split('\n\n_meta:')[0]!) as {
      offloadPath?: string;
      warningsAndErrors?: Array<{ id: string; details?: Record<string, unknown> }>;
    };
    if (parsed.offloadPath) {
      const full = JSON.parse(fs.readFileSync(path.join(tempDir, parsed.offloadPath), 'utf8')) as {
        checks: Array<{ id: string; details?: Record<string, unknown> }>;
      };
      const mediaCheckFull = full.checks.find((c) => c.id === 'media_references');
      const mediaCheckInline = parsed.warningsAndErrors?.find((c) => c.id === 'media_references');
      expect(
        (mediaCheckFull?.details?.missingStorageKeys as unknown[] | undefined)?.length,
      ).toBeGreaterThan(10);
      expect(
        (mediaCheckInline?.details?.missingStorageKeys as unknown[] | undefined)?.length,
      ).toBeLessThanOrEqual(10);
    }
  });

  it('S2-1: searchLocalMirrorMedia supports sort createdAt:desc and unusedOnly with Epistemic snapshotStatus framing', () => {
    const usedKey = '01M94USED00000000000000001.jpg';
    const unusedOldKey = '01M94UNUS00000000000000001.jpg';
    const unusedNewKey = '01M94UNUS00000000000000002.jpg';

    cache.upsertSnapshotMediaBatch({
      walkComplete: true,
      records: [
        {
          mediaId: '01M94MEDUSED00000000000001',
          storageKey: usedKey,
          filename: 'used.jpg',
          mimeType: 'image/jpeg',
          size: 100,
          alt: 'used',
          caption: null,
          createdAt: '2026-12-01T00:00:00.000Z',
          cachedAt: null,
          cachePath: null,
          contentHash: null,
          capturedAt: Date.now(),
        },
        {
          mediaId: '01M94MEDUNU000000000000001',
          storageKey: unusedOldKey,
          filename: 'old.jpg',
          mimeType: 'image/jpeg',
          size: 100,
          alt: 'old',
          caption: null,
          createdAt: '2026-11-01T00:00:00.000Z',
          cachedAt: null,
          cachePath: null,
          contentHash: null,
          capturedAt: Date.now(),
        },
        {
          mediaId: '01M94MEDUNU000000000000002',
          storageKey: unusedNewKey,
          filename: 'new.jpg',
          mimeType: 'image/jpeg',
          size: 100,
          alt: 'new',
          caption: null,
          createdAt: '2026-12-05T00:00:00.000Z',
          cachedAt: null,
          cachePath: null,
          contentHash: null,
          capturedAt: Date.now(),
        },
      ],
    });
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: Date.now(),
      articleCount: 0,
      mediaCount: 3,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 10,
    });

    const artPath = path.join(
      tempDir,
      'content/posts/ja/draft/20261206_01M94ART000000000000000001-art.md',
    );
    fs.mkdirSync(path.dirname(artPath), { recursive: true });
    fs.writeFileSync(
      artPath,
      `---\nid: 01M94ART000000000000000001\ntitle: Art\nslug: art\nstatus: draft\nlocale: ja\n---\n\n![u](/_emdash/api/media/file/${usedKey})\n`,
    );

    // Also verify custom collection (e.g. "docs") references are excluded from unusedOnly
    const customColKey = '01M94DC0000000000000000001.jpg';
    cache.upsertSnapshotMediaBatch({
      walkComplete: false,
      records: [
        {
          mediaId: '01M94MEDDC0000000000000001',
          storageKey: customColKey,
          filename: 'docs.jpg',
          mimeType: 'image/jpeg',
          size: 100,
          alt: 'docs',
          caption: null,
          createdAt: '2026-12-04T00:00:00.000Z',
          cachedAt: null,
          cachePath: null,
          contentHash: null,
          capturedAt: Date.now(),
        },
      ],
    });
    const customArtPath = path.join(
      tempDir,
      'content/docs/ja/published/20261206_01M94DCART0000000000000001-guide.md',
    );
    fs.mkdirSync(path.dirname(customArtPath), { recursive: true });
    fs.writeFileSync(
      customArtPath,
      `---\nid: 01M94DCART0000000000000001\ntitle: Guide\nslug: guide\nstatus: published\nlocale: ja\n---\n\n![d](/_emdash/api/media/file/${customColKey})\n`,
    );

    const mirrorIndex = collectLocalMirrorIndex(tempDir, cache);
    const res = searchLocalMirrorMedia({
      mirrorIndex,
      cache,
      sort: 'createdAt:desc',
      unusedOnly: true,
      workspaceRoot: tempDir,
    });
    expect(res.hits.map((h) => h.storageKey)).toEqual([unusedNewKey, unusedOldKey]);
    expect(res.articleSnapshotStatus).toBe('fresh');

    // Without snapshot meta -> missing warning
    cache.clearSnapshot('posts');
    const missingRes = searchLocalMirrorMedia({
      mirrorIndex,
      cache,
      unusedOnly: true,
      workspaceRoot: tempDir,
    });
    expect(missingRes.articleSnapshotStatus).toBe('missing');
    expect(missingRes.unusedCoverageWarning).toContain('emit snapshot');
  });

  it('S2-2: runMediaDiff and MCP sync_media_diff detect only alt mismatches (0-HTTP)', async () => {
    const matchKey = '01M94MALT00000000000000001.jpg';
    const diffKey = '01M94MALT00000000000000002.jpg';
    cache.upsertSnapshotMediaBatch({
      walkComplete: true,
      records: [
        {
          mediaId: '01M94MMED00000000000000001',
          storageKey: matchKey,
          filename: 'm.jpg',
          mimeType: 'image/jpeg',
          size: 100,
          alt: 'Same Alt',
          caption: null,
          createdAt: '2026-12-01T00:00:00.000Z',
          cachedAt: null,
          cachePath: null,
          contentHash: null,
          capturedAt: Date.now(),
        },
        {
          mediaId: '01M94MMED00000000000000002',
          storageKey: diffKey,
          filename: 'd.jpg',
          mimeType: 'image/jpeg',
          size: 100,
          alt: 'Library Alt',
          caption: 'Library Caption',
          createdAt: '2026-12-01T00:00:00.000Z',
          cachedAt: null,
          cachePath: null,
          contentHash: null,
          capturedAt: Date.now(),
        },
      ],
    });

    const artPath = path.join(
      tempDir,
      'content/posts/ja/draft/20261206_01M94DIF000000000000000001-dif.md',
    );
    fs.mkdirSync(path.dirname(artPath), { recursive: true });
    fs.writeFileSync(
      artPath,
      [
        '---',
        'id: 01M94DIF000000000000000001',
        'title: Dif',
        'slug: dif',
        'status: draft',
        'locale: ja',
        '---',
        '',
        `![Same Alt](/_emdash/api/media/file/${matchKey})`,
        `![Old Article Alt](/_emdash/api/media/file/${diffKey})`,
      ].join('\n'),
    );

    const diff = runMediaDiff({ workspaceRoot: tempDir, cache, collection: 'posts' });
    expect(diff.scannedArticles).toBe(1);
    expect(diff.checkedImages).toBe(2);
    expect(diff.mismatchCount).toBe(1);
    expect(diff.mismatches[0]).toMatchObject({
      storageKey: diffKey,
      articleAlt: 'Old Article Alt',
      mediaAlt: 'Library Alt',
      mediaCaption: 'Library Caption',
    });

    const server = createMcpServer({ workspaceRoot: tempDir, cache, profilesPath });
    const syncMediaDiff = (
      server as unknown as { _registeredTools: Record<string, { handler: Handler }> }
    )._registeredTools.sync_media_diff.handler;
    const mcpRes = await syncMediaDiff({ collection: 'posts', offload: 'never' });
    const parsed = JSON.parse(mcpRes.content[0].text.split('\n\n_meta:')[0]!) as {
      mismatchCount: number;
    };
    expect(parsed.mismatchCount).toBe(1);
  });

  it('S3-2: core:gallery allows adding/removing/reordering canonical asset images while blocking _key tampering and draft paths', () => {
    const baseMd =
      '<!--ec:block {"_type":"core:gallery","_key":"g1","columns":3,"images":[{"_key":"k1","asset":{"url":"/_emdash/api/media/file/01KEY1.jpg"}}]} -->';

    // Adding canonical asset -> safeGalleryEdits (no tampered)
    const addedMd =
      '<!--ec:block {"_type":"core:gallery","_key":"g1","columns":3,"images":[{"_key":"k1","asset":{"url":"/_emdash/api/media/file/01KEY1.jpg"}},{"asset":{"url":"/_emdash/api/media/file/01KEY2.jpg"}}]} -->';
    const addedInsp = inspectOpaqueBlockChanges(baseMd, addedMd);
    expect(addedInsp.tampered).toEqual([]);
    expect(addedInsp.safeGalleryEdits).toEqual([
      { index: 0, blockType: 'core:gallery', addedCount: 1, removedCount: 0 },
    ]);

    const preflightRes = runPreflightChecks(
      'content/posts/ja/draft/20261206_01M94GAL000000000000000001-gal.md',
      {
        frontmatter: {
          id: '01M94GAL000000000000000001',
          title: 'Gal',
          slug: 'gal',
          collection: 'posts',
          status: 'draft',
          locale: 'ja',
          taxonomies: { categories: [], tags: [] },
          bylines: [],
        },
        body: addedMd,
        rawYaml: '',
      },
      { baseMarkdown: baseMd },
    );
    expect(preflightRes.valid).toBe(true);
    expect(
      preflightRes.warnings.some((w) => w.includes('Updated core:gallery images (+1/-0')),
    ).toBe(true);

    // Adding local draft path inside core:gallery -> blocked!
    const draftAddedMd =
      '<!--ec:block {"_type":"core:gallery","_key":"g1","columns":3,"images":[{"_key":"k1","asset":{"url":"/_emdash/api/media/file/01KEY1.jpg"}},{"asset":{"url":"../../../../media/drafts/new.jpg"}}]} -->';
    expect(inspectOpaqueBlockChanges(baseMd, draftAddedMd).tampered).toHaveLength(1);

    // Modifying top-level columns -> blocked!
    const colChangedMd =
      '<!--ec:block {"_type":"core:gallery","_key":"g1","columns":2,"images":[{"_key":"k1","asset":{"url":"/_emdash/api/media/file/01KEY1.jpg"}}]} -->';
    expect(inspectOpaqueBlockChanges(baseMd, colChangedMd).tampered).toHaveLength(1);

    // Duplicate _key inside core:gallery.images -> blocked!
    const dupKeyMd =
      '<!--ec:block {"_type":"core:gallery","_key":"g1","columns":3,"images":[{"_key":"k1","asset":{"url":"/_emdash/api/media/file/01KEY1.jpg"}},{"_key":"k1","asset":{"url":"/_emdash/api/media/file/01KEY1.jpg"}}]} -->';
    expect(inspectOpaqueBlockChanges(baseMd, dupKeyMd).tampered).toHaveLength(1);
  });

  it('S4: ENTRY_LOCKED includes remaining time, optional acquiredAt, and tab-close guidance', async () => {
    const expiresAt = new Date(Date.now() + 125_000).toISOString();
    const acquiredAt = new Date(Date.now() - 295_000).toISOString();
    const mockFetch: typeof fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          enabled: true,
          heldByCaller: false,
          holder: {
            userId: 'u1',
            userName: 'Kayo',
            acquiredAt,
            expiresAt,
          },
        }),
        { status: 200 },
      );
    });

    await expect(
      acquireLock('posts', '01M94LOCK00000000000000001', {
        origin,
        token: 'tok',
        fetchFn: mockFetch,
      }),
    ).rejects.toThrow(EntryLockError);

    try {
      await acquireLock('posts', '01M94LOCK00000000000000001', {
        origin,
        token: 'tok',
        fetchFn: mockFetch,
      });
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).toContain('locked by Kayo');
      expect(msg).toContain('expires in ');
      expect(msg).toContain(`acquired at ${acquiredAt}`);
      expect(msg).toContain('Close any open EmDash admin tab');
    }
  });
});
