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
import { extractUlidFromFilename, storageKeyToMarkdownRef } from '../utils/naming.js';
import { extractMediaUlid } from '../client/mapper.js';
import { toRootRelativeMediaUrl } from '../client/media.js';
import { probeLocalImageFile } from './preflight/image_probe.js';
import {
  stripCodeBlocks,
  inspectOpaqueBlockChanges,
  detectUnsupportedMarkdownSyntax,
  detectCodeFenceIssues,
} from '../client/portable-text.js';
import {
  sanitizeTitleForFilename,
  type Frontmatter,
  type ParsedMarkdown,
} from '../utils/frontmatter.js';
import { storageKeyFromMirrorRef } from '../utils/media-body-refs.js';
import { MEDIA_FILE_ROUTE_PREFIX } from '../utils/media-refs.js';
import { isLegacyCompanionName, storageKeyFromMediaMeta } from '../utils/media-companion.js';
import { toMediaRecordId, toStorageKey } from '../utils/media-id.js';
import type { MediaRecordId, StorageKey } from '../utils/media-id.js';
import { CANONICAL_ULID_REGEX, CANONICAL_ULID_EXACT_REGEX } from '../utils/ulid.js';
import {
  findClosestTaxonomySuggestions,
  getLocalTaxonomiesSummary,
  type LocalTaxonomiesSummary,
} from './taxonomies.js';
import type { CacheDatabase } from '../db/cache.js';

export interface PreflightOptions {
  allowPublish?: boolean;
  allowModifiedOpaqueBlocks?: boolean;
  knownTaxonomies?: Record<string, string[]>;
  baseMarkdown?: string;
  previousStatus?: 'draft' | 'published';
  workspaceRoot?: string;
  cache?: CacheDatabase;
}

export interface PromotedMediaMatch {
  mediaId: MediaRecordId;
  storageKey: StorageKey;
  url: string;
  promotedRelPath: string;
}

export interface DraftImageReference {
  /** Exact standalone Markdown line matched in body */
  line: string;
  /** Alt text inside `![alt](...)` */
  alt: string;
  /** Raw path string written in Markdown `![alt](rawPath)` */
  rawPath: string;
  /** Basename of the draft image file under `media/drafts/` */
  filename: string;
  /** Resolved absolute path on disk (when `workspaceRoot` is known) */
  resolvedAbsPath: string;
  /**
   * Present when `media/drafts/<filename>` was already promoted to `media/<markdownRef>`
   * by an earlier article push (P1 shared draft image reuse across articles).
   */
  alreadyPromoted?: PromotedMediaMatch;
}

export interface PreflightResult {
  valid: boolean;
  cleanedBody: string;
  frontmatter: Frontmatter;
  errors: PreflightError[];
  warnings: string[];
  /** G11: Validated standalone local draft images queued for automatic upload on push */
  draftImages: DraftImageReference[];
}

export interface PreflightError {
  code: string;
  message: string;
  suggestion?: string;
}

const CONFLICT_MARKER_REGEX = /^<{7}\s|^={7}$|^>{7}\s/m;
const OPAQUE_FENCE_LINE_REGEX = /^<!--ec:block .+ -->$/;
const STANDALONE_IMAGE_LINE_REGEX = /^!\[([^\]]*)\]\(([^)]+)\)$/;
const REMOTE_OR_DATA_URL_REGEX = /^(?:https?:\/\/|data:|\/_emdash\/api\/media\/file\/)/i;
const ANY_LOCAL_IMAGE_REGEX =
  /!\[([^\]]*)\]\((?!https?:\/\/|data:|\/_emdash\/api\/media\/file\/)([^)]+)\)/g;

export interface ResolvedDraftPathInfo {
  isInsideDraftsDir: boolean;
  isInsideMediaDir: boolean;
  candidateAbs: string;
  filename: string;
}

