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
import { createBaseSnapshot } from '../src/db/baseline.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { initWorkspace, loadConfig } from '../src/utils/config.js';
import { registerSyncStatusTool } from '../src/mcp/tools/sync-status.js';
import { registerSyncDiffTool } from '../src/mcp/tools/sync-diff.js';
import { serializeMarkdown, type Frontmatter } from '../src/utils/frontmatter.js';
import { toMediaRecordId, toStorageKey } from '../src/utils/media-id.js';
import { calculateHash } from '../src/sync/workspace/index.js';
import { inspectArticleDiff, classifyModifiedReason } from '../src/sync/diff.js';
import { getWorkspaceStatus } from '../src/sync/status.js';
import { pushArticle } from '../src/sync/push/index.js';
import { publishArticle } from '../src/sync/orchestrator.js';

describe('ModifiedReason & Diff Clarity (v0.3.4)', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-modified-reason-'));
    initWorkspace(tempDir, { origin: 'https://example.com' });
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function seedSyncedArticle(opts: {
    id: string;
    slug: string;
    body: string;
    diskBody?: string;
    trailingNewlines?: string;
    conflictPending?: number;
    deletePending?: number;
    taxonomyConflictPending?: number;
    bodyConflictPending?: number;
    taxonomyApplyPending?: number;
  }) {
    const relPath = `content/posts/ja/published/20261204_${opts.id}-${opts.slug}.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    const fm: Frontmatter = {
      id: opts.id,
      slug: opts.slug,
      title: `Title ${opts.slug}`,
      status: 'published',
      locale: 'ja',
      collection: 'posts',
      publishedAt: '2026-12-04T00:00:00.000Z',
      taxonomies: {},
      bylines: [],
    };

    const baselineContent = serializeMarkdown(fm, opts.body);
    const diskContent =
      (opts.diskBody !== undefined ? serializeMarkdown(fm, opts.diskBody) : baselineContent) +
      (opts.trailingNewlines ?? '');

    fs.writeFileSync(fullPath, diskContent, 'utf8');

    const baseHash = calculateHash(baselineContent);
    cache.saveBaseSnapshot(
      createBaseSnapshot({
        id: opts.id,
        rev: 'rev-1',
        frontmatter: fm,
        bodyMarkdown: opts.body,
        hash: baseHash,
      }),
    );
    cache.saveSyncState({
      id: opts.id,
      slug: opts.slug,
      status: 'published',
      localFilePath: relPath,
      localHash: baseHash,
      remoteRev: '1@live:rev-1',
      lastSyncedAt: Math.floor(Date.now() / 1000),
      conflictPending: opts.conflictPending ?? 0,
      deletePending: opts.deletePending ?? 0,
      taxonomyConflictPending: opts.taxonomyConflictPending ?? 0,
      bodyConflictPending: opts.bodyConflictPending ?? 0,
      taxonomyApplyPending: opts.taxonomyApplyPending ?? 0,
    });

    return { relPath, fullPath, fm, baselineContent };
  }

  it('Step 0 characterization: pushing a trailing-newline or canonical-vs-mirror file normalizes disk & lands synced', async () => {
    const id = '01M9CHAR000000000000000001';
    const storageKey = '01M9MED0000000000000000001.jpg';
    // Mirror file + media_state on disk so localMediaRefs=true spells ../../../../media/<storageKey>
    fs.mkdirSync(path.join(tempDir, 'media'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'media', storageKey), 'img');
    fs.writeFileSync(
      path.join(tempDir, 'media', '01M9MED0000000000000000001.yaml'),
      `id: 01M9MEDREC0000000000000001\nstorageKey: ${storageKey}\nmimeType: image/jpeg\n`,
    );
    cache.saveMediaState({
      localHash: 'a'.repeat(64),
      mediaId: toMediaRecordId('01M9MEDREC0000000000000001')!,
      storageKey: toStorageKey(storageKey)!,
      url: `/_emdash/api/media/file/${storageKey}`,
      workspacePath: `media/${storageKey}`,
      markdownRef: `media/01M9MED0000000000000000001`,
      status: 'ready',
      uploadedAt: 1700000000,
    });

    const { relPath } = seedSyncedArticle({
      id,
      slug: 'char-test',
      body: `Hello\n\n![alt](/_emdash/api/media/file/${storageKey})`,
      diskBody: `Hello\n\n![alt](../../../../media/${storageKey})`,
      trailingNewlines: '\n\n',
    });

    const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      if (url.includes('/_emdash/api/taxonomies/')) {
        return new Response(JSON.stringify({ terms: [] }), { status: 200 });
      }
      if (url.includes('/_emdash/api/bylines')) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      if (url.includes('/_emdash/api/locks/')) {
        return new Response(JSON.stringify({ acquired: true, released: true }), { status: 200 });
      }
      if (url.includes(`/_emdash/api/content/posts/${id}`) && method === 'GET') {
        return new Response(
          JSON.stringify({
            id,
            slug: 'char-test',
            status: 'published',
            locale: 'ja',
            _rev: 'rev-1',
            liveRevisionId: 'rev-1',
            version: 1,
            data: { title: 'Title char-test', content: { type: 'doc', content: [] } },
          }),
          { status: 200 },
        );
      }
      if (url.includes(`/_emdash/api/content/posts/${id}`) && method === 'PUT') {
        return new Response(
          JSON.stringify({
            id,
            slug: 'char-test',
            status: 'published',
            locale: 'ja',
            _rev: 'rev-2',
            draftRevisionId: 'rev-2',
            version: 2,
            data: { title: 'Title char-test', content: { type: 'doc', content: [] } },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    try {
      await pushArticle(relPath, {
        workspaceRoot: tempDir,
        cache,
        origin: 'https://example.com',
        token: 'tok',
        localMediaRefs: true,
        fetchFn,
      });
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'errors' in err) {
        throw new Error(JSON.stringify((err as { errors: unknown }).errors));
      }
      throw err;
    }

    const statusAfter = getWorkspaceStatus(tempDir, cache, 'posts');
    const diffAfter = inspectArticleDiff({
      workspaceRoot: tempDir,
      cache,
      filePath: statusAfter.items[0]!.filePath,
    });
    expect(statusAfter.items[0]?.syncStatus).toBe('synced');
    expect(diffAfter.status).toBe('synced');
  });

  it('Follow-up 2: publishArticle enforces G15/G16/G17 pending guards with no bypass flags', async () => {
    const id = '01M9PUBG000000000000000001';
    const { relPath } = seedSyncedArticle({
      id,
      slug: 'pending-pub',
      body: 'Body text',
      deletePending: 1,
    });

    await expect(
      publishArticle(relPath, {
        workspaceRoot: tempDir,
        cache,
        origin: 'https://example.com',
        token: 'tok',
        collection: 'posts',
      }),
    ).rejects.toThrow(/delete-pending|DELETE_PENDING_ARTICLE/i);

    cache.saveSyncState({
      ...cache.getSyncState(id)!,
      deletePending: 0,
      taxonomyApplyPending: 1,
    });

    await expect(
      publishArticle(relPath, {
        workspaceRoot: tempDir,
        cache,
        origin: 'https://example.com',
        token: 'tok',
        collection: 'posts',
      }),
    ).rejects.toThrow(/taxonomy|TAXONOMY_APPLY_PENDING/i);
  });

  it('Golden equivalence & whitespace-only: classifyModifiedReason handles normalized-equivalent and whitespace-only cases', () => {
    const storageKey = '01M9MED0000000000000000002.jpg';

    // 1) Mirror vs canonical URL equivalence
    const equiv = classifyModifiedReason({
      additions: 0,
      deletions: 0,
      baseText: `Hello\n\n![alt](../../../../media/${storageKey})\n`,
      canonicalText: `Hello\n\n![alt](/_emdash/api/media/file/${storageKey})\n`,
      localText: `Hello\n\n![alt](/_emdash/api/media/file/${storageKey})`,
      matchesNormalized: false,
    });
    expect(equiv.reason).toBe('equivalent-after-normalization');

    // 2) Strict whitespace/newline-only equality
    const ws = classifyModifiedReason({
      additions: 0,
      deletions: 0,
      baseText: 'Hello world\n',
      localText: 'Hello world\r\n',
      matchesNormalized: false,
    });
    expect(ws.reason).toBe('whitespace-only');
  });

  it('conservative fallback: unknown 0-line difference falls back to content instead of whitespace-only', () => {
    const classified = classifyModifiedReason({
      additions: 0,
      deletions: 0,
      baseText: 'alpha',
      localText: 'beta',
      matchesNormalized: false,
    });
    expect(classified.reason).toBe('content');
  });

  it('pending flags align across diff and status, and real content edits always override pending-flag', () => {
    const idTax = '01M9PEND000000000000000001';
    const { relPath: relTax } = seedSyncedArticle({
      id: idTax,
      slug: 'pend-tax',
      body: 'Body text',
      taxonomyApplyPending: 1,
    });

    const diffTax = inspectArticleDiff({ workspaceRoot: tempDir, cache, filePath: relTax });
    const statusTax = getWorkspaceStatus(tempDir, cache, 'posts');
    expect(diffTax.status).toBe('modified');
    expect(diffTax.modifiedReason).toBe('pending-flag');
    expect(diffTax.formattedOutput).toContain('taxonomyApplyPending');
    expect(diffTax.formattedOutput).toContain('re-push to apply');
    expect(statusTax.items.find((i) => i.id === idTax)?.modifiedReason).toBe('pending-flag');

    const idConf = '01M9PEND000000000000000002';
    const { relPath: relConf } = seedSyncedArticle({
      id: idConf,
      slug: 'pend-conf',
      body: 'Body text',
      conflictPending: 1,
    });
    const diffConf = inspectArticleDiff({ workspaceRoot: tempDir, cache, filePath: relConf });
    expect(diffConf.modifiedReason).toBe('pending-flag');
    expect(diffConf.formattedOutput).toContain('content/<collection>/conflicts/');

    // Negative test: pending flag + real content edit -> 'content' wins!
    const fullTax = path.join(tempDir, relTax);
    fs.writeFileSync(fullTax, fs.readFileSync(fullTax, 'utf8') + '\nReal body edit.\n', 'utf8');
    const diffMixed = inspectArticleDiff({ workspaceRoot: tempDir, cache, filePath: relTax });
    const statusMixed = getWorkspaceStatus(tempDir, cache, 'posts');
    expect(diffMixed.modifiedReason).toBe('content');
    expect(diffMixed.formattedOutput).toContain('Status: 🟡 Modified\n');
    expect(diffMixed.formattedOutput).not.toContain('pending flag:');
    expect(statusMixed.items.find((i) => i.id === idTax)?.modifiedReason).toBe('content');
  });

  it('CLI/MCP symmetry: sync_status and sync_diff preserve modifiedReason and Status guidance identically', async () => {
    const id = '01M9SYMM000000000000000001';
    const { relPath } = seedSyncedArticle({
      id,
      slug: 'symm-test',
      body: 'Body text',
      taxonomyApplyPending: 1,
    });

    type ToolHandler = (args: Record<string, unknown>) => Promise<{
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    }>;
    let statusHandler!: ToolHandler;
    let diffHandler!: ToolHandler;
    const mockServer = {
      tool: (name: string, _d: string, _s: unknown, fn: ToolHandler) => {
        if (name === 'sync_status') statusHandler = fn;
        if (name === 'sync_diff') diffHandler = fn;
      },
    } as unknown as McpServer;

    const resolveCtx = () => ({
      root: tempDir,
      paths: {} as never,
      cache,
      config: loadConfig(tempDir),
      auth: { token: 'tok', origin: 'https://example.com', source: 'env' as const },
      origin: 'https://example.com',
      meta: {
        profile: 'test',
        workspace: tempDir,
        origin: 'https://example.com',
        resolvedBy: 'env',
      },
    });
    registerSyncStatusTool(mockServer, resolveCtx);
    registerSyncDiffTool(mockServer, resolveCtx);

    const statusRes = await statusHandler({ collection: 'posts' });
    const diffRes = await diffHandler({ filePath: relPath, offload: 'never' });

    const statusPayload = JSON.parse(statusRes.content[0]!.text.split('\n\n_meta:')[0]!) as {
      actionRequired: Array<{ id: string; modifiedReason?: string }>;
    };
    const coreDiff = inspectArticleDiff({ workspaceRoot: tempDir, cache, filePath: relPath });
    const coreStatus = getWorkspaceStatus(tempDir, cache, 'posts');

    expect(statusPayload.actionRequired[0]?.modifiedReason).toBe(
      coreStatus.items[0]?.modifiedReason,
    );
    expect(statusPayload.actionRequired[0]?.modifiedReason).toBe(coreDiff.modifiedReason);
    expect(diffRes.content[0]!.text).toContain(coreDiff.formattedOutput);
  });

  it('S1 characterization (Request 43): canonical baseline vs disk-spelling mirror on disk resolves synced without [ws]', () => {
    const id = '01M9S1CH000000000000000001';
    const storageKey = '01M9MED0000000000000000003.jpg';
    fs.mkdirSync(path.join(tempDir, 'media'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'media', storageKey), 'img');
    fs.writeFileSync(
      path.join(tempDir, 'media', '01M9MED0000000000000000003.yaml'),
      `id: 01M9MEDREC0000000000000003\nstorageKey: ${storageKey}\nmimeType: image/jpeg\n`,
    );

    const { relPath } = seedSyncedArticle({
      id,
      slug: 's1-char',
      body: `Hello\n\n![alt](/_emdash/api/media/file/${storageKey})`,
      diskBody: `Hello\n\n![alt](../../../../media/${storageKey})`,
    });

    const diff = inspectArticleDiff({ workspaceRoot: tempDir, cache, filePath: relPath });
    const status = getWorkspaceStatus(tempDir, cache, 'posts');
    expect(diff.status).toBe('synced');
    expect(diff.modifiedReason).toBeUndefined();
    expect(status.items[0]?.syncStatus).toBe('synced');
  });
});
