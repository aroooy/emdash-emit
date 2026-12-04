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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { registerSyncArticleSearchTool } from '../src/mcp/tools/sync-article-search.js';
import { registerSyncConflictsTool } from '../src/mcp/tools/sync-conflicts.js';
import { registerSyncDiffTool } from '../src/mcp/tools/sync-diff.js';
import { registerSyncDoctorTool } from '../src/mcp/tools/sync-doctor.js';
import { registerSyncMediaSearchTool } from '../src/mcp/tools/sync-media-search.js';
import { registerSyncStatusTool } from '../src/mcp/tools/sync-status.js';
import {
  compactArticleHit,
  MAX_QUERY_OFFLOAD_FILES,
  writeQueryOffloadFile,
} from '../src/presentation/mcp_offload.js';
import { clearWorkspaceSnapshot } from '../src/sync/snapshot/index.js';
import { calculateHash } from '../src/sync/workspace/index.js';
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

function stripMeta(text: string): string {
  return text.replace(/\n\n_meta: \{[\s\S]*\}$/, '');
}

describe('v0.2.15: MCP context economy (compact hits, 0-HTTP facets, offload, bodyOut, GC)', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-v0215-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('S2: compactArticleHit omits nulls/redundant meta while preserving truthy epistemic flags', () => {
    const compacted = compactArticleHit(
      {
        id: '01M8COMPACT000000000000001',
        slug: 'snap-unverified',
        title: 'Unverified Snapshot Article',
        status: 'draft',
        locale: 'ja',
        createdAt: '2026-12-01T10:00:00Z',
        publishedAt: null,
        updatedAt: '2026-12-02T10:00:00Z',
        isLocal: false,
        localPath: null,
        fromSnapshot: true,
        quarantined: true,
        bodyUnverified: true,
        enrichedFromSnapshot: true,
        enrichmentStale: true,
        matchedOn: ['recency'],
      },
      { omitBrowseMatchedOn: true },
    );

    expect('localPath' in compacted).toBe(false);
    expect('createdAt' in compacted).toBe(false);
    expect('updatedAt' in compacted).toBe(false);
    expect('matchedOn' in compacted).toBe(false);
    expect(compacted.date).toBe('2026-12-01');
    expect(compacted.fromSnapshot).toBe(true);
    expect(compacted.quarantined).toBe(true);
    expect(compacted.bodyUnverified).toBe(true);
    expect(compacted.enrichedFromSnapshot).toBe(true);
    expect(compacted.enrichmentStale).toBe(true);
  });

  it('S2/S3: sync_article_search compact default, full escape hatch, pre-limit facets, offload auto, and bodyOut', async () => {
    const now = Date.now();
    const records = Array.from({ length: 15 }, (_, idx) => {
      const n = String(idx + 1).padStart(2, '0');
      const id = `01M8ART00000000000000000${n}`;
      return {
        id,
        collection: 'posts',
        slug: `art-${n}`,
        title: `Article ${n}`,
        status: idx % 2 === 0 ? 'published' : 'draft',
        createdAt: `2026-12-${n.length === 2 ? '01' : n}T00:00:00Z`,
        updatedAt: '2026-12-03T00:00:00Z',
        publishedAt: idx % 2 === 0 ? '2025-06-01T00:00:00Z' : null,
        comparisonRev: '1@live:1',
        excerpt: null,
        bodyMarkdown: `Body content for article ${n}\n` + 'X'.repeat(120),
        bodySource: 'list-live' as const,
        categoriesJson: JSON.stringify([idx < 10 ? 'gopro' : 'camera']),
        tagsJson: '[]',
        taxonomyVerified: 1,
        featuredImage: null,
        seoJson: '{}',
        locale: idx < 12 ? 'ja' : 'en',
        bylinesJson: '[]',
        translationGroup: idx < 12 ? `01M8GRP00000000000000000${n}` : null,
        capturedAt: now,
      };
    });

    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: now,
      articleCount: 15,
      mediaCount: 0,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 5,
    });
    cache.upsertSnapshotArticlesBatch({
      collection: 'posts',
      walkComplete: true,
      records,
    });

    const { server, handlers } = createMockServer();
    registerSyncArticleSearchTool(server, makeResolveContext(tempDir, cache));

    // 1. >10 hits triggers offload: 'auto', includes pre-limit facets & framing, writes round-trippable file
    const autoOut = await handlers.sync_article_search!({ limit: 15 });
    expect(autoOut.isError).toBeUndefined();
    const autoJson = JSON.parse(stripMeta(autoOut.content[0]!.text)) as {
      totalCount: number;
      firstHits: Array<Record<string, unknown>>;
      offloadPath: string;
      snapshotStatus: string;
      absenceGuaranteed: boolean;
      snapshotCount: number;
      facets: {
        byCategory: Record<string, number>;
        byPresentLocales: Record<string, number>;
        byYear: Record<string, number>;
        byStatus: Record<string, number>;
      };
    };
    expect(autoJson.totalCount).toBe(15);
    expect(autoJson.firstHits).toHaveLength(5);
    expect(autoJson.offloadPath).toMatch(/^\.emit\/queries\/.*article-search\.json$/);
    expect(autoJson.snapshotStatus).toBe('fresh');
    expect(autoJson.absenceGuaranteed).toBe(true);
    expect(autoJson.snapshotCount).toBe(15);
    expect(autoJson.facets.byCategory).toEqual({ gopro: 10, camera: 5 });
    expect(autoJson.facets.byStatus).toEqual({ published: 8, draft: 7 });
    expect(autoJson.facets.byYear).toEqual({ '2025': 8, '2026': 7 });

    const offloadedRaw = JSON.parse(
      fs.readFileSync(path.join(tempDir, autoJson.offloadPath), 'utf8'),
    ) as { hits: Array<Record<string, unknown>>; totalCount: number };
    expect(offloadedRaw.totalCount).toBe(15);
    expect(offloadedRaw.hits).toHaveLength(15);
    expect('localPath' in offloadedRaw.hits[0]!).toBe(false);

    // 2. offload: 'never' + detail: 'full' returns legacy full payload inline
    const fullOut = await handlers.sync_article_search!({
      limit: 5,
      facets: true,
      detail: 'full',
      offload: 'never',
    });
    const fullJson = JSON.parse(stripMeta(fullOut.content[0]!.text)) as {
      hits: Array<Record<string, unknown>>;
      snapshot: { articleCount: number };
      facets: { byCategory: Record<string, number> };
    };
    expect(fullJson.hits).toHaveLength(5);
    expect(fullJson.hits[0]!.localPath).toBeNull();
    expect(fullJson.snapshot.articleCount).toBe(15);
    // Pre-limit facets still sum to 15 even though limit=5
    expect(fullJson.facets.byCategory).toEqual({ gopro: 10, camera: 5 });

    // 3. showBody + bodyOut writes 1 file per article under .emit/queries/bodies/ and omits inline body
    const bodyOutRes = await handlers.sync_article_search!({
      showBody: true,
      bodyOut: true,
      limit: 8,
      offload: 'never',
    });
    const bodyOutJson = JSON.parse(stripMeta(bodyOutRes.content[0]!.text)) as {
      hits: Array<{ id: string; bodyPath?: string; bodyChars?: number; body?: string }>;
    };
    expect(bodyOutJson.hits).toHaveLength(8);
    for (const h of bodyOutJson.hits) {
      expect(h.body).toBeUndefined();
      expect(h.bodyPath).toMatch(/^\.emit\/queries\/bodies\/01M8ART.*\.md$/);
      expect(fs.existsSync(path.join(tempDir, h.bodyPath!))).toBe(true);
    }
  });

  it('S1: rolling GC caps .emit/queries/ files and clearWorkspaceSnapshot cleans .emit/queries/', () => {
    for (let i = 0; i < MAX_QUERY_OFFLOAD_FILES + 5; i++) {
      writeQueryOffloadFile(tempDir, `test-${i}`, 'json', `{"i":${i}}`);
    }
    const queriesDir = path.join(tempDir, '.emit', 'queries');
    const files = fs
      .readdirSync(queriesDir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name !== '.gitignore');
    expect(files.length).toBeLessThanOrEqual(MAX_QUERY_OFFLOAD_FILES);

    clearWorkspaceSnapshot(cache, 'posts', tempDir);
    expect(fs.existsSync(queriesDir)).toBe(false);
  });

  it('S3: sync_media_search supports compact, facets, and offload', async () => {
    const now = Date.now();
    const mediaRows = Array.from({ length: 12 }, (_, idx) => {
      const n = String(idx + 1).padStart(2, '0');
      return {
        mediaId: `01M8MED00000000000000000${n}`,
        storageKey: `01M8KEY00000000000000000${n}`,
        filename: `photo-${n}.jpg`,
        mimeType: idx < 8 ? 'image/jpeg' : 'image/png',
        size: 1024,
        alt: null,
        caption: null,
        createdAt: '2026-12-01T00:00:00Z',
        capturedAt: now,
        cachedAt: null,
        cachePath: null,
      };
    });
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: now,
      articleCount: 0,
      mediaCount: 12,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 5,
    });
    cache.upsertSnapshotMediaBatch({ records: mediaRows, walkComplete: true });

    const { server, handlers } = createMockServer();
    registerSyncMediaSearchTool(server, makeResolveContext(tempDir, cache));

    const out = await handlers.sync_media_search!({ limit: 12 });
    const parsed = JSON.parse(stripMeta(out.content[0]!.text)) as {
      offloadPath: string;
      firstHits: Array<Record<string, unknown>>;
      facets: {
        byMimeType: Record<string, number>;
        byMirrored: { mirrored: number; snapshotOnly: number };
      };
      snapshotCount: number;
    };
    expect(parsed.offloadPath).toMatch(/^\.emit\/queries\/.*media-search\.json$/);
    expect(parsed.firstHits).toHaveLength(5);
    expect('alt' in parsed.firstHits[0]!).toBe(false);
    expect(parsed.facets.byMimeType).toEqual({ 'image/jpeg': 8, 'image/png': 4 });
    expect(parsed.facets.byMirrored).toEqual({ mirrored: 0, snapshotOnly: 12 });
    expect(parsed.snapshotCount).toBe(12);
  });

  it('S3: sync_diff offloads large diffs (>6KB) and sync_doctor keeps offload opt-in (default never) with non-ok checks inline', async () => {
    const id = '01M8D1FF000000000000000001';
    const rel = `content/posts/ja/draft/20261204_${id}-long-diff.md`;
    fs.mkdirSync(path.dirname(path.join(tempDir, rel)), { recursive: true });
    const baseBody = Array.from({ length: 120 }, (_, i) => `Line ${i}: ${'A'.repeat(60)}`).join(
      '\n',
    );
    const editedBody = Array.from({ length: 120 }, (_, i) => `Line ${i}: ${'B'.repeat(60)}`).join(
      '\n',
    );
    const fmObj = {
      id,
      slug: 'long-diff',
      title: 'Long Diff',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
    };
    const diskContent = `---\nid: ${id}\nslug: long-diff\ntitle: "Long Diff"\ncollection: posts\nstatus: draft\nlocale: ja\n---\n${editedBody}\n`;
    fs.writeFileSync(path.join(tempDir, rel), diskContent);
    cache.saveSyncState({
      id,
      slug: 'long-diff',
      localFilePath: rel,
      remoteRev: '1@draft:1',
      localHash: 'old-hash',
      status: 'draft',
      lastSyncedAt: Date.now(),
    });
    cache.saveBaseSnapshot({
      id,
      rev: '1',
      bodyMarkdown: baseBody + '\n',
      frontmatterYaml: JSON.stringify(fmObj),
      hash: calculateHash(diskContent),
      savedAt: Date.now(),
    });

    const { server, handlers } = createMockServer();
    registerSyncDiffTool(server, makeResolveContext(tempDir, cache));
    registerSyncDoctorTool(server, makeResolveContext(tempDir, cache));
    registerSyncConflictsTool(server, makeResolveContext(tempDir, cache));
    registerSyncStatusTool(server, makeResolveContext(tempDir, cache));

    const diffOut = await handlers.sync_diff!({ filePath: rel });
    expect(diffOut.isError).toBeUndefined();
    expect(diffOut.content[0]!.text).toContain('Diff offloaded to .emit/queries/');

    // sync_doctor defaults to offload:'never', and when offload:'always' keeps non-ok checks inline
    const docDefault = await handlers.sync_doctor!({});
    const docDefaultJson = JSON.parse(stripMeta(docDefault.content[0]!.text)) as {
      checks?: unknown[];
      offloadPath?: string;
    };
    expect(Array.isArray(docDefaultJson.checks)).toBe(true);
    expect(docDefaultJson.offloadPath).toBeUndefined();

    const docOffload = await handlers.sync_doctor!({ offload: 'always' });
    const docOffloadJson = JSON.parse(stripMeta(docOffload.content[0]!.text)) as {
      overallStatus: string;
      checkCounts: { total: number; ok: number; nonOk: number };
      warningsAndErrors: Array<{ status: string }>;
      offloadPath: string;
    };
    expect(docOffloadJson.offloadPath).toMatch(/^\.emit\/queries\/.*doctor\.json$/);
    expect(docOffloadJson.warningsAndErrors.every((c) => c.status !== 'ok')).toBe(true);
  });
});
