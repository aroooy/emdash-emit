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

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SRC_ROOT = path.resolve(__dirname, '../src');

/**
 * Layer 1 (Sync Upstream - inspection/computation):
 * MUST NOT import Layer 2 (downstream execution/orchestration) or Layer 3.
 */
const LAYER_1_FILES = [
  'sync/baseline-reconstruction.ts',
  'sync/status.ts',
  'sync/diff.ts',
  'sync/merge.ts',
  'sync/preflight.ts',
  'sync/preflight/image_probe.ts',
  'sync/guards.ts',
  'sync/pending-guards.ts',
  'sync/taxonomies.ts',
  'sync/terms.ts',
  'sync/bylines.ts',
];

/**
 * Layer 2 modules:
 * Downstream execution and orchestration.
 */
const LAYER_2_MODULE_NAMES = [
  'orchestrator',
  'push',
  'pull',
  'new',
  'delete',
  'conflicts',
  'doctor',
  'media',
  'article_search',
  'snapshot',
  'workspace/commit',
];

/**
 * Snapshot of permitted Layer 2 imports from Layer 3 (cli / mcp / presentation).
 * Enforces that internal details of Layer 2 are not leaked to consumers.
 */
const ALLOWED_LAYER_2_SYMBOLS: Record<string, ReadonlySet<string>> = {
  orchestrator: new Set([
    'pullBatch',
    'pullSingleArticle',
    'PullSingleArticleOptions',
    'PullSingleArticleResult',
    'pushAll',
    'previewArticle',
    'PreviewArticleOptions',
    'PreviewArticleResult',
    'publishArticle',
    'PublishArticleOptions',
    'PublishArticleResult',
    'discardDraftArticle',
    'DiscardDraftOptions',
    'DiscardDraftResult',
    'SyncPruneConflictError',
  ]),
  push: new Set(['pushArticle', 'PushValidationError', 'PushResult']),
  pull: new Set([
    'pullArticle',
    'formatQuarantineNotice',
    'PullResult',
    'pullFromSnapshot',
    'PullFromSnapshotOptions',
    'PullFromSnapshotResult',
    'PullFromSnapshotBatchResult',
  ]),
  new: new Set(['createArticleScaffold', 'DuplicateSlugError']),
  delete: new Set([
    'deleteArticle',
    'UnpushedModificationsError',
    'PublishedArticleDeletionForbiddenError',
  ]),
  conflicts: new Set([
    'listConflicts',
    'diffConflict',
    'resolveConflict',
    'pruneConflicts',
    'CanonicalHasUnpushedEditsError',
    'QuarantinedPathRequiredError',
  ]),
  doctor: new Set(['runWorkspaceDoctor']),
  media: new Set([
    'pullMedia',
    'pushMedia',
    'PushMediaOptions',
    'PushMediaResult',
    'PushMediaItemResult',
    'deleteMedia',
    'DeleteMediaOptions',
    'DeleteMediaResult',
    'DeleteMediaItemResult',
    'MediaInUseDeletionForbiddenError',
    'LOCAL_REFERENCE_SCAN_ONLY_WARNING',
    'collectLocalMirrorIndex',
    'searchLocalMirrorMedia',
    'runMediaDiff',
  ]),
  article_search: new Set([
    'searchRemoteArticles',
    'searchLocalArticles',
    'ArticleSearchResult',
    'ArticleSearchHit',
    'ArticleSearchOptions',
  ]),
  snapshot: new Set([
    'captureWorkspaceSnapshot',
    'getWorkspaceSnapshotStatus',
    'clearWorkspaceSnapshot',
    'pruneOrphanMediaCache',
    'SnapshotCaptureOptions',
    'SnapshotCaptureResult',
    'SnapshotStatusResult',
    'SnapshotClearResult',
    'SnapshotPruneCacheResult',
  ]),
};

interface ImportStatement {
  source: string;
  specifiers: string[];
  line: number;
}

