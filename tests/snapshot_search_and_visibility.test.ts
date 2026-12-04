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
import { registerSyncGuideTool } from '../src/mcp/tools/sync-guide.js';
import {
  formatArticleSearchHit,
  formatSnapshotTimestamp,
} from '../src/presentation/article_report.js';
import { getEmitGuide } from '../src/presentation/guide.js';
import { searchRemoteArticles } from '../src/sync/article_search/index.js';
import { loadConfig } from '../src/utils/config.js';
import { getPackageVersion } from '../src/utils/version.js';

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

describe('v0.2.14: offline visibility, honest snapshot vocabulary, and snapshot search filters', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-v0214-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('S1: guide exposes 3-universe visibility map, article-search, honest snapshot wording, since markers, and version footer', async () => {
    const searchGuide = getEmitGuide('search');
    const allGuide = getEmitGuide('all');
    const ver = getPackageVersion();

    expect(searchGuide).toContain('3-Universe Data Visibility Map');
    expect(searchGuide).toContain('emit article-search');
    expect(searchGuide).toContain('--missing-locale');
    expect(searchGuide).toContain('--show-body');
    expect(searchGuide).toContain('since v0.2.14');
    expect(searchGuide).toContain(`Emit v${ver}`);

    expect(allGuide).toContain('3-Universe Data Visibility Map');
    expect(allGuide).toContain('emit article-search');
    expect(allGuide).not.toContain('sync_snapshot; metadata-only');
    expect(allGuide).toContain(`Emit v${ver}`);

    const { server, handlers } = createMockServer();
    registerSyncGuideTool(server);
    const mcpRes = await handlers.sync_guide!({ topic: 'search' });
    expect(mcpRes.isError).toBeUndefined();
    expect(mcpRes.content[0]!.text).toBe(searchGuide);
  });

  it('S2: formatSnapshotTimestamp appends UTC and formatArticleSearchHit shows offline/unverified hints', () => {
    expect(formatSnapshotTimestamp('2026-12-03T07:38:12.345Z')).toBe('2026-12-03 07:38 UTC');

    const verifiedHit = formatArticleSearchHit(
      {
        id: '01M8SNAP000000000000000001',
        slug: 'snap-post',
        title: 'Snapshot Post',
        status: 'published',
        locale: 'ja',
        isLocal: false,
        localPath: null,
        fromSnapshot: true,
        body: 'Hello snapshot body',
        bodyTruncated: true,
        matchedOn: ['id'],
      },
      0,
    );
    expect(verifiedHit).toContain('[ja]');
    expect(verifiedHit).toContain('--- body ---');
    expect(verifiedHit).toContain('Hello snapshot body');
    expect(verifiedHit).toContain('(truncated)');
    expect(verifiedHit).toContain(
      'emit article-search --id 01M8SNAP000000000000000001 --show-body',
    );
    expect(verifiedHit).toContain('emit pull 01M8SNAP000000000000000001 --from-snapshot');

    const staleHit = formatArticleSearchHit(
      {
        id: '01M8SNAP000000000000000002',
        slug: 'stale-post',
        title: 'Stale Post',
        status: 'draft',
        isLocal: false,
        localPath: null,
        fromSnapshot: true,
        bodyUnverified: true,
        matchedOn: ['recency'],
      },
      0,
    );
    expect(staleHit).toContain(
      'Body unverified in snapshot; fetch live: emit pull 01M8SNAP000000000000000002',
    );
  });

  it('S3: article-search supports locale, missingLocale (2-pass local+snapshot), ungrouped, id+showBody with truncation & list-stale guard, and rejects with live:true', async () => {
    const grpPaired = '01M8GRP0000000000000000001';
    const grpMissingEn = '01M8GRP0000000000000000002';
    const localEnId = '01M8LOC0000000000000000001';
    const snapJaPairedId = '01M8SNAP000000000000000010';
    const snapJaMissingId = '01M8SNAP000000000000000011';
    const snapUngroupedId = '01M8SNAP000000000000000012';
    const snapStaleId = '01M8SNAP000000000000000013';

    // Local disk has EN translation of grpPaired
    const localRel = `content/posts/en/published/20261201_${localEnId}-paired.md`;
    fs.mkdirSync(path.dirname(path.join(tempDir, localRel)), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, localRel),
      `---\nid: ${localEnId}\nslug: paired\ntitle: "Paired EN"\ncollection: posts\nstatus: published\nlocale: en\ntranslationGroup: ${grpPaired}\npublishedAt: "2026-12-01T00:00:00Z"\n---\nLocal EN body\n`,
    );

    const now = Date.now();
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: now,
      articleCount: 4,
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
          id: snapJaPairedId,
          collection: 'posts',
          slug: 'paired',
          title: 'Paired JA',
          status: 'published',
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-01T00:00:00Z',
          publishedAt: '2026-12-01T00:00:00Z',
          comparisonRev: '1@live:1',
          excerpt: null,
          bodyMarkdown: 'Snapshot JA paired body',
          bodySource: 'list-live',
          categoriesJson: '[]',
          tagsJson: '[]',
          taxonomyVerified: 1,
          featuredImage: null,
          seoJson: '{}',
          locale: 'ja',
          bylinesJson: '[]',
          translationGroup: grpPaired,
          capturedAt: now,
        },
        {
          id: snapJaMissingId,
          collection: 'posts',
          slug: 'missing-en',
          title: 'Missing EN',
          status: 'published',
          createdAt: '2026-12-02T00:00:00Z',
          updatedAt: '2026-12-02T00:00:00Z',
          publishedAt: '2026-12-02T00:00:00Z',
          comparisonRev: '1@live:1',
          excerpt: null,
          bodyMarkdown: 'A'.repeat(500),
          bodySource: 'list-live',
          categoriesJson: '[]',
          tagsJson: '[]',
          taxonomyVerified: 1,
          featuredImage: null,
          seoJson: '{}',
          locale: 'ja',
          bylinesJson: '[]',
          translationGroup: grpMissingEn,
          capturedAt: now,
        },
        {
          id: snapUngroupedId,
          collection: 'posts',
          slug: 'ungrouped-ja',
          title: 'Ungrouped JA',
          status: 'published',
          createdAt: '2026-12-03T00:00:00Z',
          updatedAt: '2026-12-03T00:00:00Z',
          publishedAt: '2026-12-03T00:00:00Z',
          comparisonRev: '1@live:1',
          excerpt: null,
          bodyMarkdown: 'Ungrouped JA body',
          bodySource: 'list-live',
          categoriesJson: '[]',
          tagsJson: '[]',
          taxonomyVerified: 1,
          featuredImage: null,
          seoJson: '{}',
          locale: 'ja',
          bylinesJson: '[]',
          translationGroup: null,
          capturedAt: now,
        },
        {
          id: snapStaleId,
          collection: 'posts',
          slug: 'stale-draft',
          title: 'Stale Draft',
          status: 'draft',
          createdAt: '2026-12-04T00:00:00Z',
          updatedAt: '2026-12-04T00:00:00Z',
          publishedAt: null,
          comparisonRev: '1@draft:1',
          excerpt: null,
          bodyMarkdown: 'STALE CREATION BODY MUST NOT BE RETURNED',
          bodySource: 'list-stale',
          categoriesJson: '[]',
          tagsJson: '[]',
          taxonomyVerified: 1,
          featuredImage: null,
          seoJson: '{}',
          locale: 'en',
          bylinesJson: '[]',
          translationGroup: null,
          capturedAt: now,
        },
      ],
    });

    // 1. locale filter
    const enRes = await searchRemoteArticles({
      locale: 'en',
      workspaceRoot: tempDir,
      origin: 'https://example.test',
      cache,
    });
    expect(enRes.hits.map((h) => h.id)).toEqual([snapStaleId, localEnId]);

    // 2. missingLocale: 'en' (2-pass: snapJaPairedId excluded because localEnId shares grpPaired; localEnId & snapStaleId excluded because already en)
    const missingEnRes = await searchRemoteArticles({
      missingLocale: 'en',
      workspaceRoot: tempDir,
      origin: 'https://example.test',
      cache,
    });
    expect(missingEnRes.hits.map((h) => h.id)).toEqual([snapUngroupedId, snapJaMissingId]);
    expect(missingEnRes.hits[0]!.presentLocales).toEqual(['ja']);

    // 3. ungrouped: true
    const ungroupedRes = await searchRemoteArticles({
      ungrouped: true,
      workspaceRoot: tempDir,
      origin: 'https://example.test',
      cache,
    });
    expect(ungroupedRes.hits.map((h) => h.id)).toEqual([snapStaleId, snapUngroupedId]);

    // 4. id + showBody + maxBodyChars truncation (0-HTTP)
    const bodyRes = await searchRemoteArticles({
      id: snapJaMissingId,
      showBody: true,
      maxBodyChars: 250,
      workspaceRoot: tempDir,
      origin: 'https://example.test',
      cache,
    });
    expect(bodyRes.hits).toHaveLength(1);
    expect(bodyRes.hits[0]!.body).toBe('A'.repeat(250));
    expect(bodyRes.hits[0]!.bodyTruncated).toBe(true);

    // 5. list-stale body is NOT returned even with showBody: true
    const staleBodyRes = await searchRemoteArticles({
      id: snapStaleId,
      showBody: true,
      workspaceRoot: tempDir,
      origin: 'https://example.test',
      cache,
    });
    expect(staleBodyRes.hits).toHaveLength(1);
    expect(staleBodyRes.hits[0]!.body).toBeUndefined();
    expect(staleBodyRes.hits[0]!.bodyUnverified).toBe(true);

    // 6. showBody without id caps limit to default 3 / max 5
    const cappedRes = await searchRemoteArticles({
      showBody: true,
      limit: 20,
      workspaceRoot: tempDir,
      origin: 'https://example.test',
      cache,
    });
    expect(cappedRes.hits.length).toBeLessThanOrEqual(5);

    // 7. live: true rejects new filters with LIVE_SEARCH_UNSUPPORTED_FILTER
    await expect(
      searchRemoteArticles({
        query: 'test',
        missingLocale: 'en',
        live: true,
        workspaceRoot: tempDir,
        origin: 'https://example.test',
        token: 'tok',
        cache,
      }),
    ).rejects.toThrow(/missingLocale/);

    // 8. MCP sync_article_search returns body & presentLocales in JSON payload
    const { server, handlers } = createMockServer();
    registerSyncArticleSearchTool(server, makeResolveContext(tempDir, cache));
    const mcpOut = await handlers.sync_article_search!({
      id: snapJaMissingId,
      showBody: true,
      maxBodyChars: 200,
    });
    expect(mcpOut.isError).toBeUndefined();
    const parsed = JSON.parse(mcpOut.content[0]!.text) as {
      hits: Array<{ id: string; body?: string; bodyTruncated?: boolean }>;
    };
    expect(parsed.hits[0]!.id).toBe(snapJaMissingId);
    expect(parsed.hits[0]!.body).toBe('A'.repeat(200));
    expect(parsed.hits[0]!.bodyTruncated).toBe(true);
  });
});