export function resolveDraftImagePath(
  articleFilePath: string,
  rawImagePath: string,
  workspaceRoot?: string,
): ResolvedDraftPathInfo {
  const root = workspaceRoot ? path.resolve(workspaceRoot) : '/__emit_virtual_workspace__';
  const articleAbs = path.isAbsolute(articleFilePath)
    ? articleFilePath
    : path.resolve(root, articleFilePath);
  const articleDir = path.dirname(articleAbs);
  const trimmed = rawImagePath.trim();

  if (path.isAbsolute(trimmed)) {
    return {
      isInsideDraftsDir: false,
      isInsideMediaDir: false,
      candidateAbs: trimmed,
      filename: path.basename(trimmed),
    };
  }

  const normalized = trimmed.replace(/\\/g, '/');
  // A depth-free `media/...` reference is workspace-relative by contract. Anything carrying leading `../` /
  // `./` is spelled from the article's own directory — which is how an article references its own mirror so a
  // preview resolves it — and resolves against that article's directory instead.
  const isWorkspaceRelative = !/^(?:\.\.\/|\.\.\\|\.\/|\.\\)/.test(normalized);
  const candidateAbs = isWorkspaceRelative
    ? path.resolve(root, normalized)
    : path.resolve(articleDir, normalized);

  const draftsDirAbs = path.resolve(root, 'media', 'drafts');
  const mediaDirAbs = path.resolve(root, 'media');
  const isInsideDraftsDir =
    path.dirname(candidateAbs) === draftsDirAbs && path.basename(candidateAbs).length > 0;
  const isInsideMediaDir =
    candidateAbs.startsWith(mediaDirAbs + path.sep) && path.basename(candidateAbs).length > 0;

  return {
    isInsideDraftsDir,
    isInsideMediaDir,
    candidateAbs,
    filename: path.basename(candidateAbs),
  };
}

/**
 * Searches `media_state` and `media/*.yaml` to see whether a draft image filename — or a direct reference to
 * an already-promoted mirror under `media/` — has been promoted by a previous push (P1 shared draft image
 * reuse across multiple articles).
 *
 * Mirrors are named after the storageKey, so a name can no longer be derived from the referenced filename:
 * the match is made against what Emit has actually recorded. A reference may therefore hit a mirror by its
 * exact on-disk basename (`media/<markdownRef>.<ext>`), by the original upload filename stored in the
 * companion's `filename:` field, or, for a workspace still holding legacy `<yyyyMMdd>_<id>-<name>` names, by
 * the sanitized name suffix or the media record id embedded in that stem.
 */
function findAlreadyPromotedMedia(
  filename: string,
  workspaceRoot: string,
  cache?: CacheDatabase,
): PromotedMediaMatch | null {
  const ext = path.extname(filename);
  const baseWithoutExt = path.basename(filename, ext);
  const sanitizedTarget = `${sanitizeTitleForFilename(baseWithoutExt)}${ext}`.toLowerCase();
  const lowerFilename = filename.toLowerCase();
  const directUlidMatch = filename.replace(/^\d{8}_/, '').match(/^([0-9A-HJ-NP-Z]{26})-/i);
  const directUlid = directUlidMatch ? directUlidMatch[1].toUpperCase() : null;

  /** Strips the legacy `<yyyyMMdd>_<ulid>-` prefix; a storageKey-named stem is returned untouched. */
  const nameSuffixOf = (name: string): string =>
    name.replace(/^(?:\d{8}_)?[0-9A-HJ-NP-Z]{26}-/i, '').toLowerCase();

  // 1. Check media_state records first
  if (cache) {
    const states = cache.listMediaStates();
    for (const st of states) {
      if (st.status !== 'ready' && st.status !== 'uploaded') continue;
      if (!st.mediaId || !st.storageKey || !st.url) continue;

      if (directUlid && st.mediaId.toUpperCase() === directUlid) {
        return {
          mediaId: st.mediaId,
          storageKey: st.storageKey,
          url: st.url,
          promotedRelPath: st.workspacePath || `media/${filename}`,
        };
      }

      if (st.workspacePath) {
        const promotedBase = path.basename(st.workspacePath);
        const suffix = nameSuffixOf(promotedBase);
        if (
          promotedBase.toLowerCase() === lowerFilename ||
          suffix === sanitizedTarget ||
          suffix === lowerFilename
        ) {
          return {
            mediaId: st.mediaId,
            storageKey: st.storageKey,
            url: st.url,
            promotedRelPath: st.workspacePath,
          };
        }
      }
    }
  }

  // 2. Scan companion YAML files in media/
  const mediaDir = path.join(workspaceRoot, 'media');
  if (!fs.existsSync(mediaDir)) return null;

  const files = fs.readdirSync(mediaDir);
  for (const file of files) {
    if (!file.endsWith('.yaml')) continue;
    if (isLegacyCompanionName(file)) continue;
    if (directUlid && !file.toUpperCase().includes(directUlid)) continue;

    try {
      const meta = yaml.load(fs.readFileSync(path.join(mediaDir, file), 'utf8')) as Record<
        string,
        unknown
      > | null;
      if (!meta || typeof meta.id !== 'string') continue;
      const metaFilename = typeof meta.filename === 'string' ? meta.filename : '';
      const stem = file.replace(/\.yaml$/, '');
      const fileSuffix = nameSuffixOf(stem);
      const matchesFilename =
        (directUlid !== null && meta.id.toUpperCase() === directUlid) ||
        stem.toLowerCase() === lowerFilename ||
        metaFilename === filename ||
        metaFilename.toLowerCase() === lowerFilename ||
        `${fileSuffix}${ext.toLowerCase()}` === sanitizedTarget;

      if (!matchesFilename) continue;

      const storageKey = typeof meta.storageKey === 'string' ? meta.storageKey : '';
      const rawUrl = typeof meta.url === 'string' ? meta.url : '';
      const canonicalUrl = rawUrl
        ? toRootRelativeMediaUrl(rawUrl, storageKey, 'https://example.com')
        : storageKey
          ? `${MEDIA_FILE_ROUTE_PREFIX}${storageKey}`
          : '';
      if (!canonicalUrl) continue;

      const mediaId = toMediaRecordId(meta.id);
      const targetKey = toStorageKey(storageKey || path.basename(canonicalUrl));
      if (!mediaId || !targetKey) continue;

      const binaryName = `${file.replace(/\.yaml$/, '')}${ext || path.extname(metaFilename) || '.jpg'}`;
      return {
        mediaId,
        storageKey: targetKey,
        url: canonicalUrl,
        promotedRelPath: path.posix.join('media', binaryName),
      };
    } catch {
      // Ignore unreadable YAML
    }
  }

  return null;
}

