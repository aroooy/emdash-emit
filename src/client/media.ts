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

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { unwrapEnvelope } from './api.js';
import { ApiError } from './error.js';
import { createAuthedFetch } from './http.js';
import { assertNetworkAllowedAndCount } from '../utils/network-policy.js';
import { mediaDetailEndpoint, mediaConfirmEndpoint, mediaUploadUrlEndpoint } from './endpoints.js';
import type { CacheDatabase } from '../db/cache.js';
import { MEDIA_FILE_ROUTE_PREFIX } from '../utils/media-refs.js';
import {
  asMediaRecordId,
  toMediaRecordId,
  toStorageKey,
  type MediaRecordId,
  type StorageKey,
} from '../utils/media-id.js';

/**
 * Maximum media upload size allowed by EmDash OpenAPI 3.1.0 schema (MediaUploadUrlBody.size.maximum).
 * 50 MiB = 52,428,800 bytes.
 */
export const MAX_MEDIA_UPLOAD_BYTES = 52_428_800;

const SUPPORTED_IMAGE_MIME_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
};

export function resolveImageMimeType(filename: string): string | null {
  const ext = path.extname(filename).toLowerCase();
  return SUPPORTED_IMAGE_MIME_TYPES[ext] ?? null;
}

export interface MediaHashes {
  /** Emit-internal SHA-256 hex key used exclusively for local media_state table */
  localHash: string;
  /** EmDash server deduplication hash formatted as "sha1:<40-char-hex>" */
  serverContentHash: string;
}

export function computeMediaHashes(buffer: Buffer): MediaHashes {
  const localHash = crypto.createHash('sha256').update(buffer).digest('hex');
  const sha1Hex = crypto.createHash('sha1').update(buffer).digest('hex');
  return {
    localHash,
    serverContentHash: `sha1:${sha1Hex}`,
  };
}

/**
 * Normalizes a media file URL into the canonical root-relative form:
 * `/_emdash/api/media/file/<storageKey>`
 *
 * Note: `storageKey` may be either `<ULID>.<ext>` (legacy migrated media) or
 * `<ULID_1>.<ULID_2>.<ext>` (native EmDash uploads after confirmation). Treat it as an opaque key.
 */
export function toRootRelativeMediaUrl(
  rawUrl: string | undefined | null,
  storageKey: string,
  origin: string,
): string {
  if (rawUrl && typeof rawUrl === 'string' && rawUrl.trim().length > 0) {
    const trimmed = rawUrl.trim();
    if (trimmed.startsWith('/')) {
      return trimmed;
    }
    try {
      const parsed = new URL(trimmed, origin);
      return parsed.pathname;
    } catch {
      // Fall through to storageKey construction
    }
  }
  return `${MEDIA_FILE_ROUTE_PREFIX}${storageKey}`;
}

export interface MediaUploadUrlResponse {
  uploadUrl: string;
  method: 'PUT';
  headers: Record<string, string>;
  mediaId: MediaRecordId;
  storageKey: StorageKey;
  expiresAt: string;
}

export interface MediaExistingResponse {
  existing: true;
  mediaId: MediaRecordId;
  storageKey: StorageKey;
  url: string;
}

export interface UploadMediaOptions {
  filePath?: string;
  buffer?: Buffer;
  filename: string;
  contentType?: string;
  origin: string;
  token: string;
  refreshToken?: string;
  alt?: string;
  caption?: string;
  cache?: CacheDatabase;
  fetchFn?: typeof fetch;
}

export interface UploadMediaResult {
  /** Media record ULID (used for frontmatter `featuredImage` and promoted filename prefix) */
  mediaId: MediaRecordId;
  /** Confirmed storage key (used for `/_emdash/api/media/file/<storageKey>`) */
  storageKey: StorageKey;
  /** Canonical root-relative URL `/_emdash/api/media/file/<storageKey>` */
  url: string;
  /** SHA-256 hex of the binary file */
  localHash: string;
  /** `sha1:<hex>` content hash */
  contentHash: string;
  size: number;
  mimeType: string;
  filename: string;
  width?: number | null;
  height?: number | null;
  createdAt?: string;
  deduplicated: boolean;
  /**
   * Whether the returned record was confirmed against `GET /_emdash/api/media/{mediaId}`.
   * - `'verified'`: the remote record was confirmed to exist and be `ready`
   * - `'unknown'`: the server did not answer the existence check (no GET support / 5xx / network error)
   * Absent for a fresh upload confirmed via `POST .../confirm`.
   */
  remoteVerification?: 'verified' | 'unknown';
  /** Reason attached when `remoteVerification` is `'unknown'` */
  remoteVerificationNote?: string;
}

