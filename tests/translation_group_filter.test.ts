import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CacheDatabase, CURRENT_CACHE_SCHEMA_VERSION } from '../src/db/cache.js';
import { filterStatusItems, getWorkspaceStatus } from '../src/sync/status.js';
import { searchLocalArticles, searchRemoteArticles } from '../src/sync/article_search/index.js';
import { registerSyncStatusTool } from '../src/mcp/tools/sync-status.js';
import { loadConfig } from '../src/utils/config.js';

describe('v0.2.10 S1: translationGroup first-class filter & Schema v10', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-tg-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('migrates v9 cache.db to v10 with snapshot_articles.translation_group idempotently', () => {
    const dbPath = path.join(tempDir, 'v9.db');
    const initial = new CacheDatabase(dbPath);
    initial.close();

    // Simulate a pre-v10 database by dropping translation_group and resetting user_version = 9
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      DROP INDEX IF EXISTS idx_snapshot_articles_translation_group;
      ALTER TABLE snapshot_articles DROP COLUMN translation_group;
      PRAGMA user_version = 9;
    `);
    raw.close();

    const migrated = new CacheDatabase(dbPath);
    expect(CURRENT_CACHE_SCHEMA_VERSION).toBe(11);
    const cols = new DatabaseSync(dbPath)
      .prepare("PRAGMA table_info('snapshot_articles');")
      .all() as Array<{ name: string }>;
    expect(cols.some((c) => c.name === 'translation_group')).toBe(true);
    migrated.close();

    // Idempotent reopen at v10
    const reopened = new CacheDatabase(dbPath);
    reopened.close();
  });

  it('filterStatusItems and sync_status({ translationGroup }) return all locales in group', async () => {
    const groupA = '01M86A0V031V5WT25GJJ12JFMK';
    const groupB = '01M8RS9NEZ4R588PZGNMFT95NY';

    fs.mkdirSync(path.join(tempDir, 'content', 'posts', 'en', 'published'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'content', 'posts', 'th', 'draft'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'content', 'posts', 'ja', 'draft'), { recursive: true });

    fs.writeFileSync(
      path.join(tempDir, 'content', 'posts', 'en', 'published', `20261124_${groupA}-english.md`),
      `---\nid: ${groupA}\nslug: english\ntitle: "English"\ncollection: posts\nstatus: published\nlocale: en\ntranslationGroup: ${groupA}\n---\nBody\n`,
    );
    fs.writeFileSync(
      path.join(
        tempDir,
        'content',
        'posts',
        'th',
        'draft',
        '20261124_01M8R61VTJHWQHJKPFRPRT1EWF-thai.md',
      ),
      `---\nid: 01M8R61VTJHWQHJKPFRPRT1EWF\nslug: thai\ntitle: "Thai"\ncollection: posts\nstatus: draft\nlocale: th\ntranslationGroup: ${groupA}\n---\nBody\n`,
    );
    fs.writeFileSync(
      path.join(tempDir, 'content', 'posts', 'ja', 'draft', `20261201_${groupB}-other.md`),
      `---\nid: ${groupB}\nslug: other\ntitle: "Other"\ncollection: posts\nstatus: draft\nlocale: ja\ntranslationGroup: ${groupB}\n---\nBody\n`,
    );

    const status = getWorkspaceStatus(tempDir, cache, 'posts');
    const matched = filterStatusItems(status.items, {
      translationGroup: groupA.toLowerCase(),
    });
    expect(matched).toHaveLength(2);
    expect(matched.map((m) => m.locale).sort()).toEqual(['en', 'th']);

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

    const res = JSON.parse(
      (await statusHandler({ translationGroup: groupA })).content[0]!.text,
    ) as {
      filteredArticles: Array<{
        id: string;
        locale: string;
        status: string;
        translationGroup?: string;
      }>;
    };
    expect(res.filteredArticles).toHaveLength(2);
    expect(res.filteredArticles.every((r) => r.translationGroup === groupA)).toBe(true);
  });

  it('searchLocalArticles({ translationGroup }) matches local and snapshot_articles rows, surfaces locale, and live:true rejects it', async () => {
    const groupA = '01M86A0V031V5WT25GJJ12JFMK';
    fs.mkdirSync(path.join(tempDir, 'content', 'posts', 'th', 'draft'), { recursive: true });
    fs.writeFileSync(
      path.join(
        tempDir,
        'content',
        'posts',
        'th',
        'draft',
        '20261124_01M8R61VTJHWQHJKPFRPRT1EWF-thai.md',
      ),
      `---\nid: 01M8R61VTJHWQHJKPFRPRT1EWF\nslug: thai\ntitle: "Thai"\ncollection: posts\nstatus: draft\nlocale: th\ntranslationGroup: ${groupA}\n---\nBody\n`,
    );

    const now = Date.now();
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: now,
      articleCount: 2,
      mediaCount: 0,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 1,
    });
    cache.upsertSnapshotArticlesBatch({
      collection: 'posts',
      walkComplete: true,
      records: [
        {
          id: groupA,
          collection: 'posts',
          slug: 'en-remote-only',
          title: 'English Snapshot',
          status: 'published',
          comparisonRev: '1@live:1',
          locale: 'en',
          translationGroup: groupA,
          bodyMarkdown: 'Body\n',
          bodySource: 'list-live',
          categoriesJson: '[]',
          tagsJson: '[]',
          taxonomyVerified: 1,
          capturedAt: now,
        },
        {
          id: '01M80000000000000000000099',
          collection: 'posts',
          slug: 'pre-v10-null-group',
          title: 'Pre-v10 Row',
          status: 'published',
          comparisonRev: '1@live:1',
          locale: 'ja',
          translationGroup: null,
          bodyMarkdown: 'Body\n',
          bodySource: 'list-live',
          categoriesJson: '[]',
          tagsJson: '[]',
          taxonomyVerified: 1,
          capturedAt: now,
        },
      ],
    });

    const result = searchLocalArticles({
      translationGroup: groupA,
      workspaceRoot: tempDir,
      origin: 'https://example.test',
      cache,
    });

    expect(result.hits).toHaveLength(2);
    expect(
      result.hits.map((h) => ({ id: h.id, locale: h.locale, tg: h.translationGroup })),
    ).toEqual(
      expect.arrayContaining([
        { id: '01M8R61VTJHWQHJKPFRPRT1EWF', locale: 'th', tg: groupA },
        { id: groupA, locale: 'en', tg: groupA },
      ]),
    );

    await expect(
      searchRemoteArticles({
        query: 'test',
        translationGroup: groupA,
        live: true,
        workspaceRoot: tempDir,
        origin: 'https://example.test',
        token: 'tok',
      }),
    ).rejects.toMatchObject({ code: 'LIVE_SEARCH_UNSUPPORTED_FILTER' });
  });
});