/**
 * Collects every storageKey Emit has confirmed for this workspace — the `media_state` index plus each
 * `media/*.yaml` companion — so a body reference can be resolved against recorded metadata instead of by
 * guessing a filename. `legacy_*` residue is skipped because it backs no real record.
 */
function confirmedStorageKeys(options?: PreflightOptions): Set<string> {
  const keys = new Set<string>();
  if (options?.cache) {
    for (const state of options.cache.listMediaStates()) {
      if (state.storageKey) keys.add(state.storageKey);
    }
  }
  if (!options?.workspaceRoot) return keys;

  const mediaDir = path.join(options.workspaceRoot, 'media');
  if (!fs.existsSync(mediaDir)) return keys;
  for (const file of fs.readdirSync(mediaDir)) {
    if (!file.endsWith('.yaml') || isLegacyCompanionName(file)) continue;
    try {
      const meta = yaml.load(fs.readFileSync(path.join(mediaDir, file), 'utf8')) as Record<
        string,
        unknown
      > | null;
      if (!meta) continue;
      const key = storageKeyFromMediaMeta(meta);
      if (key) keys.add(key);
    } catch {
      // Ignore unreadable YAML
    }
  }
  return keys;
}

/**
 * Resolves a body reference that names a storageKey outright (`media/<storageKey>`) to the promoted asset
 * Emit already mirrors. The key is confirmed against recorded metadata — `media_state` or a companion YAML —
 * so an unmirrored key stays unresolved and still reaches the push guards. A media record id is attached when
 * a source records one, which lets push verify the remote record before baking the URL into the body.
 */
function findPromotedMediaByStorageKey(
  storageKey: string,
  options?: PreflightOptions,
): PromotedMediaMatch | null {
  if (!options?.workspaceRoot) return null;

  const state = options.cache?.getMediaStateByStorageKey(storageKey);
  if (state && state.mediaId && state.url) {
    return {
      mediaId: state.mediaId,
      storageKey: state.storageKey,
      url: state.url,
      promotedRelPath: state.markdownRef || state.workspacePath || `media/${storageKey}`,
    };
  }

  const stem = storageKeyToMarkdownRef(storageKey);
  if (!stem) return null;
  const companionPath = path.join(options.workspaceRoot, 'media', `${stem}.yaml`);
  if (!fs.existsSync(companionPath)) return null;

  try {
    const meta = yaml.load(fs.readFileSync(companionPath, 'utf8')) as Record<
      string,
      unknown
    > | null;
    if (!meta || typeof meta.id !== 'string') return null;
    const mediaId = toMediaRecordId(meta.id);
    if (!mediaId) return null;
    const companionKey = storageKeyFromMediaMeta(meta) || storageKey;
    const validKey = toStorageKey(companionKey);
    if (!validKey) return null;
    return {
      mediaId,
      storageKey: validKey,
      url: `${MEDIA_FILE_ROUTE_PREFIX}${companionKey}`,
      promotedRelPath: `media/${stem}`,
    };
  } catch {
    return null;
  }
}

/**
 * Runs Preflight Guards G2 through G11 against the article to prevent AI misbehavior.
 * (G1 is enforced at the MCP / CLI invocation layer).
 */
