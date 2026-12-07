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

import { getPackageVersion } from '../utils/version.js';

export type EmitGuideTopic =
  'all' | 'authoring' | 'search' | 'media' | 'guards' | 'troubleshooting';

const GUIDE_HEADER = `
========================================================================
 📖 Emit Authoring Guide (The Golden Path)
========================================================================`;

const AUTHORING_SECTION = `
■ 4-Step Article Authoring Flow
  1. Scaffold:      emit new <slug> --title "Article Title" [-c <collection>]
                    --> Automatically generates content/<collection>/<locale>/draft/<yyyyMMdd>_<ulid>-<title>.md
  2. Write & Edit:  Freely edit content/<collection>/<locale>/draft/*.md with editor or AI.
                    --> No need to write a redundant # Title header in the body.
                    --> Reference frontmatter taxonomies for categories and tags.
                    --> Place offline images in media/drafts/<file> and reference them on a
                        standalone line: ![alt](../../../../media/drafts/<file>)
  3. Push Draft:    emit push <file>
                    --> Auto-uploads media/drafts/* images, rewrites URLs, and syncs draft.
  4. Publish Live:  Update frontmatter status to "published", then run:
                    emit push <file> --allow-publish
                    --> Returns liveUrl (since v0.2.13); pass --verify-live for an unauthenticated
                        live page & og:image smoke check.

■ Batch Translation Workflow (low-token, v0.2.6)
  1. emit new --translation-of <fileOrId> --locale <ll> --no-term-hints   (repeat per locale;
     omit the slug argument to inherit the source slug; publishedAt is also inherited by default
     — pass --no-inherit-published-at to leave null, and note first push renames the file to
     that date prefix; the source ULID/slug mismatch infos are informational only — same-group
     slugs are a site convention, not an Emit guard)
  2. Edit the generated content/<collection>/<locale>/draft/*.md files.
  3. emit push --all
     (MCP: sync_new(translationOf, termHints:false) x N, then sync_push(pushPending:true) —
      summary-first counts + top actionable items, small even for 14 articles)`;

const MEDIA_SECTION = `
■ Media Golden Path & Two ID Spaces
  - Discovery:      Run "emit snapshot" (sync_snapshot; full article bodies + taxonomies + media
                    metadata in cache.db — media binaries opt-in via --include-media; heavy once,
                    fast thereafter) + "emit media-search" (sync_media_search; 0-HTTP). Never run
                    pull-media --all just to browse the library.
                    (For articles, use its counterpart "emit article-search" / sync_article_search.)
  - Targeted Pull:  Use "emit pull-media --storage-key <key>" (or --article <id>) for specific
                    out-of-window assets; normal "emit pull" mirrors referenced assets on demand.
  - Oversized Reset: Run "emit prune-media" (sync_prune_media; 0-HTTP, clean tree required) to
                    quarantine unreferenced mirrors into media/_trash/.
  - Two ULID Spaces: featuredImage uses the media record id (local paths or snapshot
                    storageKeys are auto-normalized on push when unambiguous), while body URLs and
                    local mirrors use the storageKey. They never match — see sync_guide(topic: "media")
                    or https://github.com/aroooy/emdash-emit/blob/main/docs/media-id-spaces.md.
                    For seo.image, prefer null (automatically inherits featuredImage) or a canonical
                    "/_emdash/api/media/file/<storageKey>" URL (never a bare media record id).
  - Gallery Blocks: Use <!--ec:block {"_type":"gallery","_key":"<key>","images":[{"_key":"<k1>","asset":{"url":"/_emdash/api/media/file/<storageKey>"}}]} -->.
                    (Some sites use "_type":"core:gallery" instead — run "emit preview" to verify
                    your site theme renders the gallery.) Upload local images via "emit push-media"
                    first to obtain canonical storageKeys. Adding/removing/reordering canonical
                    images in gallery/core:gallery images is safe under G9.
  - Iframe Blocks:  Use <!--ec:block {"_type":"iframe","_key":"<key>","src":"https://www.youtube.com/embed/<id>"} -->
                    (use "_type":"iframe", NOT "core:iframe"). For YouTube, use an https://.../embed/...
                    URL rather than youtu.be/ or watch?v=. Adding an iframe block or editing its
                    https:// src passes G9 without --allow-modified-opaque-blocks.`;

