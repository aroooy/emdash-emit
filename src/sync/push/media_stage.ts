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
import { extractMediaUlid, type localToApiPayload } from '../../client/mapper.js';
import {
  toRootRelativeMediaUrl,
  resolveImageMimeType,
  uploadMediaFile,
  fetchRemoteMediaDetail,
  type UploadMediaResult,
} from '../../client/media.js';
import { classifyCodeFenceLines } from '../../client/portable-text.js';
import {
  promoteDraftMediaFile,
  resolveFeaturedImageProvenance,
  resolveSeoImageProvenance,
} from '../media/index.js';
import { ApiError } from '../../client/error.js';
import type { CacheDatabase } from '../../db/cache.js';
import { resolveDraftImagePath, type DraftImageReference } from '../preflight.js';
import { CANONICAL_ULID_REGEX } from '../../utils/ulid.js';
import { isLegacyCompanionName } from '../../utils/media-companion.js';
import type { PushOptions } from './types.js';

export interface FeaturedImageResolveOptions {
  skipCompanionCheck?: boolean;
  /** Translation group ULID of the article being pushed, used for v0.2.7 D3 sibling confirmation. */
  translationGroup?: string;
  /** Collection name scoping `cache.listEntries()` for D3 (default: `'posts'`). */
  collection?: string;
  /** When true, bypasses FEATURED_IMAGE_AMBIGUOUS_MEDIA_REFERENCE protection (v0.2.9 S2). */
  force?: boolean;
}

/**
 * Checks whether a synced sibling in the same `translationGroup` already carries `targetUlid` as a
 * non-external (D1 record id) `featured_image` in its cached remote payload (v0.2.7 D3, 0-HTTP).
 *
 * External-provider entries are deliberately excluded because their `src` ULID is an R2 `storageKey`,
 * which would 404 if sent as `{ id }` on a translation push.
 */
function findGroupRecordIdConfirmation(
  cache: CacheDatabase | undefined,
  articleId: string,
  collection: string | undefined,
  translationGroup: string | undefined,
  targetUlid: string,
): string | undefined {
  if (!cache || !translationGroup) return undefined;
  for (const entry of cache.listEntries(collection ?? 'posts')) {
    if (entry.id === articleId) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(entry.rawJson);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;
    const envelope = parsed as Record<string, unknown>;
    const item = (
      envelope.item && typeof envelope.item === 'object' ? envelope.item : envelope
    ) as Record<string, unknown>;
    const rawGroup = item.translationGroup ?? item.translation_group ?? item.translationGroupId;
    if (typeof rawGroup !== 'string' || rawGroup !== translationGroup) continue;
    const itemData = (item.data && typeof item.data === 'object' ? item.data : {}) as Record<
      string,
      unknown
    >;
    const remoteFi = itemData.featured_image;
    if (!remoteFi || typeof remoteFi !== 'object') continue;
    const fiObj = remoteFi as Record<string, unknown>;
    if (fiObj.provider === 'external') continue;
    if (typeof fiObj.id !== 'string' || !fiObj.id.trim()) continue;
    if (extractMediaUlid(remoteFi) === targetUlid) return entry.id;
  }
  return undefined;
}

/**
 * Result of featured-image staging for one push (v0.2.6 R6/R12).
 *
 * `warnings` stay blocking-adjacent (a hero image may end up missing); `notices` are purely
 * informational and render as ℹ️ in CLI and MCP alike. `normalizedFeaturedImage` is set only when
 * companion evidence confirmed a storageKey-derived ULID; the caller must write that record id back
 * to `parsed.frontmatter.featuredImage` so disk and `base_snapshots` stay aligned with the value
 * sent to the server (otherwise the next pull/status would see a spurious diff).
 */
export interface FeaturedImageStageResult {
  warnings: string[];
  notices: string[];
  normalizedFeaturedImage?: string;
}

/**
 * Resolves the canonical media record ULID for frontmatter featuredImage.
 *
 * If featuredImage is a local path (draft or promoted), it resolves the mediaId from
 * the shared uploadedByAbsPath map. Returns autoUploaded: true when resolved from
 * a newly uploaded or reused draft image reference so that advisory verification
 * warnings can be suppressed.
 */
