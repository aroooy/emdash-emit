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
import type { CacheDatabase } from '../../db/cache.js';
import { parseMarkdownLenient } from '../../utils/frontmatter.js';
import {
  storageKeyFromCanonicalUrl,
  storageKeyFromMirrorRef,
} from '../../utils/media-body-refs.js';
import { DEFAULT_COLLECTION } from '../../utils/config.js';
import { extractUlidFromFilename } from '../../utils/naming.js';
import { iterWorkspaceArticles } from '../workspace/index.js';
import { collectLocalMirrorIndex } from './companions.js';
import type {
  LocalMirrorEntry,
  MediaAltMismatch,
  MediaAltMismatchReason,
  MediaDiffResult,
} from './types.js';

export interface RunMediaDiffOptions {
  workspaceRoot: string;
  cache: CacheDatabase;
  filePath?: string;
  id?: string;
  collection?: string;
  locale?: string;
  reason?: MediaAltMismatchReason;
}

const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;

/**
 * Compares image alt texts in local Markdown article(s) against mirrored media YAML /
 * snapshot_media alt & caption metadata (0-HTTP). Reports only mismatched entries,
 * classifying each into `missing-media-alt`, `missing-article-alt`, or `text-diff`.
 */
export function runMediaDiff(options: RunMediaDiffOptions): MediaDiffResult {
  const mirrorIndex = collectLocalMirrorIndex(options.workspaceRoot, options.cache);
  const byStorageKey = new Map<string, LocalMirrorEntry>();
  for (const entry of mirrorIndex.values()) {
    byStorageKey.set(entry.storageKey, entry);
  }
  const candidateStorageKeys = Array.from(byStorageKey.keys());

  const articles = [
    ...iterWorkspaceArticles(options.workspaceRoot, options.collection ?? DEFAULT_COLLECTION),
  ];
  const targetIdUpper = options.id?.trim().toUpperCase();
  const normalizedTargetPath = options.filePath?.trim().replace(/\\/g, '/');

  const targets: Array<{ relPath: string; fullPath: string; locale?: string }> = articles
    .filter((a) => {
      if (normalizedTargetPath && a.relPath !== normalizedTargetPath) return false;
      const artId = extractUlidFromFilename(a.fileName);
      if (targetIdUpper && artId?.toUpperCase() !== targetIdUpper) return false;
      return true;
    })
    .map((a) => ({ relPath: a.relPath, fullPath: a.fullPath, locale: a.locale }));

  // If an explicit filePath was passed that isn't in standard collection dirs, try reading it directly.
  if (targets.length === 0 && normalizedTargetPath) {
    const abs = path.isAbsolute(normalizedTargetPath)
      ? normalizedTargetPath
      : path.join(options.workspaceRoot, normalizedTargetPath);
    if (fs.existsSync(abs)) {
      const rel = path.relative(options.workspaceRoot, abs).split(path.sep).join('/');
      targets.push({ relPath: rel, fullPath: abs, locale: undefined });
    }
  }

  let checkedImages = 0;
  const allMismatches: MediaAltMismatch[] = [];
  const byReason: Record<MediaAltMismatchReason, number> = {
    'missing-media-alt': 0,
    'missing-article-alt': 0,
    'text-diff': 0,
  };
  const byLocale: Record<string, number> = {};

  for (const article of targets) {
    let raw: string;
    try {
      raw = fs.readFileSync(article.fullPath, 'utf8');
    } catch {
      continue;
    }
    const parsed = parseMarkdownLenient(raw);
    const frontmatterLocale =
      parsed && typeof parsed.frontmatter.locale === 'string' && parsed.frontmatter.locale.trim()
        ? parsed.frontmatter.locale.trim()
        : undefined;
    const articleLocale = article.locale ?? frontmatterLocale;
    const body = parsed?.body ?? raw;
    const lines = body.split('\n');
    let inFence = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const trimmed = line.trim();
      if (/^```/.test(trimmed)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;

      MARKDOWN_IMAGE_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = MARKDOWN_IMAGE_RE.exec(line)) !== null) {
        const articleAlt = match[1] ?? '';
        const refUrl = match[2] ?? '';
        const storageKey =
          storageKeyFromCanonicalUrl(refUrl) ??
          storageKeyFromMirrorRef(refUrl, candidateStorageKeys);
        if (!storageKey) continue;

        const mirror = byStorageKey.get(storageKey);
        const snap = options.cache.getSnapshotMediaByStorageKey(storageKey);
        const mediaAlt = mirror?.alt ?? snap?.alt ?? null;
        const mediaCaption = mirror?.caption ?? snap?.caption ?? null;
        const mediaId = mirror?.mediaId ?? snap?.mediaId ?? null;
        if (!mirror && !snap) continue;

        checkedImages++;
        const normArticleAlt = articleAlt.trim();
        const normMediaAlt = (mediaAlt ?? '').trim();
        if (normArticleAlt !== normMediaAlt) {
          const reason: MediaAltMismatchReason =
            normMediaAlt.length === 0
              ? 'missing-media-alt'
              : normArticleAlt.length === 0
                ? 'missing-article-alt'
                : 'text-diff';
          byReason[reason] += 1;
          const locKey = articleLocale ?? 'unknown';
          byLocale[locKey] = (byLocale[locKey] ?? 0) + 1;
          allMismatches.push({
            filePath: article.relPath,
            line: i + 1,
            ...(articleLocale ? { locale: articleLocale } : {}),
            reason,
            storageKey,
            mediaId,
            articleAlt,
            mediaAlt,
            mediaCaption,
          });
        }
      }
    }
  }

  const localeFilter = options.locale?.trim().toLowerCase();
  const reasonFilter = options.reason;
  const filteredMismatches = allMismatches.filter((m) => {
    if (localeFilter && (m.locale ?? 'unknown').toLowerCase() !== localeFilter) return false;
    if (reasonFilter && m.reason !== reasonFilter) return false;
    return true;
  });

  return {
    scannedArticles: targets.length,
    checkedImages,
    totalMismatchCount: allMismatches.length,
    mismatchCount: filteredMismatches.length,
    byReason,
    byLocale,
    mismatches: filteredMismatches,
  };
}
