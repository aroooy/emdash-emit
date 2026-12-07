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
import yaml from 'js-yaml';
import { toRootRelativeMediaUrl } from '../../client/media.js';
import type { CacheDatabase } from '../../db/cache.js';
import { MEDIA_FILE_ROUTE_PREFIX } from '../../utils/media-refs.js';
import { storageKeyToMarkdownRef } from '../../utils/naming.js';
import { isLegacyCompanionName } from '../../utils/media-companion.js';
import type { EmDashMediaItem, LocalMediaMirrorCandidate, LocalMirrorIndex } from './types.js';

function parseCompanionDate(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  return null;
}

export function buildMediaMetaDoc(
  item: EmDashMediaItem,
  origin: string,
  existingMeta?: Record<string, unknown> | null,
): Record<string, unknown> {
  const storageKey =
    (typeof item.storageKey === 'string' && item.storageKey ? item.storageKey : undefined) ??
    (typeof existingMeta?.storageKey === 'string' && existingMeta.storageKey
      ? existingMeta.storageKey
      : '');
  const canonicalUrl =
    item.url ||
    (storageKey
      ? `${MEDIA_FILE_ROUTE_PREFIX}${storageKey}`
      : typeof existingMeta?.url === 'string'
        ? existingMeta.url
        : '');
  const rootRelativeUrl = canonicalUrl
    ? toRootRelativeMediaUrl(canonicalUrl, storageKey, origin)
    : '';
  const resolvedAlt =
    item.alt !== undefined && item.alt !== null && item.alt !== ''
      ? item.alt
      : typeof existingMeta?.alt === 'string'
        ? existingMeta.alt
        : '';
  const resolvedCaption =
    item.caption !== undefined && item.caption !== null && item.caption !== ''
      ? item.caption
      : typeof existingMeta?.caption === 'string'
        ? existingMeta.caption
        : '';
  const resolvedContentHash =
    typeof item.contentHash === 'string' && item.contentHash
      ? item.contentHash
      : typeof existingMeta?.contentHash === 'string' && existingMeta.contentHash
        ? existingMeta.contentHash
        : null;

  return {
    id: item.id,
    filename: item.filename,
    mimeType: item.mimeType,
    size: item.size,
    width: item.width ?? (typeof existingMeta?.width === 'number' ? existingMeta.width : null),
    height: item.height ?? (typeof existingMeta?.height === 'number' ? existingMeta.height : null),
    alt: resolvedAlt,
    caption: resolvedCaption,
    storageKey,
    contentHash: resolvedContentHash,
    status:
      item.status ?? (typeof existingMeta?.status === 'string' ? existingMeta.status : 'ready'),
    url: rootRelativeUrl,
    createdAt: item.createdAt || parseCompanionDate(existingMeta?.createdAt) || '',
  };
}

import { storageKeyFromMediaMeta } from '../../utils/media-companion.js';
import { CANONICAL_ULID_REGEX, isCanonicalUlid } from '../../utils/ulid.js';
import { isSnapshotStale } from '../../utils/snapshot-freshness.js';
export { storageKeyFromMediaMeta };

/**
 * Indexes every locally mirrored media asset (`media/<markdownRef>.yaml`, plus legacy companion names) so a body
 * storageKey that the canonical id lookup failed to resolve can be re-checked against confirmed local
 * metadata instead of being declared missing. Leftover `legacy_*` residue is skipped because it backs
 * no real record. The result maps each ULID found in a mirror (record id or storageKey) to its entry,
 * which is what lets Emit tell "the record exists under a different id" apart from "no record exists".
 */
export function collectLocalMediaMirrorCandidates(
  mediaDir: string,
): Map<string, LocalMediaMirrorCandidate> {
  const byUlid = new Map<string, LocalMediaMirrorCandidate>();
  if (!fs.existsSync(mediaDir)) return byUlid;
  for (const file of fs.readdirSync(mediaDir)) {
    if (!file.endsWith('.yaml') || isLegacyCompanionName(file)) continue;
    let doc: Record<string, unknown> | null = null;
    try {
      doc = yaml.load(fs.readFileSync(path.join(mediaDir, file), 'utf8')) as Record<
        string,
        unknown
      >;
    } catch {
      continue;
    }
    if (!doc) continue;
    const storageKey = storageKeyFromMediaMeta(doc);
    const stem = file.replace(/\.yaml$/, '');
    const idMatch = stem.replace(/^\d{8}_/, '').match(/^([0-9A-HJ-NP-Z]{26})/i);
    const docId = isCanonicalUlid(doc.id) ? doc.id.trim().toUpperCase() : undefined;
    const mediaId = docId || (idMatch ? idMatch[1].toUpperCase() : '');
    if (!mediaId) continue;
    const candidate: LocalMediaMirrorCandidate = { mediaId, storageKey, metaFile: file };
    if (!byUlid.has(mediaId)) byUlid.set(mediaId, candidate);
    for (const ulid of storageKey?.matchAll(/[0-9A-HJ-NP-Z]{26}/gi) ?? []) {
      const key = ulid[0].toUpperCase();
      if (!byUlid.has(key)) byUlid.set(key, candidate);
    }
  }
  return byUlid;
}