export interface CompensationResult {
  compensated: boolean;
  alreadyReadyItem?: Record<string, unknown>;
}

export interface RemoteMediaUsageRef {
  id?: string;
  collection?: string;
  title?: string;
  slug?: string;
  status?: string;
  raw?: string;
}

export interface RemoteMediaDetail {
  id: string;
  filename?: string;
  mimeType?: string;
  size?: number;
  width?: number | null;
  height?: number | null;
  alt?: string | null;
  caption?: string | null;
  storageKey?: StorageKey;
  contentHash?: string | null;
  status?: string;
  createdAt?: string;
  url?: string;
  usedIn?: RemoteMediaUsageRef[];
}

/**
 * Result of a remote media existence check. `'unknown'` always carries a human-readable
 * `reason` so callers can surface it as a warning instead of silently treating the record
 * as verified.
 */
export type RemoteMediaExistence =
  | { exists: true; item: RemoteMediaDetail }
  | { exists: false }
  | { exists: 'unknown'; reason: string };

/**
 * Fetches authoritative metadata for a single media record via `GET /_emdash/api/media/{mediaId}`.
 * Returns:
 * - `{ exists: true, item }` when the server returns 200 OK
 * - `{ exists: false }` when the server returns 404 Not Found (deleted on remote)
 * - `{ exists: 'unknown', reason }` on transient errors or when the server does not implement GET
 */
