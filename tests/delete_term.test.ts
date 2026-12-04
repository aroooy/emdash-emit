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
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { registerSyncDeleteTermTool } from '../src/mcp/tools/sync-delete-term.js';
import {
  createLocalDraftTerm,
  deleteTaxonomyTerm,
  pullTaxonomies,
  readTaxonomyDir,
  TermHasChildrenDeletionForbiddenError,
  TermInUseDeletionForbiddenError,
} from '../src/sync/taxonomies.js';
import { loadConfig } from '../src/utils/config.js';

type ToolHandler = (args: Record<string, unknown>) => Promise<{
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}>;

function createMockServer(): { server: McpServer; handlers: Record<string, ToolHandler> } {
  const handlers: Record<string, ToolHandler> = {};
  const server = {
    tool: (name: string, _d: string, _s: unknown, fn: ToolHandler) => {
      handlers[name] = fn;
    },
  } as unknown as McpServer;
  return { server, handlers };
}

function makeResolveContext(tempDir: string, cache: CacheDatabase) {
  return () => ({
    root: tempDir,
    paths: {} as never,
    cache,
    config: loadConfig(tempDir),
    auth: { token: 'tok', origin: 'https://example.test', source: 'env' as const },
    origin: 'https://example.test',
    meta: {
      profile: 'test',
      workspace: tempDir,
      origin: 'https://example.test',
      resolvedBy: 'env',
    },
  });
}