export function resolveFeaturedImageMediaId(
  featuredImage: string | null | undefined,
  uploadedByAbsPath: Map<string, UploadMediaResult>,
  filePath: string,
  workspaceRoot?: string,
): { mediaId: string; autoUploaded: boolean } | null {
  if (!featuredImage) return null;
  const trimmed = featuredImage.trim();
  if (CANONICAL_ULID_REGEX.test(trimmed)) {
    return { mediaId: trimmed.toUpperCase(), autoUploaded: false };
  }
  const extracted = extractMediaUlid(trimmed);
  if (extracted) {
    return { mediaId: extracted.toUpperCase(), autoUploaded: false };
  }

  const resolved = resolveDraftImagePath(filePath, trimmed, workspaceRoot);
  const uploaded = uploadedByAbsPath.get(resolved.candidateAbs);
  if (uploaded) {
    return { mediaId: uploaded.mediaId, autoUploaded: true };
  }

  return null;
}

/**
 * Featured-image preservation / resolution helper.
 *
 * EmDash stores `featured_image: { id: "<ULID>" }`.
 * When pushing an article whose frontmatter sets `featuredImage: <ULID>`, Emit cross-checks that the
 * referenced media exists locally (or was mirrored), and preserves the exact remote object structure
 * from the cache when unchanged.
 */