export async function fetchRemoteMediaDetail(
  mediaId: string,
  options: { origin: string; token: string; fetchFn: typeof fetch },
): Promise<RemoteMediaExistence> {
  const itemUrl = mediaDetailEndpoint(options.origin, mediaId);
  try {
    const res = await options.fetchFn(itemUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${options.token}`,
        Accept: 'application/json',
      },
    });
    if (res.status === 404) {
      return { exists: false };
    }
    if (!res.ok) {
      return {
        exists: 'unknown',
        reason: `GET /_emdash/api/media/${mediaId} returned HTTP ${res.status} ${res.statusText}`,
      };
    }
    const json = await res.json();
    const data = unwrapEnvelope<Record<string, unknown>>(json);
    const raw = ((data.item && typeof data.item === 'object' ? data.item : data) ?? {}) as Record<
      string,
      unknown
    >;
    const rawUsedIn = Array.isArray(raw.usedIn)
      ? raw.usedIn
      : Array.isArray(data.usedIn)
        ? data.usedIn
        : undefined;
    const usedIn: RemoteMediaUsageRef[] | undefined = rawUsedIn
      ? rawUsedIn.map((entry): RemoteMediaUsageRef => {
          if (typeof entry === 'string') {
            return { raw: entry };
          }
          if (entry && typeof entry === 'object') {
            const obj = entry as Record<string, unknown>;
            return {
              id: typeof obj.id === 'string' ? obj.id : undefined,
              collection: typeof obj.collection === 'string' ? obj.collection : undefined,
              title: typeof obj.title === 'string' ? obj.title : undefined,
              slug: typeof obj.slug === 'string' ? obj.slug : undefined,
              status: typeof obj.status === 'string' ? obj.status : undefined,
            };
          }
          return { raw: String(entry) };
        })
      : undefined;

    return {
      exists: true,
      item: {
        id: typeof raw.id === 'string' && raw.id ? raw.id : mediaId,
        filename: typeof raw.filename === 'string' ? raw.filename : undefined,
        mimeType: typeof raw.mimeType === 'string' ? raw.mimeType : undefined,
        size: typeof raw.size === 'number' ? raw.size : undefined,
        width: typeof raw.width === 'number' ? raw.width : null,
        height: typeof raw.height === 'number' ? raw.height : null,
        alt: typeof raw.alt === 'string' ? raw.alt : null,
        caption: typeof raw.caption === 'string' ? raw.caption : null,
        storageKey: toStorageKey(raw.storageKey) ?? undefined,
        contentHash: typeof raw.contentHash === 'string' ? raw.contentHash : null,
        status: typeof raw.status === 'string' ? raw.status : undefined,
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : undefined,
        url: typeof raw.url === 'string' ? raw.url : undefined,
        ...(usedIn !== undefined ? { usedIn } : {}),
      },
    };
  } catch (err: unknown) {
    return {
      exists: 'unknown',
      reason:
        `GET /_emdash/api/media/${mediaId} failed: ` + ((err as Error)?.message || 'network error'),
    };
  }
}

/**
 * Best-effort update of `alt` / `caption` on the remote media record via `PUT /_emdash/api/media/{mediaId}`.
 */
async function syncRemoteMediaMetadata(
  mediaId: string,
  metadata: { alt?: string; caption?: string },
  options: { origin: string; token: string; fetchFn: typeof fetch },
): Promise<void> {
  const body: Record<string, string> = {};
  if (metadata.alt && metadata.alt.trim().length > 0) {
    body.alt = metadata.alt.trim();
  }
  if (metadata.caption && metadata.caption.trim().length > 0) {
    body.caption = metadata.caption.trim();
  }
  if (Object.keys(body).length === 0) return;

  const itemUrl = mediaDetailEndpoint(options.origin, mediaId);
  try {
    await options.fetchFn(itemUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${options.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    });
  } catch {
    // Non-fatal: alt text is already embedded in the Portable Text image block
  }
}

/**
 * Strict update of `alt` / `caption` on a remote media record via `PUT /_emdash/api/media/{mediaId}`.
 * Unlike `syncRemoteMediaMetadata`, this function:
 *   1. Allows empty string `""` values so callers can clear existing `alt` or `caption` fields
 *      (conforming to EmDash's `media_update` schema where `alt` and `caption` are `type: "string"`).
 *   2. Uses `createAuthedFetch` and throws `ApiError` (`MEDIA_METADATA_UPDATE_FAILED`) on HTTP failure.
 */
export async function updateRemoteMediaMetadata(
  mediaId: MediaRecordId | string,
  metadata: { alt?: string; caption?: string },
  options: {
    origin: string;
    token: string;
    refreshToken?: string;
    fetchFn?: typeof fetch;
  },
): Promise<{ alt?: string; caption?: string }> {
  const body: Record<string, string> = {};
  if (metadata.alt !== undefined) {
    body.alt = metadata.alt.trim();
  }
  if (metadata.caption !== undefined) {
    body.caption = metadata.caption.trim();
  }
  if (Object.keys(body).length === 0) {
    return {};
  }

  const fetchFn = createAuthedFetch(options);
  const itemUrl = mediaDetailEndpoint(options.origin, mediaId);
  const res = await fetchFn(itemUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${options.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    let errText = '';
    try {
      errText = await res.text();
    } catch {
      errText = res.statusText;
    }
    throw new ApiError({
      message:
        `Failed to update metadata for media "${mediaId}": HTTP ${res.status} ${errText}`.trim(),
      code: 'MEDIA_METADATA_UPDATE_FAILED',
      status: res.status,
      endpoint: `/_emdash/api/media/${mediaId}`,
      suggestion:
        res.status === 404
          ? 'Verify that the 26-character D1 media record ID exists on remote (do not pass an R2 storageKey directly to the media detail endpoint).'
          : 'Check network connectivity and token permissions, then retry.',
    });
  }

  return body;
}

/**
 * Deletes a single media record on remote via `DELETE /_emdash/api/media/{mediaId}`.
 * Returns `{ deleted: true, notFound: false }` on 2xx, `{ deleted: false, notFound: true }` on 404,
 * and throws `ApiError` (`REMOTE_MEDIA_DELETE_FAILED`) on other HTTP errors.
 */
export async function deleteRemoteMedia(
  mediaId: MediaRecordId | string,
  options: {
    origin: string;
    token: string;
    refreshToken?: string;
    fetchFn?: typeof fetch;
  },
): Promise<{ deleted: boolean; notFound: boolean }> {
  const fetchFn = createAuthedFetch(options);
  const itemUrl = mediaDetailEndpoint(options.origin, mediaId);
  const res = await fetchFn(itemUrl, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${options.token}`,
      Accept: 'application/json',
    },
  });

  if (res.status === 404) {
    return { deleted: false, notFound: true };
  }

  if (!res.ok) {
    let errText = '';
    try {
      errText = await res.text();
    } catch {
      errText = res.statusText;
    }
    throw new ApiError({
      message:
        `Failed to delete media "${mediaId}" on remote: HTTP ${res.status} ${errText}`.trim(),
      code: 'REMOTE_MEDIA_DELETE_FAILED',
      status: res.status,
      endpoint: `/_emdash/api/media/${mediaId}`,
      suggestion: 'Check network connectivity and token permissions, then retry.',
    });
  }

  return { deleted: true, notFound: false };
}

