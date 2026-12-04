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
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CacheDatabase } from '../src/db/cache.js';
import { asMediaRecordId, asStorageKey } from '../src/utils/media-id.js';
import { initWorkspace, loadConfig } from '../src/utils/config.js';
import { serializeMarkdown, type Frontmatter } from '../src/utils/frontmatter.js';
import { calculateHash } from '../src/sync/workspace/index.js';
import { runWorkspaceDoctor, scanArticleMediaDetailed } from '../src/sync/doctor.js';
import { collectArticleStorageKeys } from '../src/sync/media/index.js';

describe('Workspace Doctor Diagnostics (emit doctor / sync_doctor)', () => {
  let tempDir: string;
  let cache: CacheDatabase;
  let origHome: string | undefined;
  const articleId = '01M67DOCTOR000000000000001';

  beforeEach(() => {
    origHome = process.env.HOME;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-doctor-test-'));
    process.env.HOME = tempDir;
    initWorkspace(tempDir, {
      origin: 'https://aroooy.net',
      createdWithVersion: '0.1.9',
      lastSyncedVersion: '0.1.10',
    });
    const dbPath = path.join(tempDir, '.emit', 'cache.db');
    cache = new CacheDatabase(dbPath);
  });

  afterEach(() => {
    cache.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (origHome !== undefined) {
      process.env.HOME = origHome;
    } else {
      delete process.env.HOME;
    }
  });

  function setupHealthyArticle(options?: { frontmatter?: Partial<Frontmatter>; body?: string }) {
    const frontmatter: Frontmatter = {
      id: articleId,
      slug: 'doctor-healthy-post',
      title: 'Doctor Healthy Post',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: { categories: ['tech'] },
      bylines: [],
      ...options?.frontmatter,
    };
    const body = options?.body ?? 'Healthy Content\n';
    const content = serializeMarkdown(frontmatter, body);
    const relPath = path.join(
      'content',
      'posts',
      'ja',
      'draft',
      `20261108_${articleId}-doctor-healthy-post.md`,
    );
    const fullPath = path.join(tempDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content, 'utf8');

    const hash = calculateHash(content);
    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: hash,
      remoteRev: 'rev-1',
      status: 'draft',
      slug: 'doctor-healthy-post',
      lastSyncedAt: 1700000000,
    });
    cache.saveBaseSnapshot({
      id: articleId,
      rev: 'rev-1',
      frontmatterYaml: JSON.stringify(frontmatter),
      bodyMarkdown: body,
      hash,
      savedAt: 1700000000,
    });
    return { relPath, fullPath };
  }

  it('reports healthy status for a clean, consistent workspace', async () => {
    setupHealthyArticle();
    const config = loadConfig(tempDir);

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config,
      profileName: 'default',
      profileOrigin: 'https://aroooy.net',
    });

    expect(report.overallStatus).toBe('healthy');
    expect(report.createdWithVersion).toBe('0.1.9');
    expect(report.lastSyncedVersion).toBe('0.1.10');

    const vCheck = report.checks.find((c) => c.id === 'version_compatibility');
    expect(vCheck?.status).toBe('ok');

    const oCheck = report.checks.find((c) => c.id === 'origin_consistency');
    expect(oCheck?.status).toBe('ok');

    const fCheck = report.checks.find((c) => c.id === 'frontmatter_integrity');
    expect(fCheck?.status).toBe('ok');

    const cCheck = report.checks.find((c) => c.id === 'conflicts_quarantine');
    expect(cCheck?.status).toBe('ok');
  });

  it('detects origin mismatch and quarantined files as warnings', async () => {
    setupHealthyArticle();

    // Create a quarantined conflict file
    const conflictsDir = path.join(tempDir, 'content', 'posts', 'conflicts');
    fs.mkdirSync(conflictsDir, { recursive: true });
    fs.writeFileSync(
      path.join(conflictsDir, `20261108_${articleId}-doctor-healthy-post.conflict.md`),
      'conflict',
      'utf8',
    );

    const config = loadConfig(tempDir);
    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config,
      profileName: 'staging',
      profileOrigin: 'https://staging.example.com', // mismatch with config origin
    });

    expect(report.overallStatus).toBe('warnings');

    const oCheck = report.checks.find((c) => c.id === 'origin_consistency');
    expect(oCheck?.status).toBe('warning');
    expect(oCheck?.message).toContain('Config origin (https://aroooy.net) differs');

    const cCheck = report.checks.find((c) => c.id === 'conflicts_quarantine');
    expect(cCheck?.status).toBe('warning');
    expect(cCheck?.message).toContain('1 quarantined file(s) found');
  });

  /**
   * v0.1.38 P2 — T2-2: the workspace link check reports drift and otherwise stays silent, and it must land
   * immediately after `origin_consistency` so the report reads origin first, then path. Pushing an `ok` line
   * for a profile with no registered workspace would add noise to every healthy report without saying anything,
   * which is why that case asserts absence rather than success.
   */
  it('reports a drifted workspace link as a warning naming the re-link command', async () => {
    const config = loadConfig(tempDir);
    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config,
      profileName: 'aroooy.net',
      profileOrigin: 'https://aroooy.net',
      // Registered to a folder that no longer exists — the workspace moved here.
      profileWorkspace: path.join(tempDir, '..', 'old-location', 'my-blog'),
    });

    expect(report.overallStatus).toBe('warnings');

    const linkCheck = report.checks.find((c) => c.id === 'workspace_link_consistency');
    expect(linkCheck?.status).toBe('warning');
    expect(linkCheck?.message).toContain('Profile "aroooy.net" is registered to');
    expect(linkCheck?.suggestion).toContain('emit init --profile aroooy.net');

    // Sequence: the link check sits directly after the origin check, inside the synchronous environment group.
    const ids = report.checks.map((c) => c.id);
    expect(ids.indexOf('workspace_link_consistency')).toBe(ids.indexOf('origin_consistency') + 1);
  });

  it('omits the workspace link check when the link matches or no workspace is registered', async () => {
    const config = loadConfig(tempDir);

    // Matching link — nothing to report.
    const matched = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config,
      profileName: 'aroooy.net',
      profileOrigin: 'https://aroooy.net',
      profileWorkspace: tempDir,
    });
    expect(matched.checks.map((c) => c.id)).not.toContain('workspace_link_consistency');
    expect(matched.overallStatus).toBe('healthy');

    // No registered workspace at all — there is no link to have gone stale.
    const unlinked = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config,
      profileName: 'aroooy.net',
      profileOrigin: 'https://aroooy.net',
    });
    expect(unlinked.checks.map((c) => c.id)).not.toContain('workspace_link_consistency');
  });

  it('reports healable frontmatter syntax errors as a pull-repairable warning', async () => {
    const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
    fs.mkdirSync(draftDir, { recursive: true });
    // Legacy unquoted percent-encoded taxonomy slug: invalid YAML but leniently repairable
    fs.writeFileSync(
      path.join(draftDir, '20261108_01M67HEALABLE0000000000001-legacy.md'),
      [
        '---',
        'id: 01M67HEALABLE0000000000001',
        'slug: legacy-quoting',
        'title: "Legacy Quoting"',
        'collection: posts',
        'status: draft',
        'locale: ja',
        'taxonomies:',
        '  categories:',
        '    - %e6%9c%aa%e5%88%86%e9%a1%9e',
        '---',
        '',
        'Legacy body.',
      ].join('\n'),
      'utf8',
    );

    const config = loadConfig(tempDir);
    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config,
    });

    expect(report.overallStatus).toBe('warnings');
    const fCheck = report.checks.find((c) => c.id === 'frontmatter_integrity');
    expect(fCheck?.status).toBe('warning');
    expect(fCheck?.message).toContain('repair automatically');
    expect(fCheck?.message).toContain('emit pull');
  });

  it('detects unrecoverable frontmatter syntax errors as error', async () => {
    const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
    fs.mkdirSync(draftDir, { recursive: true });
    // Write invalid yaml that cannot be repaired
    fs.writeFileSync(
      path.join(draftDir, '20261108_01M67CORRUPT0000000000001-broken.md'),
      '---\n:::invalid yaml:::\n---\nbody\n',
      'utf8',
    );

    const config = loadConfig(tempDir);
    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config,
    });

    expect(report.overallStatus).toBe('errors');
    const fCheck = report.checks.find((c) => c.id === 'frontmatter_integrity');
    expect(fCheck?.status).toBe('error');
    expect(fCheck?.message).toContain('unrecoverable frontmatter syntax errors');
  });

  it('detects missing referenced media files as warnings', async () => {
    const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
    fs.mkdirSync(draftDir, { recursive: true });

    const frontmatter: Frontmatter = {
      id: articleId,
      slug: 'media-ref-post',
      title: 'Media Ref Post',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    const body = 'Check this image: ![img](../../../../media/20261108_missing_image.png)\n';
    fs.writeFileSync(
      path.join(draftDir, `20261108_${articleId}-media-ref-post.md`),
      serializeMarkdown(frontmatter, body),
      'utf8',
    );

    const config = loadConfig(tempDir);
    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config,
    });

    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('warning');
    expect(mCheck?.message).toContain('missing from disk');
    // A missing local mirror is not a broken reference: the warning must teach the two ID spaces and
    // point at the standalone specification so neither humans nor agents chase a phantom data loss.
    expect(mCheck?.message).toContain('docs/media-id-spaces.md');
    expect(mCheck?.message).toContain('storage keys');
  });

  it('correctly resolves canonical storageKey media references against companion YAML (D1)', async () => {
    const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
    const mediaDir = path.join(tempDir, 'media');
    fs.mkdirSync(draftDir, { recursive: true });
    fs.mkdirSync(mediaDir, { recursive: true });

    // Companion YAML in media/
    const companionYaml = [
      'id: 01M67MEDIA000000000000001',
      'filename: sample.png',
      'storageKey: uploads/2026/11/sample.png',
      'mimeType: image/png',
    ].join('\n');
    fs.writeFileSync(
      path.join(mediaDir, '20261108_01M67MEDIA000000000000001-sample.yaml'),
      companionYaml,
      'utf8',
    );

    const frontmatter: Frontmatter = {
      id: articleId,
      slug: 'media-ref-canonical-post',
      title: 'Media Ref Canonical Post',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    // Reference by canonical EmDash media URL
    const body =
      'Check this image: ![img](https://aroooy.net/_emdash/api/media/file/uploads/2026/11/sample.png)\n';
    fs.writeFileSync(
      path.join(draftDir, `20261108_${articleId}-media-ref-canonical-post.md`),
      serializeMarkdown(frontmatter, body),
      'utf8',
    );

    const config = loadConfig(tempDir);
    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config,
    });

    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('ok');
    expect(mCheck?.message).toContain('All referenced local media files exist on disk');
  });

  it('resolves an article-relative mirror reference through the storageKey it names (D1)', async () => {
    const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
    const mediaDir = path.join(tempDir, 'media');
    fs.mkdirSync(draftDir, { recursive: true });
    fs.mkdirSync(mediaDir, { recursive: true });

    // The companion names a storageKey whose markdown ref is a different stem, so only the recorded key — never
    // a filename guess — can resolve the reference, and doctor must not report a mirrored asset as missing.
    const storageKey = 'sample.png';
    fs.writeFileSync(
      path.join(mediaDir, '20261108_01M67MEDIA000000000000001-sample.yaml'),
      [
        'id: 01M67MEDIA000000000000001',
        'filename: sample.png',
        `storageKey: ${storageKey}`,
        '',
      ].join('\n'),
      'utf8',
    );

    const frontmatter: Frontmatter = {
      id: articleId,
      slug: 'media-depth-ref-post',
      title: 'Media Depth Ref Post',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    fs.writeFileSync(
      path.join(draftDir, `20261108_${articleId}-media-depth-ref-post.md`),
      serializeMarkdown(frontmatter, '![img](../../../../media/sample.png)\n'),
      'utf8',
    );

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
    });
    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('ok');
    expect(mCheck?.message).toContain('All referenced local media files exist on disk');
  });

  it('classifies code-span, code-fence, and placeholder media references as informational without triggering warnings (Phase 5)', async () => {
    const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
    fs.mkdirSync(draftDir, { recursive: true });

    const frontmatter: Frontmatter = {
      id: articleId,
      slug: 'media-code-examples-post',
      title: 'Media Code Examples Post',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    // Content with placeholder and code-fenced references
    const body = [
      'Here is an explanation of media URLs:',
      'Inline code: `![alt](/_emdash/api/media/file/<id>.png)`',
      'Placeholder: `/_emdash/api/media/file/<storageKey>`',
      '',
      '```markdown',
      '![Fenced image](../../../../media/drafts/sample-shot.jpg)',
      '```',
    ].join('\n');

    const content = serializeMarkdown(frontmatter, body);
    fs.writeFileSync(
      path.join(draftDir, `20261108_${articleId}-media-code-examples-post.md`),
      content,
      'utf8',
    );

    const hash = calculateHash(content);
    const relPath = `content/posts/ja/draft/20261108_${articleId}-media-code-examples-post.md`;
    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: hash,
      remoteRev: 'rev-1',
      status: 'draft',
      slug: 'media-code-examples-post',
      lastSyncedAt: 1700000000,
    });
    cache.saveBaseSnapshot({
      id: articleId,
      rev: 'rev-1',
      frontmatterYaml: JSON.stringify(frontmatter),
      bodyMarkdown: body,
      hash,
      savedAt: 1700000000,
    });

    const config = loadConfig(tempDir);
    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config,
    });

    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('ok');
    expect(mCheck?.message).toContain('informational/custom-block reference(s) ignored');
    expect(report.overallStatus).toBe('healthy');
  });

  // --- Media diagnostic resolution fallbacks (Phase A) and fence classification (Phase B) ---

  it('resolves a media file reference when the companion YAML lacks a storageKey field (A-1 filename tail)', async () => {
    const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
    const mediaDir = path.join(tempDir, 'media');
    fs.mkdirSync(draftDir, { recursive: true });
    fs.mkdirSync(mediaDir, { recursive: true });

    // Promoted asset whose YAML companion never recorded storageKey (legacy corpus shape)
    fs.writeFileSync(
      path.join(mediaDir, '20261108_01M67MEDIA0000000000000AA-hero-shot.jpg'),
      'binary',
      'utf8',
    );
    fs.writeFileSync(
      path.join(mediaDir, '20261108_01M67MEDIA0000000000000AA-hero-shot.yaml'),
      ['id: 01M67MEDIA0000000000000AA', 'filename: hero-shot.jpg', 'mimeType: image/jpeg'].join(
        '\n',
      ),
      'utf8',
    );

    const frontmatter: Frontmatter = {
      id: articleId,
      slug: 'media-yaml-no-storagekey',
      title: 'Media YAML No StorageKey',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    const body = '![Hero](/_emdash/api/media/file/01M67MEDIA0000000000000BB.hero-shot.jpg)\n';
    fs.writeFileSync(
      path.join(draftDir, `20261108_${articleId}-media-yaml-no-storagekey.md`),
      serializeMarkdown(frontmatter, body),
      'utf8',
    );

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
    });
    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('ok');
  });

  it('accepts a mirror reference spelled from the article directory (`../../../../media/<storageKey>`) (local media refs)', async () => {
    const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
    fs.mkdirSync(draftDir, { recursive: true });

    cache.saveMediaState({
      localHash: 'd'.repeat(64),
      mediaId: asMediaRecordId('01M67MEDIA0000000000000DD'),
      storageKey: asStorageKey('01M67LQCALKEY556YVG6RBT0J0.png'),
      url: '/_emdash/api/media/file/01M67LQCALKEY556YVG6RBT0J0.png',
      workspacePath: null,
      markdownRef: 'media/01M67LQCALKEY556YVG6RBT0J0',
      status: 'ready',
      uploadedAt: 1700000000,
    });

    const frontmatter: Frontmatter = {
      id: articleId,
      slug: 'local-ref-resolved',
      title: 'Local Ref Resolved',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    // The reference names the storageKey outright and no file exists at that exact path, so only recorded
    // metadata can resolve it.
    const body = '![Local](../../../../media/01M67LQCALKEY556YVG6RBT0J0.png)\n';
    fs.writeFileSync(
      path.join(draftDir, `20261108_${articleId}-local-ref-resolved.md`),
      serializeMarkdown(frontmatter, body),
      'utf8',
    );

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
    });
    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('ok');

    // The census must still see the reference so an unmirrored key can never disappear silently.
    const keys = collectArticleStorageKeys(body);
    expect(keys.map((k) => k.storageKey)).toContain('01M67LQCALKEY556YVG6RBT0J0.png');
  });

  it('resolves a media reference from a media_state record even with no local file (A-2)', async () => {
    const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
    fs.mkdirSync(draftDir, { recursive: true });

    cache.saveMediaState({
      localHash: 'c'.repeat(64),
      mediaId: asMediaRecordId('01M67MEDIA0000000000000CC'),
      storageKey: asStorageKey('01M67MEDIDDD00000000000000.png'),
      url: '/_emdash/api/media/file/01M67MEDIDDD00000000000000.png',
      workspacePath: null,
      status: 'ready',
      uploadedAt: 1700000000,
    });

    const frontmatter: Frontmatter = {
      id: articleId,
      slug: 'media-state-resolved',
      title: 'Media State Resolved',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    const body = '![State](/_emdash/api/media/file/01M67MEDIDDD00000000000000.png)\n';
    fs.writeFileSync(
      path.join(draftDir, `20261108_${articleId}-media-state-resolved.md`),
      serializeMarkdown(frontmatter, body),
      'utf8',
    );

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
    });
    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('ok');
  });

  it('resolves a reference via featured_image meta.storageKey stored in the base snapshot (A-3)', async () => {
    const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
    fs.mkdirSync(draftDir, { recursive: true });

    const body = '![Featured](/_emdash/api/media/file/01M67MEDIFEE00000000000000.jpg)\n';
    const frontmatter: Frontmatter = {
      id: articleId,
      slug: 'media-featured-snapshot',
      title: 'Media Featured Snapshot',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
      featuredImage: '01M67MEDIA0000000000000FF',
    };
    const content = serializeMarkdown(frontmatter, body);
    const relPath = `content/posts/ja/draft/20261108_${articleId}-media-featured-snapshot.md`;
    fs.writeFileSync(path.join(tempDir, relPath), content, 'utf8');

    cache.saveSyncState({
      id: articleId,
      localFilePath: relPath,
      localHash: calculateHash(content),
      remoteRev: 'rev-1',
      status: 'draft',
      slug: 'media-featured-snapshot',
      lastSyncedAt: 1700000000,
    });
    // The remote baseline preserves the full featured_image object including meta.storageKey
    cache.saveBaseSnapshot({
      id: articleId,
      rev: 'rev-1',
      frontmatterYaml: JSON.stringify({
        ...frontmatter,
        featuredImage: {
          id: '01M67MEDIA0000000000000FF',
          provider: 'local',
          meta: { storageKey: '01M67MEDIFEE00000000000000.jpg' },
        },
      }),
      bodyMarkdown: body,
      hash: calculateHash(content),
      savedAt: 1700000000,
    });

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
    });
    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('ok');
  });

  it('never reports media URLs embedded in opaque custom-block fences as missing (B-1)', async () => {
    const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
    fs.mkdirSync(draftDir, { recursive: true });

    const frontmatter: Frontmatter = {
      id: articleId,
      slug: 'media-opaque-fence',
      title: 'Media Opaque Fence',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    const body = [
      'Text before.',
      '<!--ec:block {"type":"custom","src":"/_emdash/api/media/file/01M67MEDIA0000000000000JJ.jpg"} -->',
      'Text after.',
    ].join('\n');
    fs.writeFileSync(
      path.join(draftDir, `20261108_${articleId}-media-opaque-fence.md`),
      serializeMarkdown(frontmatter, body),
      'utf8',
    );

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
    });
    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('ok');
    // The opaque fence payload is not even attempted as a reference
    expect(JSON.stringify(mCheck?.details ?? '')).not.toContain('01M67MEDIA0000000000000JJ');
  });

  it('classifies legacy WordPress container lines as informational without warning (B-2)', async () => {
    const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
    fs.mkdirSync(draftDir, { recursive: true });

    const frontmatter: Frontmatter = {
      id: articleId,
      slug: 'media-legacy-container',
      title: 'Media Legacy Container',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    const body = [
      '[dimage url="/_emdash/api/media/file/01M67MEDIA0000000000000KK.jpg" control=true]',
      '![broken](/_emdash/api/media/file/01M67MEDIA0000000000000LL.jpg" control=true)',
    ].join('\n');
    fs.writeFileSync(
      path.join(draftDir, `20261108_${articleId}-media-legacy-container.md`),
      serializeMarkdown(frontmatter, body),
      'utf8',
    );

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
    });
    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('ok');

    // Unit-level contract for the scanner itself. The legacy container line is captured as an
    // informational reference, and a markdown image line polluted by leaked markup resolves through
    // its ULID instead of being reported as a missing asset.
    const scanned = scanArticleMediaDetailed(body);
    expect(scanned.normalRefs).toEqual([]);
    expect(scanned.informationalRefs).toContain(
      '/_emdash/api/media/file/01M67MEDIA0000000000000KK.jpg',
    );

    // A markdown image line polluted by leaked markup is absorbed by the optional title group and
    // therefore never captured as a reference at all: the real asset resolves through its ULID, so
    // the line must not produce a missing-media warning either way.
    const pollutedOnly = scanArticleMediaDetailed(
      '![broken](/_emdash/api/media/file/01M67MEDIA0000000000000LL.jpg" control=true)\n',
    );
    expect(pollutedOnly.normalRefs).toEqual([]);
    expect(pollutedOnly.invalidRefs).toEqual([]);

    // A capture with no ULID at all is genuine garbage and must be reported as malformed
    const garbage = scanArticleMediaDetailed('![x](/_emdash/api/media/file/placeholder-key.png)\n');
    expect(garbage.invalidRefs).toContain('/_emdash/api/media/file/placeholder-key.png');
  });

  const writeLegacyArticle = (slug: string, key: string): void => {
    const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
    fs.mkdirSync(draftDir, { recursive: true });
    const frontmatter: Frontmatter = {
      id: articleId,
      slug,
      title: 'Legacy File Route Article',
      collection: 'posts',
      status: 'draft',
      locale: 'ja',
      taxonomies: {},
      bylines: [],
    };
    const body = `![legacy](/_emdash/api/media/file/${key})\n`;
    fs.writeFileSync(
      path.join(draftDir, `20210620_${articleId}-${slug}.md`),
      serializeMarkdown(frontmatter, body),
      'utf8',
    );
  };

  it('reports a legacy file-route-only asset as missing when doctor runs offline (C-1)', async () => {
    writeLegacyArticle('legacy-offline', '01M67LEGACYX0000000000000D.jpg');

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
    });
    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('warning');
    expect(JSON.stringify(mCheck?.details ?? '')).toContain('01M67LEGACYX0000000000000D.jpg');
  });

  it('downgrades a legacy asset that the remote file route still serves to an ok note (C-2)', async () => {
    writeLegacyArticle('legacy-online', '01M67LEGACYX0000000000000E.jpg');

    const fetchCalls: string[] = [];
    const fetchFn = async (url: string | URL) => {
      fetchCalls.push(String(url));
      return new Response(null, { status: 200 });
    };

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
      profileOrigin: 'https://aroooy.net',
      checkMediaUrls: true,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(fetchCalls).toContain(
      'https://aroooy.net/_emdash/api/media/file/01M67LEGACYX0000000000000E.jpg',
    );
    expect(mCheck?.status).toBe('ok');
    // A file-route hit proves only that the R2 object is served; the note must never claim the media
    // record is absent, because the probe addresses the storageKey and not the primary key.
    expect(mCheck?.message).toContain(
      'served by the remote file route that no local mirror or record lookup matched',
    );
    expect(mCheck?.message ?? '').not.toContain('without a media record');
    expect(JSON.stringify(mCheck?.details ?? '')).toContain(
      'served by the file route but matched by no local mirror or record lookup',
    );
  });

  it('keeps reporting a reference as missing when the remote file route also fails (C-3)', async () => {
    writeLegacyArticle('legacy-dead', '01M67LEGACYX0000000000000F.jpg');

    const fetchFn = async () => new Response(null, { status: 404 });

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
      profileOrigin: 'https://aroooy.net',
      checkMediaUrls: true,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('warning');
    expect(JSON.stringify(mCheck?.details ?? '')).toContain('01M67LEGACYX0000000000000F.jpg');
    // The suggestion must point to doctor --check-media-library first (without binary downloads)
    // and reserve pull-media --all for deliberate full backups, demanding storageKey-based
    // verification before any write.
    const doctorIndex = mCheck?.suggestion?.indexOf('emit doctor --check-media-library') ?? -1;
    const allIndex = mCheck?.suggestion?.indexOf('emit pull-media --all') ?? -1;
    expect(doctorIndex).toBeGreaterThan(-1);
    expect(allIndex).toBeGreaterThan(-1);
    expect(doctorIndex).toBeLessThan(allIndex);
    expect(mCheck?.suggestion).toContain('without binary downloads');
    expect(mCheck?.suggestion).toContain('without any server-side query');
    expect(mCheck?.message).toContain(
      'Reserve "emit pull-media --all" for deliberate full offline backups',
    );
    expect(mCheck?.suggestion).toContain('blind INSERT can duplicate an existing record');
    expect(mCheck?.suggestion).toContain('never repairs server data');
  });

  it('verifies a legacy companion through its url field instead of reporting the reference missing', async () => {
    // 27 of the 33 real companions in the migrated corpus have no storageKey field, only an absolute
    // url. Those keys must count as confirmed local metadata or every one of them warns forever.
    writeLegacyArticle('legacy-companion', '01MJZZDDSKKEY9999999999999.jpg');
    const mediaDir = path.join(tempDir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.writeFileSync(path.join(mediaDir, '20210620_01MJZZDRECRD99999999999999-photo.jpg'), 'bytes');
    fs.writeFileSync(
      path.join(mediaDir, '20210620_01MJZZDRECRD99999999999999-photo.yaml'),
      [
        'id: 01MJZZDRECRD99999999999999',
        'url: https://aroooy.net/_emdash/api/media/file/01MJZZDDSKKEY9999999999999.jpg',
        '',
      ].join('\n'),
    );

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
    });
    expect(report.checks.find((c) => c.id === 'media_references')?.status).toBe('ok');
  });

  it('reports remote library coverage against local mirroring when the census is enabled', async () => {
    // A unique article id per fixture: writeLegacyArticle reuses the shared one, and a second file with
    // the same id would read as a duplicate rather than as an unresolved reference.
    const censusId = '01MJZZARTCED99999999999998';
    const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
    fs.mkdirSync(draftDir, { recursive: true });
    fs.writeFileSync(
      path.join(draftDir, `20210620_${censusId}-legacy-census.md`),
      '![legacy](/_emdash/api/media/file/01MJZZNWHEREKY999999999999.jpg)\n',
      'utf8',
    );

    const fetchFn = async (url: string | URL) => {
      const href = String(url);
      if (href.includes('/api/media/file/')) return new Response(null, { status: 404 });
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            totalCount: 4008,
            items: [
              {
                id: '01MJZZDRECRD99999999999999',
                filename: 'mirrored.jpg',
                mimeType: 'image/jpeg',
                size: 5,
                storageKey: '01MJZZDDSKKEY9999999999999.jpg',
              },
            ],
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    };

    const mediaDir = path.join(tempDir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.writeFileSync(
      path.join(mediaDir, '20210620_01MJZZDRECRD99999999999999-mirrored.jpg'),
      'bytes',
    );

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
      profileOrigin: 'https://aroooy.net',
      token: 'fake-token',
      checkMediaLibrary: true,
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('warning');
    // Coverage must be stated as a number the user can act on, not as an assumed data loss.
    expect(mCheck?.message).toContain('The remote library walk reached 4008 media record(s)');
    expect(mCheck?.message).toContain('this workspace mirrors 1 of them');
    expect(mCheck?.message).toContain('simply never downloaded');
  });

  it('reports an ok coverage note when nothing is missing and the census ran', async () => {
    const fetchFn = async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: { totalCount: 7, items: [] },
        }),
        { headers: { 'content-type': 'application/json' } },
      );

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
      profileOrigin: 'https://aroooy.net',
      token: 'fake-token',
      checkMediaLibrary: true,
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('ok');
    expect(mCheck?.message).toContain('Remote media library holds 7 record(s)');
    expect(mCheck?.message).toContain('this workspace mirrors 0');
  });

  it('reports a leftover legacy_* mirror as missing because Emit no longer recognizes it (C-4)', async () => {
    // The removed file-route fallback wrote media/legacy_<storageKey> pairs that never backed a real
    // media record. A leftover pair must not silently satisfy the reference: doctor still reports it
    // so the user can fix the missing record on EmDash and delete the residue. Recognition used to
    // go through a `legacy_` stem in the known-storageKey set; that recognition is gone, so neither
    // the YAML storageKey field nor the mirrored binary file may resolve the reference anymore.
    writeLegacyArticle('legacy-residue', '01M67LEGACYX0000000000000H.jpg');
    const mediaDir = path.join(tempDir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.writeFileSync(path.join(mediaDir, 'legacy_01M67LEGACYX0000000000000H.jpg'), 'legacy bytes');
    fs.writeFileSync(
      path.join(mediaDir, 'legacy_01M67LEGACYX0000000000000H.yaml'),
      [
        'id: null',
        'filename: legacy_01M67LEGACYX0000000000000H.jpg',
        'storageKey: 01M67LEGACYX0000000000000H.jpg',
        'synthesized: true',
        'source: direct-file-route',
        '',
      ].join('\n'),
      'utf8',
    );

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
    });
    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('warning');
    expect(JSON.stringify(mCheck?.details ?? '')).toContain('01M67LEGACYX0000000000000H.jpg');
  });

  it('resolves a body storageKey that differs from the media record id (C-6)', async () => {
    // Two distinct ID spaces, and they are not interchangeable: `GET /_emdash/api/media/{id}` keys on
    // the D1 primary key while the body URL carries the storageKey. A migrated WordPress import can
    // store a record whose storageKey ULID is NOT its record id, so such an asset must resolve
    // through its canonical companion YAML (or media_state), never by guessing the first ULID segment
    // of the body URL. Doctor must stay silent here: the reference is genuinely satisfied.
    const draftDir = path.join(tempDir, 'content', 'posts', 'ja', 'draft');
    const mediaDir = path.join(tempDir, 'media');
    fs.mkdirSync(draftDir, { recursive: true });
    fs.mkdirSync(mediaDir, { recursive: true });

    writeLegacyArticle('mixed-id-space', '01M67STRGKEYX0000000123456.jpg');
    fs.writeFileSync(
      path.join(mediaDir, '20210620_01M67ARTCLEDXY000000012345-wp-import-photo.jpg'),
      'binary',
      'utf8',
    );
    fs.writeFileSync(
      path.join(mediaDir, '20210620_01M67ARTCLEDXY000000012345-wp-import-photo.yaml'),
      [
        'id: 01M67ARTCLEDXY000000012345',
        'filename: wp-import-photo.jpg',
        'storageKey: 01M67STRGKEYX0000000123456.jpg',
        'mimeType: image/jpeg',
        '',
      ].join('\n'),
      'utf8',
    );

    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config: loadConfig(tempDir),
    });
    const mCheck = report.checks.find((c) => c.id === 'media_references');
    expect(mCheck?.status).toBe('ok');
    expect(JSON.stringify(mCheck?.details ?? '')).not.toContain('01M67STRGKEYX0000000123456.jpg');
  });

  it('collects real legacy workspace storageKeys from migrated article bodies (C-5)', async () => {
    const wsRoot = '/Volumes/ext/github/emdash.aroooy.net';
    const targetFile = path.join(
      wsRoot,
      'content/posts/ja/published/20210620_01M67N0ZG3F9N0WH6D30EA3J5A-GoPro-Maxを一年くらい使ってみての雑なレビュー.md',
    );
    // This is a live-corpus smoke test, not a unit test: it reads the developer's real mirrored workspace.
    // Guard on the specific article file, not just the workspace root, so clearing or re-pulling that
    // workspace skips the check instead of failing the suite (keep the suite hermetic to ambient state).
    if (!fs.existsSync(targetFile)) return;

    const body = fs.readFileSync(targetFile, 'utf8');
    const keys = collectArticleStorageKeys(body);
    expect(keys.length).toBeGreaterThanOrEqual(2);
    expect(keys.map((k) => k.storageKey)).toEqual([
      '01M67NT2GZ9NRA7RS6PZ8D0VMQ.jpg',
      '01M67NT2SM005Z6EZ32D7SR899.jpg',
    ]);
  });

  // --- v0.1.14 Specific Test Cases (R5) ---

  it('T5-1: detects taxonomy_apply_pending = 1 with remote check suggestion', async () => {
    setupHealthyArticle();
    cache.setTaxonomyApplyPending(articleId, true);

    const config = loadConfig(tempDir);
    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config,
    });

    const check = report.checks.find((c) => c.id === 'taxonomy_apply_pending');
    expect(check).toBeDefined();
    expect(check?.status).toBe('warning');
    expect(check?.message).toContain('unapplied taxonomy terms');
    expect(check?.suggestion).toContain('verify the terms exist on remote');
    expect(check?.suggestion).toContain('permission errors');
  });

  it('T5-2: detects delete_pending = 1 with cleanup and revive suggestions', async () => {
    setupHealthyArticle();
    cache.setDeletePending(articleId, true);

    const config = loadConfig(tempDir);
    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config,
    });

    const check = report.checks.find((c) => c.id === 'delete_pending');
    expect(check).toBeDefined();
    expect(check?.status).toBe('warning');
    expect(check?.message).toContain('marked as delete_pending');
    expect(check?.suggestion).toContain('emit delete');
    expect(check?.suggestion).toContain('--revive');
  });

  it('T5-3: auto-clears taxonomy pending by kind when rescue copy is removed manually and no divergence exists', async () => {
    setupHealthyArticle();
    // Initially pending taxonomy conflict
    cache.setConflictPending(articleId, 'taxonomy', true);

    const beforeState = cache.getSyncState(articleId);
    expect(beforeState?.taxonomyConflictPending).toBe(1);
    expect(beforeState?.conflictPending).toBe(1);

    const config = loadConfig(tempDir);
    const report = await runWorkspaceDoctor({
      workspaceRoot: tempDir,
      cache,
      config,
    });

    const autoclearCheck = report.checks.find((c) => c.id === 'conflict_pending_autoclear');
    expect(autoclearCheck).toBeDefined();
    expect(autoclearCheck?.status).toBe('ok');

    const afterState = cache.getSyncState(articleId);
    expect(afterState?.taxonomyConflictPending).toBe(0);
    expect(afterState?.conflictPending).toBe(0);
  });

  /**
   * v0.1.38 P4-B — T4-3 / T4-5 / T4-6: the credential probe is opt-in, addresses exactly one endpoint, and
   * never claims more than the HTTP status can support. Every case runs against a fetch stub so the four
   * verdicts are checked deterministically rather than against a live instance.
   */
  describe('auth validity probe (--check-auth)', () => {
    /** Records what the probe asked for, so the endpoint choice is asserted instead of assumed. */
    function recordingFetch(handler: (url: string) => Response | Promise<Response>) {
      const urls: string[] = [];
      const headers: string[] = [];
      const fetchFn = async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        urls.push(url);
        headers.push(String(new Headers(init?.headers ?? {}).get('authorization') ?? ''));
        return handler(url);
      };
      return { fetchFn, urls, headers };
    }

    const runWith = async (
      stub: ReturnType<typeof recordingFetch>,
      extra: Record<string, unknown> = {},
    ) =>
      runWorkspaceDoctor({
        workspaceRoot: tempDir,
        cache,
        config: loadConfig(tempDir),
        profileName: 'aroooy.net',
        profileOrigin: 'https://aroooy.net',
        token: 'tok-probe',
        checkAuth: true,
        fetchFn: stub.fetchFn as unknown as typeof fetch,
        ...extra,
      });

    it('reports ok for an accepted token and names the auth source', async () => {
      const stub = recordingFetch(() => new Response('{}', { status: 200 }));
      const report = await runWith(stub);

      const check = report.checks.find((c) => c.id === 'auth_validity');
      expect(check?.status).toBe('ok');
      expect(check?.message).toContain('Configured credentials are accepted by https://aroooy.net');
      expect(check?.message).toContain('profile "aroooy.net"');
      // A report that echoed the token would turn a diagnostic into a secret dump.
      expect(JSON.stringify(report)).not.toContain('tok-probe');
      expect(stub.headers[0]).toBe('Bearer tok-probe');
    });

    it('reports an error for 401 and routes the user to profile set-token', async () => {
      const stub = recordingFetch(() => new Response('{}', { status: 401 }));
      const report = await runWith(stub);

      const check = report.checks.find((c) => c.id === 'auth_validity');
      expect(check?.status).toBe('error');
      expect(check?.message).toContain('rejected by https://aroooy.net (HTTP 401)');
      expect(check?.suggestion).toContain('emit profile set-token');
      expect(report.overallStatus).toBe('errors');
    });

    it('treats 403 as a rejection too, since scope loss looks identical from here', async () => {
      const stub = recordingFetch(() => new Response('{}', { status: 403 }));
      const report = await runWith(stub);
      expect(report.checks.find((c) => c.id === 'auth_validity')?.status).toBe('error');
    });

    it('reports 5xx as unverifiable, never as an invalid token', async () => {
      const stub = recordingFetch(() => new Response('{}', { status: 503 }));
      const report = await runWith(stub);

      const check = report.checks.find((c) => c.id === 'auth_validity');
      expect(check?.status).toBe('warning');
      expect(check?.message).toContain(
        'Could not verify credentials against https://aroooy.net (HTTP 503)',
      );
      // Epistemic rule: an origin that failed to answer says nothing about the credential.
      expect(check?.message).toContain('does not prove the token is invalid');
      expect(report.overallStatus).toBe('warnings');
    });

    it('reports an unreachable origin as a skip rather than a defect', async () => {
      const stub = recordingFetch(() => {
        throw new TypeError('fetch failed');
      });
      const report = await runWith(stub);

      const check = report.checks.find((c) => c.id === 'auth_validity');
      expect(check?.status).toBe('warning');
      expect(check?.message).toContain(
        'Credential verification skipped: https://aroooy.net unreachable',
      );
    });

    it('warns without probing when no token is configured', async () => {
      const stub = recordingFetch(() => new Response('{}', { status: 200 }));
      const report = await runWith(stub, { token: undefined });

      const check = report.checks.find((c) => c.id === 'auth_validity');
      expect(check?.status).toBe('warning');
      expect(check?.message).toContain('No token is configured');
      expect(check?.suggestion).toContain('emit profile set-token');
      expect(stub.urls).toHaveLength(0);
    });

    it('probes only the content endpoint for the resolved collection (T4-5)', async () => {
      const stub = recordingFetch(() => new Response('{}', { status: 200 }));
      await runWith(stub, { collection: 'articles' });

      expect(stub.urls).toEqual(['https://aroooy.net/_emdash/api/content/articles?limit=1']);
      // A taxonomy endpoint would report a posts-only token as broken, so nothing may be sent there.
      expect(stub.urls.join('\n')).not.toContain('/api/taxonomies');
    });

    it('accepts a posts-only token, which a taxonomy endpoint would have failed (T4-6)', async () => {
      // The stub answers 200 for articles and 403 for anything else. The probe must never learn about that
      // second response — that false negative is exactly why the target endpoint was chosen.
      const stub = recordingFetch((url) =>
        url.includes('/api/content/')
          ? new Response('{}', { status: 200 })
          : new Response('{}', { status: 403 }),
      );
      const report = await runWith(stub);

      expect(report.checks.find((c) => c.id === 'auth_validity')?.status).toBe('ok');
      expect(stub.urls).toHaveLength(1);
    });

    it('stays offline and pushes no auth check when the flag is absent', async () => {
      const stub = recordingFetch(() => new Response('{}', { status: 200 }));
      const report = await runWorkspaceDoctor({
        workspaceRoot: tempDir,
        cache,
        config: loadConfig(tempDir),
        profileName: 'aroooy.net',
        profileOrigin: 'https://aroooy.net',
        token: 'tok-probe',
        fetchFn: stub.fetchFn as unknown as typeof fetch,
      });

      expect(report.checks.map((c) => c.id)).not.toContain('auth_validity');
      expect(stub.urls).toHaveLength(0);
      expect(report.overallStatus).toBe('healthy');
    });

    it('runs the probe after the synchronous groups, keeping the report order stable', async () => {
      const stub = recordingFetch(() => new Response('{}', { status: 200 }));
      const report = await runWith(stub);

      const ids = report.checks.map((c) => c.id);
      // The awaited probe is pushed after the whole environment group and before the content group, so it
      // lands after mcp_process (Check 7) and ahead of frontmatter_integrity (Check 3). That gap between
      // logical id order and execution order is deliberate and documented on runWorkspaceDoctor.
      expect(ids.indexOf('auth_validity')).toBeGreaterThan(ids.indexOf('mcp_process'));
      expect(ids.indexOf('auth_validity')).toBeLessThan(ids.indexOf('frontmatter_integrity'));
      // `mcp_process` is conditional (it only appears when a heartbeat file exists), so the stable prefix is
      // asserted as an ordering relation above rather than as fixed positions.
      expect(ids.slice(0, 2)).toEqual(['version_compatibility', 'origin_consistency']);
    });
  });

  describe('Unreferenced / Isolated Media Check (v0.1.39 P3)', () => {
    it('T3-1: detects unreferenced companion-backed media while excluding referenced ones', async () => {
      const mediaDir = path.join(tempDir, 'media');
      fs.mkdirSync(mediaDir, { recursive: true });

      // Referenced asset
      const sunsetId = '01AR0000000000000000000001';
      const sunsetKey = '01AR0000000000000000000001.png';
      fs.writeFileSync(path.join(mediaDir, 'sunset.png'), 'png-bytes', 'utf8');
      fs.writeFileSync(
        path.join(mediaDir, 'sunset.yaml'),
        `id: ${sunsetId}\nstorageKey: ${sunsetKey}\n`,
        'utf8',
      );

      // Unreferenced asset
      const isolatedId = '01AR0000000000000000000002';
      const isolatedKey = '01AR0000000000000000000002.png';
      fs.writeFileSync(path.join(mediaDir, 'isolated.png'), 'png-bytes', 'utf8');
      fs.writeFileSync(
        path.join(mediaDir, 'isolated.yaml'),
        `id: ${isolatedId}\nstorageKey: ${isolatedKey}\n`,
        'utf8',
      );

      // Article referencing sunset
      setupHealthyArticle({
        body: `Here is an image: ![Sunset](/_emdash/api/media/file/${sunsetKey})\n`,
      });

      const report = await runWorkspaceDoctor({
        workspaceRoot: tempDir,
        cache,
        config: loadConfig(tempDir),
      });

      const check = report.checks.find((c) => c.id === 'media_isolated');
      expect(check).toBeDefined();
      expect(check?.status).toBe('ok');
      expect(check?.message).toContain(
        '1 local media file(s) in media/ (isolated.png) are not referenced',
      );

      const details = check?.details as {
        unreferenced: Array<{ filePath: string; storageKey?: string; id?: string }>;
      };
      expect(details.unreferenced.some((item) => item.filePath.includes('isolated.png'))).toBe(
        true,
      );
      expect(details.unreferenced.some((item) => item.filePath.includes('sunset.png'))).toBe(false);

      // Does not turn overallStatus to warnings
      expect(report.overallStatus).toBe('healthy');
    });

    it('T3-2: does not report media referenced in frontmatter featuredImage as unreferenced', async () => {
      const mediaDir = path.join(tempDir, 'media');
      fs.mkdirSync(mediaDir, { recursive: true });

      // Hero image referenced by ULID in frontmatter
      const heroId = '01AR0000000000000000000003';
      const heroKey = '01AR0000000000000000000003.jpg';
      fs.writeFileSync(path.join(mediaDir, 'hero.jpg'), 'jpg-bytes', 'utf8');
      fs.writeFileSync(
        path.join(mediaDir, 'hero.yaml'),
        `id: ${heroId}\nstorageKey: ${heroKey}\n`,
        'utf8',
      );

      setupHealthyArticle({
        frontmatter: {
          id: articleId,
          slug: 'featured-post',
          title: 'Featured Post',
          collection: 'posts',
          status: 'draft',
          locale: 'ja',
          taxonomies: {},
          bylines: [],
          featuredImage: heroId,
        },
        body: 'Post with featured hero image but no body image.\n',
      });

      const report = await runWorkspaceDoctor({
        workspaceRoot: tempDir,
        cache,
        config: loadConfig(tempDir),
      });

      const check = report.checks.find((c) => c.id === 'media_isolated');
      // No unreferenced media -> check is absent
      expect(check).toBeUndefined();
      expect(report.overallStatus).toBe('healthy');
    });

    it('T3-3: treats companion-less media as unattributable without asserting deletion', async () => {
      const mediaDir = path.join(tempDir, 'media');
      fs.mkdirSync(mediaDir, { recursive: true });

      // Unreferenced companion-backed media
      fs.writeFileSync(path.join(mediaDir, 'orphaned.png'), 'png-bytes', 'utf8');
      fs.writeFileSync(
        path.join(mediaDir, 'orphaned.yaml'),
        'id: 01M67ORPHAN0000000000000001\nstorageKey: orphan-key.png\n',
        'utf8',
      );

      // Stray binary file with NO companion yaml
      fs.writeFileSync(path.join(mediaDir, 'stray.png'), 'stray-bytes', 'utf8');

      setupHealthyArticle({
        body: 'Clean article.\n',
      });

      const report = await runWorkspaceDoctor({
        workspaceRoot: tempDir,
        cache,
        config: loadConfig(tempDir),
      });

      const check = report.checks.find((c) => c.id === 'media_isolated');
      expect(check).toBeDefined();

      const details = check?.details as {
        unreferenced: Array<{ filePath: string }>;
        unattributable?: string[];
      };

      // stray.png is NOT in unreferenced
      expect(details.unreferenced.some((item) => item.filePath.includes('stray.png'))).toBe(false);
      // stray.png is recorded under unattributable
      expect(details.unattributable).toContain('media/stray.png');
      // Epistemic check: does not instruct user to delete files
      expect(check?.suggestion).not.toContain('delete');
      expect(check?.suggestion).toContain('never removes unreferenced files automatically');
    });

    it('T3-1: reports unreferenced staging files in media/drafts/ under draftsStaging details (v0.1.41 P3)', async () => {
      const mediaDir = path.join(tempDir, 'media');
      const draftsDir = path.join(mediaDir, 'drafts');
      fs.mkdirSync(draftsDir, { recursive: true });

      // Referenced draft image
      fs.writeFileSync(path.join(draftsDir, 'used-draft.jpg'), 'jpg-data', 'utf8');
      // Unreferenced draft image (orphan / leftover)
      fs.writeFileSync(path.join(draftsDir, 'stray-draft.png'), 'png-data', 'utf8');

      setupHealthyArticle({
        body: 'Article referencing one draft image: ![Draft](../../../../media/drafts/used-draft.jpg)\n',
      });

      const report = await runWorkspaceDoctor({
        workspaceRoot: tempDir,
        cache,
        config: loadConfig(tempDir),
      });

      const check = report.checks.find((c) => c.id === 'media_isolated');
      expect(check).toBeDefined();
      expect(check?.status).toBe('ok');
      expect(check?.message).toContain(
        '1 staging draft file(s) in media/drafts/ (stray-draft.png) are not referenced',
      );

      const details = check?.details as {
        draftsStaging?: {
          count: number;
          files: string[];
        };
      };

      expect(details.draftsStaging).toBeDefined();
      expect(details.draftsStaging?.count).toBe(1);
      expect(details.draftsStaging?.files).toEqual(['media/drafts/stray-draft.png']);

      // Overall status remains healthy
      expect(report.overallStatus).toBe('healthy');
    });

    it('D-1, D-2, D-3 (v0.1.49): distinguishes metadata-only companions from binaries in media_isolated while keeping status ok', async () => {
      const mediaDir = path.join(tempDir, 'media');
      fs.mkdirSync(mediaDir, { recursive: true });

      // D-1: Only metadata-only companion YAML (no binary file)
      fs.writeFileSync(
        path.join(mediaDir, '01M6ONLYYAML00000000000001.yaml'),
        'id: 01M6REC0000000000000000001\nstorageKey: 01M6ONLYYAML00000000000001.png\n',
        'utf8',
      );
      setupHealthyArticle({ body: 'No media references.\n' });

      const reportOnlyYaml = await runWorkspaceDoctor({
        workspaceRoot: tempDir,
        cache,
        config: loadConfig(tempDir),
      });
      const checkOnlyYaml = reportOnlyYaml.checks.find((c) => c.id === 'media_isolated');
      expect(checkOnlyYaml?.status).toBe('ok');
      expect(reportOnlyYaml.overallStatus).toBe('healthy');
      expect(checkOnlyYaml?.message).toContain(
        '1 media metadata entry (YAML companion only, no mirrored binary file) in media/ (01M6ONLYYAML00000000000001.yaml) is not referenced',
      );
      expect(checkOnlyYaml?.suggestion).not.toContain('delete');
      const detailsOnly = checkOnlyYaml?.details as {
        unreferenced: Array<{ filePath: string; hasBinary: boolean }>;
      };
      expect(detailsOnly.unreferenced[0].hasBinary).toBe(false);

      // D-2: Mixed (metadata-only YAML listed first in directory, plus binary-backed asset) -> binary listed first
      fs.writeFileSync(
        path.join(mediaDir, '01M6ZBINARY000000000000002.yaml'),
        'id: 01M6REC0000000000000000002\nstorageKey: 01M6ZBINARY000000000000002.jpg\n',
        'utf8',
      );
      fs.writeFileSync(path.join(mediaDir, '01M6ZBINARY000000000000002.jpg'), 'jpg-bytes', 'utf8');

      const reportMixed = await runWorkspaceDoctor({
        workspaceRoot: tempDir,
        cache,
        config: loadConfig(tempDir),
      });
      const checkMixed = reportMixed.checks.find((c) => c.id === 'media_isolated');
      expect(checkMixed?.status).toBe('ok');
      expect(checkMixed?.message).toContain(
        '2 local media file(s) in media/ (01M6ZBINARY000000000000002.jpg, 01M6ONLYYAML00000000000001.yaml)',
      );
      const detailsMixed = checkMixed?.details as {
        unreferenced: Array<{ filePath: string; hasBinary: boolean }>;
      };
      expect(detailsMixed.unreferenced.some((u) => u.hasBinary === true)).toBe(true);
      expect(detailsMixed.unreferenced.some((u) => u.hasBinary === false)).toBe(true);

      // v0.1.53: media/_trash/ rescue directory must NOT trigger unattributable media warning
      const trashDir = path.join(mediaDir, '_trash');
      fs.mkdirSync(trashDir, { recursive: true });
      fs.writeFileSync(path.join(trashDir, '01M6TRASH.deleted.yaml'), 'id: 01M6TRASH\n', 'utf8');
      const reportWithTrash = await runWorkspaceDoctor({
        workspaceRoot: tempDir,
        cache,
        config: loadConfig(tempDir),
      });
      const checkWithTrash = reportWithTrash.checks.find((c) => c.id === 'media_isolated');
      expect(checkWithTrash?.status).toBe('ok');
      expect(JSON.stringify(checkWithTrash?.details ?? '')).not.toContain('_trash');
    });
  });
});
