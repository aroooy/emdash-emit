/**
 * v0.3.8 — S1 (gallery & core:gallery G9 dual support + _type mismatch rejection),
 * S2 (canonical diff default ON, --no-canonical / canonical:false opt-out, status line alignment),
 * S3 (media-diff reason/locale classification & pre-filter totals).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Command } from 'commander';
import { registerStatusInitCommands } from '../src/cli/commands/status.js';
import { inspectOpaqueBlockChanges } from '../src/client/portable-text.js';
import { CacheDatabase } from '../src/db/cache.js';
import { createMcpServer } from '../src/mcp/server.js';
import { inspectArticleDiff } from '../src/sync/diff.js';
import { runMediaDiff } from '../src/sync/media/index.js';
import { runPreflightChecks } from '../src/sync/preflight.js';
import { initWorkspace } from '../src/utils/config.js';
import { parseMarkdownLenient, serializeMarkdown } from '../src/utils/frontmatter.js';
import { setProfile } from '../src/utils/profile.js';
import { calculateHash } from '../src/sync/workspace/index.js';

type Handler = (
  args: Record<string, unknown>,
) => Promise<{ content: Array<{ type: string; text: string }> }>;

describe('v0.3.8 gallery dual support, canonical diff default ON, and media-diff filters', () => {
  let tempDir: string;
  let cache: CacheDatabase;
  let profilesPath: string;
  const origin = 'https://aroooy.net';

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-v038-test-'));
    initWorkspace(tempDir, { origin, defaultLocale: 'ja' });
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
    profilesPath = path.join(tempDir, 'profiles.yaml');
    setProfile('default', { origin, token: 'test-pat', workspace: tempDir }, profilesPath);
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('S1: legacy _type:"gallery" supports safe images add/remove/reorder, interpolates "gallery" in messages, and rejects gallery<->core:gallery conversion', () => {
    const baseMd =
      '<!--ec:block {"_type":"gallery","_key":"g1","columns":3,"images":[{"_key":"k1","asset":{"url":"/_emdash/api/media/file/01KEY1.jpg"}}]} -->';
    const addedMd =
      '<!--ec:block {"_type":"gallery","_key":"g1","columns":3,"images":[{"_key":"k1","asset":{"url":"/_emdash/api/media/file/01KEY1.jpg"}},{"asset":{"url":"/_emdash/api/media/file/01KEY2.jpg"}}]} -->';

    const insp = inspectOpaqueBlockChanges(baseMd, addedMd);
    expect(insp.tampered).toEqual([]);
    expect(insp.safeGalleryEdits).toEqual([
      { index: 0, blockType: 'gallery', addedCount: 1, removedCount: 0 },
    ]);

    const preflightRes = runPreflightChecks(
      'content/posts/ja/draft/20261206_01M94GAL000000000000000002-gal.md',
      {
        frontmatter: {
          id: '01M94GAL000000000000000002',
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
    expect(preflightRes.warnings.some((w) => w.includes('Updated gallery images (+1/-0'))).toBe(
      true,
    );

    // Structural tamper reason interpolates "gallery" (not "core:gallery")
    const badColMd =
      '<!--ec:block {"_type":"gallery","_key":"g1","columns":2,"images":[{"_key":"k1","asset":{"url":"/_emdash/api/media/file/01KEY1.jpg"}}]} -->';
    const badInsp = inspectOpaqueBlockChanges(baseMd, badColMd);
    expect(badInsp.tampered[0]?.reason).toContain('on gallery opaque block');

    // Converting gallery -> core:gallery is still rejected by Guard G9
    const convertedMd =
      '<!--ec:block {"_type":"core:gallery","_key":"g1","columns":3,"images":[{"_key":"k1","asset":{"url":"/_emdash/api/media/file/01KEY1.jpg"}}]} -->';
    const convertedInsp = inspectOpaqueBlockChanges(baseMd, convertedMd);
    expect(convertedInsp.tampered).toHaveLength(1);
    expect(convertedInsp.tampered[0]?.reason).toContain('_type changed');
  });

  it('S2: inspectArticleDiff, MCP sync_diff, and CLI emit diff default canonical to ON and support --no-canonical / canonical:false', async () => {
    const id = '01M94DIF000000000000000099';
    const storageKey = '01M94KEY000000000000000099.jpg';
    const relPath = `content/posts/ja/draft/20261206_${id}-diff-default.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'media'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'media', storageKey), 'fake-jpg');

    const baseBody = `Hello\n\n![cover](/_emdash/api/media/file/${storageKey})\n`;
    const diskBody = `Hello edited\n\n![cover](../../../../media/${storageKey})\n`;
    const seedContent = [
      '---',
      `id: ${id}`,
      'title: Diff Default',
      'slug: diff-default',
      'status: draft',
      'locale: ja',
      '---',
      '',
      diskBody,
    ].join('\n');
    const parsedDisk = parseMarkdownLenient(seedContent);
    if (!parsedDisk) throw new Error('parse failed');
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
      slug: 'diff-default',
      lastSyncedAt: nowSec,
    });

    // 1. Default omitted canonical -> canonicalized (no media path noise!)
    const defaultInspect = inspectArticleDiff({ workspaceRoot: tempDir, cache, filePath: relPath });
    expect(defaultInspect.ok).toBe(true);
    expect(defaultInspect.modifiedReason).toBe('content');
    expect(defaultInspect.formattedOutput).toContain('+Hello edited');
    expect(defaultInspect.formattedOutput).not.toContain('![cover]');

    // 2. Explicit canonical: false -> shows raw media path difference
    const rawInspect = inspectArticleDiff({
      workspaceRoot: tempDir,
      cache,
      filePath: relPath,
      canonical: false,
    });
    expect(rawInspect.formattedOutput).toContain(`+![cover](../../../../media/${storageKey})`);
    expect(rawInspect.formattedOutput).toContain(
      `-![cover](/_emdash/api/media/file/${storageKey})`,
    );

    // 3. MCP sync_diff({}) defaults canonical to true; canonical:false opts out
    const server = createMcpServer({ workspaceRoot: tempDir, cache, profilesPath });
    const syncDiff = (
      server as unknown as { _registeredTools: Record<string, { handler: Handler }> }
    )._registeredTools.sync_diff.handler;
    const mcpDefault = await syncDiff({ filePath: relPath, offload: 'never' });
    expect(mcpDefault.content[0].text).not.toContain('![cover]');
    const mcpRaw = await syncDiff({ filePath: relPath, canonical: false, offload: 'never' });
    expect(mcpRaw.content[0].text).toContain(`+![cover](../../../../media/${storageKey})`);

    // 4. CLI emit diff registers both --canonical and --no-canonical
    const probe = new Command();
    registerStatusInitCommands(probe, () => {
      throw new Error('unused');
    });
    const diffCmd = probe.commands.find((c) => c.name() === 'diff');
    const longOpts = diffCmd?.options.map((o) => o.long) ?? [];
    expect(longOpts).toContain('--canonical');
    expect(longOpts).toContain('--no-canonical');
  });

  it('S3: runMediaDiff classifies missing-media-alt, missing-article-alt, text-diff, ignores both-empty, and filters with pre-filter totals', async () => {
    const kNullMedia = '01M94MD1000000000000000001.jpg';
    const kEmptyMedia = '01M94MD2000000000000000002.jpg';
    const kMissingArt = '01M94MD3000000000000000003.jpg';
    const kTextDiff = '01M94MD4000000000000000004.jpg';
    const kBothEmpty = '01M94MD5000000000000000005.jpg';

    cache.upsertSnapshotMediaBatch({
      walkComplete: true,
      records: [
        {
          mediaId: '01M94MM1000000000000000001',
          storageKey: kNullMedia,
          filename: '1.jpg',
          mimeType: 'image/jpeg',
          size: 10,
          alt: null,
          caption: null,
          createdAt: '2026-12-01T00:00:00.000Z',
          cachedAt: null,
          cachePath: null,
          contentHash: null,
          capturedAt: Date.now(),
        },
        {
          mediaId: '01M94MM2000000000000000002',
          storageKey: kEmptyMedia,
          filename: '2.jpg',
          mimeType: 'image/jpeg',
          size: 10,
          alt: '   ',
          caption: null,
          createdAt: '2026-12-01T00:00:00.000Z',
          cachedAt: null,
          cachePath: null,
          contentHash: null,
          capturedAt: Date.now(),
        },
        {
          mediaId: '01M94MM3000000000000000003',
          storageKey: kMissingArt,
          filename: '3.jpg',
          mimeType: 'image/jpeg',
          size: 10,
          alt: 'Present in Media',
          caption: null,
          createdAt: '2026-12-01T00:00:00.000Z',
          cachedAt: null,
          cachePath: null,
          contentHash: null,
          capturedAt: Date.now(),
        },
        {
          mediaId: '01M94MM4000000000000000004',
          storageKey: kTextDiff,
          filename: '4.jpg',
          mimeType: 'image/jpeg',
          size: 10,
          alt: '日本語のALT',
          caption: null,
          createdAt: '2026-12-01T00:00:00.000Z',
          cachedAt: null,
          cachePath: null,
          contentHash: null,
          capturedAt: Date.now(),
        },
        {
          mediaId: '01M94MM5000000000000000005',
          storageKey: kBothEmpty,
          filename: '5.jpg',
          mimeType: 'image/jpeg',
          size: 10,
          alt: null,
          caption: null,
          createdAt: '2026-12-01T00:00:00.000Z',
          cachedAt: null,
          cachePath: null,
          contentHash: null,
          capturedAt: Date.now(),
        },
      ],
    });

    const jaPath = path.join(
      tempDir,
      'content/posts/ja/draft/20261206_01M94JA0000000000000000001-ja.md',
    );
    const enPath = path.join(
      tempDir,
      'content/posts/en/published/20261206_01M94EN0000000000000000001-en.md',
    );
    fs.mkdirSync(path.dirname(jaPath), { recursive: true });
    fs.mkdirSync(path.dirname(enPath), { recursive: true });

    fs.writeFileSync(
      jaPath,
      [
        '---',
        'id: 01M94JA0000000000000000001',
        'title: JA',
        'slug: ja',
        'status: draft',
        'locale: ja',
        '---',
        '',
        `![Article has alt](/_emdash/api/media/file/${kNullMedia})`,
        `![Article has alt 2](/_emdash/api/media/file/${kEmptyMedia})`,
        `![   ](/_emdash/api/media/file/${kMissingArt})`,
        `![  ](/_emdash/api/media/file/${kBothEmpty})`,
      ].join('\n'),
    );
    fs.writeFileSync(
      enPath,
      [
        '---',
        'id: 01M94EN0000000000000000001',
        'title: EN',
        'slug: en',
        'status: published',
        'locale: en',
        '---',
        '',
        `![English localized alt](/_emdash/api/media/file/${kTextDiff})`,
      ].join('\n'),
    );

    const all = runMediaDiff({ workspaceRoot: tempDir, cache, collection: 'posts' });
    expect(all.checkedImages).toBe(5);
    expect(all.totalMismatchCount).toBe(4);
    expect(all.mismatchCount).toBe(4);
    expect(all.byReason).toEqual({
      'missing-media-alt': 2,
      'missing-article-alt': 1,
      'text-diff': 1,
    });
    expect(all.byLocale).toEqual({ ja: 3, en: 1 });

    // Filtered by reason preserves pre-filter totals
    const missingOnly = runMediaDiff({
      workspaceRoot: tempDir,
      cache,
      collection: 'posts',
      reason: 'missing-media-alt',
    });
    expect(missingOnly.totalMismatchCount).toBe(4);
    expect(missingOnly.mismatchCount).toBe(2);
    expect(missingOnly.byReason['missing-media-alt']).toBe(2);

    // Filtered by locale
    const enOnly = runMediaDiff({
      workspaceRoot: tempDir,
      cache,
      collection: 'posts',
      locale: 'en',
    });
    expect(enOnly.totalMismatchCount).toBe(4);
    expect(enOnly.mismatchCount).toBe(1);
    expect(enOnly.mismatches[0]?.reason).toBe('text-diff');

    // Direct filePath outside standard dirs falls back to frontmatter locale
    const directPath = path.join(tempDir, 'loose-note.md');
    fs.writeFileSync(
      directPath,
      `---\nid: 01M94LOOSE0000000000000001\ntitle: Loose\nslug: loose\nstatus: draft\nlocale: fr\n---\n\n![French alt](/_emdash/api/media/file/${kNullMedia})\n`,
    );
    const directRes = runMediaDiff({
      workspaceRoot: tempDir,
      cache,
      filePath: 'loose-note.md',
    });
    expect(directRes.mismatches[0]?.locale).toBe('fr');
    expect(directRes.byLocale).toEqual({ fr: 1 });
  });
});