/**
 * Compensating transaction for failed uploads after `POST /_emdash/api/media/upload-url`
 * has created a pending record on the server.
 *
 * 1. Reads `GET /_emdash/api/media/{mediaId}` to inspect `status`.
 * 2. If `status` is `pending` or `failed`, calls `DELETE /_emdash/api/media/{mediaId}`.
 * 3. If `status` is `ready`, preserves the record and returns `alreadyReadyItem`.
 */
export async function compensateOrphanMedia(
  mediaId: string,
  options: { origin: string; token: string; fetchFn: typeof fetch },
): Promise<CompensationResult> {
  const { origin, token, fetchFn } = options;
  const itemUrl = mediaDetailEndpoint(origin, mediaId);
  const authHeaders = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  };

  try {
    const getRes = await fetchFn(itemUrl, { method: 'GET', headers: authHeaders });
    if (getRes.status === 404) {
      return { compensated: true };
    }
    if (getRes.ok) {
      const json = await getRes.json();
      const data = unwrapEnvelope<Record<string, unknown>>(json);
      const item = ((data.item && typeof data.item === 'object' ? data.item : data) ??
        {}) as Record<string, unknown>;
      if (item.status === 'ready') {
        return { compensated: false, alreadyReadyItem: item };
      }
    }
  } catch {
    // Proceed to attempt DELETE even if GET failed due to transient network error
  }

  try {
    const delRes = await fetchFn(itemUrl, { method: 'DELETE', headers: authHeaders });
    if (delRes.ok || delRes.status === 404) {
      return { compensated: true };
    }
    return { compensated: false };
  } catch {
    return { compensated: false };
  }
}

/**
 * Requests an upload target from `POST /_emdash/api/media/upload-url`.
 */
async function requestUploadTarget(
  params: {
    filename: string;
    contentType: string;
    size: number;
    contentHash: string;
  },
  options: { origin: string; token: string; fetchFn: typeof fetch },
): Promise<MediaUploadUrlResponse | MediaExistingResponse> {
  const endpoint = mediaUploadUrlEndpoint(options.origin);
  const res = await options.fetchFn(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      filename: params.filename,
      contentType: params.contentType,
      size: params.size,
      deduplicate: true,
      contentHash: params.contentHash,
    }),
  });

  if (!res.ok) {
    throw new ApiError({
      message: `Failed to obtain media upload URL for "${params.filename}": ${res.statusText}`,
      code: 'MEDIA_UPLOAD_URL_FAILED',
      status: res.status,
      endpoint,
      suggestion: 'Verify authentication token permissions and network connectivity.',
    });
  }

  const json = await res.json();
  const data = unwrapEnvelope<Record<string, unknown>>(json);

  if (data.existing === true) {
    if (!data.mediaId || typeof data.mediaId !== 'string') {
      throw new ApiError({
        message: `Media upload target for "${params.filename}" carried an unusable mediaId.`,
        code: 'MEDIA_UPLOAD_URL_FAILED',
        status: 502,
        endpoint: mediaUploadUrlEndpoint(options.origin),
        suggestion: 'Retry the push; EmDash returned a malformed media id.',
      });
    }
    const existingMediaId = toMediaRecordId(data.mediaId) ?? asMediaRecordId(data.mediaId);
    const existingStorageKey = toStorageKey(String(data.storageKey));
    if (!existingStorageKey) {
      throw new ApiError({
        message: `Media upload target for "${params.filename}" carried an unusable storageKey.`,
        code: 'MEDIA_UPLOAD_URL_FAILED',
        status: 502,
        endpoint: mediaUploadUrlEndpoint(options.origin),
        suggestion: 'Retry the push; EmDash returned a malformed media key.',
      });
    }
    return {
      existing: true,
      mediaId: existingMediaId,
      storageKey: existingStorageKey,
      url: String(data.url || `${MEDIA_FILE_ROUTE_PREFIX}${existingStorageKey}`),
    };
  }

  if (!data.mediaId || typeof data.mediaId !== 'string') {
    throw new ApiError({
      message: `Media upload target for "${params.filename}" carried an unusable mediaId.`,
      code: 'MEDIA_UPLOAD_URL_FAILED',
      status: 502,
      endpoint: mediaUploadUrlEndpoint(options.origin),
      suggestion: 'Retry the push; EmDash returned a malformed media id.',
    });
  }
  const uploadMediaId = toMediaRecordId(data.mediaId) ?? asMediaRecordId(data.mediaId);

  const uploadStorageKey = toStorageKey(String(data.storageKey));
  if (!uploadStorageKey) {
    throw new ApiError({
      message: `Media upload target for "${params.filename}" carried an unusable storageKey.`,
      code: 'MEDIA_UPLOAD_URL_FAILED',
      status: 502,
      endpoint: mediaUploadUrlEndpoint(options.origin),
      suggestion: 'Retry the push; EmDash returned a malformed media key.',
    });
  }

  return {
    uploadUrl: String(data.uploadUrl),
    method: 'PUT',
    headers:
      data.headers && typeof data.headers === 'object'
        ? (data.headers as Record<string, string>)
        : {},
    mediaId: uploadMediaId,
    storageKey: uploadStorageKey,
    expiresAt: String(data.expiresAt || ''),
  };
}

