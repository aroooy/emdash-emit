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

import { refreshAccessToken, type ResolvedAuth } from './auth.js';
import { ApiError } from './error.js';
import {
  articlePreviewUrlEndpoint,
  schemaCollectionsEndpoint,
  stripPreviewTokenFromUrl,
} from './endpoints.js';
import { assertNetworkAllowedAndCount } from '../utils/network-policy.js';
import { DEFAULT_COLLECTION } from '../utils/config.js';

export interface AuthenticatedFetchOptions extends RequestInit {
  auth?: ResolvedAuth;
  token?: string;
  refreshToken?: string;
  origin?: string;
  timeoutMs?: number;
  onTokenRefreshed?: (newAuth: ResolvedAuth) => void;
  fetchFn?: typeof fetch;
}

export interface SyncCredentials {
  origin?: string;
  token?: string;
  refreshToken?: string;
}

export interface AuthedFetchFactoryOptions extends SyncCredentials {
  auth?: ResolvedAuth;
  timeoutMs?: number;
  onTokenRefreshed?: (newAuth: ResolvedAuth) => void;
  fetchFn?: typeof fetch;
}

/**
 * Creates a fetch-compatible closure pre-bound with authentication, automatic 401 refresh,
 * and a default 30-second timeout per attempt.
 */
export function createAuthedFetch(options: AuthedFetchFactoryOptions): typeof fetch {
  return (input: string | URL | Request, init?: RequestInit) =>
    authenticatedFetch(input, {
      ...init,
      auth: options.auth,
      token: options.token,
      refreshToken: options.refreshToken,
      origin: options.origin,
      timeoutMs: options.timeoutMs,
      onTokenRefreshed: options.onTokenRefreshed,
      fetchFn: options.fetchFn,
    });
}

/**
 * Executes a fetch request with automatic OAuth token refresh on 401 Unauthorized.
 * If token/auth has a refreshToken and the server responds with 401, attempts to refresh
 * the token and retries the request once with the new token.
 */
