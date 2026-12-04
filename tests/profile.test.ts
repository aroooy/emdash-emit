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

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  loadProfilesFile,
  setProfile,
  removeProfile,
  findProfileByDirectory,
  resolveTargetProfile,
  detectWorkspaceLinkDrift,
  AmbiguousProfileError,
} from '../src/utils/profile.js';

describe('Profile Management (profiles.yaml)', () => {
  let tmpDir: string;
  let customProfilesPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-profile-test-'));
    customProfilesPath = path.join(tmpDir, 'profiles.yaml');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('handles non-existent profiles.yaml gracefully', () => {
    const data = loadProfilesFile(customProfilesPath);
    expect(data.profiles).toEqual({});
  });

  it('adds and retrieves profiles without any active selection', () => {
    setProfile(
      'site-a',
      {
        origin: 'https://site-a.com',
        token: 'token-a',
        workspace: '/tmp/workspace-a',
      },
      customProfilesPath,
    );

    const loaded = loadProfilesFile(customProfilesPath);
    expect(loaded.profiles['site-a'].origin).toBe('https://site-a.com');
    expect(loaded.profiles['site-a'].token).toBe('token-a');
    // v0.2.6 R10: profiles.yaml has no `active` concept; saving never reintroduces one.
    const rawYaml = fs.readFileSync(customProfilesPath, 'utf8');
    expect(rawYaml).not.toContain('active:');
  });

  it('loads legacy files containing an `active:` key and drops the key on next save (v0.2.6 R10)', () => {
    fs.writeFileSync(
      customProfilesPath,
      [
        'active: site-a',
        'profiles:',
        '  site-a:',
        '    origin: https://site-a.com',
        '    token: token-a',
        '  site-b:',
        '    origin: https://site-b.com',
        '    token: token-b',
        '',
      ].join('\n'),
      'utf8',
    );

    // Loading must not throw and must not honor `active` — resolution stays directory/origin driven.
    const loaded = loadProfilesFile(customProfilesPath);
    expect(Object.keys(loaded.profiles).sort()).toEqual(['site-a', 'site-b']);
    expect('active' in loaded).toBe(false);

    // Any save strips the legacy key from disk.
    setProfile('site-a', { origin: 'https://site-a.com', token: 'token-a' }, customProfilesPath);
    expect(fs.readFileSync(customProfilesPath, 'utf8')).not.toContain('active:');
  });

  it('supports multiple profiles without active switching', () => {
    setProfile('site-a', { origin: 'https://site-a.com', token: 'token-a' }, customProfilesPath);
    setProfile('site-b', { origin: 'https://site-b.com', token: 'token-b' }, customProfilesPath);

    const loaded = loadProfilesFile(customProfilesPath);
    expect(loaded.profiles['site-a'].token).toBe('token-a');
    expect(loaded.profiles['site-b'].token).toBe('token-b');

    // With two profiles and no directory match, resolution refuses to guess.
    expect(() =>
      resolveTargetProfile({ cwd: '/unrelated/path', customPath: customProfilesPath }),
    ).toThrow(AmbiguousProfileError);
  });

  it('removes profiles cleanly', () => {
    setProfile('p1', { origin: 'https://1.com', token: 't1' }, customProfilesPath);
    setProfile('p2', { origin: 'https://2.com', token: 't2' }, customProfilesPath);

    removeProfile('p1', customProfilesPath);
    const updated = loadProfilesFile(customProfilesPath);
    expect(updated.profiles['p1']).toBeUndefined();
    expect(updated.profiles['p2']).toBeDefined();

    removeProfile('p2', customProfilesPath);
    expect(loadProfilesFile(customProfilesPath).profiles).toEqual({});
  });

  it('matches profile by workspace directory automatically', () => {
    setProfile(
      'blog-main',
      { origin: 'https://main.com', token: 'token-m', workspace: '/projects/blog-main' },
      customProfilesPath,
    );
    setProfile(
      'blog-sub',
      { origin: 'https://sub.com', token: 'token-s', workspace: '/projects/blog-sub' },
      customProfilesPath,
    );

    // Exact match
    const matchMain = findProfileByDirectory('/projects/blog-main', customProfilesPath);
    expect(matchMain?.name).toBe('blog-main');

    // Subdirectory match (e.g. inside content/posts/draft/)
    const matchSubDir = findProfileByDirectory(
      '/projects/blog-sub/posts/draft',
      customProfilesPath,
    );
    expect(matchSubDir?.name).toBe('blog-sub');

    // Outside directory
    const matchOutside = findProfileByDirectory('/random/other/dir', customProfilesPath);
    expect(matchOutside).toBeNull();
  });

  it('auto-resolves single profile without parameters or directory match', () => {
    setProfile(
      'only-one',
      { origin: 'https://one.com', token: 'tok-1', workspace: '/ws/one' },
      customProfilesPath,
    );

    const resolved = resolveTargetProfile({
      cwd: '/some/unrelated/path',
      customPath: customProfilesPath,
    });
    expect(resolved?.name).toBe('only-one');
    expect(resolved?.source).toBe('single');
  });

  it('throws AmbiguousProfileError when multiple profiles exist and none match cwd', () => {
    setProfile(
      'site-1',
      { origin: 'https://1.com', token: 't1', workspace: '/ws/1' },
      customProfilesPath,
    );
    setProfile(
      'site-2',
      { origin: 'https://2.com', token: 't2', workspace: '/ws/2' },
      customProfilesPath,
    );

    // Unrelated cwd with no explicit profile should throw AmbiguousProfileError
    expect(() =>
      resolveTargetProfile({
        cwd: '/unrelated/path',
        customPath: customProfilesPath,
      }),
    ).toThrow(AmbiguousProfileError);

    // Matching directory should still succeed without ambiguity
    const resolvedByDir = resolveTargetProfile({
      cwd: '/ws/2/posts',
      customPath: customProfilesPath,
    });
    expect(resolvedByDir?.name).toBe('site-2');
    expect(resolvedByDir?.source).toBe('workspace');

    // Explicit profile should always succeed
    const resolvedExplicit = resolveTargetProfile({
      profile: 'site-1',
      cwd: '/unrelated/path',
      customPath: customProfilesPath,
    });
    expect(resolvedExplicit?.name).toBe('site-1');
    expect(resolvedExplicit?.source).toBe('explicit');
  });

  it('integrates with resolveAuth', () => {
    // When no env var is set, profile should be resolved
    const origToken = process.env.EMDASH_TOKEN;
    const origApiToken = process.env.EMDASH_API_TOKEN;
    delete process.env.EMDASH_TOKEN;
    delete process.env.EMDASH_API_TOKEN;

    try {
      setProfile(
        'prod',
        {
          origin: 'https://prod.aroooy.net',
          token: 'pat_prod_123',
          workspace: '/workspace/prod',
        },
        customProfilesPath,
      );

      // A single configured profile resolves without cwd or explicit name.
      const resolved = resolveTargetProfile({ customPath: customProfilesPath });
      expect(resolved?.name).toBe('prod');
      expect(resolved?.config.origin).toBe('https://prod.aroooy.net');
    } finally {
      if (origToken) process.env.EMDASH_TOKEN = origToken;
      if (origApiToken) process.env.EMDASH_API_TOKEN = origApiToken;
    }
  });

  it('omits undefined optional fields when saving profiles.yaml (no !<tag:yaml.org,2002:js/undefined>) and normalizes on load', () => {
    setProfile(
      'clean-prof',
      {
        origin: 'https://aroooy.net',
        token: 'pat_clean',
        workspace: undefined,
      },
      customProfilesPath,
    );

    const rawYaml = fs.readFileSync(customProfilesPath, 'utf8');
    expect(rawYaml).not.toContain('js/undefined');
    expect(rawYaml).not.toContain('workspace:');

    const loaded = loadProfilesFile(customProfilesPath);
    expect(loaded.profiles['clean-prof'].origin).toBe('https://aroooy.net');
    expect(loaded.profiles['clean-prof'].token).toBe('pat_clean');
    expect(loaded.profiles['clean-prof'].workspace).toBeUndefined();
  });

  it('prefers deepest (longest path) workspace match for nested workspaces and resolves by origin hint', () => {
    setProfile(
      'parent-ws',
      { origin: 'https://parent.example.com', token: 't1', workspace: '/projects/mono' },
      customProfilesPath,
    );
    setProfile(
      'nested-ws',
      { origin: 'https://nested.example.com', token: 't2', workspace: '/projects/mono/sites/sub' },
      customProfilesPath,
    );

    const matchNested = findProfileByDirectory(
      '/projects/mono/sites/sub/posts/draft',
      customProfilesPath,
    );
    expect(matchNested?.name).toBe('nested-ws');

    // Origin hint disambiguates when cwd does not match any profile workspace
    const byOrigin = resolveTargetProfile({
      cwd: '/elsewhere',
      origin: 'https://nested.example.com/',
      customPath: customProfilesPath,
    });
    expect(byOrigin?.name).toBe('nested-ws');
    expect(byOrigin?.source).toBe('workspace');
  });

  it('matches profile workspaces through symlinks in both registration directions', () => {
    // Profile registered with a symlinked workspace, command run from the physical path.
    const realA = path.join(tmpDir, 'real-a');
    const linkA = path.join(tmpDir, 'link-a');
    fs.mkdirSync(realA, { recursive: true });
    fs.symlinkSync(realA, linkA, 'dir');
    setProfile(
      'via-link',
      { origin: 'https://link.example.com', token: 'tok-link', workspace: linkA },
      customProfilesPath,
    );

    // Profile registered with the physical workspace, command run through a symlink.
    const realB = path.join(tmpDir, 'real-b');
    const linkB = path.join(tmpDir, 'link-b');
    fs.mkdirSync(realB, { recursive: true });
    fs.symlinkSync(realB, linkB, 'dir');
    setProfile(
      'via-real',
      { origin: 'https://real.example.com', token: 'tok-real', workspace: realB },
      customProfilesPath,
    );

    const fromPhysical = findProfileByDirectory(
      path.join(realA, 'content/posts/ja/draft'),
      customProfilesPath,
    );
    expect(fromPhysical?.name).toBe('via-link');

    const fromSymlink = findProfileByDirectory(
      path.join(linkB, 'content', 'posts'),
      customProfilesPath,
    );
    expect(fromSymlink?.name).toBe('via-real');

    // resolveTargetProfile reports both as workspace matches, not as ambiguity
    expect(
      resolveTargetProfile({
        cwd: path.join(realA, 'content', 'posts'),
        customPath: customProfilesPath,
      })?.source,
    ).toBe('workspace');
    expect(
      resolveTargetProfile({
        cwd: path.join(linkB, 'content', 'posts'),
        customPath: customProfilesPath,
      })?.source,
    ).toBe('workspace');

    // Unknown directories still resolve to null instead of guessing
    expect(findProfileByDirectory(path.join(tmpDir, 'nowhere'), customProfilesPath)).toBeNull();
  });
});

