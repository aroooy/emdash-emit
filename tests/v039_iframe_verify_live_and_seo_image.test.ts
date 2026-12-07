/**
 * v0.3.9 — S1 (iframe G9 safe edits & added URL validation + sync_guide),
 * S2 (verifyLive ogImageUrl & ogImageMethod diagnostics),
 * S3 (seo.image provenance resolution, 409 guards, stale snapshot, 3 push paths).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyLivePageAndOgImage } from '../src/client/http.js';
import { inspectOpaqueBlockChanges } from '../src/client/portable-text.js';
import { CacheDatabase } from '../src/db/cache.js';
import { formatLiveVerificationLine } from '../src/presentation/article_report.js';
import { getEmitGuide } from '../src/presentation/guide.js';
import { runPreflightChecks } from '../src/sync/preflight.js';
import { pushArticle } from '../src/sync/push/index.js';
import { resolveSeoImageValue } from '../src/sync/push/media_stage.js';
import { initWorkspace } from '../src/utils/config.js';
import { parseMarkdown } from '../src/utils/frontmatter.js';

describe('v0.3.9 iframe G9, verifyLive ogImageUrl, and seo.image resolution', () => {
  let tempDir: string;
  let cache: CacheDatabase;
  const origin = 'https://aroooy.net';

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-v039-test-'));
    initWorkspace(tempDir, { origin, defaultLocale: 'ja' });
    cache = new CacheDatabase(path.join(tempDir, '.emit', 'cache.db'));
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('S1: iframe G9 safe edits, added validation, and guide', () => {
    it('allows editing https:// src on an existing iframe block with a warning and no bypass flag', () => {
      const baseBody = [
        'Intro paragraph.',
        '',
        '<!--ec:block {"_type":"iframe","_key":"if1","src":"https://www.youtube.com/embed/old123"} -->',
      ].join('\n');
      const localBody = [
        'Intro paragraph.',
        '',
        '<!--ec:block {"_type":"iframe","_key":"if1","src":"https://www.youtube.com/embed/new456"} -->',
      ].join('\n');

      const inspection = inspectOpaqueBlockChanges(baseBody, localBody);
      expect(inspection.tampered).toEqual([]);
      expect(inspection.safeIframeEdits).toEqual([{ index: 0 }]);

      const parsedLocal = parseMarkdown(
        [
          '---',
          'id: 01M96TSD88JSB8E1V5MFH61BHA',
          'slug: iframe-test',
          'title: "Iframe Test"',
          'collection: posts',
          'status: draft',
          'publishedAt: null',
          'locale: ja',
          '---',
          localBody,
        ].join('\n'),
        'test.md',
      );
      const preflight = runPreflightChecks(
        'content/posts/ja/draft/20261207_01M96TSD88JSB8E1V5MFH61BHA-test.md',
        parsedLocal,
        {
          workspaceRoot: tempDir,
          baseMarkdown: baseBody,
        },
      );
      expect(preflight.errors).toEqual([]);
      expect(preflight.warnings.some((w) => w.includes('Updated iframe src on 1'))).toBe(true);
    });

    it('allows adding a new iframe block with a valid https:// src', () => {
      const baseBody = 'Intro paragraph.';
      const localBody = [
        'Intro paragraph.',
        '',
        '<!--ec:block {"_type":"iframe","_key":"if2","src":"https://www.youtube.com/embed/xyz789"} -->',
      ].join('\n');

      const inspection = inspectOpaqueBlockChanges(baseBody, localBody);
      expect(inspection.tampered).toEqual([]);
    });

    it('blocks non-https src on both added and edited iframe blocks', () => {
      const baseBody = 'Intro paragraph.';
      const badAddedHttp =
        '<!--ec:block {"_type":"iframe","_key":"if1","src":"http://example.com/embed"} -->';
      const badAddedJs =
        '<!--ec:block {"_type":"iframe","_key":"if1","src":"javascript:alert(1)"} -->';

      expect(inspectOpaqueBlockChanges(baseBody, badAddedHttp).tampered).toHaveLength(1);
      expect(inspectOpaqueBlockChanges(baseBody, badAddedJs).tampered).toHaveLength(1);

      const validBase =
        '<!--ec:block {"_type":"iframe","_key":"if1","src":"https://www.youtube.com/embed/ok"} -->';
      const badEditHttp =
        '<!--ec:block {"_type":"iframe","_key":"if1","src":"http://www.youtube.com/embed/ok"} -->';
      expect(inspectOpaqueBlockChanges(validBase, badEditHttp).tampered).toHaveLength(1);
    });

    it('blocks modifying non-src keys, _key, or _type on iframe blocks', () => {
      const base =
        '<!--ec:block {"_type":"iframe","_key":"if1","src":"https://www.youtube.com/embed/ok"} -->';
      const changedWidth =
        '<!--ec:block {"_type":"iframe","_key":"if1","src":"https://www.youtube.com/embed/ok","width":600} -->';
      const changedKey =
        '<!--ec:block {"_type":"iframe","_key":"if2","src":"https://www.youtube.com/embed/ok"} -->';
      const coreIframeBase =
        '<!--ec:block {"_type":"core:iframe","_key":"if1","src":"https://www.youtube.com/embed/ok"} -->';

      expect(inspectOpaqueBlockChanges(base, changedWidth).tampered[0]?.reason).toContain(
        'Structural key "width"',
      );
      expect(inspectOpaqueBlockChanges(base, changedKey).tampered[0]?.reason).toContain(
        'Opaque block _key was modified',
      );
      expect(inspectOpaqueBlockChanges(coreIframeBase, base).tampered[0]?.reason).toContain(
        '_type changed',
      );
    });

    it('documents iframe block syntax and seo.image policy in sync_guide', () => {
      const guide = getEmitGuide('media');
      expect(guide).toContain('"_type":"iframe"');
      expect(guide).toContain('youtube.com/embed/');
      expect(guide).toContain('seo.image');
    });
  });

  describe('S2: verifyLive ogImageUrl and ogImageMethod diagnostics', () => {
    it('records HEAD method and includes ogImageUrl on 404 failure', async () => {
      const ogUrl = 'https://aroooy.net/_emdash/api/media/file/01M83D67GZ3CQ0QT625JQWDX4S';
      const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url === 'https://aroooy.net/posts/test') {
          return new Response(
            `<html><head><meta property="og:image" content="${ogUrl}"></head></html>`,
            { status: 200 },
          );
        }
        expect(init?.method).toBe('HEAD');
        return new Response('Not Found', { status: 404 });
      }) as typeof fetch;

      const res = await verifyLivePageAndOgImage('https://aroooy.net/posts/test', {
        fetchFn: mockFetch,
      });
      expect(res.status).toBe('fail');
      expect(res.ogImageMethod).toBe('HEAD');
      expect(res.ogImageUrl).toBe(ogUrl);

      const line = formatLiveVerificationLine(res);
      expect(line).toContain('og:image 404 [HEAD]');
      expect(line).toContain(ogUrl);
    });

    it('records GET method after 405 HEAD fallback', async () => {
      const ogUrl = 'https://aroooy.net/_emdash/api/media/file/01M83D67GZHVA11GB4W75TYNV8.jpg';
      const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url === 'https://aroooy.net/posts/test') {
          return new Response(
            `<html><head><meta property="og:image" content="${ogUrl}"></head></html>`,
            { status: 200 },
          );
        }
        if (init?.method === 'HEAD') {
          return new Response('', { status: 405 });
        }
        return new Response('Not Found', { status: 404 });
      }) as typeof fetch;

      const res = await verifyLivePageAndOgImage('https://aroooy.net/posts/test', {
        fetchFn: mockFetch,
      });
      expect(res.ogImageMethod).toBe('GET');
      expect(formatLiveVerificationLine(res)).toContain(`og:image 404 [GET] (${ogUrl})`);
    });

    it('formats ogImageUrl without method when timeout occurs before og:image request', () => {
      const ogUrl = 'https://aroooy.net/_emdash/api/media/file/01M83D67GZHVA11GB4W75TYNV8.jpg';
      const line = formatLiveVerificationLine({
        liveUrl: 'https://aroooy.net/posts/test',
        status: 'fail',
        pageStatus: 200,
        ogImageUrl: ogUrl,
        error: 'timeout',
      });
      expect(line).toContain('page 200');
      expect(line).toContain('timeout');
      expect(line).toContain(`og:image (${ogUrl})`);
      expect(line).not.toContain('[HEAD]');
    });
  });

  describe('S3: seo.image provenance resolution, 409 guards, and 3 push paths', () => {
    const mediaId = '01M83D67GZ3CQ0QT625JQWDX4S';
    const storageKey = '01M83D67GZHVA11GB4W75TYNV8.01M83D67NXEG92PCVJVB1E524F.jpg';
    const canonicalUrl = `/_emdash/api/media/file/${storageKey}`;

    function makePayload(seoImage: string | null) {
      return {
        collection: 'posts',
        data: {},
        seo: {
          title: null,
          description: null,
          canonical: null,
          noIndex: false,
          image: seoImage,
        },
      } as Parameters<typeof resolveSeoImageValue>[0];
    }

    it('passes null and canonical URLs untouched', () => {
      const p1 = makePayload(null);
      expect(resolveSeoImageValue(p1, null, cache, '01A', tempDir)).toEqual({
        warnings: [],
        notices: [],
      });

      const p2 = makePayload(canonicalUrl);
      expect(resolveSeoImageValue(p2, canonicalUrl, cache, '01A', tempDir)).toEqual({
        warnings: [],
        notices: [],
      });
      expect(p2.seo?.image).toBe(canonicalUrl);
    });

    it('resolves bare media ULID and local mirror path from companion YAML', () => {
      const mediaDir = path.join(tempDir, 'media');
      fs.mkdirSync(mediaDir, { recursive: true });
      const stem = '01M83D67GZHVA11GB4W75TYNV8.01M83D67NXEG92PCVJVB1E524F';
      fs.writeFileSync(path.join(mediaDir, `${stem}.jpg`), 'img');
      fs.writeFileSync(
        path.join(mediaDir, `${stem}.yaml`),
        `id: ${mediaId}\nstorageKey: ${storageKey}\n`,
      );

      const p1 = makePayload(mediaId);
      const r1 = resolveSeoImageValue(p1, mediaId, cache, '01A', tempDir);
      expect(p1.seo?.image).toBe(canonicalUrl);
      expect(r1.normalizedSeoImage).toBe(canonicalUrl);
      expect(r1.notices[0]).toContain('local media mirror companion');

      const relPath = `../../../../media/${stem}.jpg`;
      const p2 = makePayload(relPath);
      const r2 = resolveSeoImageValue(p2, relPath, cache, '01A', tempDir);
      expect(p2.seo?.image).toBe(canonicalUrl);
      expect(r2.normalizedSeoImage).toBe(canonicalUrl);
    });

    const saveMediaMeta = (capturedAt: number, mediaCount: number) =>
      cache.saveSnapshotMeta({
        collection: 'media',
        capturedAt,
        articleCount: 0,
        mediaCount,
        taxonomyFetchedCount: 0,
        taxonomyReusedCount: 0,
        articleSingleGetCount: 0,
        durationMs: 1,
      });

    it('resolves bare media ULID from fresh snapshot_media and leaves stale snapshot as warning only', () => {
      const freshCapturedAt = Date.now();
      saveMediaMeta(freshCapturedAt, 1);
      cache.upsertSnapshotMediaBatch({
        walkComplete: true,
        records: [
          {
            mediaId,
            storageKey,
            filename: 'hero.jpg',
            mimeType: 'image/jpeg',
            size: 100,
            alt: null,
            caption: null,
            createdAt: new Date(freshCapturedAt).toISOString(),
            capturedAt: freshCapturedAt,
          },
        ],
      });

      const pFresh = makePayload(mediaId);
      const rFresh = resolveSeoImageValue(pFresh, mediaId, cache, '01A', tempDir);
      expect(pFresh.seo?.image).toBe(canonicalUrl);
      expect(rFresh.normalizedSeoImage).toBe(canonicalUrl);

      // Make snapshot stale (>= 7 days)
      const staleCapturedAt = Date.now() - 8 * 24 * 60 * 60 * 1000;
      saveMediaMeta(staleCapturedAt, 1);

      const pStale = makePayload(mediaId);
      const rStale = resolveSeoImageValue(pStale, mediaId, cache, '01A', tempDir);
      expect(pStale.seo?.image).toBe(mediaId);
      expect(rStale.normalizedSeoImage).toBeUndefined();
      expect(rStale.warnings[0]).toContain('stale local snapshot');
    });

    it('throws 409 SEO_IMAGE_UNRESOLVED_MEDIA_ID without snapshot (and allows --force)', () => {
      const p = makePayload(mediaId);
      let caught: unknown;
      try {
        resolveSeoImageValue(p, mediaId, cache, '01A', tempDir);
      } catch (err) {
        caught = err;
      }
      expect((caught as { code?: string; status?: number; suggestion?: string }).code).toBe(
        'SEO_IMAGE_UNRESOLVED_MEDIA_ID',
      );
      expect((caught as { status?: number }).status).toBe(409);
      expect((caught as { suggestion?: string }).suggestion).toContain('emit snapshot');

      const forced = resolveSeoImageValue(p, mediaId, cache, '01A', tempDir, { force: true });
      expect(forced.warnings[0]).toContain('Bypassed SEO_IMAGE_UNRESOLVED_MEDIA_ID (--force)');
    });

    it('throws 409 SEO_IMAGE_AMBIGUOUS_MEDIA_REFERENCE on ambiguous ULID (and allows --force)', () => {
      const sharedStemUlid = '01M83D67GZHVA11GB4W75TYNV8';
      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      saveMediaMeta(nowMs, 2);
      cache.upsertSnapshotMediaBatch({
        walkComplete: true,
        records: [
          {
            mediaId: '01M83D67GZ3CQ0QT625JQWDX4S',
            storageKey: `${sharedStemUlid}.01M83D67NXEG92PCVJVB1E524F.jpg`,
            filename: 'a.jpg',
            mimeType: 'image/jpeg',
            size: 100,
            alt: null,
            caption: null,
            createdAt: now,
            capturedAt: nowMs,
          },
          {
            mediaId: '01M83D67GZ3CQ0QT625JQWDX4T',
            storageKey: `${sharedStemUlid}.01M83D67NXEG92PCVJVB1E524G.jpg`,
            filename: 'b.jpg',
            mimeType: 'image/jpeg',
            size: 100,
            alt: null,
            caption: null,
            createdAt: now,
            capturedAt: nowMs,
          },
        ],
      });

      const p = makePayload(sharedStemUlid);
      let caught: unknown;
      try {
        resolveSeoImageValue(p, sharedStemUlid, cache, '01A', tempDir);
      } catch (err) {
        caught = err;
      }
      expect((caught as { code?: string; status?: number }).code).toBe(
        'SEO_IMAGE_AMBIGUOUS_MEDIA_REFERENCE',
      );
      expect((caught as { status?: number }).status).toBe(409);

      const forced = resolveSeoImageValue(p, sharedStemUlid, cache, '01A', tempDir, {
        force: true,
      });
      expect(forced.warnings[0]).toContain(
        'Bypassed SEO_IMAGE_AMBIGUOUS_MEDIA_REFERENCE (--force)',
      );
    });

    it('normalizes seo.image across create, update, and conflict-merge re-push in pushArticle', async () => {
      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      saveMediaMeta(nowMs, 1);
      cache.upsertSnapshotMediaBatch({
        walkComplete: true,
        records: [
          {
            mediaId,
            storageKey,
            filename: 'hero.jpg',
            mimeType: 'image/jpeg',
            size: 100,
            alt: null,
            caption: null,
            createdAt: now,
            capturedAt: nowMs,
          },
        ],
      });

      const articleId = '01M96TSD88JSB8E1V5MFH61BHA';
      const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
      fs.mkdirSync(draftDir, { recursive: true });
      const filePath = path.join(draftDir, `20261207_${articleId}-seo-test.md`);

      const makeMd = (title: string, seoImg: string) =>
        [
          '---',
          `id: ${articleId}`,
          'slug: seo-test',
          `title: "${title}"`,
          'collection: posts',
          'status: draft',
          'publishedAt: null',
          'locale: ja',
          `translationGroup: ${articleId}`,
          'seo:',
          '  title: null',
          '  description: null',
          '  canonical: null',
          '  noIndex: false',
          `  image: ${seoImg}`,
          '---',
          'Hello body',
          '',
        ].join('\n');

      // 1. Create path
      fs.writeFileSync(filePath, makeMd('Create Title', mediaId), 'utf8');
      const sentPayloads: Array<Record<string, unknown>> = [];
      let revCounter = 1;
      const makeItem = (title: string, rev: string) => ({
        id: articleId,
        slug: 'seo-test',
        status: 'draft',
        locale: 'ja',
        translationGroup: articleId,
        _rev: rev,
        data: {
          title,
          content: {
            format: 'portable-text',
            value: [{ _type: 'block', children: [{ _type: 'span', text: 'Hello body' }] }],
          },
        },
        seo: {
          title: null,
          description: null,
          canonical: null,
          noIndex: false,
          image: canonicalUrl,
        },
      });

      const mockFetchCreate = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/lock')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (method === 'POST' && url.endsWith('/_emdash/api/content/posts')) {
          sentPayloads.push(JSON.parse(String(init?.body)));
          return new Response(
            JSON.stringify({ item: makeItem('Create Title', `v${revCounter++}`) }),
            {
              status: 201,
            },
          );
        }
        if (method === 'GET' && url.includes('/_emdash/api/taxonomies/')) {
          return new Response(JSON.stringify({ items: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ item: makeItem('Create Title', 'v1') }), {
          status: 200,
        });
      }) as typeof fetch;

      const resCreate = await pushArticle(filePath, {
        workspaceRoot: tempDir,
        cache,
        origin,
        token: 'pat',
        fetchFn: mockFetchCreate,
      });
      expect(resCreate.success).toBe(true);
      expect((sentPayloads[0]?.seo as Record<string, unknown>)?.image).toBe(canonicalUrl);

      // 2. Update path (also reset local file seo.image back to bare mediaId)
      fs.writeFileSync(filePath, makeMd('Updated Title', mediaId), 'utf8');
      const mockFetchUpdate = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/lock')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (method === 'PUT' && url.endsWith(`/posts/${articleId}`)) {
          sentPayloads.push(JSON.parse(String(init?.body)));
          return new Response(JSON.stringify({ item: makeItem('Updated Title', 'v2') }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ item: makeItem('Create Title', 'v1') }), {
          status: 200,
        });
      }) as typeof fetch;

      const resUpdate = await pushArticle(filePath, {
        workspaceRoot: tempDir,
        cache,
        origin,
        token: 'pat',
        fetchFn: mockFetchUpdate,
      });
      expect(resUpdate.success).toBe(true);
      expect((sentPayloads[1]?.seo as Record<string, unknown>)?.image).toBe(canonicalUrl);

      // 3. 409 Conflict -> merge -> re-push path
      fs.writeFileSync(filePath, makeMd('Local Conflict Title', mediaId), 'utf8');
      let putCount = 0;
      const mockFetchMerge = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/lock')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (method === 'PUT' && url.endsWith(`/posts/${articleId}`)) {
          putCount++;
          if (putCount === 1) {
            return new Response(JSON.stringify({ error: 'conflict' }), { status: 409 });
          }
          sentPayloads.push(JSON.parse(String(init?.body)));
          return new Response(JSON.stringify({ item: makeItem('Local Conflict Title', 'v4') }), {
            status: 200,
          });
        }
        // GET during merge returns remote with updated body / rev v3
        return new Response(
          JSON.stringify({
            item: {
              ...makeItem('Local Conflict Title', 'v3'),
              seo: {
                title: null,
                description: null,
                canonical: null,
                noIndex: false,
                image: mediaId,
              },
            },
          }),
          { status: 200 },
        );
      }) as typeof fetch;

      const resMerge = await pushArticle(filePath, {
        workspaceRoot: tempDir,
        cache,
        origin,
        token: 'pat',
        fetchFn: mockFetchMerge,
      });
      expect(resMerge.success).toBe(true);
      expect(putCount).toBe(2);
      expect((sentPayloads[2]?.seo as Record<string, unknown>)?.image).toBe(canonicalUrl);
    });
  });
});