describe('v0.2.17: deleteTaxonomyTerm & sync_delete_term', () => {
  let tempDir: string;
  let cache: CacheDatabase;
  const origEnvOffline = process.env.EMIT_OFFLINE;

  beforeEach(() => {
    delete process.env.EMIT_OFFLINE;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-v0217-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    if (origEnvOffline === undefined) delete process.env.EMIT_OFFLINE;
    else process.env.EMIT_OFFLINE = origEnvOffline;
    cache.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('S1: _trash/ is excluded from readTaxonomyDir() and preserved by pullTaxonomies() pruning', async () => {
    const trashFile = path.join(tempDir, 'categories', '_trash', 'old.deleted.yaml');
    fs.mkdirSync(path.dirname(trashFile), { recursive: true });
    fs.writeFileSync(
      trashFile,
      'id: 01M8TRASH00000000000000001\nslug: old-trash\nname: Old Trash\nlocale: ja\n',
    );

    expect(readTaxonomyDir(path.join(tempDir, 'categories'))).toEqual([]);

    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
    );
    await pullTaxonomies({
      workspaceRoot: tempDir,
      origin: 'https://example.test',
      token: 'tok',
      fetchFn: fetchMock as typeof fetch,
    });
    expect(fs.existsSync(trashFile)).toBe(true);
  });

  it('S1: deletes offline drafts/ term with 0-HTTP even under EMIT_OFFLINE=1 and backs up to _trash/', async () => {
    const created = createLocalDraftTerm({
      workspaceRoot: tempDir,
      taxonomy: 'tag',
      slug: 'offline-draft-tag',
      name: 'Offline Draft Tag',
      locale: 'ja',
    });

    process.env.EMIT_OFFLINE = '1';
    const res = await deleteTaxonomyTerm({
      workspaceRoot: tempDir,
      taxonomy: 'tag',
      target: created.filePath,
    });

    expect(res.action).toBe('deleted-draft');
    expect(res.isDraft).toBe(true);
    expect(res.backupPath).toMatch(/^tags\/_trash\/.*\.deleted\.yaml$/);
    expect(fs.existsSync(path.join(tempDir, created.filePath))).toBe(false);
    expect(fs.existsSync(path.join(tempDir, res.backupPath!))).toBe(true);
    expect(readTaxonomyDir(path.join(tempDir, 'tags'))).toEqual([]);
  });

  it('S1: enforces ULID child protection (TERM_HAS_CHILDREN_PROTECTION) and local article reference protection (TERM_IN_USE_PROTECTION)', async () => {
    const parentId = '01M8CAT0000000000000000001';
    const childId = '01M8CAT0000000000000000002';
    const jaCatDir = path.join(tempDir, 'categories', 'ja');
    fs.mkdirSync(jaCatDir, { recursive: true });
    fs.writeFileSync(
      path.join(jaCatDir, `${parentId}-Parent.yaml`),
      `id: ${parentId}\nslug: parent-cat\nname: Parent\nlocale: ja\n`,
    );
    fs.writeFileSync(
      path.join(jaCatDir, `${childId}-Child.yaml`),
      `id: ${childId}\nslug: child-cat\nname: Child\nlocale: ja\nparentId: ${parentId}\n`,
    );

    // 1. Parent with child blocked by ULID match (0-HTTP)
    await expect(
      deleteTaxonomyTerm({
        workspaceRoot: tempDir,
        taxonomy: 'category',
        target: parentId,
        origin: 'https://example.test',
        token: 'tok',
      }),
    ).rejects.toThrow(TermHasChildrenDeletionForbiddenError);

    // 2. Local article referencing child-cat blocks deletion
    const postPath = path.join(
      tempDir,
      'content',
      'posts',
      'ja',
      'draft',
      '20261204_01M8P0ST000000000000000001-ref.md',
    );
    fs.mkdirSync(path.dirname(postPath), { recursive: true });
    fs.writeFileSync(
      postPath,
      '---\nid: 01M8P0ST000000000000000001\nslug: ref\ntitle: Ref\ncollection: posts\nstatus: draft\nlocale: ja\ntaxonomies:\n  categories:\n    - child-cat\n---\nBody\n',
    );

    await expect(
      deleteTaxonomyTerm({
        workspaceRoot: tempDir,
        taxonomy: 'category',
        target: childId,
        origin: 'https://example.test',
        token: 'tok',
      }),
    ).rejects.toThrow(TermInUseDeletionForbiddenError);

    // 3. dryRun returns children/references + fresh snapshot warning without throwing or mutating disk
    const now = Date.now();
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: now,
      articleCount: 1,
      mediaCount: 0,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 5,
    });
    cache.upsertSnapshotArticlesBatch({
      collection: 'posts',
      walkComplete: true,
      records: [
        {
          id: '01M8SNAP000000000000000099',
          collection: 'posts',
          slug: 'snap-ref',
          title: 'Snap Ref',
          status: 'published',
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-01T00:00:00Z',
          publishedAt: '2026-12-01T00:00:00Z',
          comparisonRev: '1@live:1',
          excerpt: null,
          bodyMarkdown: 'Body',
          bodySource: 'list-live',
          categoriesJson: JSON.stringify(['child-cat']),
          tagsJson: '[]',
          taxonomyVerified: 1,
          featuredImage: null,
          seoJson: '{}',
          locale: 'ja',
          bylinesJson: '[]',
          translationGroup: null,
          capturedAt: now,
        },
      ],
    });

    const dryRes = await deleteTaxonomyTerm({
      workspaceRoot: tempDir,
      taxonomy: 'category',
      target: childId,
      dryRun: true,
      cache,
    });
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.referencedBy).toHaveLength(1);
    expect(dryRes.snapshotStatus).toBe('fresh');
    expect(dryRes.snapshotReferencedCount).toBe(1);
  });

  it('S1/S2: synced DELETE handles percent-encoded CJK slug, 200/404/400, locale ambiguity, EMIT_OFFLINE, and MCP sync_delete_term', async () => {
    const cjkId = '01M8TAG0000000000000000001';
    const dupJaId = '01M8TAG0000000000000000002';
    const dupEnId = '01M8TAG0000000000000000003';
    const jaDir = path.join(tempDir, 'tags', 'ja');
    const enDir = path.join(tempDir, 'tags', 'en');
    fs.mkdirSync(jaDir, { recursive: true });
    fs.mkdirSync(enDir, { recursive: true });

    fs.writeFileSync(
      path.join(jaDir, `${cjkId}-カメラ.yaml`),
      `id: ${cjkId}\nslug: "%e3%82%ab%e3%83%a1%e3%83%a9"\nname: カメラ\nlocale: ja\n`,
    );
    fs.writeFileSync(
      path.join(jaDir, `${dupJaId}-shared.yaml`),
      `id: ${dupJaId}\nslug: shared\nname: Shared JA\nlocale: ja\n`,
    );
    fs.writeFileSync(
      path.join(enDir, `${dupEnId}-shared.yaml`),
      `id: ${dupEnId}\nslug: shared\nname: Shared EN\nlocale: en\n`,
    );

    // 1. Multi-locale ambiguity error without --locale
    await expect(
      deleteTaxonomyTerm({
        workspaceRoot: tempDir,
        taxonomy: 'tag',
        target: 'shared',
        dryRun: true,
      }),
    ).rejects.toThrow(/Multiple tag terms match slug "shared"/);

    // 2. EMIT_OFFLINE=1 blocks synced remote deletion
    process.env.EMIT_OFFLINE = '1';
    await expect(
      deleteTaxonomyTerm({
        workspaceRoot: tempDir,
        taxonomy: 'tag',
        target: cjkId,
        origin: 'https://example.test',
        token: 'tok',
      }),
    ).rejects.toMatchObject({ code: 'OFFLINE_MODE_NETWORK_FORBIDDEN' });
    delete process.env.EMIT_OFFLINE;

    // 3. 400 error leaves local file untouched
    const failFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'Cannot delete' } }), { status: 400 }),
    );
    await expect(
      deleteTaxonomyTerm({
        workspaceRoot: tempDir,
        taxonomy: 'tag',
        target: cjkId,
        origin: 'https://example.test',
        token: 'tok',
        fetchFn: failFetch as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'TERM_DELETE_FAILED' });
    expect(fs.existsSync(path.join(jaDir, `${cjkId}-カメラ.yaml`))).toBe(true);

    // 4. 200 deletes canonical percent-encoded slug via MCP sync_delete_term & tracks _meta.httpRequests: 1
    let seenUrl = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        seenUrl = typeof input === 'string' ? input : input.toString();
        expect((init?.method || '').toUpperCase()).toBe('DELETE');
        if (seenUrl.includes('shared')) {
          return new Response(null, { status: 404 });
        }
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }),
    );

    const { server, handlers } = createMockServer();
    registerSyncDeleteTermTool(server, makeResolveContext(tempDir, cache));

    const mcpRes = await handlers.sync_delete_term!({
      taxonomy: 'tag',
      target: 'カメラ',
      locale: 'ja',
    });
    expect(mcpRes.isError).toBeUndefined();
    const mcpJson = JSON.parse(mcpRes.content[0]!.text) as {
      action: string;
      backupPath?: string;
      _meta: { httpRequests: number };
    };
    expect(mcpJson.action).toBe('deleted');
    expect(mcpJson.backupPath).toMatch(/^tags\/_trash\/.*\.deleted\.yaml$/);
    expect(mcpJson._meta.httpRequests).toBe(1);
    expect(seenUrl).toContain('/_emdash/api/taxonomies/tag/terms/');
    expect(seenUrl).toContain('locale=ja');

    // 5. 404 resolves as already-deleted and removes local mirror when noBackup: true
    const alreadyRes = await handlers.sync_delete_term!({
      taxonomy: 'tag',
      target: 'shared',
      locale: 'en',
      noBackup: true,
    });
    const alreadyJson = JSON.parse(alreadyRes.content[0]!.text) as {
      action: string;
      backupPath?: string;
    };
    expect(alreadyJson.action).toBe('already-deleted');
    expect(alreadyJson.backupPath).toBeUndefined();
    expect(fs.existsSync(path.join(enDir, `${dupEnId}-shared.yaml`))).toBe(false);
    // JA sibling variant untouched
    expect(fs.existsSync(path.join(jaDir, `${dupJaId}-shared.yaml`))).toBe(true);
  });
});