export function preserveOrResolveFeaturedImage(
  payload: ReturnType<typeof localToApiPayload>,
  featuredImage: string | null | undefined,
  cache: CacheDatabase | undefined,
  id: string,
  workspaceRoot?: string,
  options?: FeaturedImageResolveOptions,
): FeaturedImageStageResult {
  const warnings: string[] = [];
  const notices: string[] = [];
  if (featuredImage === undefined) return { warnings, notices };
  if (featuredImage === null) {
    payload.data.featured_image = null;
    return { warnings, notices };
  }

  // 1. Resend the exact remote object when it already points at this media ULID (run BEFORE
  //    provenance normalization so already-working external-provider articles are left untouched).
  const initialTargetUlid = (extractMediaUlid(featuredImage) ?? featuredImage.trim()).toUpperCase();
  if (cache) {
    try {
      const cachedEntry = cache.getEntry(id);
      if (cachedEntry) {
        const raw = JSON.parse(cachedEntry.rawJson);
        const item = (raw.item || raw) as Record<string, unknown>;
        const itemData = (item.data || {}) as Record<string, unknown>;
        const remoteFi = itemData.featured_image;
        if (remoteFi && extractMediaUlid(remoteFi) === initialTargetUlid) {
          payload.data.featured_image = remoteFi;
          return { warnings, notices };
        }
      }
    } catch (err: unknown) {
      // Non-fatal: cache inspection failure falls through to canonical minimal payload.
      warnings.push(
        `[push] Unable to inspect cache for featured_image restoration: ${(err as Error).message}`,
      );
    }
  }

  // v0.2.6 R12 & v0.2.9 S1/S2: normalize a storageKey-derived ULID when a local mirror companion
  // or fresh snapshot_media exact stem match confirms a unique record id; block ambiguous matches
  // unless --force is passed.
  let normalizedFeaturedImage: string | undefined;
  if (workspaceRoot) {
    const provenance = resolveFeaturedImageProvenance(workspaceRoot, featuredImage, cache);
    if (provenance.kind === 'normalized') {
      const viaLabel =
        provenance.via === 'snapshot'
          ? 'local media snapshot exact match'
          : 'local media mirror companion';
      notices.push(
        `Normalized featuredImage: storageKey-derived ULID ${featuredImage.trim().toUpperCase()} resolved to media record id ${provenance.recordId}${provenance.storageKey ? ` (storageKey ${provenance.storageKey})` : ''} via ${viaLabel}.`,
      );
      normalizedFeaturedImage = provenance.recordId;
    } else if (provenance.kind === 'ambiguous') {
      if (!options?.force) {
        throw new ApiError({
          status: 409,
          code: 'FEATURED_IMAGE_AMBIGUOUS_MEDIA_REFERENCE',
          endpoint: `/_emdash/api/content/${options?.collection ?? 'posts'}/${id}`,
          message: `featuredImage ${provenance.storageKeyUlid} matches multiple media records (${provenance.matchingMediaIds.join(', ')}). Emit cannot uniquely determine the intended D1 media record id.`,
          suggestion:
            'Replace featuredImage with the exact 26-char D1 media record id, or pass --force (force: true) to send it as-is (warning: may resolve to the wrong hero image).',
        });
      }
      warnings.push(
        `Bypassed FEATURED_IMAGE_AMBIGUOUS_MEDIA_REFERENCE (--force): featuredImage ${provenance.storageKeyUlid} matched multiple media records (${provenance.matchingMediaIds.join(', ')}) and was sent as-is.`,
      );
    } else if (provenance.kind === 'stale-snapshot') {
      warnings.push(
        `featuredImage ${initialTargetUlid} matches ${provenance.recordId} in a stale local snapshot (>=7 days old), so Emit did not auto-normalize it. Run "emit snapshot" to refresh, or replace with ${provenance.recordId} manually.`,
      );
    }
  }

  // Canonicalize once: uppercase Crockford base32. extractMediaUlid() also folds a media
  // URL-shaped value back to its ULID.
  const targetUlid = (
    normalizedFeaturedImage ??
    extractMediaUlid(featuredImage) ??
    featuredImage.trim()
  ).toUpperCase();

  // 2. Cross-check the reference against the workspace media mirror (verification only).
  //    A missing entry here is NOT a payload problem - { id: <ULID> } is a valid request that
  //    EmDash resolves. It only means Emit cannot confirm the media exists, which is exactly
  //    where a hallucinated or mistyped ULID would surface. A workspace that does not mirror
  //    media (no media/, or an empty one) is not warned about.
  //    Skipped when featuredImage was just auto-uploaded from drafts (R1).
  if (workspaceRoot && !options?.skipCompanionCheck) {
    const mediaDir = path.join(workspaceRoot, 'media');
    const mirrored = fs.existsSync(mediaDir) ? fs.readdirSync(mediaDir) : [];
    if (mirrored.length > 0) {
      let companionFound = false;
      let mismatchedCompanion: { name: string; metaId: string } | null = null;

      for (const f of mirrored) {
        if (!f.endsWith('.yaml') || isLegacyCompanionName(f)) continue;
        try {
          const meta = yaml.load(fs.readFileSync(path.join(mediaDir, f), 'utf8')) as Record<
            string,
            unknown
          > | null;
          const metaId = typeof meta?.id === 'string' ? meta.id.trim().toUpperCase() : undefined;
          if (metaId === targetUlid) {
            companionFound = true;
            break;
          }
          if (
            (f.includes(`_${targetUlid}-`) || f.startsWith(`${targetUlid}-`)) &&
            metaId &&
            metaId !== targetUlid
          ) {
            mismatchedCompanion = { name: f, metaId };
          }
        } catch (err: unknown) {
          // Non-fatal: metadata inspection is advisory only.
          warnings.push(
            `[push] Failed to read local media metadata '${f}': ${(err as Error).message}`,
          );
        }
      }

      if (!companionFound) {
        if (mismatchedCompanion) {
          warnings.push(
            `Local media metadata '${mismatchedCompanion.name}' describes a different media ID (${mismatchedCompanion.metaId}); it was ignored for featuredImage ${targetUlid}.`,
          );
        }
        // v0.2.6 R6: the local media metadata snapshot (emit snapshot --include-media) is read-only
        // local evidence that the record exists. That is confirmation enough for an info, not a warning;
        // Emit never registers or repairs media records (docs/media-id-spaces.md §6), so we never
        // suggest creating one.
        const snapshotRecord = cache ? cache.getSnapshotMediaById(targetUlid) : null;
        if (snapshotRecord) {
          notices.push(
            `featuredImage ${targetUlid} exists in the local media snapshot${snapshotRecord.storageKey ? ` (storageKey: ${snapshotRecord.storageKey})` : ''}; the local mirror file is not created yet. Nothing to do — optionally run "emit pull-media --storage-key ${snapshotRecord.storageKey ?? '<key>'}" to mirror it locally.`,
          );
        } else {
          const siblingId = findGroupRecordIdConfirmation(
            cache,
            id,
            options?.collection,
            options?.translationGroup,
            targetUlid,
          );
          if (siblingId) {
            notices.push(
              `featuredImage ${targetUlid} is confirmed as a non-external media record id on synced translation-group sibling ${siblingId}; the local mirror file is not created yet. Nothing to do — optionally run "emit pull-media --article ${siblingId}" to mirror it locally.`,
            );
          } else {
            warnings.push(
              `featuredImage ${targetUlid} was not found in the mirrored media under media/ nor in the local media snapshot. Emit sends it as a media record id without confirming it exists — if the value is actually an R2 storageKey or wrong ID, the hero image will 404 (see sync_guide(topic: "media") or https://github.com/aroooy/emdash-emit/blob/main/docs/media-id-spaces.md). Run "emit pull-media" to mirror remote media locally.`,
            );
          }
        }
      }
    }
  }

  // 3. Canonical minimal payload (identical to what localToApiPayload produces).
  payload.data.featured_image = { id: targetUlid };
  return { warnings, notices, ...(normalizedFeaturedImage ? { normalizedFeaturedImage } : {}) };
}

