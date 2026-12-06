/**
 * v0.2.6 R3 — taxonomy hint scoping and opt-out.
 *
 * getLocalTaxonomiesSummary(workspaceRoot, { locale }) filters BEFORE dedupeTermsBySlug
 * (filtering after dedupe could drop the requested locale's term behind a same-slug term
 * from another locale), and MCP sync_new honors termHints: false.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { createMcpServer } from '../src/mcp/server.js';
import { getLocalTaxonomiesSummary } from '../src/sync/taxonomies.js';
import { initWorkspace } from '../src/utils/config.js';
import { setProfile } from '../src/utils/profile.js';

type Handler = (
  args: Record<string, unknown>,
) => Promise<{ content: Array<{ type: string; text: string }> }>;

describe('taxonomy term hints (v0.2.6 R3)', () => {
  let tempDir: string;
  let cache: CacheDatabase;
  let customProfilesPath: string;
  let server: ReturnType<typeof createMcpServer>;

  function writeTerm(
    kind: 'categories' | 'tags',
    locale: string,
    fileSlug: string,
    id: string,
    name: string,
    termSlug: string,
  ): void {
    const dir = path.join(tempDir, kind, locale);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${id}-${fileSlug}.yaml`),
      `id: ${id}\nname: ${name}\nslug: ${termSlug}\nlocale: ${locale}\n`,
    );
  }

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-termhints-test-'));
    initWorkspace(tempDir, { origin: 'https://aroooy.net' });
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
    customProfilesPath = path.join(tempDir, 'profiles.yaml');
    setProfile(
      'default',
      { origin: 'https://aroooy.net', token: 'test-pat-123', workspace: tempDir },
      customProfilesPath,
    );
    server = createMcpServer({ workspaceRoot: tempDir, cache, profilesPath: customProfilesPath });

    // A cross-locale slug collision is the case the filter position protects.
    writeTerm(
      'categories',
      'ja',
      'shared-ja',
      '01M6CATJASHAREDAAAAAAAAA01',
      'JA Shared',
      'shared-term',
    );
    writeTerm('categories', 'ja', 'only-ja', '01M6CATJASONLYAAAAAAAAAA01', 'JA Only', 'ja-only');
    writeTerm(
      'categories',
      'en',
      'shared-en',
      '01M6CATENSHAREDAAAAAAAAA01',
      'EN Shared',
      'shared-term',
    );
    writeTerm('tags', 'ja', 'tagja', '01M6TAGJA0000000000000001', 'tagja', 'tag-ja');
    writeTerm('tags', 'en', 'tagen', '01M6TAGEN0000000000000001', 'tagen', 'tag-en');
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('keeps all locales unfiltered (backward compatible)', () => {
    const summary = getLocalTaxonomiesSummary(tempDir);
    // 'shared-term' dedupes to exactly one winner across locales; both other terms remain
    expect(summary.categories.filter((c) => c.slug === 'shared-term')).toHaveLength(1);
    expect(summary.categories.map((c) => c.slug).sort()).toEqual(['ja-only', 'shared-term']);
    expect(summary.tags.map((t) => t.slug).sort()).toEqual(['tag-en', 'tag-ja']);
  });

  it('locale filter runs before dedupe, so the requested locale survives slug collisions', () => {
    const en = getLocalTaxonomiesSummary(tempDir, { locale: 'en' });
    const shared = en.categories.filter((c) => c.slug === 'shared-term');
    expect(shared).toHaveLength(1);
    expect(shared[0]?.name).toBe('EN Shared');
    expect(en.categories.map((c) => c.slug)).not.toContain('ja-only');
    expect(en.tags.map((t) => t.slug)).toEqual(['tag-en']);

    const ja = getLocalTaxonomiesSummary(tempDir, { locale: 'ja' });
    const jaShared = ja.categories.filter((c) => c.slug === 'shared-term');
    expect(jaShared).toHaveLength(1);
    expect(jaShared[0]?.name).toBe('JA Shared');
    expect(ja.tags.map((t) => t.slug)).toEqual(['tag-ja']);
  });

  it('sync_new returns 1-line locale-scoped taxonomy summary and drops with termHints: false', async () => {
    const syncNew = (
      server as unknown as { _registeredTools: Record<string, { handler: Handler }> }
    )._registeredTools.sync_new.handler;

    const scoped = await syncNew({ slug: 'hinted-post', title: 'Hinted Post' });
    const scopedText = scoped.content[0].text;
    expect(scopedText).toContain(
      'Taxonomies: 2 categories, 1 tags (see categories/<locale>/ and tags/<locale>/)',
    );
    expect(scopedText).not.toContain('Available Categories:');
    expect(scopedText).not.toContain('Available Tags:');

    const optOut = await syncNew({
      slug: 'quiet-post',
      title: 'Quiet Post',
      termHints: false,
    });
    const quietText = optOut.content[0].text;
    expect(quietText).toContain('Created new draft article');
    expect(quietText).not.toContain('Taxonomies:');

    const enScaffold = await syncNew({
      slug: 'en-only-hint',
      title: 'En Only Hint',
      locale: 'en',
    });
    const enText = enScaffold.content[0].text;
    expect(enText).toContain(
      'Taxonomies: 1 categories, 1 tags (see categories/<locale>/ and tags/<locale>/)',
    );
  });

  it('sync_new shows 0-term setup guidance when no local taxonomies exist for locale', async () => {
    const syncNew = (
      server as unknown as { _registeredTools: Record<string, { handler: Handler }> }
    )._registeredTools.sync_new.handler;

    const frScaffold = await syncNew({
      slug: 'fr-empty-hint',
      title: 'FR Empty Hint',
      locale: 'fr',
    });
    const frText = frScaffold.content[0].text;
    expect(frText).toContain('Taxonomies: 0 terms cached locally');
    expect(frText).toContain('emit pull');
    expect(frText).toContain('emit new-term');
  });
});