/**
 * v0.1.38 P2 — T2-1: a profile registered to a folder that has since moved must be reported as drift, and
 * the symlink/trailing-slash spellings of an unchanged folder must not be. Both surfaces (the CLI context
 * warning and `emit doctor`) call this one function, so the rules are pinned here rather than in either
 * consumer's tests.
 */
describe('detectWorkspaceLinkDrift (v0.1.38 P2)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emit-drift-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('reports drift when the registered workspace no longer matches the resolved root', () => {
    const oldPath = path.join(tmpDir, 'src', 'my-blog');
    const newPath = path.join(tmpDir, 'src', 'workspaces', 'my-blog');
    fs.mkdirSync(newPath, { recursive: true });

    const drift = detectWorkspaceLinkDrift('aroooy.net', oldPath, newPath);
    expect(drift).not.toBeNull();
    expect(drift?.profileName).toBe('aroooy.net');
    // Both paths are reported verbatim: the user has to recognise which one is stale.
    expect(drift?.registeredWorkspace).toBe(oldPath);
    expect(drift?.actualWorkspace).toBe(newPath);
  });

  it('treats a nested run inside the registered workspace as no drift', () => {
    const root = path.join(tmpDir, 'blog');
    fs.mkdirSync(root, { recursive: true });
    expect(
      detectWorkspaceLinkDrift('site', root, path.join(root, 'content', 'posts', 'ja', 'draft')),
    ).toBeNull();
  });

  it('treats trailing-slash and symlink spellings of the same folder as no drift', () => {
    const real = path.join(tmpDir, 'real-blog');
    fs.mkdirSync(real, { recursive: true });
    // macOS resolves /var -> /private/var, so an unresolved spelling must compare equal too.
    expect(detectWorkspaceLinkDrift('site', real + path.sep, real)).toBeNull();

    const link = path.join(tmpDir, 'link-blog');
    fs.symlinkSync(real, link, 'dir');
    expect(detectWorkspaceLinkDrift('site', real, link)).toBeNull();
    expect(detectWorkspaceLinkDrift('site', link, real)).toBeNull();
  });

  it('returns null when there is no link to have gone stale', () => {
    const root = path.join(tmpDir, 'blog');
    fs.mkdirSync(root, { recursive: true });
    // No registered workspace at all — nothing moved.
    expect(detectWorkspaceLinkDrift('site', undefined, root)).toBeNull();
    expect(detectWorkspaceLinkDrift('site', '   ', root)).toBeNull();
    // No profile resolved (e.g. auth came from the environment) — there is no registration to compare.
    expect(detectWorkspaceLinkDrift(undefined, root, path.join(tmpDir, 'elsewhere'))).toBeNull();
  });
});
