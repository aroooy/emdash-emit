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

import type { MapperOptions } from '../../client/mapper.js';
import type { LiveVerificationResult } from '../../client/http.js';
import type { CacheDatabase } from '../../db/cache.js';
import type { TaxonomyCandidates } from '../../utils/frontmatter.js';
import type { loadLocalTaxonomyMaps } from '../taxonomies.js';

import type { PreflightError } from '../preflight.js';

export type TaxonomyResolutionStrategy = 'union' | 'local' | 'remote';

export interface PushOptions extends MapperOptions {
  workspaceRoot: string;
  cache: CacheDatabase;
  origin: string;
  token: string;
  refreshToken?: string;
  fetchFn?: typeof fetch;
  allowPublish?: boolean;
  /**
   * Explicit bypass for Guard G9 when <!--ec:block ... --> opaque block JSON or structure was modified.
   */
  allowModifiedOpaqueBlocks?: boolean;
  knownTaxonomies?: Record<string, string[]>;
  candidates?: TaxonomyCandidates;
  /** Pre-loaded local taxonomy maps shared across batch pushAll() to avoid repeated disk reads. */
  taxonomyMaps?: ReturnType<typeof loadLocalTaxonomyMaps>;
  resolveTaxonomy?: TaxonomyResolutionStrategy;
  force?: boolean;
  /**
   * Explicit confirmation required to clear all remote assignments for a taxonomy.
   */
  allowWipeTaxonomies?: boolean;
  /**
   * Skip pre-PUT audit of remote taxonomy assignments (defaults to false).
   */
  noTaxonomyAudit?: boolean;
  /**
   * Allow push even if unapplied taxonomy updates remain pending in sync_state.
   */
  allowUnappliedTaxonomies?: boolean;
  /**
   * Explicit confirmation required to push an article that is marked delete_pending.
   */
  revive?: boolean;
  /**
   * Write mirrored body images into the local file as article-relative `../../media/<storageKey>` references,
   * at the depth derived from the article's own path.
   */
  localMediaRefs?: boolean;
  /** Fetch tokenized preview URL after live publish to derive `liveUrl` (default true). */
  fetchPreviewUrl?: boolean;
  /** Opt-in post-publish smoke check against `liveUrl` and its `og:image` (default false). */
  verifyLive?: boolean;
  /** Expand full lists in push warnings (e.g. reused already-promoted media paths). */
  verbose?: boolean;
}

export interface ResolvedTaxonomyItem {
  input: string;
  resolved: string;
  id?: string;
}

export interface PushTimingsMs {
  taxonomyPromoteMs?: number;
  bylineSyncMs?: number;
  mediaMs?: number;
  auditMs?: number;
  writeRequestMs?: number;
  taxonomyApplyMs?: number;
  commitMs?: number;
  totalMs: number;
}

export interface PushResult {
  success: boolean;
  id: string;
  rev: string;
  filePath: string;
  previousId?: string;
  previousFilePath?: string;
  conflict: boolean;
  taxonomyConflict?: boolean;
  hasDraftRevision?: boolean;
  adminUrl?: string;
  liveUrl?: string;
  liveCheck?: LiveVerificationResult;
  warnings: string[];
  /**
   * Informational push-time notices rendered as ℹ️ (CLI and MCP alike): e.g. featuredImage
   * snapshot confirmations and storageKey→record-id normalizations (v0.2.6 R6/R12) or slug
   * divergence infos (R9). Distinct from `warnings` — they never ask for action.
   */
  notices?: string[];
  timingsMs?: PushTimingsMs;
  errors?: PreflightError[];
  resolvedTaxonomies?: {
    categories?: ResolvedTaxonomyItem[];
    tags?: ResolvedTaxonomyItem[];
    [taxonomy: string]: ResolvedTaxonomyItem[] | undefined;
  };
}