export async function authenticatedFetch(
  input: string | URL | Request,
  options: AuthenticatedFetchOptions = {},
): Promise<Response> {
  const fetchFn = options.fetchFn || fetch;
  const { auth, token, refreshToken, origin, onTokenRefreshed, ...requestInit } = options;

  const effectiveToken = auth?.token || token;
  const effectiveRefreshToken = auth?.refreshToken || refreshToken;
  const effectiveOrigin = auth?.origin || origin;
  const timeoutMs = options.timeoutMs ?? 30_000;

  let headers = new Headers(requestInit.headers);
  if (effectiveToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${effectiveToken}`);
  }

  // Create per-request abort signal with timeout if caller did not supply one
  const getSignal = () => {
    if (requestInit.signal) return requestInit.signal;
    if (timeoutMs > 0 && typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal) {
      return AbortSignal.timeout(timeoutMs);
    }
    return undefined;
  };

  const executeFetch = async (reqHeaders: Headers): Promise<Response> => {
    const endpoint = typeof input === 'string' || input instanceof URL ? String(input) : undefined;
    assertNetworkAllowedAndCount(endpoint);
    try {
      return await fetchFn(input, {
        ...requestInit,
        headers: reqHeaders,
        signal: getSignal(),
      });
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        throw err;
      }
      const baseMsg = (err as Error)?.message || String(err);
      const cause = (err as { cause?: { message?: string; code?: string } })?.cause;
      const causeDetail =
        cause && (cause.message || cause.code) ? ` (${cause.message || cause.code})` : '';
      throw new ApiError({
        message: `Network request failed: ${baseMsg}${causeDetail}`,
        code: 'NETWORK_ERROR',
        endpoint,
        suggestion:
          'Verify the origin URL, network connectivity, DNS/VPN settings, and that the EmDash instance is reachable.',
      });
    }
  };

  let response = await executeFetch(headers);

  // If 401 and we have a refresh token, attempt automatic token recovery
  if (response.status === 401 && effectiveRefreshToken && effectiveOrigin) {
    try {
      const authToRefresh: ResolvedAuth = auth || {
        source: 'emdash-cli',
        token: effectiveToken || '',
        refreshToken: effectiveRefreshToken,
        origin: effectiveOrigin,
      };

      const refreshed = await refreshAccessToken(authToRefresh, undefined, fetchFn);
      if (onTokenRefreshed) {
        onTokenRefreshed(refreshed);
      }

      // Retry original request once with new token and a fresh timeout signal
      const retryHeaders = new Headers(requestInit.headers);
      retryHeaders.set('Authorization', `Bearer ${refreshed.token}`);

      response = await executeFetch(retryHeaders);
    } catch {
      // If refresh fails, return original 401 response so caller can handle
    }
  }

  return response;
}

export interface LiveVerificationResult {
  liveUrl?: string;
  status: 'pass' | 'fail' | 'skipped';
  pageStatus?: number;
  ogImageUrl?: string;
  ogImageStatus?: number;
  ogImageMethod?: 'HEAD' | 'GET';
  ogImageSkipped?: boolean;
  error?: string;
}

/**
 * Shared best-effort helper (used by preview, publish, and push) that requests a tokenized
 * preview URL from EmDash and derives the canonical token-free `liveUrl` by stripping `_preview`.
 * Never throws on 4xx/5xx/network/timeout errors.
 */
export async function fetchPreviewAndLiveUrls(options: {
  origin: string;
  collection: string;
  id: string;
  token?: string;
  refreshToken?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ previewUrl?: string; liveUrl?: string }> {
  if (!options.origin || !options.token) return {};
  try {
    const fetchFn = createAuthedFetch({
      origin: options.origin,
      token: options.token,
      refreshToken: options.refreshToken,
      fetchFn: options.fetchFn,
      timeoutMs: options.timeoutMs ?? 5000,
    });
    const res = await fetchFn(
      articlePreviewUrlEndpoint(options.origin, options.collection, options.id),
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.token}`,
          Accept: 'application/json',
        },
      },
    );
    if (!res.ok) return {};
    const json = (await res.json()) as Record<string, unknown>;
    const data = (json.data as Record<string, unknown> | undefined) ?? json;
    const rawUrl =
      typeof data.url === 'string'
        ? data.url
        : typeof data.previewUrl === 'string'
          ? data.previewUrl
          : undefined;
    if (!rawUrl || !rawUrl.trim()) return {};
    const trimmed = rawUrl.trim();
    let previewUrl = trimmed;
    try {
      previewUrl = new URL(trimmed, options.origin).toString();
    } catch {
      previewUrl = trimmed;
    }
    const liveUrl = stripPreviewTokenFromUrl(previewUrl);
    return { previewUrl, ...(liveUrl ? { liveUrl } : {}) };
  } catch {
    return {};
  }
}

/**
 * Unauthenticated short-timeout fetch for public live page and `og:image` verification.
 * Never attaches `Authorization` headers so tokens cannot leak to external/CDN domains.
 */
export async function fetchPublicWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 5000,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  assertNetworkAllowedAndCount(url);
  const signal =
    init.signal ??
    (typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined);
  return await fetchImpl(url, {
    ...init,
    ...(signal ? { signal } : {}),
  });
}

