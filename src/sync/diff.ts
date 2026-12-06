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
import { diffPatch } from 'node-diff3';
import type { CacheDatabase } from '../db/cache.js';
import { retrackLocalHashOnly } from '../db/baseline.js';
import { extractUlidFromFilename } from '../utils/naming.js';
import { isCanonicalUlid } from '../utils/ulid.js';
import { parseMarkdownLenient } from '../utils/frontmatter.js';
import { calculateHash, findLocalFilesByUlid } from './workspace/index.js';
import { reconstructBaseline } from './baseline-reconstruction.js';
import { formatRevForDisplay } from '../client/api.js';
import { canonicalizeArticleMediaRefs } from '../utils/media-body-refs.js';

export interface DiffResult {
  hasChanges: boolean;
  unifiedDiff: string;
  additions: number;
  deletions: number;
}

export type ModifiedReason =
  'content' | 'pending-flag' | 'whitespace-only' | 'equivalent-after-normalization';

export interface PendingFlagsView {
  conflictPending?: number;
  taxonomyConflictPending?: number;
  taxonomyApplyPending?: number;
}

const normalizeWhitespaceAndNewlines = (text: string): string => text.replace(/\r\n/g, '\n').trim();

/**
 * Classifies why an article is considered modified (Priority 1 -> 5 fail-safe invariant):
 * 1. Any line additions/deletions > 0 -> 'content' (always wins).
 * 2. Zero line changes + pending flag -> 'pending-flag'.
 * 3. Zero line changes + normalized equivalence -> 'equivalent-after-normalization'.
 * 4. Zero line changes + strict trim/CRLF equality -> 'whitespace-only'.
 * 5. Unknown zero-line difference -> conservative fallback to 'content'.
 */
export function classifyModifiedReason(options: {
  additions: number;
  deletions: number;
  baseText: string;
  canonicalText?: string;
  localText: string;
  matchesNormalized: boolean;
  syncState?: PendingFlagsView | null;
}): { reason: ModifiedReason; pendingFlagName?: 'conflictPending' | 'taxonomyApplyPending' } {
  if (options.additions + options.deletions > 0) {
    return { reason: 'content' };
  }

  if (
    options.syncState?.conflictPending === 1 ||
    options.syncState?.taxonomyConflictPending === 1
  ) {
    return { reason: 'pending-flag', pendingFlagName: 'conflictPending' };
  }
  if (options.syncState?.taxonomyApplyPending === 1) {
    return { reason: 'pending-flag', pendingFlagName: 'taxonomyApplyPending' };
  }

  if (options.matchesNormalized) {
    return { reason: 'equivalent-after-normalization' };
  }

  const normLocal = normalizeWhitespaceAndNewlines(options.localText);
  if (normalizeWhitespaceAndNewlines(options.baseText) === normLocal) {
    return { reason: 'whitespace-only' };
  }
  if (
    options.canonicalText !== undefined &&
    normalizeWhitespaceAndNewlines(options.canonicalText) === normLocal
  ) {
    return { reason: 'equivalent-after-normalization' };
  }

  return { reason: 'content' };
}

/**
 * Formats the human/agent-readable Status line for `emit diff` / `sync_diff`.
 */
export function formatModifiedStatusLine(
  reason: ModifiedReason,
  pendingFlagName?: 'conflictPending' | 'taxonomyApplyPending',
): string {
  switch (reason) {
    case 'pending-flag':
      if (pendingFlagName === 'taxonomyApplyPending') {
        return '🟡 Modified (pending flag: taxonomyApplyPending — a previous push left taxonomies unsynced; re-push to apply)';
      }
      return '🟡 Modified (pending flag: conflictPending — resolve the pending conflict first, see content/<collection>/conflicts/)';
    case 'equivalent-after-normalization':
      return '🟡 Modified (nothing to push — content-equivalent; push will normalize local formatting and refresh the hash)';
    case 'whitespace-only':
      return '🟡 Modified (whitespace/newline only — nothing to push; push will normalize local formatting and refresh the hash)';
    case 'content':
    default:
      return '🟡 Modified';
  }
}

export interface ResolveArticleTargetOptions {
  workspaceRoot: string;
  cache?: CacheDatabase;
  collection?: string;
  filePath?: string;
  id?: string;
}

export interface ResolvedArticleTarget {
  id?: string;
  filePath?: string;
}

/**
 * Resolves a paired article ULID and workspace-relative file path from either `filePath` or `id`.
 * Shared across CLI (`emit diff`, `emit push`) and MCP (`sync_diff`, `sync_push`, `sync_pull`).
 */
