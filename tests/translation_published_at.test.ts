import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { createArticleScaffold } from '../src/sync/new.js';
import { pushArticle } from '../src/sync/push/index.js';
import { parseMarkdown, serializeMarkdown, type Frontmatter } from '../src/utils/frontmatter.js';

describe('translation scaffold publishedAt inheritance (v0.2.7 D2)', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-pubat-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function writeSource(publishedAt: string | null): string {
    const id = '01HZZZZZZZZZZZZZZZZZZZZZ10';
    const rel = `content/posts/ja/published/20260501_${id}-guide.md`;
    const full = path.join(tempDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const fm: Frontmatter = {
      id,
      slug: 'guide',
      title: 'Guide',
      collection: 'posts',
      status: 'published',
      publishedAt,
      locale: 'ja',
      translationGroup: '01HZZZZZZZZZZZZZZZZZZZZZ99',
      taxonomies: { categories: [], tags: [] },
      bylines: [],
    };
    fs.writeFileSync(full, serializeMarkdown(fm, 'Body\n'), 'utf8');
    return id;
  }

  it('inherits source publishedAt by default on disk and in assigned', () => {
    const srcId = writeSource('2026-05-01T09:00:00Z');
    const res = createArticleScaffold({
      workspaceRoot: tempDir,
      locale: 'en',
      translationOf: srcId,
      cache,
    });
    const parsed = parseMarkdown(fs.readFileSync(res.fullPath, 'utf8'));
    expect(parsed.frontmatter.publishedAt).toBe('2026-05-01T09:00:00Z');
    expect(res.assigned.publishedAt).toBe('2026-05-01T09:00:00Z');
  });

  it('leaves publishedAt null and omits assigned.publishedAt when inheritPublishedAt is false', () => {
    const srcId = writeSource('2026-05-01T09:00:00Z');
    const res = createArticleScaffold({
      workspaceRoot: tempDir,
      locale: 'en',
      translationOf: srcId,
      inheritPublishedAt: false,
      cache,
    });
    const parsed = parseMarkdown(fs.readFileSync(res.fullPath, 'utf8'));
    expect(parsed.frontmatter.publishedAt).toBeNull();
    expect('publishedAt' in res.assigned).toBe(false);
  });

  it('omits assigned.publishedAt when source publishedAt is null', () => {
    const srcId = writeSource(null);
    const res = createArticleScaffold({
      workspaceRoot: tempDir,
      locale: 'en',
      translationOf: srcId,
      cache,
    });
    const parsed = parseMarkdown(fs.readFileSync(res.fullPath, 'utf8'));
    expect(parsed.frontmatter.publishedAt).toBeNull();
    expect('publishedAt' in res.assigned).toBe(false);
  });

  it('renames the translation draft to the inherited publishedAt date prefix on first push', async () => {
    const srcId = writeSource('2026-05-01T09:00:00Z');
    const res = createArticleScaffold({
      workspaceRoot: tempDir,
      locale: 'en',
      translationOf: srcId,
      cache,
    });

    const remoteId = '01HZZZZZZZZZZZZZZZZZZZZZ20';
    const fetchFn = vi.fn().mockImplementation((_url: string, init?: { method?: string }) => {
      if (init?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            item: {
              id: remoteId,
              _rev: 'rev_1',
              status: 'draft',
              translationGroup: '01HZZZZZZZZZZZZZZZZZZZZZ99',
              data: { title: 'Guide', slug: 'guide', locale: 'en' },
            },
          }),
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({ success: true, data: {} }) });
    });

    const pushed = await pushArticle(res.filePath, {
      workspaceRoot: tempDir,
      cache,
      origin: 'https://example.test',
      token: 'tok',
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(pushed.success).toBe(true);
    expect(pushed.filePath).toMatch(/^content\/posts\/en\/draft\/20260501_/);
  });
});