/**
 * Builds a local mirror index mapping storageKey -> LocalMirrorEntry.
 *
 * Driven by cache `media_state` (status 'ready' or 'uploaded') when available.
 * Resolves companion YAML metadata (filename, alt, caption) strictly from companion YAML,
 * never by filename guessing. If companion YAML is absent, metadata is null.
 *
 * For cache-less workspaces, scans `media/*.yaml` and recovers storageKey via storageKeyFromMediaMeta.
 * Leftover `legacy_*` residue is strictly ignored.
 */
export function collectLocalMirrorIndex(
  workspaceRoot: string,
  cache?: CacheDatabase,
): LocalMirrorIndex {
  const index: LocalMirrorIndex = new Map();
  const mediaDir = path.join(workspaceRoot, 'media');

  if (cache) {
    const states = cache.listMediaStates();
    for (const record of states) {
      if (record.status !== 'ready' && record.status !== 'uploaded') continue;
      if (!record.storageKey) continue;

      let stem: string;
      if (record.markdownRef) {
        stem = path.basename(record.markdownRef);
      } else {
        stem = storageKeyToMarkdownRef(record.storageKey) || record.storageKey;
      }

      let filename: string | null = null;
      let alt: string | null = null;
      let caption: string | null = null;
      let createdAt: string | null = null;

      const yamlPath = path.join(mediaDir, `${stem}.yaml`);
      let loadedDoc: Record<string, unknown> | null = null;

      if (fs.existsSync(yamlPath)) {
        try {
          loadedDoc = yaml.load(fs.readFileSync(yamlPath, 'utf8')) as Record<
            string,
            unknown
          > | null;
        } catch {
          loadedDoc = null;
        }
      } else if (record.workspacePath) {
        const altYamlPath = path.join(
          workspaceRoot,
          record.workspacePath.replace(/\.[^.]+$/, '.yaml'),
        );
        if (fs.existsSync(altYamlPath)) {
          try {
            loadedDoc = yaml.load(fs.readFileSync(altYamlPath, 'utf8')) as Record<
              string,
              unknown
            > | null;
          } catch {
            loadedDoc = null;
          }
        }
      }

      if (loadedDoc) {
        filename =
          typeof loadedDoc.filename === 'string' && loadedDoc.filename ? loadedDoc.filename : null;
        alt = typeof loadedDoc.alt === 'string' && loadedDoc.alt ? loadedDoc.alt : null;
        caption =
          typeof loadedDoc.caption === 'string' && loadedDoc.caption ? loadedDoc.caption : null;
        createdAt = parseCompanionDate(loadedDoc.createdAt);
      } else if (fs.existsSync(mediaDir)) {
        // Fallback: search for any companion that confirms this storageKey or mediaId
        for (const f of fs.readdirSync(mediaDir)) {
          if (!f.endsWith('.yaml') || isLegacyCompanionName(f)) continue;
          try {
            const candidate = yaml.load(fs.readFileSync(path.join(mediaDir, f), 'utf8')) as Record<
              string,
              unknown
            > | null;
            if (
              candidate &&
              (storageKeyFromMediaMeta(candidate) === record.storageKey ||
                (candidate.id && String(candidate.id).toUpperCase() === record.mediaId))
            ) {
              filename =
                typeof candidate.filename === 'string' && candidate.filename
                  ? candidate.filename
                  : null;
              alt = typeof candidate.alt === 'string' && candidate.alt ? candidate.alt : null;
              caption =
                typeof candidate.caption === 'string' && candidate.caption
                  ? candidate.caption
                  : null;
              createdAt = parseCompanionDate(candidate.createdAt);
              break;
            }
          } catch {}
        }
      }

      let localPath: string | null = null;
      if (record.workspacePath && fs.existsSync(path.join(workspaceRoot, record.workspacePath))) {
        localPath = record.workspacePath;
      } else if (fs.existsSync(mediaDir)) {
        const files = fs.readdirSync(mediaDir);
        for (const f of files) {
          if (f.replace(/\.[^.]+$/, '') === stem && !f.endsWith('.yaml')) {
            localPath = path.posix.join('media', f);
            break;
          }
        }
      }

      index.set(record.storageKey, {
        mediaId: record.mediaId,
        storageKey: record.storageKey,
        localPath,
        filename,
        alt,
        caption,
        createdAt,
      });
    }
    return index;
  }

  // Cache-less fallback
  if (fs.existsSync(mediaDir)) {
    const files = fs.readdirSync(mediaDir);
    for (const file of files) {
      if (!file.endsWith('.yaml') || isLegacyCompanionName(file)) continue;
      let doc: Record<string, unknown> | null = null;
      try {
        doc = yaml.load(fs.readFileSync(path.join(mediaDir, file), 'utf8')) as Record<
          string,
          unknown
        >;
      } catch {
        continue;
      }
      if (!doc) continue;

      const storageKey = storageKeyFromMediaMeta(doc);
      if (!storageKey) continue;

      const stem = file.replace(/\.yaml$/, '');
      const docId = isCanonicalUlid(doc.id) ? doc.id.trim().toUpperCase() : '';

      let binaryPath: string | null = null;
      for (const f of files) {
        if (f !== file && f.replace(/\.[^.]+$/, '') === stem && !f.endsWith('.yaml')) {
          binaryPath = path.posix.join('media', f);
          break;
        }
      }

      index.set(storageKey, {
        mediaId: docId,
        storageKey,
        localPath: binaryPath,
        filename: typeof doc.filename === 'string' && doc.filename ? doc.filename : null,
        alt: typeof doc.alt === 'string' && doc.alt ? doc.alt : null,
        caption: typeof doc.caption === 'string' && doc.caption ? doc.caption : null,
        createdAt: parseCompanionDate(doc.createdAt),
      });
    }
  }

  return index;
}

