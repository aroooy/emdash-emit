import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { createArticleScaffold } from '../src/sync/new.js';
import { parseMarkdown } from '../src/utils/frontmatter.js';
import { formatFeaturedImageNormalizedNotice } from '../src/presentation/article_report.js';

const STORAGE_ULID = '01HZZZZZZZZZZZZZZZZZZZZZZA';
const RECORD_ID = '01HZZZZZZZZZZZZZZZZZZZZZZB';
const OTHER_ULID = '01HZZZZZZZZZZZZZZZZZZZZZZC';

describe('translation scaffold featuredImage normalization (v0.2.5)', () => {
  let tempDir: string;
  let cache: CacheDatabase;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-fi-norm-'));
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function writeCompanion(stem: string, id: string, storageKey: string): void {
    fs.mkdirSync(path.join(tempDir, 'media'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, 'media', `${stem}.yaml`),
      `id: ${id}\nstorageKey: ${storageKey}\nfilename: hero.jpg\n`,
      'utf8',
    );
  }

  function makeSource(featuredImage: string): string {
    return createArticleScaffold({
      workspaceRoot: tempDir,
      slug: 'src-article',
      locale: 'ja',
      featuredImage,
      cache,
    }).id;
  }

  function translate(sourceId: string, extra: { featuredImage?: string; slug?: string } = {}) {
    return createArticleScaffold({
      workspaceRoot: tempDir,
      locale: 'en',
      translationOf: sourceId,
      cache,
      ...extra,
    });
  }

  function diskFeaturedImage(fullPath: string): string | null | undefined {
    return parseMarkdown(fs.readFileSync(fullPath, 'utf8')).frontmatter.featuredImage;
  }

  function cacheRaw(sourceId: string, featured: unknown): void {
    cache.saveEntry({
      id: sourceId,
      collection: 'posts',
      slug: 'cached-raw-copy',
      status: 'draft',
      title: 'src',
      rev: 'r1',
      rawJson: JSON.stringify({ item: { data: { featured_image: featured } } }),
      updatedAt: 1,
    });
  }

  it('1. normalizes a storageKey-derived ULID to the record id via companion, on disk too', () => {
    writeCompanion(`hero-${RECORD_ID}`, RECORD_ID, `${STORAGE_ULID}.jpg`);
    const res = translate(makeSource(STORAGE_ULID));

    expect(res.assigned.featuredImage).toBe(RECORD_ID);
    expect(res.assigned.featuredImageNormalizedFrom).toBe(STORAGE_ULID);
    expect(diskFeaturedImage(res.fullPath)).toBe(RECORD_ID);
    expect(fs.existsSync(res.fullPath)).toBe(true);
  });

  it('2. resolves through the second ULID of a <ULID>.<ULID> storageKey', () => {
    writeCompanion(`hero-${RECORD_ID}`, RECORD_ID, `${OTHER_ULID}.${STORAGE_ULID}.jpg`);
    const res = translate(makeSource(STORAGE_ULID));
    expect(res.assigned.featuredImage).toBe(RECORD_ID);
  });

  it('3. stays silent and unchanged when the inherited value already is the record id', () => {
    writeCompanion(`hero-${RECORD_ID}`, RECORD_ID, `${STORAGE_ULID}.jpg`);
    const res = translate(makeSource(RECORD_ID));
    expect(res.assigned.featuredImage).toBe(RECORD_ID);
    expect(res.assigned.featuredImageNormalizedFrom).toBeUndefined();
    expect(res.warnings.join('\n')).not.toContain('FEATURED_IMAGE_NORMALIZED');
  });

  it('4. leaves a bare ULID alone with no companion and no cache entry', () => {
    const res = translate(makeSource(STORAGE_ULID));
    expect(res.assigned.featuredImage).toBe(STORAGE_ULID);
    expect(res.assigned.featuredImageNormalizedFrom).toBeUndefined();
  });

  it('5. leaves draft/local media paths untouched', () => {
    const res = translate(makeSource('../../../../media/drafts/hero.png'));
    expect(res.assigned.featuredImage).toBe('../../../../media/drafts/hero.png');
    expect(res.assigned.featuredImageNormalizedFrom).toBeUndefined();
  });

  it('6. never touches an explicit --featured-image value', () => {
    writeCompanion(`hero-${RECORD_ID}`, RECORD_ID, `${STORAGE_ULID}.jpg`);
    const res = translate(makeSource(OTHER_ULID), { featuredImage: STORAGE_ULID });
    expect(res.assigned.featuredImage).toBe(STORAGE_ULID);
    expect(res.assigned.featuredImageNormalizedFrom).toBeUndefined();
  });

  it('7. performs zero HTTP requests', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    writeCompanion(`hero-${RECORD_ID}`, RECORD_ID, `${STORAGE_ULID}.jpg`);
    translate(makeSource(STORAGE_ULID));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('8. CLI and MCP share one byte-identical notice without forbidden wording', () => {
    const args = {
      normalizedFrom: STORAGE_ULID,
      recordId: RECORD_ID,
      sourceArticleId: 'SRC',
      storageKey: `${STORAGE_ULID}.jpg`,
    };
    const a = formatFeaturedImageNormalizedNotice(args);
    expect(formatFeaturedImageNormalizedNotice({ ...args })).toBe(a);
    expect(a).toContain('[FEATURED_IMAGE_NORMALIZED]');
    expect(a).toContain(RECORD_ID);
    expect(a).not.toMatch(/missing|broken|INSERT|register the record/i);
  });

  it('9. a cached remote payload is not evidence: without a companion the value is unchanged', () => {
    const sourceId = makeSource(STORAGE_ULID);
    cacheRaw(sourceId, {
      provider: 'external',
      id: '',
      src: `/_emdash/api/media/file/${STORAGE_ULID}.jpg`,
    });
    const res = translate(sourceId);
    expect(res.assigned.featuredImage).toBe(STORAGE_ULID);
    expect(res.assigned.featuredImageNormalizedFrom).toBeUndefined();

    cacheRaw(sourceId, { provider: 'local', id: RECORD_ID });
    const res2 = translate(sourceId, { slug: 'second-translation' });
    expect(res2.assigned.featuredImage).toBe(STORAGE_ULID);
    expect(res2.assigned.featuredImageNormalizedFrom).toBeUndefined();
  });

  it('10. normalizes inherited storageKey ULID via fresh snapshot_media exact stem match (v0.2.9 S1)', () => {
    cache.upsertSnapshotMediaBatch({
      walkComplete: true,
      records: [
        {
          mediaId: RECORD_ID,
          storageKey: `${STORAGE_ULID}.png`,
          filename: 'hero.png',
          capturedAt: Date.now(),
        },
      ],
    });
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: Date.now(),
      articleCount: 1,
      mediaCount: 1,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 1,
    });

    const res = translate(makeSource(STORAGE_ULID));
    expect(res.assigned.featuredImage).toBe(RECORD_ID);
    expect(res.assigned.featuredImageNormalizedFrom).toBe(STORAGE_ULID);
    expect(res.assigned.featuredImageNormalizedVia).toBe('snapshot');
    expect(diskFeaturedImage(res.fullPath)).toBe(RECORD_ID);
  });

  it('11. warns on ambiguous or stale snapshot during translation scaffold without rewriting (v0.2.9 S2)', () => {
    const eightDaysAgo = Date.now() - 8 * 86_400_000;
    cache.upsertSnapshotMediaBatch({
      walkComplete: true,
      records: [
        {
          mediaId: RECORD_ID,
          storageKey: `${STORAGE_ULID}.png`,
          filename: 'stale.png',
          capturedAt: eightDaysAgo,
        },
      ],
    });
    cache.saveSnapshotMeta({
      collection: 'posts',
      capturedAt: eightDaysAgo,
      articleCount: 1,
      mediaCount: 1,
      taxonomyFetchedCount: 0,
      taxonomyReusedCount: 0,
      articleSingleGetCount: 0,
      durationMs: 1,
    });
    const staleRes = translate(makeSource(STORAGE_ULID), { slug: 'stale-trans' });
    expect(staleRes.assigned.featuredImage).toBe(STORAGE_ULID);
    expect(staleRes.warnings.some((w) => w.includes('stale local snapshot'))).toBe(true);
  });
});