function parseImports(fileContent: string): ImportStatement[] {
  const imports: ImportStatement[] = [];
  const importRegex = /import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;

  let match: RegExpExecArray | null;
  while ((match = importRegex.exec(fileContent)) !== null) {
    const rawSpecifiers = match[1].trim();
    const source = match[2].trim();

    // Calculate line number
    const upToMatch = fileContent.slice(0, match.index);
    const line = upToMatch.split('\n').length;

    const specifiers: string[] = [];
    if (rawSpecifiers.startsWith('{') && rawSpecifiers.endsWith('}')) {
      const inner = rawSpecifiers.slice(1, -1);
      for (const part of inner.split(',')) {
        const clean = part
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/.*$/gm, '')
          .trim();
        if (!clean) continue;
        // Handle "type Foo", "Foo as Bar", "type Foo as Bar"
        const withoutType = clean.replace(/^type\s+/, '').trim();
        const baseName = withoutType.split(/\s+as\s+/)[0].trim();
        if (baseName) specifiers.push(baseName);
      }
    } else if (rawSpecifiers) {
      // Default or namespace import: e.g. "foo", "* as foo"
      specifiers.push(rawSpecifiers.replace(/^\*\s+as\s+/, '').trim());
    }

    imports.push({ source, specifiers, line });
  }

  return imports;
}

function collectSourceFiles(dir: string, ext = '.ts'): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(full, ext));
    } else if (entry.isFile() && entry.name.endsWith(ext) && !entry.name.endsWith('.d.ts')) {
      results.push(full);
    }
  }
  return results;
}

/**
 * Pure helper for Layer 2 -> Layer 2 sibling import checking (extracted for hermetic testing).
 * Strips both `.ts` and `.js` extensions and resolves directory `/index` targets so sibling imports
 * like `./media/index.js` or `../media` are matched reliably.
 */
export function findLayer2SiblingViolations(options: {
  srcRoot: string;
  layer1Files: readonly string[];
  layer2Dirs: readonly string[];
  allowedSiblingImports: Record<string, ReadonlySet<string>>;
  sharedContractDirs?: readonly string[];
  sharedContractExcludeStems?: readonly string[];
  listFiles?: (dirPath: string) => string[];
  readFile?: (filePath: string) => string;
}): { file: string; line: number; source: string }[] {
  const listFiles = options.listFiles ?? collectSourceFiles;
  const readFile = options.readFile ?? ((p: string) => fs.readFileSync(p, 'utf8'));
  const layer1Set = new Set(
    options.layer1Files.map((f) => path.normalize(path.join(options.srcRoot, f))),
  );
  const sharedPrefixes = (options.sharedContractDirs ?? []).map((d) =>
    path.normalize(path.join(options.srcRoot, d)),
  );
  const sharedExcludeStems = new Set(
    (options.sharedContractExcludeStems ?? []).map((s) =>
      path.normalize(path.join(options.srcRoot, s)),
    ),
  );

  const stripExt = (p: string) => path.normalize(p).replace(/\.(ts|js)$/, '');
  const moduleNameForFile = (absFile: string): string => {
    const rel = path.relative(path.join(options.srcRoot, 'sync'), absFile);
    const parts = rel.split(path.sep);
    return parts.length > 1 ? parts[0] : parts[0].replace(/\.(ts|js)$/, '');
  };

  const layer2Files: string[] = [];
  const moduleByStem = new Map<string, string>();

  for (const dir of options.layer2Dirs) {
    for (const file of listFiles(dir)) {
      const normFile = path.normalize(file);
      if (layer1Set.has(normFile)) continue;
      layer2Files.push(normFile);
      moduleByStem.set(stripExt(normFile), moduleNameForFile(normFile));
    }
  }

  const isSharedContract = (resolvedStem: string): boolean =>
    !sharedExcludeStems.has(resolvedStem) &&
    sharedPrefixes.some(
      (prefix) => resolvedStem === prefix || resolvedStem.startsWith(prefix + path.sep),
    );

  const violations: { file: string; line: number; source: string }[] = [];

  for (const file of layer2Files) {
    const sourceModule = moduleNameForFile(file);
    const relFile = path.relative(options.srcRoot, file).split(path.sep).join('/');
    const allowedSiblings = options.allowedSiblingImports[relFile] || new Set<string>();

    const content = readFile(file);
    const imports = parseImports(content);

    for (const imp of imports) {
      if (!imp.source.startsWith('.')) continue;
      const resolvedStem = stripExt(path.join(path.dirname(file), imp.source));
      if (isSharedContract(resolvedStem)) continue;

      const targetModule =
        moduleByStem.get(resolvedStem) ?? moduleByStem.get(path.join(resolvedStem, 'index'));
      if (!targetModule) continue;
      // Intra-module imports (same Layer 2 module directory or file) are not sibling coupling.
      if (targetModule === sourceModule) continue;
      if (allowedSiblings.has(imp.source)) continue;
      violations.push({ file: relFile, line: imp.line, source: imp.source });
    }
  }

  return violations;
}