/**
 * Local-only evidence deciding whether a bare `featuredImage` ULID (inherited into a scaffold in v0.2.5,
 * or found in frontmatter during push staging since v0.2.6 R12) is a media record id or a
 * storageKey-derived identifier.
 *
 * Emit owns the value it writes into a brand-new scaffold and normalizes confirmed storageKey stems
 * before pushing, without registering or repairing media records (`docs/media-id-spaces.md` §6).
 *
 * Evidence sources (0-HTTP):
 * 1. Companion YAML (`media/<markdownRef>.yaml`), which indexes both record ids and storageKey ULIDs.
 * 2. Fresh `snapshot_media` (v0.2.9 S1): v0.2.5 excluded snapshots because only `getSnapshotMediaById`
 *    existed; `findSnapshotMediaByStorageKeyPrefix()` + exact raw first-segment stem matching +
 *    Cartesian checking against `getSnapshotMediaById` + `isSnapshotStale()` (via `getLatestSnapshotMeta`,
 *    representing site-wide media freshness) enables zero-guessing resolution without false positives.
 *
 * Moved from `src/sync/new.ts` (v0.2.6 R12) so `push/media_stage.ts` can reuse it through the existing
 * `../media/index.js` edge without adding a Layer 2 sibling import of `sync/new.ts`.
 */
export type FeaturedImageProvenance =
  | { kind: 'unchanged' }
  | {
      /** The media record id (D1 primary key space) confirmed by local evidence. */
      kind: 'normalized';
      recordId: string;
      /** The storageKey the inherited ULID came from, when local evidence recorded one. */
      storageKey?: string;
      via: 'companion' | 'snapshot';
    }
  | {
      /** Multiple records match or conflict with this ULID; manual selection or --force is required. */
      kind: 'ambiguous';
      matchingMediaIds: string[];
      storageKeyUlid: string;
    }
  | {
      /** Unique snapshot stem match exists, but the latest snapshot is >= 7 days old (stale). */
      kind: 'stale-snapshot';
      recordId: string;
      storageKey?: string;
    };

function extractRawFirstDotSegmentUpper(storageKey: string | null | undefined): string {
  if (!storageKey) return '';
  const basename = storageKey.replace(/\\/g, '/').split('/').pop() ?? '';
  return (basename.split('.')[0] ?? '').toUpperCase();
}