export function runPreflightChecks(
  filePath: string,
  parsed: ParsedMarkdown,
  options?: PreflightOptions,
): PreflightResult {
  const errors: PreflightError[] = [];
  const warnings: string[] = [];
  const draftImages: DraftImageReference[] = [];
  let cleanedBody = parsed.body;
  const { frontmatter } = parsed;

  // G2: ID (ULID) immutability check
  const filename = path.basename(filePath);
  const filenameId = extractUlidFromFilename(filename);
  if (filenameId) {
    if (filenameId !== frontmatter.id) {
      errors.push({
        code: 'ID_MISMATCH_ERROR',
        message: `ID in frontmatter ('${frontmatter.id}') does not match ULID in filename ('${filenameId}').`,
        suggestion:
          'Do not rename files manually with "mv". Update the slug or title in frontmatter, and Emit will rename the file automatically on push.',
      });
    }
  }

  // G3: Unintended publish check
  const prevStatus = options?.previousStatus ?? 'draft';
  if (prevStatus === 'draft' && frontmatter.status === 'published' && !options?.allowPublish) {
    errors.push({
      code: 'UNINTENDED_PUBLISH_GUARD',
      message:
        'Article status was changed from draft to published, but allowPublish: true was not provided.',
      suggestion:
        'To publish the article live, re-run with --allow-publish (or allowPublish: true in MCP). Otherwise, keep status as draft.',
    });
  }

  // G4: Taxonomy hallucination check
  if (options?.knownTaxonomies && frontmatter.taxonomies) {
    let summary: LocalTaxonomiesSummary | null = null;
    if (options.workspaceRoot) {
      try {
        summary = getLocalTaxonomiesSummary(options.workspaceRoot);
      } catch {
        summary = null;
      }
    }

    for (const [taxName, terms] of Object.entries(frontmatter.taxonomies)) {
      const allowed = options.knownTaxonomies[taxName];
      if (allowed && Array.isArray(terms)) {
        const allowedSet = new Set(allowed);
        for (const term of terms) {
          if (!allowedSet.has(term)) {
            // Term IDs are canonical 26-char ULIDs: uppercase Crockford base32 (excludes I, L, O, U).
            // Restricting to that alphabet prevents 26-character slugs from being mislabeled as IDs.
            const isTermId = CANONICAL_ULID_EXACT_REGEX.test(term);
            const staleNote = isTermId
              ? ' (term ID was not found in local definitions and may be stale or deleted)'
              : '';

            const taxItems = summary
              ? taxName === 'categories'
                ? summary.categories
                : taxName === 'tags'
                  ? summary.tags
                  : []
              : [];

            let suggestion: string;
            if (taxItems.length > 0) {
              const suggestions = findClosestTaxonomySuggestions(term, taxItems, 3);
              const formattedList = suggestions.map((s) => `  - ${s}`).join('\n');
              suggestion = `Did you mean:\n${formattedList}\n\nRun "emit pull-taxonomies" / sync_pull_taxonomies to refresh, or create it with "emit new-term" / sync_new_term first.`;
            } else {
              const allowedPreview = allowed.slice(0, 20).join(', ');
              const moreSuffix = allowed.length > 20 ? ' ...' : '';
              suggestion = `Use one of the allowed ${taxName}: [${allowedPreview}${moreSuffix}], run "emit pull-taxonomies" / sync_pull_taxonomies to refresh, or create it with "emit new-term" / sync_new_term first.`;
            }

            errors.push({
              code: 'INVALID_TAXONOMY_ERROR',
              message: `Unknown ${taxName} term: '${term}'${staleNote}.`,
              suggestion,
            });
          }
        }
      }
    }
  }

  // G5 & G11: Local image path inspection & offline draft media auto-upload resolution
  // Code blocks and opaque fences (<!--ec:block ... -->) are excluded from scanning.
  const bodyWithoutCode = stripCodeBlocks(cleanedBody);
  const bodyLines = bodyWithoutCode.split('\n');
  for (const rawLine of bodyLines) {
    const trimmedLine = rawLine.replace(/\r$/, '').trim();
    if (!trimmedLine) continue;

    // Opaque fences are managed by G9 and must never be touched by image replacement
    if (OPAQUE_FENCE_LINE_REGEX.test(trimmedLine)) {
      continue;
    }

    const standaloneMatch = trimmedLine.match(STANDALONE_IMAGE_LINE_REGEX);
    if (standaloneMatch) {
      const alt = standaloneMatch[1];
      const rawPath = standaloneMatch[2].trim();

      if (REMOTE_OR_DATA_URL_REGEX.test(rawPath)) {
        continue;
      }

      const resolved = resolveDraftImagePath(filePath, rawPath, options?.workspaceRoot);
      if (!resolved.isInsideDraftsDir) {
        // Also allow reusing an already-promoted file directly under media/<markdownRef>
        if (resolved.isInsideMediaDir && options?.workspaceRoot) {
          const promotedMatch = findAlreadyPromotedMedia(
            resolved.filename,
            options.workspaceRoot,
            options.cache,
          );
          if (promotedMatch) {
            draftImages.push({
              line: trimmedLine,
              alt,
              rawPath: standaloneMatch[2],
              filename: resolved.filename,
              resolvedAbsPath: resolved.candidateAbs,
              alreadyPromoted: promotedMatch,
            });
            continue;
          }

          // A workspace that spells a mirrored image as `../../media/<storageKey>` references the storageKey
          // outright rather than a companion stem, so name matching above cannot resolve it. Recover the key
          // from recorded metadata and queue it as a reuse: push rewrites the line to the canonical route
          // without ever re-uploading, and an unmirrored key still falls through to LOCAL_IMAGE_DETECTED.
          const directKey = storageKeyFromMirrorRef(rawPath, confirmedStorageKeys(options));
          if (directKey) {
            const promotedByStorageKey = findPromotedMediaByStorageKey(directKey, options);
            if (promotedByStorageKey) {
              draftImages.push({
                line: trimmedLine,
                alt,
                rawPath: standaloneMatch[2],
                filename: resolved.filename,
                resolvedAbsPath: resolved.candidateAbs,
                alreadyPromoted: promotedByStorageKey,
              });
              continue;
            }
          }
        }

        errors.push({
          code: 'LOCAL_IMAGE_DETECTED',
          message: `Local image path detected in markdown body: '${trimmedLine}'. Only images placed directly under "media/drafts/" can be automatically uploaded.`,
          suggestion:
            'Place the image in "media/drafts/<filename>" and reference it on a standalone line (e.g. ![alt](../../../../media/drafts/<filename>)), or upload first using EmDash MCP "media_upload" and replace with /_emdash/api/media/file/<storageKey>. If a media asset is already mirrored in this workspace, look it up with "emit media-search <keyword>" (or MCP "sync_media_search") and replace the local path with /_emdash/api/media/file/<storageKey> instead of re-uploading. Filename/alt lookup resolves only assets Emit already mirrored (media_state plus media/*.yaml); a remote-only asset must be uploaded via the official EmDash MCP or placed in media/drafts/.',
        });
        continue;
      }

      // G11: Standalone image referencing media/drafts/<filename>
      if (options?.workspaceRoot) {
        if (!fs.existsSync(resolved.candidateAbs)) {
          // P1: Check whether an earlier article push already promoted this draft image into media/
          const promotedMatch = findAlreadyPromotedMedia(
            resolved.filename,
            options.workspaceRoot,
            options.cache,
          );
          if (promotedMatch) {
            draftImages.push({
              line: trimmedLine,
              alt,
              rawPath: standaloneMatch[2],
              filename: resolved.filename,
              resolvedAbsPath: resolved.candidateAbs,
              alreadyPromoted: promotedMatch,
            });
            continue;
          }

          errors.push({
            code: 'MISSING_LOCAL_IMAGE_FILE',
            message: `Draft image file not found on disk: '${rawPath}' (resolved to '${resolved.candidateAbs}', and no promoted asset matching '${resolved.filename}' was found in media/).`,
            suggestion: `Place "${resolved.filename}" inside "media/drafts/", or if it was already promoted, look up its "media/<storageKey>.<ext>" mirror with "emit media-search <keyword>" (or MCP "sync_media_search") and replace the local path with /_emdash/api/media/file/<storageKey> instead of re-uploading. Filename/alt lookup resolves only assets Emit already mirrored (media_state plus media/*.yaml); a remote-only asset must be uploaded via the official EmDash MCP or placed in media/drafts/.`,
          });
          continue;
        }

        const probe = probeLocalImageFile(resolved.candidateAbs, resolved.filename);
        if (!probe.ok) {
          if (probe.failure.code === 'MISSING_LOCAL_IMAGE_FILE') {
            errors.push({
              code: 'MISSING_LOCAL_IMAGE_FILE',
              message: `Draft image path is not a regular file: '${rawPath}'.`,
              suggestion: `Ensure "${resolved.filename}" is a valid image file inside "media/drafts/".`,
            });
          } else if (probe.failure.code === 'INVALID_LOCAL_IMAGE_TYPE') {
            errors.push({
              code: 'INVALID_LOCAL_IMAGE_TYPE',
              message: `Unsupported image file extension for draft image: '${resolved.filename}'.`,
              suggestion:
                'Use a supported image format (.jpg, .jpeg, .png, .webp, .gif, .avif, .svg).',
            });
          } else {
            errors.push({
              code: 'LOCAL_IMAGE_SIZE_EXCEEDED',
              message: `Draft image '${resolved.filename}' (${probe.failure.sizeBytes} bytes) exceeds the maximum allowed upload size of ${probe.failure.maxBytes} bytes (50 MiB).`,
              suggestion: 'Compress or resize the image below 50 MiB before pushing.',
            });
          }
          continue;
        }
      }

      draftImages.push({
        line: trimmedLine,
        alt,
        rawPath: standaloneMatch[2],
        filename: resolved.filename,
        resolvedAbsPath: resolved.candidateAbs,
      });
      continue;
    }

    // Non-standalone line: check if any inline local image is embedded within paragraph text
    const inlineMatches = [...rawLine.matchAll(ANY_LOCAL_IMAGE_REGEX)];
    for (const match of inlineMatches) {
      const fullImgSyntax = match[0];
      const rawPath = match[2].trim();
      const resolved = resolveDraftImagePath(filePath, rawPath, options?.workspaceRoot);

      if (resolved.isInsideDraftsDir || resolved.isInsideMediaDir) {
        errors.push({
          code: 'INLINE_LOCAL_IMAGE_NOT_SUPPORTED',
          message: `Inline local image detected inside paragraph: '${fullImgSyntax}'. EmDash Portable Text only supports block-level standalone images for automatic sync.`,
          suggestion:
            'Move the image onto its own standalone line at the beginning of the line (e.g. ![alt](../../../../media/drafts/<filename>)).',
        });
      } else {
        errors.push({
          code: 'LOCAL_IMAGE_DETECTED',
          message: `Local image path detected in markdown body: '${fullImgSyntax}'.`,
          suggestion:
            'Upload the image first using emdash official MCP "media_upload", and replace the local path with the returned remote URL (e.g. /_emdash/api/media/file/<storageKey>), or place it in "media/drafts/" on a standalone line. If a media asset is already mirrored in this workspace, look it up with "emit media-search <keyword>" (or MCP "sync_media_search") and replace the local path with /_emdash/api/media/file/<storageKey> instead of re-uploading. Filename/alt lookup resolves only assets Emit already mirrored (media_state plus media/*.yaml); a remote-only asset must be uploaded via the official EmDash MCP or placed in media/drafts/.',
        });
      }
    }
  }

  // G10: featuredImage must reference a canonical 26-character media ULID, a local draft image, or null.
  // A root-relative or absolute media URL that unambiguously contains a media ULID is
  // accepted with a warning, because Emit resolves it to the canonical ULID on push.
  if (frontmatter.featuredImage !== undefined && frontmatter.featuredImage !== null) {
    const rawFeaturedImage = frontmatter.featuredImage.trim();
    if (!CANONICAL_ULID_REGEX.test(rawFeaturedImage)) {
      const resolved = extractMediaUlid(rawFeaturedImage);
      if (resolved) {
        warnings.push(
          `featuredImage '${rawFeaturedImage}' was resolved to the canonical media ULID '${resolved}'. Prefer writing the bare 26-character ULID in frontmatter.`,
        );
      } else {
        const resolvedPath = resolveDraftImagePath(
          filePath,
          rawFeaturedImage,
          options?.workspaceRoot,
        );

        if (resolvedPath.isInsideDraftsDir || resolvedPath.isInsideMediaDir) {
          if (options?.workspaceRoot) {
            // Check if this image was already scanned from body (R2 dedup)
            const existingDraft = draftImages.find(
              (d) => d.resolvedAbsPath === resolvedPath.candidateAbs,
            );
            if (!existingDraft) {
              if (resolvedPath.isInsideDraftsDir) {
                if (!fs.existsSync(resolvedPath.candidateAbs)) {
                  const promotedMatch = findAlreadyPromotedMedia(
                    resolvedPath.filename,
                    options.workspaceRoot,
                    options.cache,
                  );
                  if (promotedMatch) {
                    draftImages.push({
                      line: `featuredImage: ${rawFeaturedImage}`,
                      alt: 'featured image',
                      rawPath: rawFeaturedImage,
                      filename: resolvedPath.filename,
                      resolvedAbsPath: resolvedPath.candidateAbs,
                      alreadyPromoted: promotedMatch,
                    });
                  } else {
                    errors.push({
                      code: 'MISSING_LOCAL_IMAGE_FILE',
                      message: `Draft image file specified in featuredImage not found on disk: '${rawFeaturedImage}' (resolved to '${resolvedPath.candidateAbs}', and no promoted asset matching '${resolvedPath.filename}' was found in media/).`,
                      suggestion: `Place "${resolvedPath.filename}" inside "media/drafts/", or if it was already promoted, look for a mirror in "media/".`,
                    });
                  }
                } else {
                  const probe = probeLocalImageFile(
                    resolvedPath.candidateAbs,
                    resolvedPath.filename,
                  );
                  if (!probe.ok) {
                    if (probe.failure.code === 'MISSING_LOCAL_IMAGE_FILE') {
                      errors.push({
                        code: 'MISSING_LOCAL_IMAGE_FILE',
                        message: `Draft image path specified in featuredImage is not a regular file: '${rawFeaturedImage}'.`,
                        suggestion: `Ensure "${resolvedPath.filename}" is a valid image file inside "media/drafts/".`,
                      });
                    } else if (probe.failure.code === 'INVALID_LOCAL_IMAGE_TYPE') {
                      errors.push({
                        code: 'INVALID_LOCAL_IMAGE_TYPE',
                        message: `Unsupported image file extension for featuredImage: '${resolvedPath.filename}'.`,
                        suggestion:
                          'Use a supported image format (.jpg, .jpeg, .png, .webp, .gif, .avif, .svg).',
                      });
                    } else {
                      errors.push({
                        code: 'LOCAL_IMAGE_SIZE_EXCEEDED',
                        message: `Draft image specified in featuredImage exceeds the 50 MiB limit: '${resolvedPath.filename}' (${probe.failure.sizeBytes} bytes).`,
                        suggestion: 'Compress or resize the image before pushing.',
                      });
                    }
                  } else {
                    draftImages.push({
                      line: `featuredImage: ${rawFeaturedImage}`,
                      alt: 'featured image',
                      rawPath: rawFeaturedImage,
                      filename: resolvedPath.filename,
                      resolvedAbsPath: resolvedPath.candidateAbs,
                    });
                  }
                }
              } else if (resolvedPath.isInsideMediaDir) {
                // Already-promoted mirror lookup (R3: two-stage lookup)
                let promotedMatch = findAlreadyPromotedMedia(
                  resolvedPath.filename,
                  options.workspaceRoot,
                  options.cache,
                );
                if (!promotedMatch) {
                  const directKey = storageKeyFromMirrorRef(
                    rawFeaturedImage,
                    confirmedStorageKeys(options),
                  );
                  if (directKey) {
                    promotedMatch = findPromotedMediaByStorageKey(directKey, options);
                  }
                }

                if (promotedMatch) {
                  draftImages.push({
                    line: `featuredImage: ${rawFeaturedImage}`,
                    alt: 'featured image',
                    rawPath: rawFeaturedImage,
                    filename: resolvedPath.filename,
                    resolvedAbsPath: resolvedPath.candidateAbs,
                    alreadyPromoted: promotedMatch,
                  });
                } else {
                  errors.push({
                    code: 'MISSING_LOCAL_IMAGE_FILE',
                    message: `Mirrored media asset specified in featuredImage not found: '${rawFeaturedImage}' (no promoted asset matching '${resolvedPath.filename}' was found in media/ or recorded metadata).`,
                    suggestion:
                      'Ensure the image is mirrored under media/ or run "emit pull-media".',
                  });
                }
              }
            }
          }
        } else {
          errors.push({
            code: 'INVALID_FEATURED_IMAGE',
            message: `Invalid featuredImage in frontmatter: '${frontmatter.featuredImage}'. It must be a valid 26-character Crockford media ULID, a local draft image path inside "media/drafts/", or null.`,
            suggestion:
              'Place the image in "media/drafts/<filename>" (e.g. ../../../../media/drafts/eyecatch.jpg), or upload first using EmDash Admin or MCP "media_upload" and specify the returned 26-character ULID. To remove the featured image, set featuredImage: null. Local file paths outside "media/" are never allowed.',
          });
        }
      }
    }
  }

  // G6: Unresolved conflict markers check
  if (CONFLICT_MARKER_REGEX.test(cleanedBody)) {
    errors.push({
      code: 'UNRESOLVED_CONFLICT_MARKERS',
      message:
        'Unresolved 3-Way Merge conflict markers (<<<<<<<, =======, >>>>>>>) found in markdown body.',
      suggestion:
        'Resolve all conflicting regions in the body and remove the conflict markers before pushing.',
    });
  }

  // G24: Reserved keys inside frontmatter.fields are rejected
  if (frontmatter.fields) {
    const reservedFieldKeys = new Set([
      'title',
      'content',
      'body',
      'featured_image',
      'featuredImage',
    ]);
    const offending = Object.keys(frontmatter.fields).filter((k) => reservedFieldKeys.has(k));
    if (offending.length > 0) {
      errors.push({
        code: 'RESERVED_CUSTOM_FIELD_KEY',
        message: `Reserved key(s) found inside frontmatter.fields: ${offending.join(', ')}.`,
        suggestion:
          'Remove reserved keys (title, content, body, featured_image, featuredImage) from frontmatter.fields and edit the top-level frontmatter field or Markdown body instead.',
      });
    }
  }

  // G7: Title duplication check (auto-trim)
  // If the body starts with an H1/H2 that duplicates frontmatter.title, trim it safely.
  const trimmedBody = cleanedBody.trimStart();
  const titleHeadingRegex = /^(?:#|##)\s+(.+)$/m;
  const headingMatch = trimmedBody.match(titleHeadingRegex);
  if (headingMatch && trimmedBody.startsWith(headingMatch[0])) {
    const headingText = headingMatch[1].trim().toLowerCase();
    const titleText = frontmatter.title.trim().toLowerCase();
    if (headingText === titleText) {
      warnings.push(
        `Duplicate top-level heading matching title ('${headingMatch[0]}') was automatically trimmed from body.`,
      );
      // Remove the top heading line and following empty line
      cleanedBody = trimmedBody.slice(headingMatch[0].length).replace(/^\r?\n/, '');
    }
  }

  // G9: Opaque fence tampered check (3-class classification)
  if (options?.baseMarkdown) {
    const inspection = inspectOpaqueBlockChanges(options.baseMarkdown, cleanedBody);

    if (inspection.tampered.length > 0) {
      const reasons = inspection.tampered.map((t) => t.reason).join(' ');
      if (options.allowModifiedOpaqueBlocks) {
        warnings.push(
          `Bypassed Guard G9 (--allow-modified-opaque-blocks) for ${inspection.tampered.length} <!--ec:block ... --> opaque block(s): ${reasons}`,
        );
      } else {
        errors.push({
          code: 'MODIFIED_OPAQUE_BLOCK',
          message: `One or more <!--ec:block ... --> opaque custom block fences were tampered with or contain invalid references: ${reasons}`,
          suggestion:
            'Only safe image attributes (alignment, displayWidth, displayHeight, caption, title, alt), block removal, and reordering are allowed by default. Restore structural keys (_key, asset, etc.) or pass --allow-modified-opaque-blocks (allowModifiedOpaqueBlocks: true) to bypass.',
        });
      }
    }

    if (inspection.removedCount > 0) {
      warnings.push(
        `Removed ${inspection.removedCount} <!--ec:block ... --> opaque block(s) from body.`,
      );
    }

    if (inspection.reorderedCount > 0) {
      warnings.push(
        `Reordered ${inspection.reorderedCount} <!--ec:block ... --> opaque block(s) in body.`,
      );
    }

    if (inspection.safeImageEdits.length > 0) {
      const editedKeys = Array.from(
        new Set(inspection.safeImageEdits.flatMap((e) => e.changedKeys)),
      ).join(', ');
      warnings.push(
        `Updated safe image attributes (${editedKeys}) on ${inspection.safeImageEdits.length} <!--ec:block ... --> block(s).`,
      );
    }

    if (inspection.safeGalleryEdits && inspection.safeGalleryEdits.length > 0) {
      const totalAdded = inspection.safeGalleryEdits.reduce((sum, e) => sum + e.addedCount, 0);
      const totalRemoved = inspection.safeGalleryEdits.reduce((sum, e) => sum + e.removedCount, 0);
      const types = Array.from(new Set(inspection.safeGalleryEdits.map((e) => e.blockType))).join(
        '/',
      );
      warnings.push(
        `Updated ${types} images (+${totalAdded}/-${totalRemoved} image(s)) on ${inspection.safeGalleryEdits.length} <!--ec:block ... --> block(s).`,
      );
    }

    if (inspection.safeIframeEdits && inspection.safeIframeEdits.length > 0) {
      warnings.push(
        `Updated iframe src on ${inspection.safeIframeEdits.length} <!--ec:block ... --> block(s).`,
      );
    }
  }

  // Unsupported Markdown syntax warning (tables, raw block HTML tags)
  const syntaxWarnings = detectUnsupportedMarkdownSyntax(cleanedBody);
  warnings.push(...syntaxWarnings);

  // Unterminated code fence diagnostic (v0.1.41 P2)
  const fenceIssues = detectCodeFenceIssues(cleanedBody);
  for (const issue of fenceIssues) {
    if (issue.kind === 'unterminated') {
      const backtickCount = (issue.text.match(/^`+/) ?? ['```'])[0]!.length;
      warnings.push(
        `Unterminated code fence at line ${issue.line} (opened with ${backtickCount} backticks). Everything after it is stored as a single code block, so paragraphs and images below will disappear on EmDash. Close the fence with a run of at least ${backtickCount} backticks on its own line.`,
      );
    }
  }

  return {
    valid: errors.length === 0,
    cleanedBody,
    frontmatter,
    errors,
    warnings,
    draftImages,
  };
}