/**
 * Executes the confirmed 4-phase EmDash media upload contract with server-side
 * deduplication, local `media_state` idempotency, and orphan-pending compensation.
 */
/**
 * [Dedup / B-4] Resolve a reusable upload from the local `media_state` cache, verifying via
 * GET /_emdash/api/media/{mediaId} that the record still exists and is ready on remote.
 * Returns null when no reusable record exists (stale entries are purged so Phase A proceeds).
 */
async function resolveReusableUpload(
  options: UploadMediaOptions,
  fetchFn: typeof fetch,
  localHash: string,
  serverContentHash: string,
): Promise<UploadMediaResult | null> {
  const existingLocal = options.cache!.getMediaStateByContentHash(localHash);
  if (
    !existingLocal ||
    (existingLocal.status !== 'ready' && existingLocal.status !== 'uploaded') ||
    !existingLocal.mediaId ||
    !existingLocal.storageKey ||
    !existingLocal.url
  ) {
    return null;
  }

  const remoteCheck = await fetchRemoteMediaDetail(existingLocal.mediaId, {
    origin: options.origin,
    token: options.token,
    fetchFn,
  });

  if (
    remoteCheck.exists === false ||
    (remoteCheck.exists === true && remoteCheck.item.status && remoteCheck.item.status !== 'ready')
  ) {
    // Remote record was deleted or invalidated; purge stale local state and proceed to Phase A
    options.cache!.deleteMediaStateByContentHash(localHash);
    return null;
  }

  const mimeType = options.contentType || resolveImageMimeType(options.filename)!;
  const bufferSize = options.buffer?.length ?? 0;
  const detail = remoteCheck.exists === true ? remoteCheck.item : undefined;
  const confirmedStorageKey = detail?.storageKey || existingLocal.storageKey;
  const confirmedUrl = toRootRelativeMediaUrl(
    detail?.url || existingLocal.url,
    confirmedStorageKey,
    options.origin,
  );

  // Sync non-empty alt/caption when reusing an already-ready local media asset (last-writer-wins; 0-PUT when omitted/empty or during post-confirm 'uploaded' crash recovery)
  if (existingLocal.status === 'ready') {
    await syncRemoteMediaMetadata(
      existingLocal.mediaId,
      { alt: options.alt, caption: options.caption },
      { origin: options.origin, token: options.token, fetchFn },
    );
  }

  return {
    mediaId: existingLocal.mediaId,
    storageKey: confirmedStorageKey,
    url: confirmedUrl,
    localHash,
    contentHash: detail?.contentHash || serverContentHash,
    size: detail?.size ?? bufferSize,
    mimeType: detail?.mimeType || mimeType,
    filename: detail?.filename || options.filename,
    width: detail?.width ?? null,
    height: detail?.height ?? null,
    createdAt: detail?.createdAt,
    deduplicated: true,
    remoteVerification: remoteCheck.exists === true ? 'verified' : 'unknown',
    remoteVerificationNote: remoteCheck.exists === 'unknown' ? remoteCheck.reason : undefined,
  };
}

/**
 * [Phase A follow-up / B-1] Finalize a server-side deduplication hit returned by the upload-url
 * endpoint: fetch authoritative createdAt/dimensions via GET and record the uploaded state.
 */