/**
 * Decides whether a bare ULID names a media record id or a storageKey-derived identifier.
 *
 * Local and zero HTTP. Extension guessing and server-side inference are excluded.
 */
export function resolveFeaturedImageProvenance(
  workspaceRoot: string,
  featuredImage: string,
  cache?: CacheDatabase,
): FeaturedImageProvenance {
  const trimmed = featuredImage.trim();
  // Paths (`../../../../media/drafts/hero.png`) and URLs stay untouched so push's upload-resolution path still runs.
  if (!CANONICAL_ULID_REGEX.test(trimmed)) return { kind: 'unchanged' };
  const ulid = trimmed.toUpperCase();

  // 1. Companion YAML mirror evidence
  const candidate = collectLocalMediaMirrorCandidates(path.join(workspaceRoot, 'media')).get(ulid);
  if (candidate) {
    if (candidate.mediaId === ulid) return { kind: 'unchanged' };
    return {
      kind: 'normalized',
      recordId: candidate.mediaId,
      storageKey: candidate.storageKey,
      via: 'companion',
    };
  }

  // 2. Snapshot media evidence (Cartesian check: direct media_id AND exact raw first-segment stem)
  if (!cache) return { kind: 'unchanged' };
  const directRecord = cache.getSnapshotMediaById(ulid);
  const stemMatches = cache
    .findSnapshotMediaByStorageKeyPrefix(ulid)
    .filter((rec) => extractRawFirstDotSegmentUpper(rec.storageKey) === ulid);

  const otherStemMatches = stemMatches.filter((rec) => rec.mediaId !== ulid);
  if ((directRecord && otherStemMatches.length > 0) || stemMatches.length > 1) {
    const ids = Array.from(
      new Set([
        ...(directRecord ? [directRecord.mediaId] : []),
        ...stemMatches.map((m) => m.mediaId),
      ]),
    );
    return { kind: 'ambiguous', matchingMediaIds: ids, storageKeyUlid: ulid };
  }

  if (directRecord) return { kind: 'unchanged' };

  if (stemMatches.length === 1 && stemMatches[0]!.mediaId !== ulid) {
    const match = stemMatches[0]!;
    const latestMeta = cache.getLatestSnapshotMeta();
    if (latestMeta && isSnapshotStale(latestMeta.capturedAt)) {
      return {
        kind: 'stale-snapshot',
        recordId: match.mediaId,
        storageKey: match.storageKey ?? undefined,
      };
    }
    return {
      kind: 'normalized',
      recordId: match.mediaId,
      storageKey: match.storageKey ?? undefined,
      via: 'snapshot',
    };
  }

  return { kind: 'unchanged' };
}

export type SeoImageProvenance =
  | { kind: 'unchanged' }
  | {
      kind: 'resolved';
      canonicalUrl: string;
      storageKey: string;
      recordId?: string;
      via: 'companion' | 'snapshot' | 'local-path';
    }
  | {
      kind: 'ambiguous';
      matchingMediaIds: string[];
      ulid: string;
    }
  | {
      kind: 'stale-snapshot';
      recordId: string;
      storageKey: string;
    }
  | {
      kind: 'unresolved-ulid';
      ulid: string;
      hasSnapshot: boolean;
    }
  | {
      kind: 'unresolved-local-path';
      localPath: string;
    };

/**
 * Resolves a frontmatter `seo.image` value to a canonical `/_emdash/api/media/file/<storageKey>`
 * URL using local-only evidence (`media/` companion YAML and `snapshot_media`).
 */