export interface SeoImageStageResult {
  warnings: string[];
  notices: string[];
  normalizedSeoImage?: string;
}

/**
 * Resolves and validates `frontmatter.seo.image` before pushing to EmDash.
 *
 * EmDash outputs `seo.image` verbatim as `<meta property="og:image">` without resolving bare media
 * record ULIDs to `storageKey` URLs (bare ULIDs produce 404). Passing `null` inherits
 * `featuredImage`, while explicit overrides must use `/_emdash/api/media/file/<storageKey>` or
 * `https://...`.
 */
export function resolveSeoImageValue(
  payload: ReturnType<typeof localToApiPayload>,
  seoImage: string | null | undefined,
  cache: CacheDatabase | undefined,
  id: string,
  workspaceRoot?: string,
  options?: { collection?: string; force?: boolean },
): SeoImageStageResult {
  const warnings: string[] = [];
  const notices: string[] = [];
  if (!seoImage || !workspaceRoot) return { warnings, notices };

  const provenance = resolveSeoImageProvenance(workspaceRoot, seoImage, cache);
  const endpoint = `/_emdash/api/content/${options?.collection ?? 'posts'}/${id}`;

  if (provenance.kind === 'resolved') {
    const viaLabel =
      provenance.via === 'snapshot'
        ? 'local media snapshot'
        : provenance.via === 'local-path'
          ? 'local media mirror path'
          : 'local media mirror companion';
    notices.push(
      `Normalized seo.image: "${seoImage.trim()}" resolved to ${provenance.canonicalUrl} via ${viaLabel}.`,
    );
    if (payload.seo) {
      payload.seo.image = provenance.canonicalUrl;
    } else {
      payload.seo = { image: provenance.canonicalUrl };
    }
    return { warnings, notices, normalizedSeoImage: provenance.canonicalUrl };
  }

  if (provenance.kind === 'ambiguous') {
    if (!options?.force) {
      throw new ApiError({
        status: 409,
        code: 'SEO_IMAGE_AMBIGUOUS_MEDIA_REFERENCE',
        endpoint,
        message: `seo.image ${provenance.ulid} matches multiple media records (${provenance.matchingMediaIds.join(', ')}). Emit cannot uniquely determine the intended storageKey URL.`,
        suggestion:
          'Set seo.image to null (inherits featuredImage) or to the exact canonical "/_emdash/api/media/file/<storageKey>" URL, or pass --force (force: true) to send it as-is.',
      });
    }
    warnings.push(
      `Bypassed SEO_IMAGE_AMBIGUOUS_MEDIA_REFERENCE (--force): seo.image ${provenance.ulid} matched multiple media records (${provenance.matchingMediaIds.join(', ')}) and was sent as-is.`,
    );
    return { warnings, notices };
  }

  if (provenance.kind === 'stale-snapshot') {
    warnings.push(
      `seo.image ${seoImage.trim()} matches ${provenance.recordId} (${provenance.storageKey}) in a stale local snapshot (>=7 days old), so Emit did not auto-normalize it. Run "emit snapshot" to refresh, or set seo.image to null or "/_emdash/api/media/file/${provenance.storageKey}" manually.`,
    );
    return { warnings, notices };
  }

  if (provenance.kind === 'unresolved-ulid') {
    const snapshotHint = provenance.hasSnapshot
      ? 'Run "emit snapshot" to refresh local media metadata, or set seo.image to null (inherits featuredImage) or "/_emdash/api/media/file/<storageKey>".'
      : 'Run "emit snapshot" so Emit can resolve the storageKey locally, or set seo.image to null (inherits featuredImage) or "/_emdash/api/media/file/<storageKey>".';
    if (!options?.force) {
      throw new ApiError({
        status: 409,
        code: 'SEO_IMAGE_UNRESOLVED_MEDIA_ID',
        endpoint,
        message: `seo.image "${provenance.ulid}" is a bare ULID that could not be resolved to a storageKey URL locally. Sending a bare media ULID in seo.image produces a 404 og:image URL on EmDash.`,
        suggestion: snapshotHint,
      });
    }
    warnings.push(
      `Bypassed SEO_IMAGE_UNRESOLVED_MEDIA_ID (--force): seo.image "${provenance.ulid}" could not be resolved to a storageKey URL locally and was sent as-is (may cause og:image 404).`,
    );
    return { warnings, notices };
  }

  if (provenance.kind === 'unresolved-local-path') {
    if (!options?.force) {
      throw new ApiError({
        status: 409,
        code: 'SEO_IMAGE_UNRESOLVED_MEDIA_ID',
        endpoint,
        message: `seo.image "${provenance.localPath}" is a local path that could not be resolved to a canonical "/_emdash/api/media/file/<storageKey>" URL.`,
        suggestion:
          'Upload local draft images first (e.g. via "emit push-media"), or set seo.image to null (inherits featuredImage) or "/_emdash/api/media/file/<storageKey>".',
      });
    }
    warnings.push(
      `Bypassed SEO_IMAGE_UNRESOLVED_MEDIA_ID (--force): seo.image "${provenance.localPath}" could not be resolved locally and was sent as-is.`,
    );
    return { warnings, notices };
  }

  return { warnings, notices };
}