async function finalizeServerDedupHit(
  options: UploadMediaOptions,
  fetchFn: typeof fetch,
  existingTarget: MediaExistingResponse,
  localHash: string,
  bufferSize: number,
  mimeType: string,
  serverContentHash: string,
): Promise<UploadMediaResult> {
  const remoteCheck = await fetchRemoteMediaDetail(existingTarget.mediaId, {
    origin: options.origin,
    token: options.token,
    fetchFn,
  });
  const detail = remoteCheck.exists === true ? remoteCheck.item : undefined;
  const confirmedStorageKey = detail?.storageKey || existingTarget.storageKey;
  const canonicalUrl = toRootRelativeMediaUrl(
    detail?.url || existingTarget.url,
    confirmedStorageKey,
    options.origin,
  );
  options.cache?.saveMediaState({
    localHash,
    mediaId: existingTarget.mediaId,
    storageKey: confirmedStorageKey,
    url: canonicalUrl,
    status: 'uploaded',
  });

  // Sync non-empty alt/caption on server dedup hit (last-writer-wins; 0-PUT when omitted/empty)
  await syncRemoteMediaMetadata(
    existingTarget.mediaId,
    { alt: options.alt, caption: options.caption },
    { origin: options.origin, token: options.token, fetchFn },
  );

  return {
    mediaId: existingTarget.mediaId,
    storageKey: confirmedStorageKey,
    url: canonicalUrl,
    localHash,
    contentHash: detail?.contentHash || serverContentHash,
    size: detail?.size ?? bufferSize,
    mimeType: detail?.mimeType || mimeType,
    filename: detail?.filename || options.filename,
    width: detail?.width ?? null,
    height: detail?.height ?? null,
    createdAt: detail?.createdAt,
    deduplicated: true,
    remoteVerification: remoteCheck.exists === true ? 'verified' : 'unknown',
    remoteVerificationNote: remoteCheck.exists === 'unknown' ? remoteCheck.reason : undefined,
  };
}

/**
 * [Phase B] Stream the binary via PUT — same-origin streaming when the upload target shares
 * the API origin, otherwise a plain signed-URL PUT. Pure transport: no cache writes here.
 */
async function putBinaryStream(
  options: UploadMediaOptions,
  fetchFn: typeof fetch,
  rawFetchFn: typeof fetch,
  target: MediaUploadUrlResponse,
  mimeType: string,
  buffer: Buffer,
): Promise<void> {
  const putUrlObj = new URL(target.uploadUrl, options.origin);
  const originUrlObj = new URL(options.origin);
  const isSameOrigin = putUrlObj.origin === originUrlObj.origin;

  const putHeaders: Record<string, string> = {
    ...target.headers,
  };
  if (!putHeaders['Content-Type'] && !putHeaders['content-type']) {
    putHeaders['Content-Type'] = mimeType;
  }
  if (isSameOrigin) {
    putHeaders['Authorization'] = `Bearer ${options.token}`;
  }

  const putFn = isSameOrigin ? fetchFn : rawFetchFn;
  if (!isSameOrigin) {
    assertNetworkAllowedAndCount(putUrlObj.toString());
  }
  const putRes = await putFn(putUrlObj.toString(), {
    method: target.method || 'PUT',
    headers: putHeaders,
    body: new Uint8Array(buffer),
  });

  if (!putRes.ok) {
    throw new ApiError({
      message: `Failed to upload binary for "${options.filename}": ${putRes.statusText}`,
      code: 'MEDIA_BINARY_UPLOAD_FAILED',
      status: putRes.status,
      endpoint: putUrlObj.toString(),
      suggestion: 'Check network stability and retry pushing.',
    });
  }
}

/**
 * [Phase C] Confirm the upload (`POST /_emdash/api/media/{mediaId}/confirm`) and perform the
 * confirm-transition `media_state` writes as this phase's legitimate side effect — they are
 * inseparable from the storageKey rewrite EmDash issues on confirm.
 */
