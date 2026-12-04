import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CacheDatabase } from '../src/db/cache.js';
import { registerSyncPushTool } from '../src/mcp/tools/sync-push.js';
import { loadConfig } from '../src/utils/config.js';
import { classifyPushOutcome, formatPushOutcomeLine } from '../src/presentation/article_report.js';
import { resolveArticleTarget } from '../src/sync/diff.js';
import { pushArticle } from '../src/sync/push/index.js';
import { serializeMarkdown, type Frontmatter } from '../src/utils/frontmatter.js';

type ToolHandler = (args: Record<string, unknown>) => Promise<{
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}>;

function capturePushTool(root: string, cache: CacheDatabase): ToolHandler {
  let handler!: ToolHandler;
  const fakeServer = {
    tool: (name: string, _desc: string, _schema: unknown, fn: ToolHandler) => {
      if (name === 'sync_push') handler = fn;
    },
  } as unknown as McpServer;
  registerSyncPushTool(fakeServer, () => ({
    root,
    paths: {} as never,
    cache,
    config: loadConfig(root),
    auth: { token: 'tok', origin: 'https://example.test', source: 'env' },
    origin: 'https://example.test',
    meta: { profile: 'test', workspace: root, origin: 'https://example.test', resolvedBy: 'env' },
  }));
  return handler;
}

