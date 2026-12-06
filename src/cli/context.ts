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

import type { Command } from 'commander';
import type { CacheDatabase } from '../db/cache.js';
import type { ResolvedAuth } from '../client/auth.js';
import type { WorkspacePaths } from '../utils/workspace.js';
import { resolveLocalMediaRefsOption } from '../utils/media-ref-precedence.js';
import { persistLocalMediaRefs, type EmitConfig } from '../utils/config.js';
import { AmbiguousProfileError } from '../utils/profile.js';
import {
  CacheSchemaMismatchError,
  NoAuthenticationError,
  WorkspaceNotFoundError,
  normalizeOrigin,
  resolveOriginPriority,
  resolveWorkspaceContext,
  sameOrigin,
  type OriginResolution,
  type OriginSources,
} from '../utils/workspace-context.js';

export {
  normalizeOrigin,
  sameOrigin,
  resolveOriginPriority,
  type OriginSources,
  type OriginResolution,
};

export interface CliContext {
  root: string;
  paths: WorkspacePaths;
  cache: CacheDatabase;
  config: EmitConfig;
  auth: ResolvedAuth;
  origin: string;
}

export type CliContextResolver = (
  profileName?: string,
  options?: { optionalAuth?: boolean },
) => CliContext;

export function createCliContextResolver(): CliContextResolver {
  return (profileName?: string, resolverOptions?: { optionalAuth?: boolean }): CliContext => {
    try {
      const resolved = resolveWorkspaceContext({
        profileName,
        optionalAuth: resolverOptions?.optionalAuth,
      });
      if (resolved.originWarning) {
        console.warn(resolved.originWarning);
      }
      if (resolved.driftWarning) {
        console.warn(resolved.driftWarning);
      }
      return {
        root: resolved.root,
        paths: resolved.paths,
        cache: resolved.cache,
        config: resolved.config,
        auth: resolved.auth,
        origin: resolved.origin,
      };
    } catch (err: unknown) {
      if (err instanceof NoAuthenticationError) {
        console.error('❌ Error: No authentication found.');
        console.error('   Please run "emit profile add <name> --origin <url> --token <token>"');
        console.error('   or set EMDASH_TOKEN environment variable.');
        process.exit(1);
      }
      if (err instanceof AmbiguousProfileError) {
        console.error(`\n❌ Error: ${err.message}\n`);
        process.exit(1);
      }
      if (err instanceof WorkspaceNotFoundError) {
        console.error('❌ Error: Current directory is not inside an Emit workspace.');
        console.error('   Run "emit init" to initialize this directory, or "cd" into a workspace.');
        process.exit(1);
      }
      if (err instanceof CacheSchemaMismatchError) {
        console.error(`\n❌ Error: ${err.message}\n`);
        process.exit(1);
      }
      throw err;
    }
  };
}

/**
 * Resolves the effective `localMediaRefs` setting for a CLI command (`--local-media-refs` / `--no-local-media-refs`)
 * and persists explicit changes into `.emit/config.json`.
 */
export function resolveAndPersistLocalMediaRefs(
  ctx: Pick<CliContext, 'root' | 'config'>,
  optionValue: boolean | undefined,
): boolean | undefined {
  const localMediaRefs = resolveLocalMediaRefsOption(optionValue, ctx.config);
  if (optionValue === true && ctx.config.localMediaRefs !== true) {
    persistLocalMediaRefs(ctx.root, true);
  } else if (optionValue === false && ctx.config.localMediaRefs === true) {
    persistLocalMediaRefs(ctx.root, false);
  }
  return localMediaRefs;
}

/**
 * Resolves a boolean CLI option explicitly passed on the command line.
 * Returns true if --<name> was passed, false if --no-<name> was passed,
 * or undefined if the option was not explicitly provided by the user.
 */
export function resolveExplicitBooleanOption(
  cmd: Command,
  optionName: string,
): boolean | undefined {
  if (
    typeof cmd.getOptionValueSource === 'function' &&
    cmd.getOptionValueSource(optionName) === 'cli'
  ) {
    return Boolean(cmd.getOptionValue(optionName));
  }
  return undefined;
}