/**
 * Rewrites standalone local draft image lines in Markdown body to their confirmed
 * canonical root-relative URLs (`/_emdash/api/media/file/<storageKey>`), skipping
 * fenced code blocks and opaque block fences.
 */
export function rewriteDraftImagesInBody(
  body: string,
  draftImages: DraftImageReference[],
  uploadedByAbsPath: Map<string, UploadMediaResult>,
): string {
  if (draftImages.length === 0) return body;

  const rawPathToResult = new Map<string, UploadMediaResult>();
  for (const ref of draftImages) {
    const res = uploadedByAbsPath.get(ref.resolvedAbsPath);
    if (res) {
      rawPathToResult.set(ref.rawPath, res);
      rawPathToResult.set(ref.rawPath.trim(), res);
    }
  }

  const lines = body.split('\n');
  // Same CommonMark-aware fence walker that G5 / G11 use, so a line can never be
  // rewritten here while being skipped there (or vice versa).
  const fenceStates = classifyCodeFenceLines(body);
  const standaloneRegex = /^!\[([^\]]*)\]\(([^)]+)\)$/;

  return lines
    .map((line, index) => {
      const state = fenceStates[index]!;
      if (state.isFenceDelimiter || state.insideCodeFence) {
        return line;
      }

      const hasCr = line.endsWith('\r');
      const cleanLine = hasCr ? line.slice(0, -1) : line;
      const trimmed = cleanLine.trim();

      // Opaque EmDash block fences are managed by G9 and must stay untouched
      if (/^<!--ec:block .+ -->$/.test(trimmed)) {
        return line;
      }

      const match = trimmed.match(standaloneRegex);
      if (!match) return line;

      const alt = match[1];
      const rawPath = match[2];
      const uploaded = rawPathToResult.get(rawPath) ?? rawPathToResult.get(rawPath.trim());
      if (!uploaded) return line;

      const replaced = `![${alt}](${uploaded.url})`;
      return hasCr ? `${replaced}\r` : replaced;
    })
    .join('\n');
}