export function resolveArticleTarget(options: ResolveArticleTargetOptions): ResolvedArticleTarget {
  let targetId = options.id?.trim() ? options.id.trim().toUpperCase() : undefined;
  let targetFile = options.filePath;

  if (!targetId && targetFile && isCanonicalUlid(targetFile.trim())) {
    // A bare Crockford ULID passed as `filePath` is treated as an article ID; non-Crockford
    // 26-char legacy filenames still flow through `extractUlidFromFilename()` below (v0.2.8 P2).
    targetId = targetFile.trim().toUpperCase();
    targetFile = undefined;
  }

  if (!targetId && targetFile) {
    // Filename parsing is purely lexical, so resolve the ULID even when the file is absent:
    // callers can then report an accurate "Local file not found" instead of a false
    // filename-shape complaint, and sync_pull can still target a pruned path by ID.
    const ulid = extractUlidFromFilename(path.join(options.workspaceRoot, targetFile));
    if (ulid) {
      targetId = ulid;
    } else {
      // Fallback: if the file exists on disk, read frontmatter.id
      const fullPath = path.resolve(options.workspaceRoot, targetFile);
      if (fs.existsSync(fullPath)) {
        try {
          const content = fs.readFileSync(fullPath, 'utf8');
          const parsed = parseMarkdownLenient(content, fullPath);
          if (parsed?.frontmatter.id) {
            targetId = parsed.frontmatter.id;
          }
        } catch {}
      }
    }
  }

  if (targetId && !targetFile) {
    const syncState = options.cache?.getSyncState(targetId);
    if (syncState) {
      targetFile = syncState.localFilePath;
    } else {
      // Lightweight filename scan for untracked drafts without triggering full frontmatter/hash side effects.
      const found = findLocalFilesByUlid(
        options.workspaceRoot,
        options.collection ?? 'posts',
        targetId,
      );
      if (found[0]) targetFile = found[0];
    }
  }

  return { id: targetId, filePath: targetFile };
}

export interface ArticleDiffInspection {
  ok: boolean;
  status: 'modified' | 'synced' | 'untracked' | 'missing_args' | 'not_found';
  modifiedReason?: ModifiedReason;
  id?: string;
  filePath?: string;
  rev?: string;
  /** Base snapshot save time in epoch seconds (matches base_snapshots.saved_at storage unit). */
  savedAt?: number;
  diff?: DiffResult;
  formattedOutput: string;
}

/**
 * Inspects the diff between a local Markdown article and its cached baseline snapshot.
 */
export function inspectArticleDiff(options: {
  workspaceRoot: string;
  cache: CacheDatabase;
  filePath?: string;
  id?: string;
  canonical?: boolean;
}): ArticleDiffInspection {
  const { id: targetId, filePath: targetFile } = resolveArticleTarget(options);

  if (!targetId && !targetFile) {
    return {
      ok: false,
      status: 'missing_args',
      id: targetId,
      filePath: targetFile,
      formattedOutput: '❌ Please specify a valid "filePath" or "id" to compute diff.',
    };
  }

  if (!targetId) {
    // A file path was provided but carries no canonical ULID, so it cannot be matched
    // against the cache. Report the expected filename shape instead of asking the caller
    // to provide an argument it already provided.
    return {
      ok: false,
      status: 'not_found',
      filePath: targetFile,
      formattedOutput:
        `❌ Could not resolve an article ULID from "${targetFile}".\n` +
        '   Expected filename form: content/<collection>/<locale>/<status>/<yyyyMMdd>_<26-char ULID>-<title>.md\n' +
        '   Or inspect by ID instead: emit diff --id <ULID> (MCP: { "id": "<ULID>" })',
    };
  }

  if (!targetFile) {
    return {
      ok: false,
      status: 'not_found',
      id: targetId,
      formattedOutput:
        `❌ No local file path is tracked for ID "${targetId}".\n` +
        `   The article is not part of this workspace yet. Pull it first: emit pull ${targetId}`,
    };
  }

  const fullLocalPath = path.join(options.workspaceRoot, targetFile);
  if (!fs.existsSync(fullLocalPath)) {
    return {
      ok: false,
      status: 'not_found',
      id: targetId,
      filePath: targetFile,
      formattedOutput: `❌ Local file not found: ${targetFile}`,
    };
  }

  const localContent = fs.readFileSync(fullLocalPath, 'utf8');
  const baseSnapshot = options.cache.getBaseSnapshot(targetId);

  if (!baseSnapshot) {
    return {
      ok: true,
      status: 'untracked',
      id: targetId,
      filePath: targetFile,
      formattedOutput: `ℹ️ No base snapshot found for ID "${targetId}". Article is untracked or newly created.`,
    };
  }

  const syncState = options.cache.getSyncState(targetId);
  const currentHash = calculateHash(localContent);
  const reconstructed = reconstructBaseline({
    workspaceRoot: options.workspaceRoot,
    snapshot: baseSnapshot,
    localContent,
    currentHash,
    syncState,
    relPath: targetFile,
    fs,
  });
  if (syncState && syncState.localHash !== currentHash && reconstructed.matchesDisk) {
    retrackLocalHashOnly(options.cache, {
      id: targetId,
      localHash: currentHash,
    });
  }
  const hasPendingFlag = Boolean(
    syncState &&
    (syncState.conflictPending === 1 ||
      syncState.taxonomyConflictPending === 1 ||
      syncState.taxonomyApplyPending === 1),
  );
  const isModified = syncState
    ? (syncState.localHash !== currentHash && !reconstructed.matchesDisk) || hasPendingFlag
    : true;
  const useCanonical = options.canonical !== false;
  // Lightweight media_state lookup avoids walking companion YAMLs during diff; companion-only
  // collision-suffixed stems fall back to raw local refs unless --no-canonical is requested.
  const candidateStorageKeys = useCanonical
    ? options.cache.listMediaStates().map((m) => m.storageKey)
    : undefined;
  const baseForCompare = useCanonical
    ? reconstructed.canonicalMarkdown
    : reconstructed.diskSpellingMarkdown === reconstructed.canonicalMarkdown ||
        reconstructed.matchesDisk
      ? reconstructed.diskSpellingMarkdown
      : reconstructed.canonicalMarkdown;
  const localForCompare = useCanonical
    ? canonicalizeArticleMediaRefs(localContent, candidateStorageKeys)
    : localContent;
  const displayRev = formatRevForDisplay(baseSnapshot.rev);
  const diffResult = computeContextDiff(baseForCompare, localForCompare, {
    baseLabel: `base [rev: ${displayRev}]`,
    localLabel: `local [${targetFile}]`,
  });
  const classified = isModified
    ? classifyModifiedReason({
        additions: diffResult.additions,
        deletions: diffResult.deletions,
        baseText: baseForCompare,
        canonicalText: reconstructed.canonicalMarkdown,
        localText: localForCompare,
        matchesNormalized: reconstructed.matchesDisk,
        syncState,
      })
    : undefined;

  const formattedOutput = [
    `--- Diff for ${targetFile} (${targetId}) ---`,
    `Status: ${
      isModified && classified
        ? formatModifiedStatusLine(classified.reason, classified.pendingFlagName)
        : '🟢 In Sync with base snapshot'
    }`,
    `Base Rev: ${displayRev}`,
    `Base Saved At: ${new Date(baseSnapshot.savedAt * 1000).toISOString()}`,
    `Changes: +${diffResult.additions} / -${diffResult.deletions} lines`,
    '',
    'Unified Diff:',
    '----------------------------------------',
    diffResult.unifiedDiff,
    '----------------------------------------',
  ].join('\n');

  return {
    ok: true,
    status: isModified ? 'modified' : 'synced',
    ...(classified ? { modifiedReason: classified.reason } : {}),
    id: targetId,
    filePath: targetFile,
    rev: baseSnapshot.rev,
    savedAt: baseSnapshot.savedAt,
    diff: diffResult,
    formattedOutput,
  };
}

