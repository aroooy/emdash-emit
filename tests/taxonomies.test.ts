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

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  pullTaxonomies,
  loadLocalTaxonomyCandidates,
  loadLocalTaxonomyMaps,
  getLocalTaxonomiesSummary,
  formatTaxonomiesHint,
  flattenTaxonomyTerms,
} from '../src/sync/taxonomies.js';

describe('Taxonomies Sync Engine', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-tax-test-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('pulls categories and tags into separate directories with sanitized filenames', async () => {
    const mockCategories = [
      { id: '01M67MY23GDT9X8QMY0G5SEQ6M', slug: 'camera', label: 'カメラ', count: 12 },
      { id: '01M65FEDX5ABY6AKMCBGEEJMB5', slug: 'development', label: 'Development', count: 5 },
    ];
    const mockTags = [
      { id: '01M65FEDZNS9GN01GD3JJRZFT2', slug: 'webdev', label: 'Web Development', count: 3 },
      { id: '01M67MY1X3PE6MZKB41RRECHPB', slug: 'dji', label: 'DJI', count: 8 },
    ];

    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/category/terms')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: { terms: mockCategories } }),
        });
      }
      if (url.includes('/tag/terms')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: { terms: mockTags } }),
        });
      }
      return Promise.reject(new Error('Unknown url'));
    });

    const res = await pullTaxonomies({
      workspaceRoot: tempDir,
      origin: 'https://example.com',
      token: 'fake-token',
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.categoriesCount).toBe(2);
    expect(res.tagsCount).toBe(2);

    const catFile = path.join(
      tempDir,
      'categories',
      'ja',
      '01M67MY23GDT9X8QMY0G5SEQ6M-カメラ.yaml',
    );
    expect(fs.existsSync(catFile)).toBe(true);
    const catContent = fs.readFileSync(catFile, 'utf8');
    expect(catContent).toContain('name: カメラ');
    expect(catContent).toContain('slug: camera');

    const tagFile = path.join(
      tempDir,
      'tags',
      'ja',
      '01M65FEDZNS9GN01GD3JJRZFT2-Web-Development.yaml',
    );
    expect(fs.existsSync(tagFile)).toBe(true);

    // Test loadLocalTaxonomyCandidates
    const candidates = loadLocalTaxonomyCandidates(tempDir);
    expect(candidates.categories).toContain('camera');
    expect(candidates.categories).toContain('development');
    expect(candidates.tags).toContain('webdev');
    expect(candidates.tags).toContain('dji');
  });

  it('getLocalTaxonomiesSummary sorts categories alphabetically and tags by count desc then ULID desc', () => {
    const catDir = path.join(tempDir, 'categories');
    const tagDir = path.join(tempDir, 'tags');
    fs.mkdirSync(catDir, { recursive: true });
    fs.mkdirSync(tagDir, { recursive: true });

    // Categories: beta, alpha (with duplicate alpha slug: count 5 vs count 20)
    fs.writeFileSync(
      path.join(catDir, '01M6CAT1-Beta.yaml'),
      'id: 01M6CAT1\nname: Beta\nslug: beta\ncount: 0\n',
    );
    fs.writeFileSync(
      path.join(catDir, '01M6CAT2-AlphaLow.yaml'),
      'id: 01M6CAT2\nname: アルファ低\nslug: alpha\ncount: 5\n',
    );
    fs.writeFileSync(
      path.join(catDir, '01M6CAT3-AlphaHigh.yaml'),
      'id: 01M6CAT3\nname: アルファ高\nslug: alpha\ncount: 20\n',
    );

    // Tags:
    // tag-popular: count 20, older ULID (01M60000000000000000000001)
    // tag-trending: count 10, newest ULID (01M6ZZZZZZZZZZZZZZZZZZZZZZ)
    // tag-legacy: count 10, middle ULID (01M6MMMMMMMMMMMMMMMMMMMMMM)
    fs.writeFileSync(
      path.join(tagDir, '01M60000000000000000000001-Popular.yaml'),
      'id: 01M60000000000000000000001\nname: Popular\nslug: popular\ncount: 20\n',
    );
    fs.writeFileSync(
      path.join(tagDir, '01M6ZZZZZZZZZZZZZZZZZZZZZZ-Trending.yaml'),
      'id: 01M6ZZZZZZZZZZZZZZZZZZZZZZ\nname: トレンド\nslug: trending\ncount: 10\n',
    );
    fs.writeFileSync(
      path.join(tagDir, '01M6MMMMMMMMMMMMMMMMMMMMMM-Legacy.yaml'),
      'id: 01M6MMMMMMMMMMMMMMMMMMMMMM\nname: Legacy\nslug: legacy\ncount: 10\n',
    );

    const summary = getLocalTaxonomiesSummary(tempDir);

    // Categories: alpha (deduped to AlphaHigh with count 20), beta (ordinal slug asc)
    expect(summary.categories.map((c) => c.slug)).toEqual(['alpha', 'beta']);
    expect(summary.categories.find((c) => c.slug === 'alpha')?.id).toBe('01M6CAT3');

    // Tags: popular (count 20), trending (count 10, ULID 'Z'), legacy (count 10, ULID 'M')
    expect(summary.tags.map((t) => t.slug)).toEqual(['popular', 'trending', 'legacy']);

    // Test formatTaxonomiesHint (v0.3.5 S3: 1-line summary without truncated term dumps)
    const hint = formatTaxonomiesHint(summary, { maxTags: 10 });
    expect(hint).toBe(
      'Taxonomies: 2 categories, 3 tags (see categories/<locale>/ and tags/<locale>/)',
    );
    const truncatedHint = formatTaxonomiesHint(summary, { maxTags: 2 });
    expect(truncatedHint).toBe(
      'Taxonomies: 2 categories, 3 tags (see categories/<locale>/ and tags/<locale>/)',
    );
  });

  it('formatTaxonomiesHint returns 1-line summary regardless of maxTags or maxCategories', () => {
    const catDir = path.join(tempDir, 'categories');
    const tagDir = path.join(tempDir, 'tags');
    fs.mkdirSync(catDir, { recursive: true });
    fs.mkdirSync(tagDir, { recursive: true });

    fs.writeFileSync(path.join(catDir, '01M6C1.yaml'), 'id: 01M6C1\nname: Cat\nslug: cat\n');
    fs.writeFileSync(path.join(tagDir, '01M6T1.yaml'), 'id: 01M6T1\nname: Tag\nslug: tag\n');

    const summary = getLocalTaxonomiesSummary(tempDir);

    const noTags = formatTaxonomiesHint(summary, { maxTags: 0 });
    expect(noTags).toBe(
      'Taxonomies: 1 categories, 1 tags (see categories/<locale>/ and tags/<locale>/)',
    );

    const noCats = formatTaxonomiesHint(summary, { maxCategories: 0 });
    expect(noCats).toBe(
      'Taxonomies: 1 categories, 1 tags (see categories/<locale>/ and tags/<locale>/)',
    );
  });

  it('handles empty or missing taxonomy directories gracefully with 0-term setup guidance', () => {
    const summary = getLocalTaxonomiesSummary(tempDir);
    expect(summary.categories).toEqual([]);
    expect(summary.tags).toEqual([]);

    const hint = formatTaxonomiesHint(summary);
    expect(hint).toBe(
      'Taxonomies: 0 terms cached locally — run "emit pull" (or "emit pull-taxonomies") to sync, or "emit new-term" to draft locally.',
    );
  });

  it('preserves existing local YAMLs and skips pruning when remote fetch fails (500)', async () => {
    const catDir = path.join(tempDir, 'categories');
    fs.mkdirSync(catDir, { recursive: true });
    const localCatFile = path.join(catDir, '01M6CAT1-Local.yaml');
    fs.writeFileSync(localCatFile, 'id: 01M6CAT1\nname: Local\nslug: local\n', 'utf8');

    // Simulate 500 error from remote
    const mockFailingFetch = vi.fn().mockImplementation(() =>
      Promise.resolve({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
      }),
    );

    const res = await pullTaxonomies({
      workspaceRoot: tempDir,
      origin: 'https://example.com',
      token: 'fake-token',
      fetchFn: mockFailingFetch as unknown as typeof fetch,
    });

    expect(res.deletedCategoriesCount).toBe(0);
    expect(res.categoriesFailed).toBe(true);
    expect(res.tagsFailed).toBe(true);
    // Local YAML must NOT be pruned or deleted on fetch error
    expect(fs.existsSync(localCatFile)).toBe(true);
  });

  it('loadLocalTaxonomyMaps resolves unique decoded slugs and names, rejects colliding aliases, and survives malformed percent-encoding', () => {
    const catDir = path.join(tempDir, 'categories');
    const tagDir = path.join(tempDir, 'tags');
    fs.mkdirSync(catDir, { recursive: true });
    fs.mkdirSync(tagDir, { recursive: true });

    // Category 1: percent-encoded slug "%e6%9c%aa%e5%88%86%e9%a1%9e" (decodes to "未分類"), name "未分類" -> unique
    fs.writeFileSync(
      path.join(catDir, '01M6CAT1-Uncat.yaml'),
      'id: 01M6CAT1\nname: 未分類\nslug: "%e6%9c%aa%e5%88%86%e9%a1%9e"\ncount: 10\n',
    );
    // Category 2 & 3: colliding name "共通名" across two different category IDs -> must NOT register "共通名" alias
    fs.writeFileSync(
      path.join(catDir, '01M6CAT2-DupA.yaml'),
      'id: 01M6CAT2\nname: 共通名\nslug: dup-a\ncount: 5\n',
    );
    fs.writeFileSync(
      path.join(catDir, '01M6CAT3-DupB.yaml'),
      'id: 01M6CAT3\nname: 共通名\nslug: dup-b\ncount: 3\n',
    );
    // Tag 1: malformed percent sequence "%E0%A4%A" -> must not throw URIError
    fs.writeFileSync(
      path.join(tagDir, '01M6TAG1-Malformed.yaml'),
      'id: 01M6TAG1\nname: MalformedTag\nslug: "%E0%A4%A"\ncount: 1\n',
    );

    const maps = loadLocalTaxonomyMaps(tempDir);

    // Canonical slug works
    expect(maps.slugToId.category['%e6%9c%aa%e5%88%86%e9%a1%9e']).toBe('01M6CAT1');
    // Unique decoded slug / name alias works
    expect(maps.slugToId.category['未分類']).toBe('01M6CAT1');

    // Canonical slugs for colliding categories work, but ambiguous name "共通名" is NOT registered
    expect(maps.slugToId.category['dup-a']).toBe('01M6CAT2');
    expect(maps.slugToId.category['dup-b']).toBe('01M6CAT3');
    expect(maps.slugToId.category['共通名']).toBeUndefined();

    // Malformed percent-encoding survived without throwing, and unique name alias works
    expect(maps.slugToId.tag['%E0%A4%A']).toBe('01M6TAG1');
    expect(maps.slugToId.tag['MalformedTag']).toBe('01M6TAG1');

    // formatTaxonomiesHint returns concise 1-line summary
    const summary = getLocalTaxonomiesSummary(tempDir);
    const hint = formatTaxonomiesHint(summary);
    expect(hint).toBe(
      'Taxonomies: 3 categories, 1 tags (see categories/<locale>/ and tags/<locale>/)',
    );

    // loadLocalTaxonomyCandidates indexes both canonical and decoded slugs in slugToName
    const candidates = loadLocalTaxonomyCandidates(tempDir);
    expect(candidates.categories).toContain('%e6%9c%aa%e5%88%86%e9%a1%9e');
    expect(candidates.slugToName?.category?.['%e6%9c%aa%e5%88%86%e9%a1%9e']).toBe('未分類');
    expect(candidates.slugToName?.category?.['未分類']).toBe('未分類');
  });

  it('flattens hierarchical taxonomy terms (children) and writes them into local YAML definitions (EMIT-008)', async () => {
    const mockCategories = [
      {
        id: '01M6CATPARENT00000000000001',
        slug: 'qa-cat-parent',
        label: 'QA Parent Category',
        count: 10,
        children: [
          {
            id: '01M6CATB100000000000000002',
            slug: 'qa-cat-b1',
            label: 'QA Child Category B1',
            count: 3,
            children: [
              {
                id: '01M6CATB1GRAND0000000000003',
                slug: 'qa-cat-b1-grand',
                label: 'QA Grandchild Category',
                count: 1,
              },
            ],
          },
        ],
      },
    ];

    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/category/terms')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: { terms: mockCategories } }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ success: true, data: { terms: [] } }),
      });
    });

    const res = await pullTaxonomies({
      workspaceRoot: tempDir,
      origin: 'https://test.example.com',
      token: 'test-token',
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(res.categoriesCount).toBe(3); // parent + child + grandchild
    expect(res.categoriesFailed).toBe(false);

    // Verify all 3 YAML files exist under categories/ja/
    const catDir = path.join(tempDir, 'categories', 'ja');
    expect(fs.readdirSync(catDir)).toHaveLength(3);

    // Check child YAML content has parentId
    const childFile = path.join(catDir, '01M6CATB100000000000000002-QA-Child-Category-B1.yaml');
    expect(fs.existsSync(childFile)).toBe(true);
    const childYaml = fs.readFileSync(childFile, 'utf8');
    expect(childYaml).toContain('parentId: 01M6CATPARENT00000000000001');
    expect(childYaml).toContain('slug: qa-cat-b1');

    // Check grandchild YAML content has child as parentId
    const grandFile = path.join(catDir, '01M6CATB1GRAND0000000000003-QA-Grandchild-Category.yaml');
    expect(fs.existsSync(grandFile)).toBe(true);
    const grandYaml = fs.readFileSync(grandFile, 'utf8');
    expect(grandYaml).toContain('parentId: 01M6CATB100000000000000002');

    // Verify loadLocalTaxonomyMaps indexes both parent, child, and grandchild
    const maps = loadLocalTaxonomyMaps(tempDir);
    expect(maps.slugToId.category['qa-cat-parent']).toBe('01M6CATPARENT00000000000001');
    expect(maps.slugToId.category['qa-cat-b1']).toBe('01M6CATB100000000000000002');
    expect(maps.slugToId.category['qa-cat-b1-grand']).toBe('01M6CATB1GRAND0000000000003');
  });

  it('guards against circular references in hierarchical taxonomy children', () => {
    const termA: any = { id: 'term-a', slug: 'term-a', name: 'Term A' };
    const termB: any = { id: 'term-b', slug: 'term-b', name: 'Term B' };
    // Introduce circular reference: A -> B -> A
    termA.children = [termB];
    termB.children = [termA];

    const flattened = flattenTaxonomyTerms([termA]);
    expect(flattened).toHaveLength(2);
    expect(flattened.map((t) => t.id)).toEqual(['term-a', 'term-b']);
  });
});
