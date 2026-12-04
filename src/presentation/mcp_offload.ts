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

export interface CompactableArticleHit {
  id: string;
  slug: string | null;
  title: string;
  collection?: string;
  status?: string;
  locale?: string;
  translationGroup?: string;
  snippet?: string;
  createdAt?: string;
  publishedAt?: string | null;
  updatedAt?: string;
  isLocal: boolean;
  localPath: string | null;
  quarantined?: boolean;
  fromSnapshot?: boolean;
  bodyUnverified?: boolean;
  enrichedFromSnapshot?: boolean;
  enrichmentStale?: boolean;
  body?: string;
  bodyTruncated?: boolean;
  presentLocales?: string[];
  matchedOn: string[];
}

export interface CompactableMediaHit {
  mediaId: string;
  storageKey: string | null;
  filename: string | null;
  mimeType: string | null;
  size: number | null;
  alt: string | null;
  caption: string | null;
  createdAt?: string;
  mirrored: boolean;
  localPath: string | null;
  fromSnapshot?: boolean;
  cached?: boolean;
}

export type OffloadMode = 'auto' | 'never' | 'always';
export type DetailMode = 'compact' | 'full';

export const DEFAULT_OFFLOAD_CHAR_THRESHOLD = 6000;
export const DEFAULT_OFFLOAD_HIT_THRESHOLD = 10;
export const MAX_QUERY_OFFLOAD_FILES = 30;
export const MAX_BODY_OFFLOAD_FILES = 50;

let offloadSeq = 0;

function formatOffloadStamp(now = new Date()): string {
  const iso = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, (m) => `${m.slice(1, 4)}Z`);
  const seq = String(offloadSeq++).padStart(4, '0');
  return `${iso}-${seq}`;
}

function ensureQueriesGitignore(workspaceRoot: string): void {
  const queriesDir = path.join(workspaceRoot, '.emit', 'queries');
  fs.mkdirSync(queriesDir, { recursive: true });
  const gitignorePath = path.join(queriesDir, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    fs.writeFileSync(gitignorePath, '*\n', 'utf8');
  }
}