describe('Architectural Layering Invariants', () => {
  it('Axis 1: Layer 1 (Upstream) files NEVER import Layer 2 (Downstream) modules', () => {
    const violations: { file: string; line: number; source: string }[] = [];

    for (const relPath of LAYER_1_FILES) {
      const fullPath = path.join(SRC_ROOT, relPath);
      if (!fs.existsSync(fullPath)) continue;

      const content = fs.readFileSync(fullPath, 'utf8');
      const imports = parseImports(content);

      for (const imp of imports) {
        // Check if import source points to a Layer 2 module
        const resolvedTarget = path.normalize(
          path.join(path.dirname(fullPath), imp.source).replace(/\.js$/, ''),
        );
        for (const l2 of LAYER_2_MODULE_NAMES) {
          const l2Path = path.normalize(path.join(SRC_ROOT, 'sync', l2));
          if (resolvedTarget === l2Path || resolvedTarget.startsWith(l2Path + path.sep)) {
            violations.push({
              file: relPath,
              line: imp.line,
              source: imp.source,
            });
          }
        }
      }
    }

    expect(
      violations,
      `Layer 1 -> Layer 2 import violations found:\n` +
        violations.map((v) => `  ${v.file}:${v.line} -> ${v.source}`).join('\n'),
    ).toHaveLength(0);
  });

  it('Axis 2: Layer 3 (CLI / MCP / Presentation) imports only allowed Layer 2 symbols', () => {
    const layer3Dirs = [
      path.join(SRC_ROOT, 'cli'),
      path.join(SRC_ROOT, 'mcp'),
      path.join(SRC_ROOT, 'presentation'),
    ];

    const layer3Files = layer3Dirs.flatMap((d) => collectSourceFiles(d));
    const violations: { file: string; module: string; symbol: string }[] = [];

    for (const file of layer3Files) {
      const content = fs.readFileSync(file, 'utf8');
      const imports = parseImports(content);
      const relFile = path.relative(SRC_ROOT, file);

      for (const imp of imports) {
        const resolved = path.normalize(
          path.join(path.dirname(file), imp.source).replace(/\.js$/, ''),
        );
        for (const l2 of LAYER_2_MODULE_NAMES) {
          const l2Path = path.normalize(path.join(SRC_ROOT, 'sync', l2));
          if (resolved === l2Path || resolved.startsWith(l2Path + path.sep)) {
            const allowed = ALLOWED_LAYER_2_SYMBOLS[l2] || new Set();
            for (const sym of imp.specifiers) {
              if (!allowed.has(sym)) {
                violations.push({
                  file: relFile,
                  module: l2,
                  symbol: sym,
                });
              }
            }
          }
        }
      }
    }

    expect(
      violations,
      `Unpermitted Layer 2 imports in Layer 3:\n` +
        violations
          .map((v) => `  ${v.file} imports '${v.symbol}' from Layer 2 '${v.module}'`)
          .join('\n'),
    ).toHaveLength(0);
  });

  it('Layer 2 modules never import from a sibling Layer 2 module (no intra-layer coupling)', () => {
    const layer2Dirs = [
      path.join(SRC_ROOT, 'sync'),
      path.join(SRC_ROOT, 'sync', 'pull'),
      path.join(SRC_ROOT, 'sync', 'push'),
      path.join(SRC_ROOT, 'sync', 'media'),
      path.join(SRC_ROOT, 'sync', 'workspace'),
      path.join(SRC_ROOT, 'sync', 'article_search'),
      path.join(SRC_ROOT, 'sync', 'snapshot'),
    ];
    const ALLOWED_LAYER_2_SIBLING_IMPORTS: Record<string, ReadonlySet<string>> = {
      'sync/orchestrator.ts': new Set([
        './pull/index.js',
        './push/index.js',
        './media/index.js',
        './workspace/commit.js',
      ]),
      'sync/doctor.ts': new Set(['./conflicts.js', './media/index.js']),
      'sync/pull/index.ts': new Set(['../workspace/commit.js']),
      'sync/pull/fast_path.ts': new Set(['../workspace/commit.js']),
      'sync/pull/snapshot_pull.ts': new Set(['../workspace/commit.js']),
      'sync/push/commit.ts': new Set(['../workspace/commit.js']),
      'sync/push/merge_stage.ts': new Set(['../workspace/commit.js']),
      'sync/push/media_stage.ts': new Set(['../media/index.js']),
      'sync/pull/media_stage.ts': new Set(['../media/index.js']),
      'sync/snapshot/index.ts': new Set(['../media/index.js', '../pull/index.js']),
      // `new` reads confirmed local media mirror metadata to normalize a featuredImage ULID inherited
      // through --translation-of (owner-approved v0.2.5; docs/plans/v0.2.005-external-featured-image-warning.md §5).
      'sync/new.ts': new Set(['./media/companions.js']),
    };

    const violations = findLayer2SiblingViolations({
      srcRoot: SRC_ROOT,
      layer1Files: LAYER_1_FILES,
      layer2Dirs,
      allowedSiblingImports: ALLOWED_LAYER_2_SIBLING_IMPORTS,
      // `sync/workspace/` read-only helpers are shared contracts, while `sync/workspace/commit` is Layer 2-only.
      sharedContractDirs: ['sync/workspace'],
      sharedContractExcludeStems: ['sync/workspace/commit'],
    });

    expect(
      violations,
      `Layer 2 -> Layer 2 sibling imports found:\n` +
        violations.map((v) => `  ${v.file}:${v.line} -> ${v.source}`).join('\n'),
    ).toHaveLength(0);
  });

  it('Layer 2 sibling gate catches unpermitted .ts/.js and directory /index sibling imports (hermetic)', () => {
    const fakeRoot = '/virtual/src';
    const fakeFilesByDir: Record<string, string[]> = {
      [`${fakeRoot}/sync`]: [`${fakeRoot}/sync/delete.ts`],
      [`${fakeRoot}/sync/pull`]: [
        `${fakeRoot}/sync/pull/index.ts`,
        `${fakeRoot}/sync/pull/list.ts`,
      ],
      [`${fakeRoot}/sync/media`]: [`${fakeRoot}/sync/media/index.ts`],
      [`${fakeRoot}/sync/workspace`]: [
        `${fakeRoot}/sync/workspace/index.ts`,
        `${fakeRoot}/sync/workspace/commit.ts`,
      ],
    };
    const fakeContents: Record<string, string> = {
      [`${fakeRoot}/sync/delete.ts`]: `import { pullMedia } from './media/index.js';\nimport { iterWorkspaceArticles } from './workspace/index.js';\nimport { commitArticleSnapshot } from './workspace/commit.js';`,
      [`${fakeRoot}/sync/pull/index.ts`]: `import { listRemoteArticles } from './list.js';\nimport { foo } from '../media';`,
      [`${fakeRoot}/sync/pull/list.ts`]: `import { something } from '../../utils/naming.js';`,
      [`${fakeRoot}/sync/media/index.ts`]: ``,
      [`${fakeRoot}/sync/workspace/index.ts`]: ``,
      [`${fakeRoot}/sync/workspace/commit.ts`]: ``,
    };

    const violations = findLayer2SiblingViolations({
      srcRoot: fakeRoot,
      layer1Files: [],
      layer2Dirs: Object.keys(fakeFilesByDir),
      allowedSiblingImports: {},
      sharedContractDirs: ['sync/workspace'],
      sharedContractExcludeStems: ['sync/workspace/commit'],
      listFiles: (d) => fakeFilesByDir[d] ?? [],
      readFile: (f) => fakeContents[f] ?? '',
    });

    expect(violations).toEqual([
      { file: 'sync/delete.ts', line: 1, source: './media/index.js' },
      { file: 'sync/delete.ts', line: 3, source: './workspace/commit.js' },
      { file: 'sync/pull/index.ts', line: 2, source: '../media' },
    ]);
  });

  it('Axis 3: Layer 3 intra-layer isolation - MCP tools do not import from CLI commands', () => {
    const mcpFiles = collectSourceFiles(path.join(SRC_ROOT, 'mcp'));
    const violations: { file: string; line: number; source: string }[] = [];

    for (const file of mcpFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const imports = parseImports(content);
      const relFile = path.relative(SRC_ROOT, file);

      for (const imp of imports) {
        if (imp.source.includes('/cli/commands/') || imp.source.endsWith('/cli/commands')) {
          violations.push({
            file: relFile,
            line: imp.line,
            source: imp.source,
          });
        }
      }
    }

    expect(
      violations,
      `MCP tools importing from CLI commands (Layer 3 intra-layer violation):\n` +
        violations.map((v) => `  ${v.file}:${v.line} -> ${v.source}`).join('\n'),
    ).toHaveLength(0);
  });

  it('Axis 0: Layer 0 (utils / db / client) NEVER imports Layer 1, Layer 2, or Layer 3', () => {
    const layer0Dirs = [
      path.join(SRC_ROOT, 'utils'),
      path.join(SRC_ROOT, 'db'),
      path.join(SRC_ROOT, 'client'),
    ];
    const upperDirs = [
      path.join(SRC_ROOT, 'sync'),
      path.join(SRC_ROOT, 'cli'),
      path.join(SRC_ROOT, 'mcp'),
      path.join(SRC_ROOT, 'presentation'),
    ];

    const layer0Files = layer0Dirs.flatMap((d) => collectSourceFiles(d));
    const violations: { file: string; line: number; source: string }[] = [];

    for (const file of layer0Files) {
      const content = fs.readFileSync(file, 'utf8');
      const imports = parseImports(content);
      const relFile = path.relative(SRC_ROOT, file);

      for (const imp of imports) {
        if (!imp.source.startsWith('.')) continue;
        const resolved = path.normalize(
          path.join(path.dirname(file), imp.source).replace(/\.(js|ts)$/, ''),
        );
        for (const upper of upperDirs) {
          if (resolved === upper || resolved.startsWith(upper + path.sep)) {
            violations.push({ file: relFile, line: imp.line, source: imp.source });
          }
        }
      }
    }

    expect(
      violations,
      `Layer 0 upward import violations found:\n` +
        violations.map((v) => `  ${v.file}:${v.line} -> ${v.source}`).join('\n'),
    ).toHaveLength(0);
  });

  it('Axis 4: Layers 0, 1, and 2 (utils / db / client / sync) NEVER import Layer 3 (cli / mcp / presentation)', () => {
    const lowerDirs = [
      path.join(SRC_ROOT, 'utils'),
      path.join(SRC_ROOT, 'db'),
      path.join(SRC_ROOT, 'client'),
      path.join(SRC_ROOT, 'sync'),
    ];
    const layer3Dirs = [
      path.join(SRC_ROOT, 'cli'),
      path.join(SRC_ROOT, 'mcp'),
      path.join(SRC_ROOT, 'presentation'),
    ];

    const lowerFiles = lowerDirs.flatMap((d) => collectSourceFiles(d));
    const violations: { file: string; line: number; source: string }[] = [];

    for (const file of lowerFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const imports = parseImports(content);
      const relFile = path.relative(SRC_ROOT, file);

      for (const imp of imports) {
        if (!imp.source.startsWith('.')) continue;
        const resolved = path.normalize(
          path.join(path.dirname(file), imp.source).replace(/\.(js|ts)$/, ''),
        );
        for (const l3 of layer3Dirs) {
          if (resolved === l3 || resolved.startsWith(l3 + path.sep)) {
            violations.push({ file: relFile, line: imp.line, source: imp.source });
          }
        }
      }
    }

    expect(
      violations,
      `Layer 0/1/2 -> Layer 3 import violations found:\n` +
        violations.map((v) => `  ${v.file}:${v.line} -> ${v.source}`).join('\n'),
    ).toHaveLength(0);
  });

  it('Axis 5: Non-CLI logging isolation - console.log/debug prohibited outside src/cli', () => {
    const nonCliDirs = [
      path.join(SRC_ROOT, 'sync'),
      path.join(SRC_ROOT, 'utils'),
      path.join(SRC_ROOT, 'db'),
      path.join(SRC_ROOT, 'client'),
      path.join(SRC_ROOT, 'mcp'),
      path.join(SRC_ROOT, 'presentation'),
    ];

    const nonCliFiles = nonCliDirs.flatMap((d) => collectSourceFiles(d));
    const forbiddenPattern = /\bconsole\.(?:log|debug)\s*\(/;
    const violations: { file: string; line: number; code: string }[] = [];

    for (const file of nonCliFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const lines = content.split('\n');
      const relFile = path.relative(SRC_ROOT, file);

      lines.forEach((lineText, idx) => {
        const stripped = lineText.replace(/\/\/.*$/, '');
        if (forbiddenPattern.test(stripped)) {
          violations.push({ file: relFile, line: idx + 1, code: lineText.trim() });
        }
      });
    }

    expect(
      violations,
      `Non-CLI console.log/debug violations found (stdout pollution):\n` +
        violations.map((v) => `  ${v.file}:${v.line}: ${v.code}`).join('\n'),
    ).toHaveLength(0);
  });

  it('Axis 6: saveSyncState call-site isolation - only commitArticleSnapshot, retrackLocalHashOnly, and conflict resolution may call saveSyncState', () => {
    const ALLOWED_SAVE_SYNC_STATE_CALLERS = new Set([
      'db/baseline.ts',
      'sync/workspace/commit.ts',
      'sync/conflicts.ts',
    ]);

    const allFiles = collectSourceFiles(SRC_ROOT);
    const callPattern = /\.saveSyncState\s*\(/;
    const violations: { file: string; line: number; code: string }[] = [];

    for (const file of allFiles) {
      const relFile = path.relative(SRC_ROOT, file).split(path.sep).join('/');
      if (relFile === 'db/cache.ts' || ALLOWED_SAVE_SYNC_STATE_CALLERS.has(relFile)) {
        continue;
      }
      const content = fs.readFileSync(file, 'utf8');
      const lines = content.split('\n');
      lines.forEach((lineText, idx) => {
        const stripped = lineText.replace(/\/\/.*$/, '');
        if (callPattern.test(stripped)) {
          violations.push({ file: relFile, line: idx + 1, code: lineText.trim() });
        }
      });
    }

    expect(
      violations,
      `Direct cache.saveSyncState() violations found:\n` +
        violations
          .map(
            (v) =>
              `  Direct cache.saveSyncState() call in ${v.file}:${v.line}. Use commitArticleSnapshot() (src/sync/workspace/commit.ts) for full sync commits or retrackLocalHashOnly() (src/db/baseline.ts) to advance local_hash alone.`,
          )
          .join('\n'),
    ).toHaveLength(0);
  });

  it('Axis 7: Lenient frontmatter parse isolation - gray-matter restricted to utils/frontmatter.ts and inspector modules must use parseMarkdownLenient', () => {
    const allFiles = collectSourceFiles(SRC_ROOT);
    const grayMatterViolations: string[] = [];

    for (const file of allFiles) {
      const relFile = path.relative(SRC_ROOT, file).split(path.sep).join('/');
      if (relFile === 'utils/frontmatter.ts') continue;
      const content = fs.readFileSync(file, 'utf8');
      const imports = parseImports(content);
      for (const imp of imports) {
        if (imp.source === 'gray-matter') {
          grayMatterViolations.push(
            `  Direct gray-matter import in ${relFile}:${imp.line}. Use parseMarkdownLenient() or parseMarkdown() from src/utils/frontmatter.ts.`,
          );
        }
      }
    }

    expect(grayMatterViolations, grayMatterViolations.join('\n')).toHaveLength(0);

    const REQUIRED_LENIENT_PARSE_MODULES = [
      'sync/status.ts',
      'sync/doctor.ts',
      'sync/conflicts.ts',
      'sync/delete.ts',
      'sync/diff.ts',
      'sync/article_search/local.ts',
      'sync/media/body_scan.ts',
    ];

    const lenientViolations: string[] = [];
    for (const relFile of REQUIRED_LENIENT_PARSE_MODULES) {
      const fullPath = path.join(SRC_ROOT, relFile);
      const content = fs.readFileSync(fullPath, 'utf8');
      const imports = parseImports(content);
      const importsLenient = imports.some((imp) => imp.specifiers.includes('parseMarkdownLenient'));
      const callsLenient = /\bparseMarkdownLenient\s*\(/.test(content);
      if (!importsLenient || !callsLenient) {
        lenientViolations.push(
          `  Inspector module ${relFile} must use parseMarkdownLenient() from src/utils/frontmatter.ts to align with lenient frontmatter repair.`,
        );
      }
    }

    expect(lenientViolations, lenientViolations.join('\n')).toHaveLength(0);
  });

  it('Axis 8: CLI failure presenter isolation - every src/cli/commands/*.ts module routes failures through reportActionFailure / reportProfileFailure', () => {
    const cliCommandsDir = path.join(SRC_ROOT, 'cli', 'commands');
    const commandFiles = collectSourceFiles(cliCommandsDir);
    const violations: string[] = [];

    for (const file of commandFiles) {
      const relFile = path.relative(SRC_ROOT, file).split(path.sep).join('/');
      const content = fs.readFileSync(file, 'utf8');
      if (relFile === 'cli/commands/profile.ts') {
        if (!/\breportProfileFailure\s*\(/.test(content)) {
          violations.push(
            `  CLI command file ${relFile} must route profile failures through reportProfileFailure().`,
          );
        }
        continue;
      }
      const imports = parseImports(content);
      const importsReporter = imports.some(
        (imp) =>
          imp.source === '../report-failure.js' && imp.specifiers.includes('reportActionFailure'),
      );
      const callsReporter = /\breportActionFailure\s*\(/.test(content);
      if (!importsReporter || !callsReporter) {
        violations.push(
          `  CLI command file ${relFile} must route action failures through reportActionFailure() (src/cli/report-failure.ts).`,
        );
      }
    }

    expect(violations, violations.join('\n')).toHaveLength(0);
  });

  it('Axis 9: MCP tool error & _meta wrapper isolation - every src/mcp/tools/*.ts module wraps execution via tool-errors.ts', () => {
    const mcpToolsDir = path.join(SRC_ROOT, 'mcp', 'tools');
    const toolFiles = collectSourceFiles(mcpToolsDir);
    const violations: string[] = [];

    for (const file of toolFiles) {
      const relFile = path.relative(SRC_ROOT, file).split(path.sep).join('/');
      const content = fs.readFileSync(file, 'utf8');
      const imports = parseImports(content);
      const importsToolErrors = imports.some(
        (imp) =>
          imp.source === '../tool-errors.js' &&
          (imp.specifiers.includes('withResolvedContext') ||
            imp.specifiers.includes('formatToolError')),
      );
      const usesWrapper = /\b(?:withResolvedContext|formatToolError)\s*\(/.test(content);
      if (!importsToolErrors || !usesWrapper) {
        violations.push(
          `  MCP tool file ${relFile} must wrap tool execution with withResolvedContext() / formatToolError() (src/mcp/tool-errors.ts).`,
        );
      }
    }

    expect(violations, violations.join('\n')).toHaveLength(0);
  });
});