async function confirmUpload(
  options: UploadMediaOptions,
  fetchFn: typeof fetch,
  pendingMediaId: MediaRecordId,
  initialStorageKey: StorageKey,
  localHash: string,
  serverContentHash: string,
  bufferSize: number,
  mimeType: string,
): Promise<UploadMediaResult> {
  const confirmEndpoint = mediaConfirmEndpoint(options.origin, pendingMediaId);
  const confirmRes = await fetchFn(confirmEndpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      size: bufferSize,
    }),
  });

  if (!confirmRes.ok) {
    throw new ApiError({
      message: `Failed to confirm media "${options.filename}" (${pendingMediaId}): ${confirmRes.statusText}`,
      code: 'MEDIA_CONFIRM_FAILED',
      status: confirmRes.status,
      endpoint: confirmEndpoint,
      suggestion: 'The uploaded file could not be confirmed by EmDash.',
    });
  }

  const confirmJson = await confirmRes.json();
  const confirmData = unwrapEnvelope<Record<string, unknown>>(confirmJson);
  const item = ((confirmData.item && typeof confirmData.item === 'object'
    ? confirmData.item
    : confirmData) ?? {}) as Record<string, unknown>;

  if (item.status && item.status !== 'ready') {
    throw new ApiError({
      message: `Media "${options.filename}" (${pendingMediaId}) confirmed with unexpected status "${String(item.status)}".`,
      code: 'MEDIA_NOT_READY',
      endpoint: confirmEndpoint,
      suggestion: 'Retry pushing the article.',
    });
  }

  // IMPORTANT: Use the confirmed storageKey and url (EmDash rewrites storageKey to a double-ULID on confirm)
  const confirmedMediaId =
    (typeof item.id === 'string' && toMediaRecordId(item.id)) || pendingMediaId;
  const confirmedStorageKey =
    (typeof item.storageKey === 'string' && toStorageKey(item.storageKey)) || initialStorageKey;
  const confirmedUrl = toRootRelativeMediaUrl(
    typeof item.url === 'string' ? item.url : undefined,
    confirmedStorageKey,
    options.origin,
  );

  // Confirm transition: remove temporary initial storageKey entry when a new confirmed key is issued
  if (options.cache && confirmedStorageKey !== initialStorageKey) {
    options.cache.deleteMediaState(initialStorageKey);
  }

  options.cache?.saveMediaState({
    localHash,
    localContentHash: localHash,
    mediaId: confirmedMediaId,
    storageKey: confirmedStorageKey,
    url: confirmedUrl,
    status: 'uploaded',
  });

  // Best-effort sync of alt / caption to the media record itself (B-2)
  await syncRemoteMediaMetadata(
    confirmedMediaId,
    { alt: options.alt, caption: options.caption },
    { origin: options.origin, token: options.token, fetchFn },
  );

  return {
    mediaId: confirmedMediaId,
    storageKey: confirmedStorageKey,
    url: confirmedUrl,
    localHash,
    contentHash:
      typeof item.contentHash === 'string' && item.contentHash
        ? item.contentHash
        : serverContentHash,
    size: typeof item.size === 'number' ? item.size : bufferSize,
    mimeType: typeof item.mimeType === 'string' ? item.mimeType : mimeType,
    filename: typeof item.filename === 'string' ? item.filename : options.filename,
    width: typeof item.width === 'number' ? item.width : null,
    height: typeof item.height === 'number' ? item.height : null,
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : undefined,
    deduplicated: false,
  };
}