function pruneDirFiles(dirPath: string, maxFiles: number): number {
  if (!fs.existsSync(dirPath)) return 0;
  let entries: Array<{ name: string; mtimeMs: number }> = [];
  try {
    entries = fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name !== '.gitignore')
      .map((d) => {
        const full = path.join(dirPath, d.name);
        return { name: d.name, mtimeMs: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
  } catch {
    return 0;
  }
  let removed = 0;
  while (entries.length > maxFiles) {
    const oldest = entries.shift();
    if (!oldest) break;
    try {
      fs.unlinkSync(path.join(dirPath, oldest.name));
      removed++;
    } catch {
      // ignore unlink error
    }
  }
  return removed;
}

/**
 * Rolling GC for `.emit/queries/` (excludes `.emit/queries/bodies/`).
 */
export function pruneQueryOffloadDir(
  workspaceRoot: string,
  maxFiles = MAX_QUERY_OFFLOAD_FILES,
): number {
  return pruneDirFiles(path.join(workspaceRoot, '.emit', 'queries'), maxFiles);
}

/**
 * Rolling GC for `.emit/queries/bodies/`.
 */
export function pruneBodyOffloadDir(
  workspaceRoot: string,
  maxFiles = MAX_BODY_OFFLOAD_FILES,
): number {
  return pruneDirFiles(path.join(workspaceRoot, '.emit', 'queries', 'bodies'), maxFiles);
}

export function writeQueryOffloadFile(
  workspaceRoot: string,
  kind: string,
  ext: 'json' | 'diff',
  content: string,
): { relPath: string; bytes: number } {
  ensureQueriesGitignore(workspaceRoot);
  const queriesDir = path.join(workspaceRoot, '.emit', 'queries');
  const safeKind = kind.replace(/[^a-zA-Z0-9_-]+/g, '-');
  const fileName = `${formatOffloadStamp()}-${safeKind}.${ext}`;
  const fullPath = path.join(queriesDir, fileName);
  fs.writeFileSync(fullPath, content, 'utf8');
  pruneQueryOffloadDir(workspaceRoot);
  return {
    relPath: `.emit/queries/${fileName}`,
    bytes: Buffer.byteLength(content, 'utf8'),
  };
}

export function writeBodyOffloadFile(
  workspaceRoot: string,
  id: string,
  markdown: string,
): { relPath: string; chars: number } {
  ensureQueriesGitignore(workspaceRoot);
  const bodiesDir = path.join(workspaceRoot, '.emit', 'queries', 'bodies');
  fs.mkdirSync(bodiesDir, { recursive: true });
  const safeId = id.replace(/[^a-zA-Z0-9_-]+/g, '');
  const fileName = `${safeId}.md`;
  const fullPath = path.join(bodiesDir, fileName);
  fs.writeFileSync(fullPath, markdown, 'utf8');
  pruneBodyOffloadDir(workspaceRoot);
  return {
    relPath: `.emit/queries/bodies/${fileName}`,
    chars: markdown.length,
  };
}

export interface CompactArticleHitOptions {
  /** Omit `matchedOn` when every hit only matched `"recency"` (browse mode). */
  omitBrowseMatchedOn?: boolean;
  /** Optional offloaded body pointer when `bodyOut: true`. */
  bodyOutInfo?: { bodyPath: string; bodyChars: number };
}

/**
 * Compact representation of an ArticleSearchHit for MCP default responses.
 * Preserves all epistemic warning flags (`quarantined`, `bodyUnverified`,
 * `enrichedFromSnapshot`, `enrichmentStale`) whenever truthy (Invariant 6).
 */
export function compactArticleHit(
  hit: CompactableArticleHit,
  options: CompactArticleHitOptions = {},
): Record<string, unknown> {
  const date = hit.publishedAt?.slice(0, 10) || hit.createdAt?.slice(0, 10);
  const out: Record<string, unknown> = {
    id: hit.id,
    title: hit.title,
  };
  if (hit.collection) out.collection = hit.collection;
  if (hit.status) out.status = hit.status;
  if (hit.locale) out.locale = hit.locale;
  if (date) out.date = date;
  if (hit.slug) out.slug = hit.slug;
  if (hit.translationGroup) out.translationGroup = hit.translationGroup;
  if (hit.presentLocales && hit.presentLocales.length > 0) {
    out.presentLocales = hit.presentLocales;
  }
  if (hit.localPath) out.localPath = hit.localPath;
  if (hit.fromSnapshot) out.fromSnapshot = true;

  // Epistemic flags are NEVER compacted away when truthy
  if (hit.quarantined) out.quarantined = true;
  if (hit.bodyUnverified) out.bodyUnverified = true;
  if (hit.enrichedFromSnapshot) out.enrichedFromSnapshot = true;
  if (hit.enrichmentStale) out.enrichmentStale = true;

  if (hit.snippet) out.snippet = hit.snippet;

  if (options.bodyOutInfo) {
    out.bodyPath = options.bodyOutInfo.bodyPath;
    out.bodyChars = options.bodyOutInfo.bodyChars;
  } else if (hit.body !== undefined) {
    out.body = hit.body;
    if (hit.bodyTruncated) out.bodyTruncated = true;
  }

  const isBrowseOnly = hit.matchedOn.length === 1 && hit.matchedOn[0] === 'recency';
  if (!(options.omitBrowseMatchedOn && isBrowseOnly)) {
    out.matchedOn = hit.matchedOn;
  }

  return out;
}

/**
 * Compact representation of a MediaSearchHit for MCP default responses.
 * Omits null fields while preserving `mediaId`, `storageKey`, and mirror/cache state.
 */
export function compactMediaHit(hit: CompactableMediaHit): Record<string, unknown> {
  const out: Record<string, unknown> = {
    mediaId: hit.mediaId,
    mirrored: hit.mirrored,
  };
  if (hit.storageKey) out.storageKey = hit.storageKey;
  if (hit.filename) out.filename = hit.filename;
  if (hit.mimeType) out.mimeType = hit.mimeType;
  if (hit.size !== null && hit.size !== undefined) out.size = hit.size;
  if (hit.alt) out.alt = hit.alt;
  if (hit.caption) out.caption = hit.caption;
  if (hit.createdAt) out.date = hit.createdAt.slice(0, 10);
  if (hit.localPath) out.localPath = hit.localPath;
  if (hit.fromSnapshot) out.fromSnapshot = true;
  if (hit.cached) out.cached = true;
  return out;
}

export interface JsonOffloadDecision<T extends Record<string, unknown>> {
  offloaded: boolean;
  payload: T | Record<string, unknown>;
  offloadPath?: string;
}

export function shouldTriggerOffload(
  mode: OffloadMode,
  charLength: number,
  hitCount?: number,
): boolean {
  if (mode === 'always') return true;
  if (mode === 'never') return false;
  if (charLength > DEFAULT_OFFLOAD_CHAR_THRESHOLD) return true;
  if (typeof hitCount === 'number' && hitCount > DEFAULT_OFFLOAD_HIT_THRESHOLD) return true;
  return false;
}

/**
 * Evaluates whether a JSON MCP payload should be offloaded to `.emit/queries/`
 * and returns either the original payload or a compact summary + `offloadPath`.
 */
export function applyJsonOffload<T extends Record<string, unknown>>(options: {
  workspaceRoot: string;
  kind: string;
  mode: OffloadMode;
  fullPayload: T;
  hitCount?: number;
  buildSummary: (offloadPath: string, bytes: number) => Record<string, unknown>;
}): JsonOffloadDecision<T> {
  const serialized = JSON.stringify(options.fullPayload, null, 2);
  if (!shouldTriggerOffload(options.mode, serialized.length, options.hitCount)) {
    return { offloaded: false, payload: options.fullPayload };
  }
  const { relPath, bytes } = writeQueryOffloadFile(
    options.workspaceRoot,
    options.kind,
    'json',
    serialized,
  );
  return {
    offloaded: true,
    offloadPath: relPath,
    payload: options.buildSummary(relPath, bytes),
  };
}

/**
 * Evaluates whether a text MCP payload (e.g. unified diff) should be offloaded
 * to `.emit/queries/` and returns either the inline text or a compact summary.
 */
export function applyTextOffload(options: {
  workspaceRoot: string;
  kind: string;
  ext?: 'diff' | 'json';
  mode: OffloadMode;
  text: string;
  buildSummaryText: (offloadPath: string, bytes: number) => string;
}): { offloaded: boolean; text: string; offloadPath?: string } {
  if (!shouldTriggerOffload(options.mode, options.text.length)) {
    return { offloaded: false, text: options.text };
  }
  const { relPath, bytes } = writeQueryOffloadFile(
    options.workspaceRoot,
    options.kind,
    options.ext ?? 'diff',
    options.text,
  );
  return {
    offloaded: true,
    offloadPath: relPath,
    text: options.buildSummaryText(relPath, bytes),
  };
}
