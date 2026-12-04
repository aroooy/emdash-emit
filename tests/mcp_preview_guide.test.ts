import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { registerSyncPreviewTool } from '../src/mcp/tools/sync-preview.js';
import { registerSyncGuideTool } from '../src/mcp/tools/sync-guide.js';
import { getEmitGuide } from '../src/presentation/guide.js';
import { loadConfig } from '../src/utils/config.js';
import { calculateHash } from '../src/sync/workspace/index.js';

describe('v0.2.12 S1/S2: sync_preview & sync_guide MCP tools', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-preview-guide-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('sync_preview resolves explicit target and auto-selects single draft/published* candidate', async () => {
    const id1 = '01M8P0ST000000000000000001';
    const rel1 = `content/posts/ja/draft/20261201_${id1}-draft1.md`;
    fs.mkdirSync(path.dirname(path.join(tempDir, rel1)), { recursive: true });
    const content1 = `---\nid: ${id1}\nslug: draft1\ntitle: "Draft 1"\ncollection: posts\nstatus: draft\nlocale: ja\n---\nBody\n`;
    fs.writeFileSync(path.join(tempDir, rel1), content1);
    cache.saveSyncState({
      id: id1,
      slug: 'draft1',
      localFilePath: rel1,
      remoteRev: '1@draft:1',
      localHash: calculateHash(content1),
      status: 'draft',
      lastSyncedAt: Date.now(),
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(
          JSON.stringify({ data: { previewUrl: 'https://example.test/preview/token-1' } }),
          { status: 200 },
        );
      }),
    );

    let previewHandler!: (args: Record<string, unknown>) => Promise<{
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    }>;
    const server = {
      tool: (name: string, _d: string, _s: unknown, fn: typeof previewHandler) => {
        if (name === 'sync_preview') previewHandler = fn;
      },
    } as unknown as McpServer;
    registerSyncPreviewTool(server, () => ({
      root: tempDir,
      paths: {} as never,
      cache,
      config: loadConfig(tempDir),
      auth: { token: 'tok', origin: 'https://example.test', source: 'env' },
      origin: 'https://example.test',
      meta: {
        profile: 'test',
        workspace: tempDir,
        origin: 'https://example.test',
        resolvedBy: 'env',
      },
    }));

    // Auto-select single draft when target is omitted
    const autoRes = JSON.parse((await previewHandler({})).content[0]!.text) as {
      id: string;
      previewUrl?: string;
      adminUrl: string;
    };
    expect(autoRes.id).toBe(id1);
    expect(autoRes.previewUrl).toBe('https://example.test/preview/token-1');
    expect(autoRes.adminUrl).toContain(id1);

    // Explicit target also works when multiple drafts exist
    const id2 = '01M8P0ST000000000000000002';
    const rel2 = `content/posts/en/draft/20261201_${id2}-draft2.md`;
    fs.mkdirSync(path.dirname(path.join(tempDir, rel2)), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, rel2),
      `---\nid: ${id2}\nslug: draft2\ntitle: "Draft 2"\ncollection: posts\nstatus: draft\nlocale: en\n---\nBody\n`,
    );

    const ambigRes = await previewHandler({});
    expect(ambigRes.isError).toBe(true);
    expect(ambigRes.content[0]!.text).toContain('Found 2 draft/staged articles');

    const explicitRes = JSON.parse((await previewHandler({ target: id1 })).content[0]!.text) as {
      id: string;
      previewUrl?: string;
    };
    expect(explicitRes.id).toBe(id1);
    expect(explicitRes.previewUrl).toBe('https://example.test/preview/token-1');
  });

  it('sync_guide returns topic-scoped guide matching src/presentation/guide.ts with 0-HTTP', async () => {
    let guideHandler!: (args: Record<string, unknown>) => Promise<{
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    }>;
    const server = {
      tool: (name: string, _d: string, _s: unknown, fn: typeof guideHandler) => {
        if (name === 'sync_guide') guideHandler = fn;
      },
    } as unknown as McpServer;
    registerSyncGuideTool(server);

    const allRes = await guideHandler({});
    expect(allRes.isError).toBeUndefined();
    expect(allRes.content[0]!.text).toBe(getEmitGuide('all'));

    const mediaRes = await guideHandler({ topic: 'media' });
    expect(mediaRes.content[0]!.text).toBe(getEmitGuide('media'));
    expect(mediaRes.content[0]!.text).toContain('docs/media-id-spaces.md');
  });
});
