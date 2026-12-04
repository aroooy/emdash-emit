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

function resolveDeepestExistingRealpath(targetPath: string): string {
  let probe = targetPath;
  const suffixParts: string[] = [];
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    suffixParts.unshift(path.basename(probe));
    probe = parent;
  }
  const realBase = fs.existsSync(probe) ? fs.realpathSync(probe) : probe;
  return suffixParts.length > 0 ? path.join(realBase, ...suffixParts) : realBase;
}

/**
 * Validates CLI `--out <path>` targets:
 * 1. Must resolve inside `workspaceRoot` (blocks `..` traversal and symlink escapes).
 * 2. Must NOT write inside `media/` or `<collection>/` (e.g. `posts/`), preventing
 *    accidental pollution of tracked content directories (`doctor`, `prune`, `status`).
 */
export function assertSafeCliOutPath(
  workspaceRoot: string,
  rawOut: string,
  collection = 'posts',
): string {
  const trimmed = rawOut.trim();
  if (!trimmed) {
    throw new Error('--out path must not be empty.');
  }
  const realRoot = fs.realpathSync(workspaceRoot);
  const resolved = path.resolve(realRoot, trimmed);
  const realTarget = resolveDeepestExistingRealpath(resolved);
  const rel = path.relative(realRoot, realTarget);

  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(
      `Refusing to write --out outside the workspace root: "${rawOut}". Use a workspace-relative path such as ".emit/queries/out.json".`,
    );
  }

  const normalizedRel = rel.split(path.sep).join('/');
  const firstSegment = normalizedRel.split('/')[0]?.toLowerCase();
  const colSegment = collection.trim().toLowerCase();
  if (firstSegment === 'media' || firstSegment === colSegment) {
    throw new Error(
      `Refusing to write --out inside tracked content directory "${firstSegment}/": "${rawOut}". Write to ".emit/queries/" instead so doctor/prune/status are not polluted.`,
    );
  }

  return realTarget;
}
