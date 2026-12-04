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

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ContextResolver, McpMeta, ServerContext } from './context.js';
import { ApiError } from '../client/error.js';
import { SyncPruneConflictError } from '../sync/orchestrator.js';
import { PushValidationError } from '../sync/push/index.js';
import { AmbiguousProfileError } from '../utils/profile.js';
import { FrontmatterParseError } from '../utils/frontmatter.js';
import { DuplicateSlugError } from '../sync/new.js';
import {
  UnpushedModificationsError,
  PublishedArticleDeletionForbiddenError,
} from '../sync/delete.js';
import { CanonicalHasUnpushedEditsError, QuarantinedPathRequiredError } from '../sync/conflicts.js';
import { MediaInUseDeletionForbiddenError } from '../sync/media/index.js';
import {
  TermHasChildrenDeletionForbiddenError,
  TermInUseDeletionForbiddenError,
} from '../sync/taxonomies.js';
import { formatMediaDeleteReport } from '../presentation/media_report.js';
import {
  getCurrentNetworkStats,
  resolveOfflineMode,
  runWithNetworkContext,
} from '../utils/network-policy.js';

function mergeNetworkStats(meta?: McpMeta): McpMeta | undefined {
  if (!meta) return undefined;
  const stats = getCurrentNetworkStats();
  if (!stats) return meta;
  return {
    ...meta,
    httpRequests: stats.httpRequests,
    ...(stats.offline ? { offline: true } : {}),
  };
}

function toolError(text: string): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text,
      },
    ],
  };
}

/**
 * Formats a successful MCP response as formatted JSON with optional _meta context.
 */
