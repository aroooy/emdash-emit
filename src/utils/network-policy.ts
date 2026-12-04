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

import { AsyncLocalStorage } from 'node:async_hooks';
import { ApiError } from '../client/error.js';

export interface NetworkContextState {
  offline: boolean;
  httpRequests: number;
  offlineSuggestion?: string;
}

const networkStorage = new AsyncLocalStorage<NetworkContextState>();
let fallbackOfflineSuggestion: string | undefined;

/**
 * Parses `EMIT_OFFLINE` strictly:
 * - `'1'` or `'true'` (case-insensitive) -> `true`
 * - `'0'` or `'false'` (case-insensitive) -> `false`
 * - unset or other -> `undefined`
 */
export function parseEnvOffline(envValue = process.env.EMIT_OFFLINE): boolean | undefined {
  if (envValue === undefined) return undefined;
  const normalized = envValue.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true') return true;
  if (normalized === '0' || normalized === 'false') return false;
  return undefined;
}

/**
 * Pure Layer 0 precedence resolver for fail-closed offline mode:
 * `--offline` (CLI) > `EMIT_OFFLINE` env > `.emit/config.json` `offlineMode` > `false`.
 */
export function resolveOfflineMode(options?: {
  cliOffline?: boolean;
  configOfflineMode?: boolean;
}): boolean {
  if (options?.cliOffline === true) return true;
  const envVal = parseEnvOffline();
  if (envVal !== undefined) return envVal;
  return Boolean(options?.configOfflineMode);
}

/**
 * Executes `fn` inside an isolated AsyncLocalStorage network-policy & HTTP-accounting context.
 */
export function runWithNetworkContext<T>(
  options: { offline: boolean; offlineSuggestion?: string },
  fn: () => T,
): T {
  return networkStorage.run(
    {
      offline: options.offline,
      httpRequests: 0,
      ...(options.offlineSuggestion ? { offlineSuggestion: options.offlineSuggestion } : {}),
    },
    fn,
  );
}

/**
 * Sets or updates a contextual 0-HTTP fallback suggestion on the active network context.
 */
export function setNetworkOfflineSuggestion(suggestion: string | undefined): void {
  const store = networkStorage.getStore();
  if (store) {
    store.offlineSuggestion = suggestion;
  } else {
    fallbackOfflineSuggestion = suggestion;
  }
}

/**
 * Returns the active network stats, or `{ offline: true, httpRequests: 0 }` when `EMIT_OFFLINE`
 * is explicitly enabled outside a `runWithNetworkContext()` scope. Returns `undefined` in
 * uninitialized contexts (e.g. unit tests) when `EMIT_OFFLINE` is not forced.
 */
export function getCurrentNetworkStats(): { offline: boolean; httpRequests: number } | undefined {
  const store = networkStorage.getStore();
  if (store) {
    return { offline: store.offline, httpRequests: store.httpRequests };
  }
  if (parseEnvOffline() === true) {
    return { offline: true, httpRequests: 0 };
  }
  return undefined;
}

/**
 * Layer 0 choke point invoked immediately before every outbound `fetch`.
 * - In offline mode, throws `ApiError` (`OFFLINE_MODE_NETWORK_FORBIDDEN`) with a 0-HTTP alternative.
 * - Otherwise increments `store.httpRequests` when an active ALS store is present (no-op in unit tests
 *   without ALS unless `EMIT_OFFLINE` is explicitly `'1'`/`'true'`).
 */
export function assertNetworkAllowedAndCount(endpoint?: string, overrideSuggestion?: string): void {
  const store = networkStorage.getStore();
  const isOffline = store ? store.offline : parseEnvOffline() === true;
  if (isOffline) {
    const suggestion =
      overrideSuggestion ||
      store?.offlineSuggestion ||
      (!store ? fallbackOfflineSuggestion : undefined) ||
      'Use 0-HTTP commands (emit status, emit article-search, emit media-search, emit pull <id> --from-snapshot, emit new) or disable offline mode (EMIT_OFFLINE=0 / offlineMode: false).';
    throw new ApiError({
      message:
        'Network request blocked because Emit is in offline mode (EMIT_OFFLINE=1 / config.offlineMode / --offline).',
      code: 'OFFLINE_MODE_NETWORK_FORBIDDEN',
      status: 0,
      endpoint,
      suggestion,
    });
  }
  if (store) {
    store.httpRequests += 1;
  }
}
