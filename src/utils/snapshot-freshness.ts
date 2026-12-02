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

/**
 * Single source of truth for snapshot freshness (search/status/diagnostic 7-day threshold).
 * Intentionally separate from offline restore's `staleThresholdDays` (30d default, `>` check)
 * in `src/sync/pull/snapshot_pull.ts`.
 */
export const SNAPSHOT_STALE_DAYS = 7;

const MS_PER_DAY = 86_400_000;

/** Whole-day floor age of a snapshot capture relative to `nowMs` (matches search freshness framing). */
export function snapshotAgeDays(capturedAt: number, nowMs = Date.now()): number {
  return Math.max(0, Math.floor((nowMs - capturedAt) / MS_PER_DAY));
}

/** True when a snapshot capture is at least {@link SNAPSHOT_STALE_DAYS} days old. */
export function isSnapshotStale(capturedAt: number, nowMs = Date.now()): boolean {
  const ageDays = snapshotAgeDays(capturedAt, nowMs);
  return Number.isFinite(ageDays) ? ageDays >= SNAPSHOT_STALE_DAYS : false;
}