/**
 * Computes a unified-like diff between base text and local text without dumping full contents.
 * Conserves LLM context tokens by outputting only changed regions with line context.
 */
export function computeContextDiff(
  baseText: string,
  localText: string,
  options?: { contextLines?: number; baseLabel?: string; localLabel?: string },
): DiffResult {
  if (baseText === localText) {
    return {
      hasChanges: false,
      unifiedDiff: 'No changes detected.',
      additions: 0,
      deletions: 0,
    };
  }

  const baseLines = baseText.split('\n');
  const localLines = localText.split('\n');
  const patches = diffPatch(baseLines, localLines);

  const contextLines = Math.max(0, options?.contextLines ?? 0);
  const baseLabel = options?.baseLabel ?? 'base';
  const localLabel = options?.localLabel ?? 'local';

  let additions = 0;
  let deletions = 0;
  const output: string[] = [`--- ${baseLabel}`, `+++ ${localLabel}`];

  for (const patch of patches) {
    const b1 = patch.buffer1;
    const b2 = patch.buffer2;

    deletions += b1.length;
    additions += b2.length;

    const preStart = Math.max(0, b1.offset - contextLines);
    const preLines = baseLines.slice(preStart, b1.offset);
    const postEnd = Math.min(baseLines.length, b1.offset + b1.length + contextLines);
    const postLines = baseLines.slice(b1.offset + b1.length, postEnd);

    const preCount = preLines.length;
    const postCount = postLines.length;
    const start1 = b1.offset - preCount + 1;
    const len1 = preCount + b1.length + postCount;
    const start2 = Math.max(0, b2.offset - preCount) + 1;
    const len2 = preCount + b2.length + postCount;

    // Output hunk header
    output.push(`@@ -${start1},${len1} +${start2},${len2} @@`);

    // Leading context lines
    for (const line of preLines) {
      output.push(` ${line}`);
    }

    // Removed lines
    for (const line of b1.chunk) {
      output.push(`-${line}`);
    }

    // Added lines
    for (const line of b2.chunk) {
      output.push(`+${line}`);
    }

    // Trailing context lines
    for (const line of postLines) {
      output.push(` ${line}`);
    }
  }

  return {
    hasChanges: true,
    unifiedDiff: output.join('\n'),
    additions,
    deletions,
  };
}