export function resolveSeoImageProvenance(
  workspaceRoot: string,
  seoImage: string,
  cache?: CacheDatabase,
): SeoImageProvenance {
  const trimmed = seoImage.trim();
  if (!trimmed || trimmed.startsWith(MEDIA_FILE_ROUTE_PREFIX) || /^https?:\/\//i.test(trimmed)) {
    return { kind: 'unchanged' };
  }

  const mediaDir = path.join(workspaceRoot, 'media');
  const normalizedSlash = trimmed.replace(/\\/g, '/');

  // 1. Local relative/workspace media paths (`../../../../media/<ref>.<ext>` or `media/<ref>.<ext>`)
  if (normalizedSlash.includes('/')) {
    if (normalizedSlash.includes('media/drafts/')) {
      return { kind: 'unresolved-local-path', localPath: trimmed };
    }
    const mediaIdx = normalizedSlash.lastIndexOf('media/');
    if (mediaIdx !== -1) {
      const relFromMedia = normalizedSlash.slice(mediaIdx + 'media/'.length);
      const targetStem = relFromMedia.replace(/\.[^./]+$/, '');
      if (targetStem && !targetStem.includes('/')) {
        const companionPath = path.join(mediaDir, `${targetStem}.yaml`);
        if (fs.existsSync(companionPath)) {
          try {
            const doc = yaml.load(fs.readFileSync(companionPath, 'utf8')) as Record<
              string,
              unknown
            > | null;
            const sk = doc ? storageKeyFromMediaMeta(doc) : null;
            if (sk) {
              const recId = isCanonicalUlid(doc?.id) ? doc.id.trim().toUpperCase() : undefined;
              return {
                kind: 'resolved',
                canonicalUrl: `${MEDIA_FILE_ROUTE_PREFIX}${sk}`,
                storageKey: sk,
                recordId: recId,
                via: 'local-path',
              };
            }
          } catch {
            // Fall through to mirror index lookup
          }
        }
        const mirrorIndex = collectLocalMirrorIndex(mediaDir, cache);
        const matches: Array<{ storageKey: string; mediaId: string }> = [];
        for (const entry of mirrorIndex.values()) {
          if (
            entry.localPath === `media/${relFromMedia}` ||
            storageKeyToMarkdownRef(entry.storageKey) === targetStem
          ) {
            matches.push({ storageKey: entry.storageKey, mediaId: entry.mediaId });
          }
        }
        if (matches.length === 1) {
          const m = matches[0]!;
          return {
            kind: 'resolved',
            canonicalUrl: `${MEDIA_FILE_ROUTE_PREFIX}${m.storageKey}`,
            storageKey: m.storageKey,
            recordId: m.mediaId || undefined,
            via: 'local-path',
          };
        }
      }
    }
    return { kind: 'unresolved-local-path', localPath: trimmed };
  }

  // 2. Bare 26-char ULID (D1 record id or storageKey prefix)
  if (!CANONICAL_ULID_REGEX.test(trimmed)) {
    return { kind: 'unchanged' };
  }
  const ulid = trimmed.toUpperCase();

  // 2a. Companion YAML mirror evidence
  const candidate = collectLocalMediaMirrorCandidates(mediaDir).get(ulid);
  if (candidate?.storageKey) {
    return {
      kind: 'resolved',
      canonicalUrl: `${MEDIA_FILE_ROUTE_PREFIX}${candidate.storageKey}`,
      storageKey: candidate.storageKey,
      recordId: candidate.mediaId,
      via: 'companion',
    };
  }

  // 2b. Snapshot media evidence (`snapshot_media`, site-wide)
  if (!cache) {
    return { kind: 'unresolved-ulid', ulid, hasSnapshot: false };
  }
  const latestMeta = cache.getLatestSnapshotMeta();
  const directRecord = cache.getSnapshotMediaById(ulid);
  const stemMatches = cache
    .findSnapshotMediaByStorageKeyPrefix(ulid)
    .filter((rec) => extractRawFirstDotSegmentUpper(rec.storageKey) === ulid);

  const matchesById = new Map<string, { mediaId: string; storageKey: string }>();
  if (directRecord?.storageKey) {
    matchesById.set(directRecord.mediaId, {
      mediaId: directRecord.mediaId,
      storageKey: directRecord.storageKey,
    });
  }
  for (const rec of stemMatches) {
    if (rec.storageKey) {
      matchesById.set(rec.mediaId, { mediaId: rec.mediaId, storageKey: rec.storageKey });
    }
  }

  if (matchesById.size > 1) {
    return {
      kind: 'ambiguous',
      matchingMediaIds: Array.from(matchesById.keys()),
      ulid,
    };
  }

  const single = Array.from(matchesById.values())[0];
  if (single) {
    if (latestMeta && isSnapshotStale(latestMeta.capturedAt)) {
      return {
        kind: 'stale-snapshot',
        recordId: single.mediaId,
        storageKey: single.storageKey,
      };
    }
    return {
      kind: 'resolved',
      canonicalUrl: `${MEDIA_FILE_ROUTE_PREFIX}${single.storageKey}`,
      storageKey: single.storageKey,
      recordId: single.mediaId,
      via: 'snapshot',
    };
  }

  return {
    kind: 'unresolved-ulid',
    ulid,
    hasSnapshot: Boolean(latestMeta),
  };
}
