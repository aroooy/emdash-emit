import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { pushArticle } from '../src/sync/push/index.js';
import { registerSyncPushTool } from '../src/mcp/tools/sync-push.js';
import { loadConfig } from '../src/utils/config.js';
import { calculateHash } from '../src/sync/workspace/index.js';

describe('v0.2.10 S3: push timingsMs & timeout recovery guidance', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-timings-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('populates timingsMs on PushResult and surfaces timing line + timeout guidance in sync_push', async () => {
    const id = '01M8R61VTJHWQHJKPFRPRT1EWF';
    const relPath = `content/posts/en/draft/20261124_${id}-timings.md`;
    fs.mkdirSync(path.join(tempDir, 'content', 'posts', 'en', 'draft'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, relPath),
      `---\nid: ${id}\nslug: timings\ntitle: "Timings"\ncollection: posts\nstatus: draft\nlocale: en\n---\nNew body\n`,
    );

    cache.saveBaseSnapshot({
      id,
      rev: '1',
      hash: calculateHash('Old body\n'),
      frontmatterYaml: JSON.stringify({
        id,
        slug: 'timings',
        title: 'Timings',
        collection: 'posts',
        status: 'draft',
        locale: 'en',
      }),
      bodyMarkdown: 'Old body\n',
      savedAt: Date.now(),
    });
    cache.saveSyncState({
      id,
      slug: 'timings',
      localFilePath: relPath,
      remoteRev: '1@draft:1',
      localHash: calculateHash('old'),
      status: 'draft',
      lastSyncedAt: Date.now(),
    });

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/bylines')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url.includes('/lock')) {
        return new Response(JSON.stringify({ data: { acquired: true, token: 'lock-1' } }), {
          status: 200,
        });
      }
      if (init?.method === 'PUT') {
        return new Response(JSON.stringify({ data: { id, _rev: '2', draftRevisionId: '2' } }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    });
    vi.stubGlobal('fetch', mockFetch);

    const directRes = await pushArticle(relPath, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.test',
      token: 'tok',
      noTaxonomyAudit: true,
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(directRes.timingsMs).toBeDefined();
    expect(directRes.timingsMs!.totalMs).toBeGreaterThanOrEqual(0);
    expect(directRes.timingsMs!.writeRequestMs).toBeGreaterThanOrEqual(0);
    expect(directRes.timingsMs!.commitMs).toBeGreaterThanOrEqual(0);

    let pushDesc = '';
    let pushHandler!: (args: Record<string, unknown>) => Promise<{
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    }>;
    const server = {
      tool: (name: string, desc: string, _s: unknown, fn: typeof pushHandler) => {
        if (name === 'sync_push') {
          pushDesc = desc;
          pushHandler = fn;
        }
      },
    } as unknown as McpServer;
    registerSyncPushTool(server, () => ({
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

    expect(pushDesc).toContain('sync_status({ search: "<ULID or slug>" })');

    // Touch body again to trigger a second push via MCP
    fs.writeFileSync(
      path.join(tempDir, relPath),
      `---\nid: ${id}\nslug: timings\ntitle: "Timings"\ncollection: posts\nstatus: draft\nlocale: en\n---\nNew body 2\n`,
    );
    const mcpRes = await pushHandler({ filePath: relPath, noTaxonomyAudit: true });
    expect(mcpRes.isError).toBeUndefined();
    expect(mcpRes.content[0]!.text).toContain('⏱️ Timings: total=');
  });
});
