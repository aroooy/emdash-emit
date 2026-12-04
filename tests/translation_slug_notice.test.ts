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

/**
 * v0.2.6 R9 — translation-group slug mismatch surfaces as info, never as a warning or guard:
 *
 *  1. pure lookup over 0-HTTP workspace status items
 *  2. `sync_new(translationOf)` with an explicit diverging slug names the source slug once
 *  3. MCP `sync_push` shows the ℹ️ line next to the success text (and keeps `warnings` clean)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { createMcpServer } from '../src/mcp/server.js';
import {
  findTranslationGroupSlugMismatch,
  formatTranslationSlugMismatchNotice,
} from '../src/presentation/article_report.js';
import { initWorkspace } from '../src/utils/config.js';
import { formatDatePrefix, serializeMarkdown, type Frontmatter } from '../src/utils/frontmatter.js';
import { setProfile } from '../src/utils/profile.js';

type Handler = (args: Record<string, unknown>) => Promise<{
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}>;

describe('translation-group slug mismatch lookup (v0.2.6 R9)', () => {
  const group = `01M6${'GRPAAA'.padEnd(22, '0')}`;

  it('names the first sibling with a different slug inside the same group only', () => {
    const items = [
      { id: 'A', slug: 'hero-post', locale: 'ja', translationGroup: group },
      { id: 'B', slug: 'hero-post', locale: 'en', translationGroup: group },
      { id: 'C', slug: 'other-story', locale: 'en', translationGroup: undefined },
    ];
    expect(findTranslationGroupSlugMismatch(items, 'A', 'hero-post')).toBeUndefined();

    const withDivergence = [
      { id: 'A', slug: 'hero-post-ja', locale: 'ja', translationGroup: group },
      { id: 'B', slug: 'hero-post', locale: 'en', translationGroup: group },
    ];
    const mismatch = findTranslationGroupSlugMismatch(withDivergence, 'A', 'hero-post-ja');
    if (!mismatch) throw new Error('expected a slug mismatch to be detected');
    expect(mismatch).toEqual({ siblingSlug: 'hero-post', siblingLocale: 'en' });
    // Info framing only: it must not read as a warning or a refusal.
    const notice = formatTranslationSlugMismatchNotice(mismatch);
    expect(notice).toContain('site-level locale/404 fallback');
    expect(notice).toContain('hero-post');
    expect(notice).not.toMatch(/guard|blocked|refus/i);
  });

  it('stays silent for articles without a translation group', () => {
    const items = [
      { id: 'A', slug: 'solo-post' },
      { id: 'B', slug: 'other-post' },
    ];
    expect(findTranslationGroupSlugMismatch(items, 'A', 'solo-post')).toBeUndefined();
  });
});

describe('sync_new / sync_push slug mismatch surfaces (v0.2.6 R9)', () => {
  let tempDir: string;
  let cache: CacheDatabase;
  let customProfilesPath: string;
  let server: ReturnType<typeof createMcpServer>;
  /** Builds a valid 26-char Crockford base32 ULID (no I/L/O/U) from a readable stem. */
  const ulid = (stem: string): string => `01M6${stem.padEnd(22, '0')}`;
  const group = ulid('GRPAAA');
  const jaId = ulid('JATRAN');
  const enId = ulid('ENTRAN');
  const jaSrcId = ulid('JASRC');
  const todayPrefix = formatDatePrefix(new Date());

  function handlers(): Record<string, Handler> {
    const tools = (server as unknown as { _registeredTools: Record<string, { handler: Handler }> })
      ._registeredTools;
    return Object.fromEntries(Object.entries(tools).map(([name, t]) => [name, t.handler]));
  }

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-slugnotice-test-'));
    initWorkspace(tempDir, { origin: 'https://aroooy.net' });
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
    customProfilesPath = path.join(tempDir, 'profiles.yaml');
    setProfile(
      'default',
      { origin: 'https://aroooy.net', token: 'test-pat-123', workspace: tempDir },
      customProfilesPath,
    );
    server = createMcpServer({ workspaceRoot: tempDir, cache, profilesPath: customProfilesPath });
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });

  function writeLinkedArticle(id: string, slug: string, locale: string): string {
    const fm: Frontmatter = {
      id,
      slug,
      title: `Linked ${locale}`,
      collection: 'posts',
      status: 'draft',
      locale,
      translationGroup: group,
      taxonomies: {},
      bylines: [],
    };
    const relPath = `content/posts/${locale}/draft/${todayPrefix}${id}-Linked-${locale}.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, serializeMarkdown(fm, 'Body.'), 'utf8');
    return relPath;
  }

  function jaSourceFile(): string {
    const fm: Frontmatter = {
      id: jaSrcId,
      slug: 'hero-post',
      title: 'Hero Post',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      translationGroup: group,
      taxonomies: {},
      bylines: [],
    };
    const relPath = `content/posts/ja/draft/${todayPrefix}${jaSrcId}-Hero-Post.md`;
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, serializeMarkdown(fm, 'Body.'), 'utf8');
    return relPath;
  }

  it('names the source slug when an explicit slug diverges, and stays quiet when inheriting', async () => {
    const sourceRel = jaSourceFile();
    const syncNew = handlers().sync_new;

    const diverging = await syncNew({
      slug: 'hero-post-en',
      title: 'Hero Post EN',
      locale: 'en',
      translationOf: sourceRel,
      termHints: false,
    });
    const divergingText = diverging.content[0].text;
    expect(divergingText).toContain('Created new draft article');
    expect(divergingText).toContain('source article uses slug "hero-post"');

    const inherited = await syncNew({
      title: 'Hero Post FR',
      locale: 'fr',
      translationOf: sourceRel,
      termHints: false,
    });
    const inheritedText = inherited.content[0].text;
    expect(inheritedText).toContain("Created new draft article 'hero-post'");
    expect(inheritedText).not.toContain('uses slug');
  });

  it('push shows the mismatch as an info line and keeps warnings clean', async () => {
    const relPath = writeLinkedArticle(jaId, 'hero-post-ja', 'ja');
    writeLinkedArticle(enId, 'hero-post', 'en');

    // Track the ja article so pushArticle takes the update path.
    cache.saveEntry({
      id: jaId,
      collection: 'posts',
      slug: 'hero-post-ja',
      status: 'draft',
      title: 'Linked ja',
      rev: 'rev_v1',
      rawJson: JSON.stringify({
        item: { id: jaId, collection: 'posts', slug: 'hero-post-ja', data: {} },
      }),
      updatedAt: Date.now(),
    });
    cache.saveSyncState({
      id: jaId,
      localFilePath: relPath,
      localHash: 'hash_old',
      remoteRev: 'rev_v1',
      status: 'draft',
      slug: 'hero-post-ja',
      lastSyncedAt: 1730500000,
    });

    const fetchFn = vi.fn().mockImplementation((url: string, init: { method?: string }) => {
      if (init.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ enabled: true, holder: null, heldByCaller: true }),
        });
      }
      if (init.method === 'PUT') {
        return Promise.resolve({ ok: true, json: async () => ({ id: jaId, _rev: 'rev_v2' }) });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchFn);

    const syncPush = handlers().sync_push;
    const res = await syncPush({ filePath: relPath });
    const text = res.content[0].text;
    expect(res.isError).toBeUndefined();
    expect(text).toContain('Successfully pushed');
    expect(text).toContain('ℹ️ Same translation group: locale "en" uses slug "hero-post"');
    // info, not warning: the mismatch must not appear in the Warnings section (the mocked audit
    // may add its own unrelated taxonomy warning — that one is fine).
    const warningsSection = text.split('⚠️ Warnings:')[1] || '';
    expect(warningsSection).not.toContain('translation group');
  });
});