function extractOgImageFromHtml(html: string): string | undefined {
  const metaMatches = html.matchAll(/<meta\b[^>]*>/gi);
  for (const m of metaMatches) {
    const tag = m[0];
    const propMatch = tag.match(/\b(?:property|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const propVal = (propMatch?.[1] ?? propMatch?.[2] ?? propMatch?.[3] ?? '').trim().toLowerCase();
    if (propVal !== 'og:image') continue;
    const contentMatch = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const contentVal = (contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? '').trim();
    if (contentVal) return contentVal;
  }
  return undefined;
}

/**
 * Non-blocking post-publish smoke check: GETs `liveUrl` and probes `og:image` (HEAD, falling back
 * to GET on 405) using unauthenticated requests within a strict total budget (<= 10s default).
 */
export async function verifyLivePageAndOgImage(
  liveUrl: string | undefined,
  options?: {
    fetchFn?: typeof fetch;
    perRequestTimeoutMs?: number;
    totalBudgetMs?: number;
  },
): Promise<LiveVerificationResult> {
  if (!liveUrl) {
    return { status: 'skipped', error: 'no_live_url' };
  }
  const fetchImpl = options?.fetchFn ?? fetch;
  const perReqMs = options?.perRequestTimeoutMs ?? 5000;
  const totalBudgetMs = options?.totalBudgetMs ?? 10_000;
  const deadline = Date.now() + totalBudgetMs;

  const remainingTimeout = () => Math.max(250, Math.min(perReqMs, deadline - Date.now()));

  try {
    const pageRes = await fetchPublicWithTimeout(
      liveUrl,
      { method: 'GET', headers: { Accept: 'text/html' } },
      remainingTimeout(),
      fetchImpl,
    );
    const pageStatus = pageRes.status;
    if (pageStatus < 200 || pageStatus >= 300) {
      return { liveUrl, status: 'fail', pageStatus };
    }

    const html = await pageRes.text().catch(() => '');
    const rawOg = extractOgImageFromHtml(html);
    if (!rawOg) {
      return { liveUrl, status: 'pass', pageStatus, ogImageSkipped: true };
    }

    let ogImageUrl: string;
    try {
      ogImageUrl = new URL(rawOg, liveUrl).toString();
    } catch {
      return { liveUrl, status: 'pass', pageStatus, ogImageSkipped: true };
    }

    if (Date.now() >= deadline) {
      return { liveUrl, status: 'fail', pageStatus, ogImageUrl, error: 'timeout' };
    }

    let ogImageMethod: 'HEAD' | 'GET' = 'HEAD';
    let imgRes = await fetchPublicWithTimeout(
      ogImageUrl,
      { method: 'HEAD' },
      remainingTimeout(),
      fetchImpl,
    );
    if (imgRes.status === 405 && Date.now() < deadline) {
      ogImageMethod = 'GET';
      imgRes = await fetchPublicWithTimeout(
        ogImageUrl,
        { method: 'GET' },
        remainingTimeout(),
        fetchImpl,
      );
    }
    const ogImageStatus = imgRes.status;
    const ok = ogImageStatus >= 200 && ogImageStatus < 300;
    return {
      liveUrl,
      status: ok ? 'pass' : 'fail',
      pageStatus,
      ogImageUrl,
      ogImageStatus,
      ogImageMethod,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout =
      (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
      /timeout|timed out|abort/i.test(msg);
    return {
      liveUrl,
      status: 'fail',
      error: isTimeout ? 'timeout' : msg,
    };
  }
}

export interface RemoteCollectionsResult {
  collections: string[] | null;
  warning?: string;
}

export interface TargetCollectionsResolution {
  collections: string[];
  source: 'explicit' | 'config' | 'remote' | 'fallback';
  warning?: string;
}

/**
 * Queries `GET /_emdash/api/schema/collections` to discover remote EmDash collection slugs.
 * EmDash returns `{ data: [{ slug, ... }] }` on success (requires `schema:read`) and
 * `{ error: { code, message } }` on failure.
 *
 * Epistemic behavior:
 * - On `401` / `403`, returns `{ collections: null, warning }` explaining `schema:read` permission
 *   and how to configure `"collections"` in `.emit/config.json`.
 * - On `404` or `200` with an unrecognized payload shape, returns `{ collections: null, warning }`
 *   so callers fall back safely without guessing.
 * - `OfflineModeError` is always re-thrown (fail-closed).
 */
export async function fetchRemoteCollections(options: {
  origin: string;
  token: string;
  refreshToken?: string;
  defaultCollection?: string;
  fetchFn?: typeof fetch;
}): Promise<RemoteCollectionsResult> {
  const fallback = options.defaultCollection || DEFAULT_COLLECTION;
  const authedFetch = createAuthedFetch({
    origin: options.origin,
    token: options.token,
    refreshToken: options.refreshToken,
    fetchFn: options.fetchFn,
  });

  const url = schemaCollectionsEndpoint(options.origin);
  try {
    const res = await authedFetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    if (res.status === 401 || res.status === 403) {
      return {
        collections: null,
        warning: `[COLLECTION_DISCOVERY] schema:read not available for this token (${res.status}) — defaulting to "${fallback}". Set "collections" in .emit/config.json to sync more collections without this permission.`,
      };
    }

    if (!res.ok) {
      return {
        collections: null,
        warning: `[COLLECTION_DISCOVERY] GET /_emdash/api/schema/collections returned HTTP ${res.status} — defaulting to "${fallback}". Set "collections" in .emit/config.json to configure target collections explicitly.`,
      };
    }

    const body = (await res.json().catch(() => null)) as unknown;
    let rawList: unknown[] | null = null;
    if (body && typeof body === 'object') {
      const obj = body as { data?: unknown; items?: unknown };
      if (Array.isArray(obj.data)) {
        rawList = obj.data;
      } else if (
        obj.data &&
        typeof obj.data === 'object' &&
        Array.isArray((obj.data as { items?: unknown }).items)
      ) {
        rawList = (obj.data as { items: unknown[] }).items;
      } else if (Array.isArray(obj.items)) {
        rawList = obj.items;
      }
    }

    if (!rawList) {
      return {
        collections: null,
        warning: `[COLLECTION_DISCOVERY] Unexpected response shape from GET /_emdash/api/schema/collections — defaulting to "${fallback}". Set "collections" in .emit/config.json to configure target collections explicitly.`,
      };
    }

    const slugs: string[] = [];
    const seen = new Set<string>();
    for (const item of rawList) {
      if (
        item &&
        typeof item === 'object' &&
        (item as { hidden?: unknown }).hidden !== true &&
        typeof (item as { slug?: unknown }).slug === 'string'
      ) {
        const slug = (item as { slug: string }).slug.trim();
        if (slug && !seen.has(slug)) {
          seen.add(slug);
          slugs.push(slug);
        }
      }
    }

    if (slugs.length === 0) {
      return {
        collections: null,
        warning: `[COLLECTION_DISCOVERY] GET /_emdash/api/schema/collections returned no valid collection slugs — defaulting to "${fallback}".`,
      };
    }

    return { collections: slugs };
  } catch (err) {
    if (err instanceof ApiError && err.code === 'OFFLINE_MODE_NETWORK_FORBIDDEN') {
      throw err;
    }
    return {
      collections: null,
      warning: `[COLLECTION_DISCOVERY] Failed to query /_emdash/api/schema/collections (${err instanceof Error ? err.message : String(err)}) — defaulting to "${fallback}".`,
    };
  }
}

/**
 * Config-first collection resolution for batch remote commands (`pull`, `snapshot`):
 * 1. Explicit `-c` / `collection` argument -> `[explicit]` (0 extra HTTP).
 * 2. Explicit `config.collections` array -> `config.collections` (0 extra HTTP).
 * 3. Remote `GET /_emdash/api/schema/collections` discovery -> returned slugs.
 * 4. Fallback -> `[config.defaultCollection]` with epistemic warning.
 */
export async function resolveRemoteTargetCollections(options: {
  explicitCollection?: string;
  configCollections?: readonly string[];
  defaultCollection?: string;
  origin: string;
  token: string;
  refreshToken?: string;
  fetchFn?: typeof fetch;
}): Promise<TargetCollectionsResolution> {
  const defaultCollection = options.defaultCollection?.trim() || DEFAULT_COLLECTION;

  if (options.explicitCollection && options.explicitCollection.trim()) {
    return {
      collections: [options.explicitCollection.trim()],
      source: 'explicit',
    };
  }

  if (Array.isArray(options.configCollections) && options.configCollections.length > 0) {
    const deduped = Array.from(
      new Set(options.configCollections.map((c) => c.trim()).filter((c) => c.length > 0)),
    );
    if (deduped.length > 0) {
      return {
        collections: deduped,
        source: 'config',
      };
    }
  }

  const remote = await fetchRemoteCollections({
    origin: options.origin,
    token: options.token,
    refreshToken: options.refreshToken,
    defaultCollection,
    fetchFn: options.fetchFn,
  });

  if (remote.collections && remote.collections.length > 0) {
    return {
      collections: remote.collections,
      source: 'remote',
    };
  }

  return {
    collections: [defaultCollection],
    source: 'fallback',
    warning: remote.warning,
  };
}