export function formatToolSuccess(data: Record<string, unknown>, meta?: McpMeta): CallToolResult {
  const effectiveMeta = mergeNetworkStats(meta);
  const payload = effectiveMeta ? { ...data, _meta: effectiveMeta } : data;
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

/**
 * Formats a successful plain-text MCP response with optional _meta context suffix.
 */
export function formatToolTextWithMeta(
  text: string,
  meta?: McpMeta,
  trailingText?: string,
): CallToolResult {
  const effectiveMeta = mergeNetworkStats(meta);
  const metaSuffix = effectiveMeta ? `\n\n_meta: ${JSON.stringify(effectiveMeta)}` : '';
  const tail = trailingText ? `\n\n${trailingText}` : '';
  return {
    content: [
      {
        type: 'text',
        text: `${text}${metaSuffix}${tail}`,
      },
    ],
  };
}

/**
 * Resolves the MCP ServerContext inside a guarded try/catch block so any profile/workspace
 * resolution error or subsequent handler exception is returned as a structured MCP tool error.
 */
export async function withResolvedContext<TArgs extends { profile?: string }>(
  resolveContext: ContextResolver,
  args: TArgs,
  handler: (ctx: ServerContext) => Promise<CallToolResult> | CallToolResult,
): Promise<CallToolResult> {
  let ctx: ServerContext | undefined;
  try {
    ctx = resolveContext(args.profile);
  } catch (error) {
    return formatToolError(error, ctx?.meta);
  }
  const offline = resolveOfflineMode({ configOfflineMode: ctx.config.offlineMode });
  return await runWithNetworkContext({ offline }, async () => {
    try {
      return await handler(ctx!);
    } catch (error) {
      return formatToolError(error, ctx?.meta);
    }
  });
}

/**
 * Formats a known Emit error into a structured MCP tool result with optional _meta context.
 *
 * Without this, the MCP SDK converts a thrown error into `createToolError(String(error))`,
 * which keeps only `error.message` and silently drops the structured diagnostics
 * (`[CODE]`, HTTP status, endpoint, suggestion) that CLI users receive through
 * `ApiError.toActionableString()`. AI agents need the same actionable detail.
 */
export function formatToolError(error: unknown, meta?: McpMeta): CallToolResult {
  const effectiveMeta = mergeNetworkStats(meta);
  const metaSuffix = effectiveMeta ? `\n\n_meta: ${JSON.stringify(effectiveMeta)}` : '';

  if (error instanceof ApiError) {
    return toolError(error.toActionableString() + metaSuffix);
  }

  if (error instanceof PushValidationError) {
    return toolError(
      JSON.stringify(
        {
          error: 'PREFLIGHT_VALIDATION_FAILED',
          message: error.message,
          errors: error.errors,
          ...(meta ? { _meta: meta } : {}),
        },
        null,
        2,
      ),
    );
  }

  if (error instanceof FrontmatterParseError) {
    return toolError(
      JSON.stringify(
        {
          error: error.code,
          message: error.message,
          filePath: error.filePath,
          line: error.line,
          reason: error.reason,
          suggestion: error.suggestion,
          ...(effectiveMeta ? { _meta: effectiveMeta } : {}),
        },
        null,
        2,
      ),
    );
  }

  if (error instanceof DuplicateSlugError) {
    return toolError(
      JSON.stringify(
        {
          error: error.code,
          message: error.message,
          slug: error.slug,
          existingId: error.existingId,
          existingFilePath: error.existingFilePath,
          existingStatus: error.existingStatus,
          suggestion: error.suggestion,
          ...(effectiveMeta ? { _meta: effectiveMeta } : {}),
        },
        null,
        2,
      ),
    );
  }

  if (
    error instanceof UnpushedModificationsError ||
    error instanceof PublishedArticleDeletionForbiddenError
  ) {
    return toolError(
      JSON.stringify(
        {
          error: error.code,
          message: error.message,
          filePath: error.filePath,
          id: error.id,
          suggestion: error.suggestion,
          ...(effectiveMeta ? { _meta: effectiveMeta } : {}),
        },
        null,
        2,
      ),
    );
  }

  if (error instanceof CanonicalHasUnpushedEditsError) {
    return toolError(
      JSON.stringify(
        {
          error: error.code,
          message: error.message,
          canonicalFilePath: error.canonicalFilePath,
          conflictFilePath: error.conflictFilePath,
          id: error.id,
          suggestion: error.suggestion,
          ...(effectiveMeta ? { _meta: effectiveMeta } : {}),
        },
        null,
        2,
      ),
    );
  }

  if (error instanceof QuarantinedPathRequiredError) {
    return toolError(
      JSON.stringify(
        {
          error: error.code,
          message: error.message,
          filePath: error.filePath,
          collection: error.collection,
          suggestion: error.suggestion,
          ...(effectiveMeta ? { _meta: effectiveMeta } : {}),
        },
        null,
        2,
      ),
    );
  }

  if (error instanceof MediaInUseDeletionForbiddenError) {
    return toolError(
      JSON.stringify(
        {
          error: error.code,
          message: error.message,
          referencedBy: error.referencedBy,
          items: error.items,
          report: formatMediaDeleteReport({
            dryRun: false,
            items: error.items,
            warnings: [
              '[LOCAL_REFERENCE_SCAN_ONLY] references from articles outside this workspace are NOT checked',
            ],
          }),
          suggestion: error.suggestion,
          ...(effectiveMeta ? { _meta: effectiveMeta } : {}),
        },
        null,
        2,
      ),
    );
  }

  if (error instanceof TermInUseDeletionForbiddenError) {
    return toolError(
      JSON.stringify(
        {
          error: error.code,
          message: error.message,
          taxonomy: error.taxonomy,
          slug: error.slug,
          referencedBy: error.referencedBy,
          suggestion: error.suggestion,
          ...(effectiveMeta ? { _meta: effectiveMeta } : {}),
        },
        null,
        2,
      ),
    );
  }

  if (error instanceof TermHasChildrenDeletionForbiddenError) {
    return toolError(
      JSON.stringify(
        {
          error: error.code,
          message: error.message,
          taxonomy: error.taxonomy,
          slug: error.slug,
          children: error.children,
          suggestion: error.suggestion,
          ...(effectiveMeta ? { _meta: effectiveMeta } : {}),
        },
        null,
        2,
      ),
    );
  }

  if (error instanceof SyncPruneConflictError || error instanceof AmbiguousProfileError) {
    return toolError(`❌ ${error.message}${metaSuffix}`);
  }

  const message = error instanceof Error ? error.message : String(error);
  return toolError(`❌ ${message}${metaSuffix}`);
}
