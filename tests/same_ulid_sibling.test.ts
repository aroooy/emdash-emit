import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { findSameUlidSiblingWarnings, getWorkspaceStatus } from '../src/sync/status.js';
import { registerSyncStatusTool } from '../src/mcp/tools/sync-status.js';
import { registerSyncPushTool } from '../src/mcp/tools/sync-push.js';
import { loadConfig } from '../src/utils/config.js';
import { calculateHash } from '../src/sync/workspace/index.js';

describe('v0.2.10 S2: SAME_ULID_SIBLING warning', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-sibling-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('detects SAME_ULID_SIBLING for invalid typo file without false-positiving on distinct multi-locale ULIDs', async () => {
    const thId = '01M8R61VTJHWQHJKPFRPRT1EWF';
    const enId = '01M86A0V031V5WT25GJJ12JFMK';

    fs.mkdirSync(path.join(tempDir, 'content', 'posts', 'th', 'draft'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'content', 'posts', 'en', 'published'), { recursive: true });

    const relCanonicalTh = `content/posts/th/draft/20261124_${thId}-canonical.md`;
    const canonicalThPath = path.join(tempDir, relCanonicalTh);
    const canonicalThContent = `---\nid: ${thId}\nslug: canonical\ntitle: "Canonical"\ncollection: posts\nstatus: draft\nlocale: th\ntranslationGroup: ${enId}\n---\nBody\n`;
    fs.writeFileSync(canonicalThPath, canonicalThContent);
    cache.saveSyncState({
      id: thId,
      slug: 'canonical',
      localFilePath: relCanonicalTh,
      remoteRev: '1@draft:1',
      localHash: calculateHash(canonicalThContent),
      status: 'draft',
      lastSyncedAt: Date.now(),
    });

    const typoThPath = path.join(
      tempDir,
      'content',
      'posts',
      'th',
      'draft',
      `20261124_${thId}-フット.md`,
    );
    fs.writeFileSync(typoThPath, 'Stray replacement line without frontmatter\n');

    fs.writeFileSync(
      path.join(tempDir, 'content', 'posts', 'en', 'published', `20261124_${enId}-english.md`),
      `---\nid: ${enId}\nslug: english\ntitle: "English"\ncollection: posts\nstatus: published\nlocale: en\ntranslationGroup: ${enId}\n---\nBody\n`,
    );

    const status = getWorkspaceStatus(tempDir, cache, 'posts');
    const warnings = findSameUlidSiblingWarnings(status.items);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.message).toContain('[SAME_ULID_SIBLING]');
    expect(warnings[0]!.id).toBe(thId);
    expect(warnings[0]!.filePath).toContain(`${thId}-フット.md`);
    expect(warnings[0]!.siblingPath).toContain(`${thId}-canonical.md`);

    // sync_status exposes SAME_ULID_SIBLING in warnings[]
    let statusHandler!: (args: Record<string, unknown>) => Promise<{
      content: Array<{ type: string; text: string }>;
    }>;
    const server = {
      tool: (name: string, _d: string, _s: unknown, fn: typeof statusHandler) => {
        if (name === 'sync_status') statusHandler = fn;
      },
    } as unknown as McpServer;
    registerSyncStatusTool(server, () => ({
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

    const statusJson = JSON.parse((await statusHandler({})).content[0]!.text) as {
      warnings?: string[];
    };
    expect(statusJson.warnings?.some((w) => w.includes('[SAME_ULID_SIBLING]'))).toBe(true);

    // Removing the typo file clears the warning completely (distinct multi-locale ULIDs never warn)
    fs.unlinkSync(typoThPath);
    const cleanStatus = getWorkspaceStatus(tempDir, cache, 'posts');
    expect(findSameUlidSiblingWarnings(cleanStatus.items)).toEqual([]);
  });

  it('surfaces SAME_ULID_SIBLING warning on sync_push for the target ULID', async () => {
    const thId = '01M8R61VTJHWQHJKPFRPRT1EWF';
    fs.mkdirSync(path.join(tempDir, 'content', 'posts', 'th', 'draft'), { recursive: true });

    const relCanonical = `content/posts/th/draft/20261124_${thId}-Canonical.md`;
    const canonicalContent = `---\nid: ${thId}\nslug: canonical\ntitle: "Canonical"\ncollection: posts\nstatus: draft\nlocale: th\n---\nUpdated body\n`;
    fs.writeFileSync(path.join(tempDir, relCanonical), canonicalContent);
    fs.writeFileSync(
      path.join(tempDir, 'content', 'posts', 'th', 'draft', `20261124_${thId}-フット.md`),
      'Accidental 1-line typo file\n',
    );

    cache.saveBaseSnapshot({
      id: thId,
      rev: '1',
      hash: calculateHash('Old body\n'),
      frontmatterYaml: JSON.stringify({
        id: thId,
        slug: 'canonical',
        title: 'Canonical',
        collection: 'posts',
        status: 'draft',
        locale: 'th',
      }),
      bodyMarkdown: 'Old body\n',
      savedAt: Date.now(),
    });
    cache.saveSyncState({
      id: thId,
      slug: 'canonical',
      localFilePath: relCanonical,
      remoteRev: '1@draft:1',
      localHash: calculateHash('old'),
      status: 'draft',
      lastSyncedAt: Date.now(),
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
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
        if (url.includes('/terms') && (!init?.method || init.method === 'GET')) {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        if (init?.method === 'PUT') {
          return new Response(
            JSON.stringify({ data: { id: thId, _rev: '2', draftRevisionId: '2' } }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ data: {} }), { status: 200 });
      }),
    );

    let pushHandler!: (args: Record<string, unknown>) => Promise<{
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    }>;
    const server = {
      tool: (name: string, _d: string, _s: unknown, fn: typeof pushHandler) => {
        if (name === 'sync_push') pushHandler = fn;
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

    const res = await pushHandler({ filePath: relCanonical, noTaxonomyAudit: true });
    expect(res.isError).toBeUndefined();
    expect(res.content[0]!.text).toContain('[SAME_ULID_SIBLING]');
  });
});
