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

/** Top-level workspace directory containing all content collections (`content/<collection>/...`). */
export const CONTENT_DIR = 'content';

export interface WorkspacePaths {
  root: string;
  emitDir: string;
  configPath: string;
  dbPath: string;
  contentDir: string;
}

/**
 * Searches upwards from `startDir` (defaults to process.cwd()) for the `.emit` workspace directory.
 * Returns the absolute directory path if found, or null otherwise.
 */
export function findWorkspaceRoot(startDir: string = process.cwd()): string | null {
  let currentDir = path.resolve(startDir);

  while (true) {
    const emitPath = path.join(currentDir, '.emit');

    try {
      if (fs.existsSync(emitPath) && fs.statSync(emitPath).isDirectory()) {
        return currentDir;
      }
    } catch {
      // Permission errors or similar; ignore and continue upwards
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      // Reached filesystem root
      break;
    }
    currentDir = parentDir;
  }

  return null;
}

/**
 * Ensures the command is executed inside an Emit workspace.
 * Throws an error with actionable guidance if no `.emit` directory is found.
 */
export function requireWorkspaceRoot(startDir: string = process.cwd()): string {
  const root = findWorkspaceRoot(startDir);
  if (!root) {
    throw new Error(
      'Not inside an Emit workspace (no .emit directory found). Run "emit init" or navigate inside a valid workspace.',
    );
  }
  return root;
}

/**
 * Resolves standard paths for an Emit workspace.
 */
export function getWorkspacePaths(workspaceRoot: string): WorkspacePaths {
  const root = path.resolve(workspaceRoot);
  const emitDir = path.join(root, '.emit');

  return {
    root,
    emitDir,
    configPath: path.join(emitDir, 'config.json'),
    dbPath: path.join(emitDir, 'cache.db'),
    contentDir: path.join(root, CONTENT_DIR),
  };
}

/**
 * Returns the absolute directory path for a collection (`<root>/content/<collection>`).
 */
export function collectionDir(workspaceRoot: string, collection: string): string {
  return path.join(path.resolve(workspaceRoot), CONTENT_DIR, collection);
}

/**
 * Discovers local collections present under `<workspaceRoot>/content/`, merged with
 * configured `collections` and `defaultCollection` (deduplicated, preserving configured order).
 */
export function discoverLocalCollections(
  workspaceRoot: string,
  config?: { defaultCollection?: string; collections?: readonly string[] },
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  const pushUnique = (name: string | undefined): void => {
    const trimmed = name?.trim();
    if (!trimmed || trimmed.startsWith('.') || seen.has(trimmed)) return;
    seen.add(trimmed);
    result.push(trimmed);
  };

  if (Array.isArray(config?.collections)) {
    for (const c of config.collections) {
      pushUnique(c);
    }
  }
  pushUnique(config?.defaultCollection);

  const contentRoot = path.join(path.resolve(workspaceRoot), CONTENT_DIR);
  if (fs.existsSync(contentRoot)) {
    try {
      const entries = fs
        .readdirSync(contentRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => e.name)
        .sort();
      for (const name of entries) {
        pushUnique(name);
      }
    } catch {
      // Ignore unreadable content directory
    }
  }

  // Backward-compatibility final fallback when neither config nor content/ directories exist yet
  if (result.length === 0) {
    result.push('posts');
  }
  return result;
}

/**
 * Local Layer 0 reserved directory names excluded from locale discovery.
 * Kept as a local constant in Layer 0 (Axis 0 forbids importing Layer 1/2 helpers here).
 */
const RESERVED_LOCALE_DIR_NAMES = new Set(['drafts', '_trash', 'conflicts', 'draft', 'published']);

function readLocaleSubdirs(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) return [];
  try {
    return fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter(
        (e) =>
          e.isDirectory() &&
          !e.name.startsWith('.') &&
          !RESERVED_LOCALE_DIR_NAMES.has(e.name.toLowerCase()),
      )
      .map((e) => e.name.trim().toLowerCase())
      .filter((name) => name.length > 0);
  } catch {
    return [];
  }
}

/**
 * Discovers locale directories present directly under `<workspaceRoot>/content/<collection>/`.
 */
export function discoverCollectionLocales(workspaceRoot: string, collection: string): string[] {
  const root = path.resolve(workspaceRoot);
  return Array.from(new Set(readLocaleSubdirs(path.join(root, CONTENT_DIR, collection)))).sort();
}

/**
 * Discovers all distinct locale directories across `categories/`, `tags/`, and
 * `content/<collection>/` for the given collections (or all discovered local collections).
 */
export function discoverWorkspaceLocales(
  workspaceRoot: string,
  collections?: readonly string[],
): string[] {
  const root = path.resolve(workspaceRoot);
  const found = new Set<string>();

  for (const dirName of ['categories', 'tags']) {
    for (const loc of readLocaleSubdirs(path.join(root, dirName))) {
      found.add(loc);
    }
  }

  const targetCollections =
    collections && collections.length > 0 ? collections : discoverLocalCollections(root);
  for (const col of targetCollections) {
    for (const loc of readLocaleSubdirs(path.join(root, CONTENT_DIR, col))) {
      found.add(loc);
    }
  }

  return Array.from(found).sort();
}
