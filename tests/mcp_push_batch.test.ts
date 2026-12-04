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
 * v0.2.6 R7 — MCP sync_push batch mode (`pushPending: true`).
 *
 *  - calls pushAll() with no invented candidate arguments (same discovery as `emit push --all`)
 *  - summary-first response: { pushed, stagedAsDraft, published, conflicts, failed, skipped }
 *  - notices are folded (filePath-prefixed, capped, counted) — the R9 mismatch infos survive a batch
 *  - locks are still acquired PER ARTICLE (existing pushArticle behavior; pushAll takes no batch lock)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { createMcpServer } from '../src/mcp/server.js';
import { initWorkspace } from '../src/utils/config.js';
import { formatDatePrefix, serializeMarkdown, type Frontmatter } from '../src/utils/frontmatter.js';
import { setProfile } from '../src/utils/profile.js';

type Handler = (args: Record<string, unknown>) => Promise<{
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}>;

describe('sync_push batch mode (v0.2.6 R7)', () => {
  let tempDir: string;
  let cache: CacheDatabase;
  let customProfilesPath: string;
  let server: ReturnType<typeof createMcpServer>;
  const group = '01M6' + 'GRPAAA'.padEnd(22, '0');
  const idA = '01M6' + 'A'.repeat(22);
  const idB = '01M6' + 'B'.repeat(22);
  const todayPrefix = formatDatePrefix(new Date());

  function handlers(): Record<string, Handler> {
    const tools = (server as unknown as { _registeredTools: Record<string, { handler: Handler }> })
      ._registeredTools;
    return Object.fromEntries(Object.entries(tools).map(([name, t]) => [name, t.handler]));
  }

  function writeArticle(id: string, slug: string, title: string): string {
    const fm: Frontmatter = {
      id,
      slug,
      title,
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      translationGroup: group,
      taxonomies: {},
      bylines: [],
    };
    const relPath = `content/posts/ja/draft/${todayPrefix}${id}-${title.replace(/ /g, '-')}.md`;
    fs.mkdirSync(path.dirname(path.join(tempDir, relPath)), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, relPath),
      serializeMarkdown(fm, `Body of ${title}.`),
      'utf8',
    );
    return relPath;
  }

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-pushbatch-test-'));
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

  function mockHttp() {
    const lockAcquires: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string, init?: { method?: string; body?: string }) => {
        const u = String(url);
        if (init?.method === 'POST' && u.includes('/lock')) {
          lockAcquires.push(u);
          return Promise.resolve({
            ok: true,
            json: async () => ({ enabled: true, holder: null, heldByCaller: true }),
          });
        }
        if (init?.method === 'POST' && u.includes('/api/content/posts')) {
          let createdId = 'srv-id';
          try {
            const body = JSON.parse(String(init.body)) as { id?: string };
            if (body.id) createdId = body.id;
          } catch {
            /* keep fallback */
          }
          return Promise.resolve({
            ok: true,
            json: async () => ({ id: createdId, _rev: 'rev_v1' }),
          });
        }
        if (init?.method === 'PUT' && u.includes('/api/content/posts')) {
          return Promise.resolve({ ok: true, json: async () => ({ id: 'srv', _rev: 'rev_v2' }) });
        }
        return Promise.resolve({ ok: true, json: async () => ({}) });
      }),
    );
    return { lockAcquires };
  }

  it('rejects pushPending combined with filePath or termsOnly', async () => {
    const syncPush = handlers().sync_push;
    const withPath = await syncPush({ pushPending: true, filePath: 'content/posts/ja/draft/x.md' });
    expect(withPath.isError).toBe(true);
    expect(withPath.content[0].text).toContain('Cannot specify both filePath and pushPending');

    const withTerms = await syncPush({ pushPending: true, termsOnly: true });
    expect(withTerms.isError).toBe(true);
    expect(withTerms.content[0].text).toContain(
      'Cannot specify both pushPending=true and termsOnly',
    );
  });

  it('reports nothing-to-push without touching HTTP', async () => {
    const http = mockHttp();
    const res = await handlers().sync_push({ pushPending: true });
    expect(res.isError).toBeUndefined();
    const payload = JSON.parse(res.content[0].text);
    expect(payload.summary).toMatchObject({ pushed: 0, stagedAsDraft: 0, published: 0 });
    expect(payload.message).toContain('Nothing to push');
    expect(http.lockAcquires).toHaveLength(0);
  });

  function seedTracked(id: string, slug: string, title: string, relPath: string): void {
    cache.saveEntry({
      id,
      collection: 'posts',
      slug,
      status: 'draft',
      title,
      rev: 'rev_v1',
      rawJson: JSON.stringify({ item: { id, collection: 'posts', slug, data: {} } }),
      updatedAt: Date.now(),
    });
    cache.saveSyncState({
      id,
      localFilePath: relPath,
      localHash: 'hash_old',
      remoteRev: 'rev_v1',
      status: 'draft',
      slug,
      lastSyncedAt: 1730500000,
    });
  }

  it('pushes all pending articles with summary-first counts and per-article locks', async () => {
    // Tracked (modified) articles: updates are what acquire the per-entry lock.
    const relA = writeArticle(idA, 'alpha-post', 'Alpha Post');
    const relB = writeArticle(idB, 'beta-post', 'Beta Post');
    seedTracked(idA, 'alpha-post', 'Alpha Post', relA);
    seedTracked(idB, 'beta-post', 'Beta Post', relB);
    const http = mockHttp();

    const res = await handlers().sync_push({ pushPending: true });
    expect(res.isError).toBeUndefined();
    const payload = JSON.parse(res.content[0].text);

    expect(payload.summary).toMatchObject({
      pushed: 2,
      stagedAsDraft: 2,
      published: 0,
      conflicts: 0,
      failed: 0,
    });
    expect(payload.message).toContain('Pushed 2 of 2 pending article(s)');

    // Locks remain PER ARTICLE (existing withEntryLock behavior — no batch-level lock).
    expect(http.lockAcquires).toHaveLength(2);
    expect(new Set(http.lockAcquires)).toHaveLength(2);

    // R9 notices are folded into the batch with a filePath prefix and a total.
    expect(payload.noticesTotal).toBeGreaterThanOrEqual(2);
    const joined = (payload.notices as string[]).join('\n');
    expect(joined).toContain('alpha-post');
    expect(joined).toContain('beta-post');
    expect(joined).toContain('translation group');
  });
});