const SEARCH_VISIBILITY_SECTION = `
■ 3-Universe Data Visibility Map & Offline Search (0-HTTP)
  Emit separates data into three universes — pick the right command before querying remote:
  ┌──────────────────────────┬──────────────────────────────┬──────────────────────────────────┐
  │ Universe                 │ What It Holds                │ Primary Commands (Network)       │
  ├──────────────────────────┼──────────────────────────────┼──────────────────────────────────┤
  │ 1. Local Window (content/)│ Active sliding-window files │ emit status / diff (0-HTTP)      │
  │ 2. Snapshot (cache.db)   │ Full article bodies + meta + │ emit article-search (0-HTTP)     │
  │                          │ taxonomies + media metadata  │ emit media-search (0-HTTP)       │
  │                          │ (+ media/_cache/ if opt-in)  │ emit pull --from-snapshot        │
  │ 3. Remote Live (EmDash)  │ Authoritative CMS state      │ emit pull / snapshot / --live    │
  └──────────────────────────┴──────────────────────────────┴──────────────────────────────────┘
  - Search All Articles (0-HTTP):
      emit article-search [query] [--locale <ll>] [--missing-locale <ll>] [--ungrouped]
      (Counterpart to "emit media-search"; scans Local Window + Snapshot with snapshotStatus framing.)
  - Read Past / Out-of-Window Body Without Pulling (since v0.2.14):
      emit article-search --id <ulid> --show-body   (MCP: sync_article_search({ id, showBody: true }))
  - Context Economy & Offload (MCP, since v0.2.15):
      sync_article_search & sync_media_search default to detail:"compact" + offload:"auto"
      (>6KB or >10 hits writes full JSON to .emit/queries/ and returns facets + firstHits).
      Use showBody:true + bodyOut:true to write .emit/queries/bodies/<id>.md (1 file/article).
      Use offload:"never" or detail:"full" to force inline output; sync_diff also offloads >6KB.
  - Find Missing Translations Across Entire Site (since v0.2.14):
      emit article-search --missing-locale en       (MCP: sync_article_search({ missingLocale: "en" }))
  - Materialize Snapshot Article to Local Disk for Editing:
      emit pull <id> --from-snapshot
  - Fail-Closed Offline Mode & HTTP Accounting (since v0.2.16):
      Pass --offline, set EMIT_OFFLINE=1, or set "offlineMode": true in .emit/config.json to
      block all outbound HTTP calls (OFFLINE_MODE_NETWORK_FORBIDDEN) with 0-HTTP alternatives.
      Every MCP _meta includes httpRequests (0 for offline/snapshot commands).`;

const GUARDS_SECTION = `
■ Collaboration Rules & Key Guards (G1-G25)
  - Strict prohibition against creating throwaway temporary files (e.g. temp.md); edit scaffolded files directly.
  - Never manually rename (mv) cached files; update frontmatter slug/status and push (Guard G2).
  - Guard G3: Explicit --allow-publish / allowPublish:true required to publish live.
  - Guard G9: Keep structural keys (_key, asset) intact on <!--ec:block ... --> opaque fences.
  - Guard G12: Never push rescue copies under content/<collection>/conflicts/; use emit conflicts instead.
  - Guard G20: emit delete-media refuses to delete media referenced by any local article.
  - Guard G24: Never place reserved keys (title, content, body, featuredImage) in fields:.
  - Guard G25: emit prune-media refuses when modified/untracked/invalid articles exist.`;