describe('v0.2.8 P1–P4: push outcome, ULID target, disk normalization notice, selective filePaths', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-v028-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('P1: classifyPushOutcome and formatPushOutcomeLine distinguish stagedRevision, published, and draft', () => {
    expect(classifyPushOutcome({ hasDraftRevision: true }, 'published')).toBe('stagedRevision');
    expect(classifyPushOutcome({ hasDraftRevision: false }, 'published')).toBe('published');
    expect(classifyPushOutcome({}, 'draft')).toBe('draft');

    expect(formatPushOutcomeLine('stagedRevision', { prefix: 'ℹ️ ' })).toContain(
      'staged as remote draft revision',
    );
    expect(formatPushOutcomeLine('published', { prefix: '   ℹ️ ' })).toBe(
      '   ℹ️ Outcome: published — published live.',
    );
    expect(formatPushOutcomeLine('draft')).toBe('Outcome: draft — synced as draft.');
  });

  it('P2: resolveArticleTarget resolves bare Crockford ULIDs (tracked and untracked) while preserving non-Crockford paths', () => {
    const untrackedId = '01HZZZZZZZZZZZZZZZZZZZZZ11';
    const rel = `content/posts/th/draft/20261202_${untrackedId}-タイ語記事（長文）.md`;
    const full = path.join(tempDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, '---\nid: 01HZZZZZZZZZZZZZZZZZZZZZ11\n---\n', 'utf8');

    const resolvedUntracked = resolveArticleTarget({
      workspaceRoot: tempDir,
      cache,
      filePath: untrackedId.toLowerCase(),
    });
    expect(resolvedUntracked).toEqual({ id: untrackedId, filePath: rel });

    // Non-Crockford 26-char name (contains 'I') stays treated as filePath, not bare Crockford ULID.
    const nonCrockford = '01HZZZZZZZZZZZZZZZZZZZZZZI';
    const resolvedLegacy = resolveArticleTarget({
      workspaceRoot: tempDir,
      cache,
      filePath: nonCrockford,
    });
    expect(resolvedLegacy.filePath).toBe(nonCrockford);
  });

  it('P3: commitPostPush emits a disk-normalization notice only on same-path updates that rewrite bytes', async () => {
    const id = '01HZZZZZZZZZZZZZZZZZZZZZ22';
    const rel = `content/posts/ja/draft/20261202_${id}-norm-test.md`;
    const full = path.join(tempDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });

    const fm: Frontmatter = {
      id,
      slug: 'norm-test',
      title: 'norm-test',
      collection: 'posts',
      status: 'draft',
      publishedAt: null,
      locale: 'ja',
      taxonomies: { categories: [], tags: ['a-tag', 'b-tag'] },
      bylines: [],
    };
    const candidates = {
      categories: [],
      tags: [],
      slugToName: { category: {}, tag: { 'a-tag': 'A Tag', 'b-tag': 'B Tag' } },
    };
    const canonicalContent = serializeMarkdown(fm, 'Body\n', candidates);
    const rawWithoutComments = serializeMarkdown(fm, 'Body\n');
    fs.writeFileSync(full, rawWithoutComments, 'utf8');

    fs.mkdirSync(path.join(tempDir, 'tags', 'ja'), { recursive: true });
    for (const [slug, uid, name] of [
      ['a-tag', '01HZZZZZZZZZZZZZZZZZZZZZ31', 'A Tag'],
      ['b-tag', '01HZZZZZZZZZZZZZZZZZZZZZ32', 'B Tag'],
    ]) {
      fs.writeFileSync(
        path.join(tempDir, 'tags', 'ja', `${uid}-${slug}.yaml`),
        `id: ${uid}\nslug: ${slug}\nname: "${name}"\ntaxonomy: tag\nlocale: ja\n`,
        'utf8',
      );
    }

    cache.saveSyncState({
      id,
      localFilePath: rel,
      localHash: 'stale',
      remoteRev: 'rev_1',
      status: 'draft',
      slug: 'norm-test',
      lastSyncedAt: 1700000000,
    });
    cache.saveBaseSnapshot({
      id,
      rev: 'rev_1',
      hash: 'base-hash',
      frontmatterYaml: JSON.stringify(fm),
      bodyMarkdown: 'Body\n',
      savedAt: 1700000000,
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      if (init?.method === 'PUT') {
        return Promise.resolve(
          new Response(JSON.stringify({ id, _rev: 'rev_2' }), { status: 200 }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ enabled: true, heldByCaller: true, data: {} }), {
          status: 200,
        }),
      );
    });

    const first = await pushArticle(rel, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.test',
      token: 'tok',
    });
    expect(first.notices?.some((n) => n.includes('Local file normalized on disk'))).toBe(true);

    // Pushing an already byte-identical normalized file must not emit the notice.
    fs.writeFileSync(full, canonicalContent, 'utf8');
    const second = await pushArticle(rel, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.test',
      token: 'tok',
    });
    expect(second.notices?.some((n) => n.includes('Local file normalized on disk')) ?? false).toBe(
      false,
    );
  });

  it('P4 & P1: sync_push supports filePaths (path + ULID), 5-way exclusion, fail-fast before side effects, and outcome line', async () => {
    const mk = (id: string, slug: string) => {
      const rel = `content/posts/ja/draft/20261202_${id}-${slug}.md`;
      const full = path.join(tempDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(
        full,
        serializeMarkdown(
          {
            id,
            slug,
            title: slug,
            collection: 'posts',
            status: 'draft',
            publishedAt: null,
            locale: 'ja',
            taxonomies: { categories: [], tags: [] },
            bylines: [],
          },
          'Body\n',
        ),
        'utf8',
      );
      return rel;
    };

    const id1 = '01HZZZZZZZZZZZZZZZZZZZZZ41';
    const id2 = '01HZZZZZZZZZZZZZZZZZZZZZ42';
    const id3 = '01HZZZZZZZZZZZZZZZZZZZZZ43';
    const rel1 = mk(id1, 'one');
    mk(id2, 'two');
    mk(id3, 'three');

    const pushedIds: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      if (init?.method === 'POST' && String(url).endsWith('/content/posts')) {
        const body = JSON.parse(String(init.body)) as { slug?: string; data?: { slug?: string } };
        const slug = body.data?.slug ?? body.slug;
        const assigned = slug === 'one' ? id1 : slug === 'two' ? id2 : id3;
        pushedIds.push(assigned);
        return Promise.resolve(
          new Response(JSON.stringify({ item: { id: assigned, _rev: 'rev_1' } }), { status: 200 }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ enabled: true, heldByCaller: true, data: {} }), {
          status: 200,
        }),
      );
    });

    const handler = capturePushTool(tempDir, cache);

    // 5-way exclusion & empty array rejection
    const excl = await handler({ filePath: rel1, id: id1 });
    expect(excl.isError).toBe(true);
    const empty = await handler({ filePaths: [] });
    expect(empty.isError).toBe(true);

    // Fail-fast before any push when 2nd target does not resolve
    const badBatch = await handler({ filePaths: [rel1, '01HZZZZZZZZZZZZZZZZZZZZZ99'] });
    expect(badBatch.isError).toBe(true);
    expect(pushedIds).toEqual([]);

    // Selective batch (1 path + 1 ULID), leaving id3 untouched
    const batchRes = await handler({ filePaths: [rel1, id2] });
    expect(batchRes.isError).toBeUndefined();
    const parsed = JSON.parse(batchRes.content[0]!.text) as {
      summary: { pushed: number; stagedAsDraft: number };
    };
    expect(parsed.summary.pushed).toBe(2);
    expect(parsed.summary.stagedAsDraft).toBe(2);
    expect(pushedIds).toEqual([id1, id2]);

    // Single push via `id` includes Outcome line
    const singleRes = await handler({ id: id3 });
    expect(singleRes.isError).toBeUndefined();
    expect(singleRes.content[0]!.text).toContain('Outcome: draft — synced as draft.');
  });
});
