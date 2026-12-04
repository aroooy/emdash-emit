import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { pullMedia } from '../src/sync/media/index.js';
import { registerPruneMediaCommand } from '../src/cli/commands/media.js';
import { registerSyncPullTools } from '../src/mcp/tools/sync-pull.js';
import { calculateHash } from '../src/sync/workspace/index.js';
import { loadConfig } from '../src/utils/config.js';
import { asMediaRecordId, asStorageKey } from '../src/utils/media-id.js';

function trackArticle(
  cache: CacheDatabase,
  workspaceRoot: string,
  relPath: string,
  id: string,
  slug: string,
  content: string,
  status: 'draft' | 'published' = 'published',
): void {
  const fullPath = path.join(workspaceRoot, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  cache.saveSyncState({
    id,
    slug,
    localFilePath: relPath,
    remoteRev: status === 'published' ? '1@live:1' : '1@draft:1',
    localHash: calculateHash(content),
    status,
    lastSyncedAt: Date.now(),
  });
}

describe('v0.2.11: prune-media / forcePruneUnreferencedMirrors', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-prune-media-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('quarantines only unreferenced attributable mirrors (and unreferenced drafts) into media/_trash/ with 0 HTTP', async () => {
    const stemA = '01M8KEYA000000000000000001';
    const idA = '01M8MEDA000000000000000001';
    const stemB = '01M8KEYB000000000000000002';
    const idB = '01M8MEDB000000000000000002';
    const stemC = '01M8KEYC000000000000000003';
    const idC = '01M8MEDC000000000000000003';

    trackArticle(
      cache,
      tempDir,
      'content/posts/ja/published/20261201_01M8POST000000000000000001-pub.md',
      '01M8POST000000000000000001',
      'pub',
      `---\nid: 01M8POST000000000000000001\nslug: pub\ntitle: "Pub"\ncollection: posts\nstatus: published\nlocale: ja\n---\n![A](../../../../media/${stemA}.png)\n`,
    );

    // Rescue copy in conflicts/ references stemB
    fs.mkdirSync(path.join(tempDir, 'content', 'posts', 'conflicts'), { recursive: true });
    fs.writeFileSync(
      path.join(
        tempDir,
        'content',
        'posts',
        'conflicts',
        '20261201_01M8POST000000000000000002.conflict.md',
      ),
      `---\nid: 01M8POST000000000000000002\nslug: conflict\ntitle: "Conflict"\ncollection: posts\nstatus: draft\nlocale: ja\n---\n![B](../../media/${stemB}.jpg)\n`,
    );

    const mediaDir = path.join(tempDir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });

    // A: referenced by published article
    fs.writeFileSync(path.join(mediaDir, `${stemA}.png`), 'png-a');
    fs.writeFileSync(
      path.join(mediaDir, `${stemA}.yaml`),
      `id: ${idA}\nstorageKey: ${stemA}.png\n`,
    );
    cache.saveMediaState({
      storageKey: asStorageKey(`${stemA}.png`),
      mediaId: asMediaRecordId(idA),
      url: `/_emdash/api/media/file/${stemA}.png`,
      workspacePath: `media/${stemA}.png`,
      markdownRef: stemA,
      status: 'ready',
    });

    // B: referenced only by conflicts/ rescue copy
    fs.writeFileSync(path.join(mediaDir, `${stemB}.jpg`), 'jpg-b');
    fs.writeFileSync(
      path.join(mediaDir, `${stemB}.yaml`),
      `id: ${idB}\nstorageKey: ${stemB}.jpg\n`,
    );

    // C: unreferenced but attributable
    fs.writeFileSync(path.join(mediaDir, `${stemC}.webp`), 'webp-c');
    fs.writeFileSync(
      path.join(mediaDir, `${stemC}.yaml`),
      `id: ${idC}\nstorageKey: ${stemC}.webp\n`,
    );
    cache.saveMediaState({
      storageKey: asStorageKey(`${stemC}.webp`),
      mediaId: asMediaRecordId(idC),
      url: `/_emdash/api/media/file/${stemC}.webp`,
      workspacePath: `media/${stemC}.webp`,
      markdownRef: stemC,
      status: 'ready',
    });

    // D: unattributable (no companion) -> untouched
    fs.writeFileSync(path.join(mediaDir, 'manual-untracked-asset.png'), 'raw-d');

    // Unreferenced staged file in media/drafts/
    fs.mkdirSync(path.join(mediaDir, 'drafts'), { recursive: true });
    fs.writeFileSync(path.join(mediaDir, 'drafts', 'abandoned.png'), 'draft-img');

    const res = await pullMedia({
      workspaceRoot: tempDir,
      cache,
      forcePrune: true,
      fetchFn: (() => {
        throw new Error('HTTP must not be called during forcePrune');
      }) as unknown as typeof fetch,
    });

    expect(res.quarantinedStems).toEqual([stemC, 'drafts/abandoned']);
    expect(res.keptReferenced).toBe(2);
    expect(res.keptUnattributable).toBe(1);

    // A, B, D remain in media/
    expect(fs.existsSync(path.join(mediaDir, `${stemA}.png`))).toBe(true);
    expect(fs.existsSync(path.join(mediaDir, `${stemB}.jpg`))).toBe(true);
    expect(fs.existsSync(path.join(mediaDir, 'manual-untracked-asset.png'))).toBe(true);

    // C and drafts/abandoned moved to media/_trash/
    expect(fs.existsSync(path.join(mediaDir, `${stemC}.webp`))).toBe(false);
    expect(fs.existsSync(path.join(mediaDir, `${stemC}.yaml`))).toBe(false);
    expect(fs.existsSync(path.join(mediaDir, '_trash', `${stemC}.deleted.webp`))).toBe(true);
    expect(fs.existsSync(path.join(mediaDir, '_trash', `${stemC}.deleted.yaml`))).toBe(true);
    expect(fs.existsSync(path.join(mediaDir, '_trash', 'drafts--abandoned.deleted.png'))).toBe(
      true,
    );

    // media_state updated: A kept, C deleted
    expect(cache.getMediaState(`${stemA}.png`)).not.toBeNull();
    expect(cache.getMediaState(`${stemC}.webp`)).toBeNull();
  });

  it('refuses with G25 MEDIA_FORCE_PRUNE_DIRTY_TREE when modified, untracked, or invalid articles exist', async () => {
    const stemC = '01M8KEYC000000000000000003';
    const idC = '01M8MEDC000000000000000003';
    const mediaDir = path.join(tempDir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.writeFileSync(path.join(mediaDir, `${stemC}.png`), 'png-c');
    fs.writeFileSync(path.join(mediaDir, `${stemC}.yaml`), `id: ${idC}\n`);

    // Untracked article
    const draftPath = path.join(
      tempDir,
      'content',
      'posts',
      'ja',
      'draft',
      '20261201_01M8POST000000000000000009-new.md',
    );
    fs.mkdirSync(path.dirname(draftPath), { recursive: true });
    fs.writeFileSync(
      draftPath,
      '---\nid: 01M8POST000000000000000009\nslug: new\ntitle: "New"\ncollection: posts\nstatus: draft\nlocale: ja\n---\nBody\n',
    );

    await expect(
      pullMedia({ workspaceRoot: tempDir, cache, forcePrune: true }),
    ).rejects.toMatchObject({ code: 'MEDIA_FORCE_PRUNE_DIRTY_TREE' });
    expect(fs.existsSync(path.join(mediaDir, `${stemC}.png`))).toBe(true);
  });

  it('protects collision-suffixed mirrors via companion record ID and rejects mode conflicts', async () => {
    const mediaId = '01M8MEDC011000000000000001';
    const collStem = `shared-name--${mediaId}`;

    trackArticle(
      cache,
      tempDir,
      'content/posts/ja/published/20261201_01M8POST000000000000000005-hero.md',
      '01M8POST000000000000000005',
      'hero',
      `---\nid: 01M8POST000000000000000005\nslug: hero\ntitle: "Hero"\ncollection: posts\nstatus: published\nlocale: ja\nfeaturedImage: "${mediaId}"\n---\nBody\n`,
    );

    const mediaDir = path.join(tempDir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.writeFileSync(path.join(mediaDir, `${collStem}.png`), 'coll-png');
    fs.writeFileSync(path.join(mediaDir, `${collStem}.yaml`), `id: ${mediaId}\n`);

    const res = await pullMedia({ workspaceRoot: tempDir, cache, forcePrune: true });
    expect(res.keptReferenced).toBe(1);
    expect(res.quarantinedStems).toEqual([]);
    expect(fs.existsSync(path.join(mediaDir, `${collStem}.png`))).toBe(true);

    await expect(
      pullMedia({
        workspaceRoot: tempDir,
        cache,
        forcePrune: true,
        storageKeys: ['01M8KEY0000000000000000001.png' as never],
      }),
    ).rejects.toMatchObject({ code: 'FORCE_PRUNE_MODE_CONFLICT' });
  });

  it('wires emit prune-media CLI and sync_prune_media MCP tool cleanly', async () => {
    const program = new Command();
    registerPruneMediaCommand(program, () => ({
      root: tempDir,
      paths: {} as never,
      cache,
      config: loadConfig(tempDir),
      auth: { token: '', origin: '', source: 'env' },
      origin: '',
    }));
    const cmd = program.commands.find((c) => c.name() === 'prune-media');
    expect(cmd).toBeDefined();

    let pruneHandler!: (args: Record<string, unknown>) => Promise<{
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    }>;
    const server = {
      tool: (name: string, _d: string, _s: unknown, fn: typeof pruneHandler) => {
        if (name === 'sync_prune_media') pruneHandler = fn;
      },
    } as unknown as McpServer;
    registerSyncPullTools(server, () => ({
      root: tempDir,
      paths: {} as never,
      cache,
      config: loadConfig(tempDir),
      auth: { token: '', origin: '', source: 'env' },
      origin: '',
      meta: {
        profile: 'test',
        workspace: tempDir,
        origin: '',
        resolvedBy: 'env',
      },
    }));

    const mcpRes = await pruneHandler({});
    expect(mcpRes.isError).toBeUndefined();
    expect(mcpRes.content[0]!.text).toContain(
      'Pruned 0 unreferenced media stem(s) to media/_trash/',
    );
  });
});
