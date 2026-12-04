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

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '..');

/**
 * Matches a workspace-relative article path that starts with `posts/` and carries a concrete locale segment
 * (e.g. `posts/ja/draft/...`) — the v0.2.x layout shape. The leading negative lookbehind keeps the correct
 * v0.3.0 form (`content/posts/ja/...`) out of scope, and requiring `[a-z]{2}` never matches a literal
 * `<locale>` placeholder or the bare collection directory.
 */
const LEGACY_POSTS_LOCALE_PATH = /(?<![A-Za-z0-9_/-])posts\/[a-z]{2}(?:-[a-z]{2})?\//;

/** Reads `filePath` and returns stale-pattern violations, skipping pure comment lines when asked. */
function collectStaleViolations(
  filePath: string,
  patterns: Array<{ name: string; regex: RegExp }>,
  skipComments: boolean,
): string[] {
  const violations: string[] = [];
  const rel = path.relative(ROOT, filePath).replace(/\\/g, '/');
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const trimmed = line.trim();
    if (skipComments && (trimmed.startsWith('//') || trimmed.startsWith('*'))) continue;
    for (const { name, regex } of patterns) {
      if (regex.test(line)) {
        violations.push(`${rel}:${idx + 1} [${name}] -> ${trimmed}`);
      }
    }
  }
  return violations;
}

function listTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listTsFiles(full));
    } else if (entry.name.endsWith('.ts')) {
      results.push(full);
    }
  }
  return results;
}

describe('v0.3.0 Layout String Sync Gate (no stale v0.1/v0.2 paths in CLI/MCP/guards/docs)', () => {
  const targetFiles = [
    ...listTsFiles(path.join(ROOT, 'src/cli/commands')),
    ...listTsFiles(path.join(ROOT, 'src/mcp')),
    path.join(ROOT, 'src/presentation/guide.ts'),
    path.join(ROOT, 'src/sync/push/guards.ts'),
    path.join(ROOT, 'src/sync/push/transport.ts'),
    path.join(ROOT, 'src/sync/pull/quarantine.ts'),
    path.join(ROOT, 'src/sync/preflight.ts'),
    path.join(ROOT, 'src/sync/diff.ts'),
    path.join(ROOT, 'src/sync/guards.ts'),
    path.join(ROOT, 'src/sync/new.ts'),
    path.join(ROOT, 'src/sync/taxonomies.ts'),
    path.join(ROOT, 'src/client/portable-text.ts'),
  ];

  // Matches legacy 2-tier/v0.2 root posts/ paths, depth-2/3 media refs (excluding ../../../../media/), or flat taxonomy YAML paths
  const stalePatterns: Array<{ name: string; regex: RegExp }> = [
    { name: 'legacy posts/draft/', regex: /(?<![A-Za-z0-9_/-])posts\/draft\// },
    { name: 'legacy posts/published/', regex: /(?<![A-Za-z0-9_/-])posts\/published\// },
    { name: 'legacy posts/conflicts/', regex: /(?<![A-Za-z0-9_/-])posts\/conflicts\// },
    { name: 'legacy posts/<locale>/', regex: /(?<![A-Za-z0-9_/-])posts\/<locale>\// },
    {
      name: 'legacy depth-2/3 ../../media/ or ../../../media/',
      regex: /(?<!\.\.\/)\.\.\/\.\.\/(?:\.\.\/)?media\//,
    },
    { name: 'legacy flat categories/*.yaml', regex: /\bcategories\/\*\.yaml/ },
    { name: 'legacy flat tags/*.yaml', regex: /\btags\/\*\.yaml/ },
    { name: 'legacy flat categories/<id>-', regex: /\bcategories\/<id>-/ },
    { name: 'legacy flat tags/<id>-', regex: /\btags\/<id>-/ },
  ];

  it('contains zero stale 2-tier layout strings in user-facing and AI-facing modules', () => {
    const violations: string[] = [];

    for (const filePath of targetFiles) {
      const rel = path.relative(ROOT, filePath).replace(/\\/g, '/');
      const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);

      for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx];
        const trimmed = line.trim();
        // Skip pure comment lines
        if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
          continue;
        }
        for (const { name, regex } of stalePatterns) {
          if (regex.test(line)) {
            violations.push(`${rel}:${idx + 1} [${name}] -> ${trimmed}`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('contains zero legacy `posts/<concrete-locale>/...` example paths in CLI/MCP modules (comments included)', () => {
    const targets = [
      ...listTsFiles(path.join(ROOT, 'src/cli')),
      ...listTsFiles(path.join(ROOT, 'src/mcp')),
    ];
    const violations: string[] = [];
    for (const filePath of targets) {
      violations.push(
        ...collectStaleViolations(
          filePath,
          [{ name: 'legacy posts/<locale>/', regex: LEGACY_POSTS_LOCALE_PATH }],
          true,
        ),
      );
    }
    expect(violations).toEqual([]);
  });

  it('contains zero stale v0.1/v0.2 layout strings or outdated guard counts in README.md, AGENTS.md, and docs/', () => {
    const docTargets = [
      path.join(ROOT, 'README.md'),
      path.join(ROOT, 'AGENTS.md'),
      path.join(ROOT, 'docs/README.md'),
      path.join(ROOT, 'docs/architecture-and-layers.md'),
      path.join(ROOT, 'docs/cli-and-mcp-reference.md'),
      path.join(ROOT, 'docs/markdown-and-ast.md'),
      path.join(ROOT, 'docs/media-id-spaces.md'),
      path.join(ROOT, 'docs/media-pipeline.md'),
      path.join(ROOT, 'docs/sync-engine-and-revisions.md'),
      path.join(ROOT, 'docs/taxonomies-and-bylines.md'),
    ];
    const docPatterns: Array<{ name: string; regex: RegExp }> = [
      ...stalePatterns,
      { name: 'outdated guard range G1–G20..G23', regex: /G1–G2[0-3]\b/ },
      {
        name: 'outdated guard count 20 preflight/Code-Level',
        regex: /\b20\s+(?:preflight|Code-Level)/,
      },
    ];
    const violations: string[] = [];

    for (const filePath of docTargets) {
      const rel = path.relative(ROOT, filePath).replace(/\\/g, '/');
      const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);

      for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx];
        for (const { name, regex } of docPatterns) {
          if (regex.test(line)) {
            violations.push(`${rel}:${idx + 1} [${name}] -> ${line.trim()}`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