export async function uploadMediaFile(options: UploadMediaOptions): Promise<UploadMediaResult> {
  const fetchFn = createAuthedFetch(options);
  const rawFetchFn = options.fetchFn || fetch;
  const buffer =
    options.buffer ?? (options.filePath ? fs.readFileSync(options.filePath) : undefined);

  if (!buffer) {
    throw new Error('Either buffer or filePath must be provided to uploadMediaFile.');
  }

  const mimeType = options.contentType || resolveImageMimeType(options.filename);
  if (!mimeType) {
    throw new ApiError({
      message: `Unsupported image MIME type for "${options.filename}".`,
      code: 'INVALID_LOCAL_IMAGE_TYPE',
      endpoint: '/_emdash/api/media/upload-url',
      suggestion: 'Use a supported image format (.jpg, .jpeg, .png, .webp, .gif, .avif, .svg).',
    });
  }

  if (buffer.length > MAX_MEDIA_UPLOAD_BYTES) {
    throw new ApiError({
      message: `Image "${options.filename}" (${buffer.length} bytes) exceeds maximum upload size of ${MAX_MEDIA_UPLOAD_BYTES} bytes (50 MiB).`,
      code: 'LOCAL_IMAGE_SIZE_EXCEEDED',
      endpoint: '/_emdash/api/media/upload-url',
      suggestion: 'Compress or resize the image below 50 MiB before pushing.',
    });
  }

  const { localHash, serverContentHash } = computeMediaHashes(buffer);

  // [Dedup] Check local media_state for recovery from the "upload succeeded -> article PUT failed" window,
  // verifying against GET /_emdash/api/media/{mediaId} that the record has not been deleted on remote (B-4).
  if (options.cache) {
    const reusable = await resolveReusableUpload(options, fetchFn, localHash, serverContentHash);
    if (reusable) {
      return reusable;
    }
  }

  // [Phase A] Request upload target (or existing deduplicated record)
  const initialTarget = await requestUploadTarget(
    {
      filename: options.filename,
      contentType: mimeType,
      size: buffer.length,
      contentHash: serverContentHash,
    },
    { origin: options.origin, token: options.token, fetchFn },
  );

  // Handle server-side deduplication hit (B-1: fetch authoritative createdAt/dimensions via GET)
  if ('existing' in initialTarget) {
    return await finalizeServerDedupHit(
      options,
      fetchFn,
      initialTarget,
      localHash,
      buffer.length,
      mimeType,
      serverContentHash,
    );
  }

  let target: MediaUploadUrlResponse = initialTarget;

  // Check if expiresAt is already expired; if so, clean up old pending mediaId and re-request once
  if (target.expiresAt) {
    const expMs = Date.parse(target.expiresAt);
    if (!Number.isNaN(expMs) && expMs <= Date.now()) {
      await compensateOrphanMedia(target.mediaId, {
        origin: options.origin,
        token: options.token,
        fetchFn,
      });
      const retriedTarget = await requestUploadTarget(
        {
          filename: options.filename,
          contentType: mimeType,
          size: buffer.length,
          contentHash: serverContentHash,
        },
        { origin: options.origin, token: options.token, fetchFn },
      );
      if ('existing' in retriedTarget) {
        return await finalizeServerDedupHit(
          options,
          fetchFn,
          retriedTarget,
          localHash,
          buffer.length,
          mimeType,
          serverContentHash,
        );
      }
      target = retriedTarget;
    }
  }

  const pendingMediaId = target.mediaId;
  const initialStorageKey = target.storageKey;

  // Record pending state immediately so we never lose track of the created server record
  options.cache?.saveMediaState({
    localHash,
    mediaId: pendingMediaId,
    storageKey: initialStorageKey,
    url: toRootRelativeMediaUrl(undefined, initialStorageKey, options.origin),
    status: 'pending',
  });

  try {
    // [Phase B] Stream binary via PUT (either same-origin streaming or signed external URL)
    await putBinaryStream(options, fetchFn, rawFetchFn, target, mimeType, buffer);

    // [Phase C] Confirm upload (`POST /_emdash/api/media/{mediaId}/confirm`), including the
    // confirm-transition state writes as its legitimate side effect (inseparable from the
    // storageKey rewrite EmDash performs on confirm — see AGENTS.md media invariants).
    return await confirmUpload(
      options,
      fetchFn,
      pendingMediaId,
      initialStorageKey,
      localHash,
      serverContentHash,
      buffer.length,
      mimeType,
    );
  } catch (err) {
    // [Compensation] Clean up orphan pending/failed record on server. This block intentionally
    // stays in the orchestrator body: the alreadyReadyItem path merges failure handling with a
    // success return, and must not be scattered across phase functions.
    const comp = await compensateOrphanMedia(pendingMediaId, {
      origin: options.origin,
      token: options.token,
      fetchFn,
    });

    if (comp.alreadyReadyItem) {
      const readyItem = comp.alreadyReadyItem;
      const confirmedMediaId =
        (typeof readyItem.id === 'string' && toMediaRecordId(readyItem.id)) || pendingMediaId;
      const confirmedStorageKey =
        (typeof readyItem.storageKey === 'string' && toStorageKey(readyItem.storageKey)) ||
        initialStorageKey;
      const confirmedUrl = toRootRelativeMediaUrl(
        typeof readyItem.url === 'string' ? readyItem.url : undefined,
        confirmedStorageKey,
        options.origin,
      );
      if (options.cache && confirmedStorageKey !== initialStorageKey) {
        options.cache.deleteMediaState(initialStorageKey);
      }
      options.cache?.saveMediaState({
        localHash,
        localContentHash: localHash,
        mediaId: confirmedMediaId,
        storageKey: confirmedStorageKey,
        url: confirmedUrl,
        status: 'uploaded',
      });
      return {
        mediaId: confirmedMediaId,
        storageKey: confirmedStorageKey,
        url: confirmedUrl,
        localHash,
        contentHash: serverContentHash,
        size: buffer.length,
        mimeType,
        filename: options.filename,
        deduplicated: false,
      };
    }

    if (comp.compensated) {
      options.cache?.deleteMediaState(initialStorageKey);
      options.cache?.deleteMediaStateByContentHash(localHash);
    } else {
      options.cache?.saveMediaState({
        localHash,
        mediaId: pendingMediaId,
        storageKey: initialStorageKey,
        url: toRootRelativeMediaUrl(undefined, initialStorageKey, options.origin),
        status: 'failed',
      });
      if (err instanceof ApiError) {
        throw new ApiError({
          message: `${err.message} (Orphan pending media record ${pendingMediaId} could not be automatically deleted).`,
          code: err.code,
          status: err.status,
          endpoint: err.endpoint,
          suggestion: `Manually delete pending media ID "${pendingMediaId}" via EmDash Admin (/admin/media) or DELETE /_emdash/api/media/${pendingMediaId}.`,
        });
      }
    }

    throw err;
  }
}