/**
 * Promotes uploaded draft images from `media/drafts/<filename>` into
 * `media/<markdownRef>.<ext>` along with companion `.yaml` metadata, where markdownRef is derived from the
 * and commits `status = 'ready'` in `media_state`.
 *
 * Protected by try/catch per asset (C-2) so that any local filesystem failure
 * after a successful remote article PUT/POST is downgraded to a warning rather than
 * aborting `saveBaseSnapshot` / `saveSyncState`.
 */
export function finalizePromotedDraftImages(
  draftImages: DraftImageReference[],
  uploadedByAbsPath: Map<string, UploadMediaResult>,
  options: PushOptions,
  warnings: string[],
): void {
  if (draftImages.length === 0) return;

  const processedAbsPaths = new Set<string>();
  const promotedRelPaths: string[] = [];
  const reusedRelPaths: string[] = [];
  const unverifiedAssets: string[] = [];

  for (const ref of draftImages) {
    if (processedAbsPaths.has(ref.resolvedAbsPath)) continue;
    processedAbsPaths.add(ref.resolvedAbsPath);

    const uploaded = uploadedByAbsPath.get(ref.resolvedAbsPath);

    if (ref.alreadyPromoted) {
      reusedRelPaths.push(ref.alreadyPromoted.promotedRelPath);
      if (uploaded?.remoteVerification === 'unknown') {
        unverifiedAssets.push(
          `${ref.alreadyPromoted.promotedRelPath} (${ref.alreadyPromoted.mediaId})${
            uploaded.remoteVerificationNote ? `: ${uploaded.remoteVerificationNote}` : ''
          }`,
        );
      }
      continue;
    }

    if (!uploaded) continue;

    if (uploaded.remoteVerification === 'unknown') {
      unverifiedAssets.push(
        `${uploaded.filename} (${uploaded.mediaId})${
          uploaded.remoteVerificationNote ? `: ${uploaded.remoteVerificationNote}` : ''
        }`,
      );
    }

    try {
      const promoted = promoteDraftMediaFile({
        workspaceRoot: options.workspaceRoot,
        origin: options.origin,
        draftAbsPath: ref.resolvedAbsPath,
        item: {
          id: uploaded.mediaId,
          filename: uploaded.filename,
          mimeType: uploaded.mimeType,
          size: uploaded.size,
          width: uploaded.width ?? null,
          height: uploaded.height ?? null,
          alt: ref.alt || '',
          caption: '',
          storageKey: uploaded.storageKey,
          contentHash: uploaded.contentHash,
          status: 'ready',
          url: uploaded.url,
          createdAt: uploaded.createdAt || new Date().toISOString(),
        },
        removeDraft: true,
      });

      options.cache.saveMediaState({
        localHash: uploaded.localHash,
        mediaId: uploaded.mediaId,
        storageKey: uploaded.storageKey,
        url: uploaded.url,
        workspacePath: promoted.filePath,
        markdownRef: promoted.markdownRef,
        status: 'ready',
      });
      promotedRelPaths.push(promoted.filePath);
    } catch (err: unknown) {
      // Keep status='uploaded' in media_state so subsequent runs know the remote upload succeeded
      warnings.push(
        `[LOCAL_IMAGE_AUTO_UPLOAD] Uploaded '${ref.filename}' (${uploaded.mediaId}) to remote, but failed to promote local file to media/: ${(err as Error).message}`,
      );
    }
  }

  if (promotedRelPaths.length > 0) {
    warnings.push(
      `[LOCAL_IMAGE_AUTO_UPLOAD] Auto-uploaded ${promotedRelPaths.length} draft image(s) and promoted to: ${promotedRelPaths.join(', ')}`,
    );
  }
  if (reusedRelPaths.length > 0) {
    if (options.verbose || reusedRelPaths.length <= 3) {
      warnings.push(
        `[LOCAL_IMAGE_AUTO_UPLOAD] Reused ${reusedRelPaths.length} already-promoted media asset(s): ${reusedRelPaths.join(', ')}`,
      );
    } else {
      const preview = reusedRelPaths.slice(0, 3).join(', ');
      warnings.push(
        `[LOCAL_IMAGE_AUTO_UPLOAD] Reused ${reusedRelPaths.length} already-promoted media asset(s) (first 3: ${preview}; ...and ${reusedRelPaths.length - 3} more — pass --verbose for full list).`,
      );
    }
  }
  if (unverifiedAssets.length > 0) {
    warnings.push(
      `[MEDIA_EXISTENCE_UNVERIFIED] The remote server did not confirm these reused media records (GET /_emdash/api/media/{id} unsupported or failed): ${unverifiedAssets.join(', ')}. The cached /_emdash/api/media/file/<storageKey> URL was reused as-is; run "emit pull-media" to re-verify or re-upload if the images 404.`,
    );
  }
}

