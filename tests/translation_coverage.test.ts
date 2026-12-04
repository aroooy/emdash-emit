/**
 * v0.2.6 R1 — buildTranslationCoverage summary-first payload.
 *
 * Default returns aggregate counts and a capped missingPairs list; full per-group
 * article details require options.includeGroups (keeps sync_status(i18n) responses
 * within token budgets; measured breakage was a 79,512-char groups dump).
 */
import { describe, expect, it } from 'vitest';
import {
  buildTranslationCoverage,
  MAX_COVERAGE_MISSING_PAIRS,
  type ArticleStatusItem,
} from '../src/sync/status.js';

function makeItem(overrides: Partial<ArticleStatusItem>): ArticleStatusItem {
  return {
    id: '01ART0000000000000000000001',
    slug: 'article',
    title: 'Article',
    status: 'draft',
    syncStatus: 'synced',
    filePath: 'content/posts/ja/draft/20261201_01ART0000000000000000000001-Article.md',
    locale: 'ja',
    ...overrides,
  };
}

describe('buildTranslationCoverage (summary-first, v0.2.6 R1)', () => {
  it('returns aggregate counts by default and only includes groups with includeGroups', () => {
    const items: ArticleStatusItem[] = [
      makeItem({ id: '01GROUPACOMMONAAAAAAAAAAAA1', translationGroup: 'group-a', locale: 'ja' }),
      makeItem({ id: '01GROUPACOMMONBBBBBBBBBBBB2', translationGroup: 'group-a', locale: 'en' }),
      makeItem({ id: '01GROUPBONLYJAAAAAAAAAAAAA3', translationGroup: 'group-b', locale: 'ja' }),
      makeItem({ id: '01UNGROUPEDAAAAAAAAAAAAAA4' }),
    ];

    const summary = buildTranslationCoverage(items);
    expect(summary.locales).toEqual(['en', 'ja']);
    expect(summary.groupCount).toBe(2);
    expect(summary.completeGroups).toBe(1);
    expect(summary.incompleteGroups).toBe(1);
    expect(summary.ungroupedCount).toBe(1);
    expect(summary.missingPairs).toEqual([
      { translationGroup: 'group-b', presentLocales: ['ja'], missingLocales: ['en'] },
    ]);
    expect(summary.groups).toBeUndefined();

    const detailed = buildTranslationCoverage(items, { includeGroups: true });
    expect(detailed.groups).toHaveLength(2);
    expect(detailed.groups?.[0]?.articles.map((a) => a.locale)).toEqual(['en', 'ja']);
    // Summary fields identical between modes
    expect(detailed.groupCount).toBe(summary.groupCount);
    expect(detailed.completeGroups).toBe(summary.completeGroups);
    expect(detailed.incompleteGroups).toBe(summary.incompleteGroups);
  });

  it('caps missingPairs at 30 with missingPairsTruncated and keeps the default payload small (100 groups x 5 entries)', () => {
    const items: ArticleStatusItem[] = [];
    for (let g = 0; g < 100; g++) {
      const group = `01GRP${String(g).padStart(21, '0')}`;
      const bilingual = g >= 50; // groups 0-49 stay ja-only (missing en), 50-99 are complete
      for (let e = 0; e < 5; e++) {
        items.push(
          makeItem({
            id: `01ART${String(g).padStart(19, '0')}${e}`,
            slug: `article-${g}-${e}`,
            title: `Article ${g} entry ${e}`,
            translationGroup: group,
            locale: !bilingual || e === 0 ? 'ja' : 'en',
          }),
        );
      }
    }

    const summary = buildTranslationCoverage(items);
    expect(summary.groupCount).toBe(100);
    expect(summary.completeGroups).toBe(50);
    expect(summary.incompleteGroups).toBe(50);
    expect(summary.missingPairs.length).toBe(MAX_COVERAGE_MISSING_PAIRS);
    expect(summary.missingPairsTruncated).toBe(true);
    expect(summary.groups).toBeUndefined();
    expect(JSON.stringify(summary).length).toBeLessThan(8 * 1024);

    // Opt-in detail restores the pre-v0.2.6 shape (this is the shape that caused the
    // 79,512-char MCP payload) and must be strictly larger than the summary.
    const detailed = buildTranslationCoverage(items, { includeGroups: true });
    expect(detailed.groups).toHaveLength(100);
    expect(detailed.groups?.[0]?.articles.length).toBe(5);
    expect(JSON.stringify(detailed).length).toBeGreaterThan(JSON.stringify(summary).length);
  });
});