const TROUBLESHOOTING_SECTION = `
■ Handy Commands & Troubleshooting
  - emit status       ... View local editing status and diff against remote (--translation-group <ulid>)
  - emit diff         ... Line-by-line diff against baseline (--canonical for canonical EmDash URLs)
  - emit pull [id]    ... Sync remote articles + taxonomies into local workspace (--from-snapshot offline)
  - emit publish <id> ... Promote a staged draft or draft revision live (no re-upload)
  - emit preview [id] ... Display EmDash preview/live/admin URLs (MCP: sync_preview, since v0.2.12)
  - emit delete <id>  ... Safely delete article locally & remotely (saves .deleted.md rescue copy)
  - emit conflicts    ... List, diff, and resolve quarantined copies in content/<collection>/conflicts/
  - emit doctor       ... Diagnose workspace health, version, origin, and media references
                          (--check-media-library compares remote vs local;
                           --check-featured-images is 0-HTTP, since v0.2.9)
  - emit article-search ... Search local + snapshot articles 0-HTTP (--locale, --missing-locale, --show-body, since v0.2.14)
  - emit media-search ... Search local mirrors + snapshot media by keyword (--limit, --mirrored-only)
  - emit pull-media   ... Download remote media assets (--article <id> or --storage-key <key>;
                          --all is a maintenance/full-backup run, referenced media mirrors on pull)
  - emit push-media   ... Upload standalone local images or update alt/caption metadata on media/*.yaml
  - emit prune-media  ... 0-HTTP reset of unreferenced local mirrors to media/_trash/
  - emit new-term     ... Create a local category/tag term draft (0-HTTP) or sync via push
  - emit update-term  ... Update an existing category/tag term name/slug/parent
  - emit mcp          ... Launch stdio MCP server for AI agents (Antigravity, Claude Code)
  - Timeout Recovery: If an MCP client timeout cuts sync_push, remote writes may still complete.
                      Always call sync_status({ search: "<ULID or slug>" }) before retrying.
  - Delete & Cleanup Matrix:
      • Articles:   emit delete <id> (dry-run by default; --yes to execute, rescues to content/<collection>/conflicts/)
                    emit discard-draft <id> (discards staged remote draft revision)
      • Media:      emit delete-media <target...> (--dry-run to preview; Guard G20; rescues to media/_trash/)
                    emit prune-media (0-HTTP reset of unreferenced local mirrors to media/_trash/)
      • Taxonomies: emit delete-term <category|tag> <target> (since v0.2.17; 0-HTTP for drafts/,
                    Remote DELETE for synced single-locale term; dry-run without --yes; rescues to
                    categories/_trash/ & tags/_trash/; protected by TERM_IN_USE_PROTECTION &
                    TERM_HAS_CHILDREN_PROTECTION, no bypass).

  - Revision History: Not supported by Emit (EmDash REST API exposes no revision-history endpoints;
                      use local Git, EmDash Admin, or EmDash's own built-in MCP /_emdash/api/mcp
                      [revision_list / revision_restore]).`;

const GUIDE_FOOTER = `
========================================================================
`;

export function getEmitGuide(topic: EmitGuideTopic = 'all'): string {
  const versionFooter = `Emit v${getPackageVersion()} — run "emit guide" again after upgrading to check new capabilities.\n`;
  switch (topic) {
    case 'authoring':
      return `${GUIDE_HEADER}\n${AUTHORING_SECTION}\n${GUIDE_FOOTER}${versionFooter}`;
    case 'search':
      return `${GUIDE_HEADER}\n${SEARCH_VISIBILITY_SECTION}\n${GUIDE_FOOTER}${versionFooter}`;
    case 'media':
      return `${GUIDE_HEADER}\n${MEDIA_SECTION}\n${GUIDE_FOOTER}${versionFooter}`;
    case 'guards':
      return `${GUIDE_HEADER}\n${GUARDS_SECTION}\n${GUIDE_FOOTER}${versionFooter}`;
    case 'troubleshooting':
      return `${GUIDE_HEADER}\n${TROUBLESHOOTING_SECTION}\n${GUIDE_FOOTER}${versionFooter}`;
    case 'all':
    default:
      return `${GUIDE_HEADER}\n${AUTHORING_SECTION}\n${MEDIA_SECTION}\n${SEARCH_VISIBILITY_SECTION}\n${GUARDS_SECTION}\n${TROUBLESHOOTING_SECTION}\n${GUIDE_FOOTER}${versionFooter}`;
  }
}