/**
 * Executes P2–P4 (upload/resolve draft images and rewrite Markdown body in-memory).
 * Already-promoted assets are verified against the remote before their canonical URL is
 * baked into the body, so a media record deleted on the EmDash side can never produce an
 * article that renders HTTP 404 images in production.
 */
export async function uploadAndRewriteDraftImages(
  body: string,
  draftImages: DraftImageReference[],
  options: PushOptions,
  fetchFn: typeof fetch,
): Promise<{ body: string; uploadedByAbsPath: Map<string, UploadMediaResult> }> {
  const uploadedByAbsPath = new Map<string, UploadMediaResult>();
  if (draftImages.length === 0) {
    return { body, uploadedByAbsPath };
  }

  for (const draftRef of draftImages) {
    if (uploadedByAbsPath.has(draftRef.resolvedAbsPath)) {
      continue;
    }

    if (draftRef.alreadyPromoted) {
      const promoted = draftRef.alreadyPromoted;
      const remoteCheck = await fetchRemoteMediaDetail(promoted.mediaId, {
        origin: options.origin,
        token: options.token,
        fetchFn,
      });

      if (remoteCheck.exists === false) {
        // Purge the stale local record so the next run does not keep reusing a dead URL
        const staleState = options.cache.getMediaStateByMediaId(promoted.mediaId);
        if (staleState) {
          options.cache.deleteMediaState(staleState.storageKey);
        }
        throw new ApiError({
          message: `Image '${draftRef.filename}' was already promoted to '${promoted.promotedRelPath}' (media id ${promoted.mediaId}), but that media record no longer exists on remote.`,
          code: 'PROMOTED_MEDIA_NOT_FOUND_REMOTE',
          status: 404,
          endpoint: `/_emdash/api/media/${promoted.mediaId}`,
          suggestion:
            'Restore the media on the EmDash side (then run "emit pull-media"), or place the image back under media/drafts/ and push again so Emit uploads a fresh record.',
        });
      }

      const detail = remoteCheck.exists === true ? remoteCheck.item : undefined;
      const promotedStorageKey = detail?.storageKey || promoted.storageKey;
      uploadedByAbsPath.set(draftRef.resolvedAbsPath, {
        mediaId: promoted.mediaId,
        storageKey: promotedStorageKey,
        url: toRootRelativeMediaUrl(
          detail?.url || promoted.url,
          promotedStorageKey,
          options.origin,
        ),
        localHash: '',
        contentHash: '',
        size: 0,
        mimeType: resolveImageMimeType(draftRef.filename) || 'image/png',
        filename: draftRef.filename,
        deduplicated: true,
        remoteVerification: remoteCheck.exists === true ? 'verified' : 'unknown',
        remoteVerificationNote: remoteCheck.exists === 'unknown' ? remoteCheck.reason : undefined,
      });
      continue;
    }

    const uploadRes = await uploadMediaFile({
      filePath: draftRef.resolvedAbsPath,
      filename: draftRef.filename,
      alt: draftRef.alt || undefined,
      origin: options.origin,
      token: options.token,
      refreshToken: options.refreshToken,
      cache: options.cache,
      fetchFn: options.fetchFn,
    });
    uploadedByAbsPath.set(draftRef.resolvedAbsPath, uploadRes);
  }

  const rewrittenBody = rewriteDraftImagesInBody(body, draftImages, uploadedByAbsPath);
  return { body: rewrittenBody, uploadedByAbsPath };
}
