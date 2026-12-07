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
 * Canonical registry of preflight guards, authoring safety checks, and known error codes.
 *
 * This file is the single source of truth for:
 * 1. Numbered safety guards (G1 through G25).
 * 2. Operational ApiErrors emitted by network/push/media transport layers.
 * 3. Standing protection errors raised by dedicated error classes.
 *
 * Verified against src/ via tests/guards.test.ts to guarantee zero drift.
 */

export type GuardStage =
  | 'cli-mcp'
  | 'preflight'
  | 'push'
  | 'publish'
  | 'discard-draft'
  | 'conflicts'
  | 'new'
  | 'media-delete';
export type GuardSeverity = 'error' | 'warning' | 'info';

export interface GuardMeta {
  /** Canonical numeric identifier (G1..G25). */
  id: number;
  /** Primary canonical name / label of the guard. */
  name: string;
  /**
   * Concrete error codes emitted by this guard.
   * Empty for invocation-layer guards (G1), mutations (G7), or syntax warnings (G8).
   */
  codes: readonly string[];
  /** Execution stage where the guard is enforced. */
  stage: GuardStage;
  /** Severity level when triggered. */
  severity: GuardSeverity;
  /** Primary source location for implementation reference. */
  source: string;
  /** Human-readable explanation of authoring misbehavior prevented. */
  description: string;
}

/**
 * Operational ApiErrors (network, lock, HTTP transport, server reject).
 * They report a failed system operation rather than a rejected authoring intent.
 * Exhaustively enumerated against src/ to ensure the rogue-code check in tests/guards.test.ts is total.
 */
export const OPERATIONAL_ERROR_CODES = [
  // push / publish transport
  'PUSH_CREATE_FAILED',
  'PUSH_FAILED',
  'PUSH_RETRY_FAILED',
  'PUBLISH_FAILED',
  'UNPUBLISH_FAILED',
  'DISCARD_DRAFT_FAILED',
  'REMOTE_ARTICLE_DELETED',
  'CONFLICT_REMOTE_FETCH_FAILED',
  // taxonomy transport (push.ts / taxonomies.ts)
  'TAXONOMY_UPDATE_FAILED',
  'TAXONOMY_CREATE_FAILED',
  'TAXONOMY_SLUG_MISMATCH',
  'DUPLICATE_TERM_SLUG',
  'TAXONOMY_DIVERGENCE',
  'TAXONOMY_UNION_REJECTED',
  'TAXONOMY_FETCH_FAILED',
  // lock lease (client/lock.ts, thrown as EntryLockError('ENTRY_LOCKED'))
  'ENTRY_LOCKED',
  // media upload transport (client/media.ts)
  'MEDIA_UPLOAD_URL_FAILED',
  'MEDIA_BINARY_UPLOAD_FAILED',
  'MEDIA_CONFIRM_FAILED',
  'MEDIA_NOT_READY',
  'MEDIA_METADATA_UPDATE_FAILED',
  'MEDIA_METADATA_UPDATE_REQUIRED',
  'INVALID_MEDIA_COMPANION',
  'MEDIA_COMPANION_NOT_FOUND',
  'REMOTE_MEDIA_DELETE_FAILED',
  'MEDIA_DELETE_PRECONDITION_FAILED',
  // list / fetch failures
  'ARTICLE_LIST_FAILED',
  'ARTICLE_PULL_FAILED',
  'ARTICLE_NOT_FOUND',
  'ARTICLE_TARGET_UNRESOLVED',
  'ARTICLE_SEARCH_FAILED',
  'LIVE_SEARCH_UNSUPPORTED_FILTER',
  'DATE_BOUNDARY_INVALID',
  'MEDIA_LIST_FAILED',
  'MEDIA_SEARCH_QUERY_REQUIRED',
  'NETWORK_ERROR',
  'OFFLINE_MODE_NETWORK_FORBIDDEN',
  'TERM_DELETE_FAILED',
  // snapshot fallback pull
  'SNAPSHOT_NOT_AVAILABLE',
  'SNAPSHOT_MISS',
  'PULL_REQUIRED_BEFORE_PUSH',
  'FEATURED_IMAGE_AMBIGUOUS_MEDIA_REFERENCE',
  'SEO_IMAGE_AMBIGUOUS_MEDIA_REFERENCE',
  'SEO_IMAGE_UNRESOLVED_MEDIA_ID',
  // delete transport (sync/delete.ts)
  'REMOTE_DELETE_FAILED',
  'REMOTE_DELETE_UNCONFIRMED',
  // media reset (sync/media/pull_library.ts)
  'FORCE_PRUNE_MODE_CONFLICT',
] as const;

/**
 * Standing protection errors raised by dedicated error classes rather than ApiError.
 * They guard destructive operations (e.g. deleting published or modified articles)
 * or fundamental parsing, living outside GUARD_REGISTRY.
 */
export const PROTECTION_ERROR_CODES = [
  'UNPUSHED_CHANGES_PROTECTION', // sync/delete.ts (UnpushedModificationsError)
  'PUBLISHED_ARTICLE_PROTECTION', // sync/delete.ts (PublishedArticleDeletionForbiddenError)
  'TERM_IN_USE_PROTECTION', // sync/taxonomies.ts (TermInUseDeletionForbiddenError)
  'TERM_HAS_CHILDREN_PROTECTION', // sync/taxonomies.ts (TermHasChildrenDeletionForbiddenError)
  'FRONTMATTER_PARSE_ERROR', // utils/frontmatter.ts (FrontmatterParseError)
] as const;

export const GUARD_REGISTRY: readonly GuardMeta[] = [
  {
    id: 1,
    name: 'SINGLE_TARGET_GUARD',
    codes: [],
    stage: 'cli-mcp',
    severity: 'error',
    source: 'src/sync/preflight.ts:358',
    description: 'CLI / MCP 呼び出し層での単一ファイル指定強制（一括 Push の抑止）',
  },
  {
    id: 2,
    name: 'ID_MISMATCH_ERROR',
    codes: ['ID_MISMATCH_ERROR'],
    stage: 'preflight',
    severity: 'error',
    source: 'src/sync/preflight.ts:377',
    description: 'ファイルパスと Frontmatter 内 ULID の整合性検証',
  },
  {
    id: 3,
    name: 'UNINTENDED_PUBLISH_GUARD',
    codes: ['UNINTENDED_PUBLISH_GUARD'],
    stage: 'preflight',
    severity: 'error',
    source: 'src/sync/preflight.ts:389',
    description: '明示的な allowPublish 指定なしの公開昇格を防止',
  },
  {
    id: 4,
    name: 'INVALID_TAXONOMY_ERROR',
    codes: ['INVALID_TAXONOMY_ERROR'],
    stage: 'preflight',
    severity: 'error',
    source: 'src/sync/preflight.ts:440',
    description: '未定義カテゴリ・タグの指定検知',
  },
  {
    id: 5,
    name: 'LOCAL_IMAGE_DETECTED',
    codes: ['LOCAL_IMAGE_DETECTED', 'INLINE_LOCAL_IMAGE_NOT_SUPPORTED'],
    stage: 'preflight',
    severity: 'error',
    source: 'src/sync/preflight.ts:515,608',
    description: '本文内の未解決ローカル画像パスおよびインラインローカル画像検知',
  },
  {
    id: 6,
    name: 'UNRESOLVED_CONFLICT_MARKERS',
    codes: ['UNRESOLVED_CONFLICT_MARKERS'],
    stage: 'preflight',
    severity: 'error',
    source: 'src/sync/preflight.ts:642',
    description: '3-Way Merge コンフリクトマーカー（<<<<<<<, =======, >>>>>>>）の残存検知',
  },
  {
    id: 7,
    name: 'TITLE_DUPLICATION_AUTOTRIM',
    codes: [],
    stage: 'preflight',
    severity: 'info',
    source: 'src/sync/preflight.ts:651-663',
    description: '本文冒頭の重複 # Title 自動除去（cleanedBody の mutation）',
  },
  {
    id: 8,
    name: 'UNSUPPORTED_SYNTAX_WARNING',
    codes: [],
    stage: 'preflight',
    severity: 'warning',
    source: 'src/client/portable-text.ts:618',
    description: 'Portable Text 非互換構文の警告（detectUnsupportedMarkdownSyntax）',
  },
  {
    id: 9,
    name: 'MODIFIED_OPAQUE_BLOCK',
    codes: ['MODIFIED_OPAQUE_BLOCK'],
    stage: 'preflight',
    severity: 'error',
    source: 'src/sync/preflight.ts:794',
    description:
      '<!--ec:block--> 保護ブロック改ざん検知（安全画像属性・削除・並び替えは許可、構造改変は --allow-modified-opaque-blocks でバイパス可）',
  },
  {
    id: 10,
    name: 'INVALID_FEATURED_IMAGE',
    codes: ['INVALID_FEATURED_IMAGE'],
    stage: 'preflight',
    severity: 'error',
    source: 'src/sync/preflight.ts:630',
    description:
      'アイキャッチ画像 ID の形式検証（26 文字 ULID、ローカル画像相対パス、または null）',
  },
  {
    id: 11,
    name: 'LOCAL_IMAGE_AUTO_UPLOAD',
    codes: [
      'MISSING_LOCAL_IMAGE_FILE',
      'INVALID_LOCAL_IMAGE_TYPE',
      'LOCAL_IMAGE_SIZE_EXCEEDED',
      'PROMOTED_MEDIA_NOT_FOUND_REMOTE',
    ],
    stage: 'preflight',
    severity: 'error',
    source: 'src/sync/preflight.ts:545,564',
    description:
      'media/drafts/ からのオフライン画像自動アップロード・置換処理（[MEDIA_EXISTENCE_UNVERIFIED] 警告を含む）',
  },
  {
    id: 12,
    name: 'QUARANTINED_COPY_NOT_PUSHABLE',
    codes: ['QUARANTINED_COPY_NOT_PUSHABLE'],
    stage: 'push',
    severity: 'error',
    source: 'src/sync/push/guards.ts:46',
    description: 'conflicts/ 配下の退避ファイル直接 Push 禁止',
  },
  {
    id: 13,
    name: 'CANONICAL_HAS_UNPUSHED_EDITS',
    codes: ['CANONICAL_HAS_UNPUSHED_EDITS'],
    stage: 'conflicts',
    severity: 'error',
    source: 'src/sync/conflicts.ts:67',
    description: 'コンフリクト解消時の未 Push ローカル編集上書き防止',
  },
  {
    id: 14,
    name: 'QUARANTINED_PATH_REQUIRED',
    codes: ['QUARANTINED_PATH_REQUIRED'],
    stage: 'conflicts',
    severity: 'error',
    source: 'src/sync/conflicts.ts:86',
    description: 'コンフリクト対象パスの検証',
  },
  {
    id: 15,
    name: 'DELETE_PENDING_ARTICLE',
    codes: ['DELETE_PENDING_ARTICLE'],
    stage: 'push',
    severity: 'error',
    source: 'src/sync/push/guards.ts:72',
    description: '削除保留中記事の Push 抑止',
  },
  {
    id: 16,
    name: 'TAXONOMY_CONFLICT_PENDING',
    codes: ['TAXONOMY_CONFLICT_PENDING'],
    stage: 'push',
    severity: 'error',
    source: 'src/sync/push/guards.ts:98',
    description: 'タクソノミー未反映状態での Push 抑止',
  },
  {
    id: 17,
    name: 'TAXONOMY_APPLY_PENDING',
    codes: ['TAXONOMY_APPLY_PENDING'],
    stage: 'push',
    severity: 'error',
    source: 'src/sync/push/guards.ts:123',
    description: 'タクソノミー同期保留中の Push 抑止',
  },
  {
    id: 18,
    name: 'DUPLICATE_SLUG_CONFLICT',
    codes: ['DUPLICATE_SLUG_CONFLICT'],
    stage: 'new',
    severity: 'error',
    source: 'src/sync/new.ts:45',
    description: '記事作成時の同一コレクション・同一ロケール内重複スラッグ検証',
  },
  {
    id: 19,
    name: 'DESTRUCTIVE_TAXONOMY_WIPE',
    codes: ['DESTRUCTIVE_TAXONOMY_WIPE'],
    stage: 'push',
    severity: 'error',
    source: 'src/sync/push/taxonomy_plan.ts:155-186, src/sync/push/merge_stage.ts:181-195',
    description: 'タクソノミー全削除等の破壊的操作抑止',
  },
  {
    id: 20,
    name: 'MEDIA_IN_USE_PROTECTION',
    codes: ['MEDIA_IN_USE_PROTECTION'],
    stage: 'media-delete',
    severity: 'error',
    source: 'src/sync/media/delete_media.ts:39',
    description: 'ローカル記事から参照中のメディア削除を拒否（バイパスなし・ローカルスキャンのみ）',
  },
  {
    id: 21,
    name: 'DRAFT_ONLY_DISCARD_FORBIDDEN',
    codes: ['DRAFT_ONLY_DISCARD_FORBIDDEN'],
    stage: 'discard-draft',
    severity: 'error',
    source: 'src/sync/orchestrator.ts',
    description:
      '公開版を持たない下書き専用記事への discard-draft 実行を禁止（emit delete を案内）',
  },
  {
    id: 22,
    name: 'REMOTE_CHANGED_BEFORE_PUBLISH',
    codes: ['REMOTE_CHANGED_BEFORE_PUBLISH'],
    stage: 'publish',
    severity: 'error',
    source: 'src/sync/orchestrator.ts',
    description:
      '前回同期以降にリモート下書きが更新された状態での emit publish 実行を抑止（emit pull を案内）',
  },
  {
    id: 23,
    name: 'ACTIVE_COEDITING_SESSION',
    codes: ['ACTIVE_COEDITING_SESSION'],
    stage: 'push',
    severity: 'error',
    source: 'src/client/lock.ts',
    description:
      'Web管理画面でCo-editingセッション中の記事への書き込み（push / publish / discard-draft）を抑止',
  },
  {
    id: 24,
    name: 'RESERVED_CUSTOM_FIELD_KEY',
    codes: ['RESERVED_CUSTOM_FIELD_KEY'],
    stage: 'preflight',
    severity: 'error',
    source: 'src/sync/preflight.ts',
    description:
      'frontmatter.fields 内の予約キー（title, content, body, featured_image, featuredImage）指定を拒否',
  },
  {
    id: 25,
    name: 'MEDIA_FORCE_PRUNE_DIRTY_TREE',
    codes: ['MEDIA_FORCE_PRUNE_DIRTY_TREE'],
    stage: 'preflight',
    severity: 'error',
    source: 'src/sync/media/pull_library.ts',
    description:
      '未同期記事（modified / untracked / invalid）が存在する状態での prune-media 実行を抑止',
  },
] as const;

/**
 * Actionable remediation recommendations for known guard, protection, and operational error codes.
 *
 * Mapped exhaustively to existing codes without introducing new error codes.
 */
const REMEDIATION_MAP: Record<string, string> = {
  // G2
  ID_MISMATCH_ERROR:
    'Do not rename or move article files manually. Update the frontmatter and run "emit push" to let Emit manage canonical file locations.',
  // G3
  UNINTENDED_PUBLISH_GUARD:
    'To promote a draft article to published status, provide explicit confirmation with allowPublish: true (or --allow-publish flag in CLI).',
  // G4
  INVALID_TAXONOMY_ERROR:
    'Check categories/ and tags/ YAML definitions or run "emit pull" to refresh local taxonomy terms before pushing.',
  // G5
  LOCAL_IMAGE_DETECTED:
    'Place offline images in media/drafts/<filename> and reference them on a standalone line, or run "emit pull-media" to mirror remote assets.',
  INLINE_LOCAL_IMAGE_NOT_SUPPORTED:
    'Place local draft images on their own standalone line as a block image, not inline within paragraph text.',
  // G6
  UNRESOLVED_CONFLICT_MARKERS:
    'Resolve all 3-way merge conflict markers (<<<<<<<, =======, >>>>>>>) in the article body before pushing.',
  // G9
  MODIFIED_OPAQUE_BLOCK:
    'Restore structural keys (_key, asset, etc.) in <!--ec:block ... --> fences (safe image layout edits, block removal, and reordering are permitted), or pass --allow-modified-opaque-blocks to bypass.',
  // G10
  INVALID_FEATURED_IMAGE:
    'Set featuredImage to a 26-character media record ULID, a local image relative path inside "media/drafts/", or null. Local paths outside "media/" and raw URL strings are rejected.',
  // G11
  MISSING_LOCAL_IMAGE_FILE:
    'Ensure the referenced local image exists in media/drafts/<filename> before pushing.',
  INVALID_LOCAL_IMAGE_TYPE:
    'Use a supported image format (.jpg, .jpeg, .png, .webp, .gif, .avif, .svg) for draft images.',
  LOCAL_IMAGE_SIZE_EXCEEDED:
    'Ensure draft image files are within the 50 MiB per-file upload size limit.',
  PROMOTED_MEDIA_NOT_FOUND_REMOTE:
    'The media record does not exist on remote. Re-place the original image file in media/drafts/ to upload anew.',
  // G12
  QUARANTINED_COPY_NOT_PUSHABLE:
    'Do not push quarantined conflict files under content/<collection>/conflicts/ directly. Use "emit conflicts resolve" or merge changes into the canonical article.',
  // G13
  CANONICAL_HAS_UNPUSHED_EDITS:
    'Push or stash local modifications on the canonical article before resolving or overwriting it from a conflict copy.',
  // G14
  QUARANTINED_PATH_REQUIRED:
    'Specify a valid quarantined conflict copy path under content/<collection>/conflicts/ to perform conflict operations.',
  // G15
  DELETE_PENDING_ARTICLE:
    'The article is marked as pending deletion on remote. Pull the latest workspace state or pass "--force" (force: true) if you intend to override deletion status.',
  // G16
  TAXONOMY_CONFLICT_PENDING:
    'Local taxonomy conflict is pending. Resolve conflicting taxonomy assignments, run "emit pull", or pass "--force" (force: true) to override.',
  // G17
  TAXONOMY_APPLY_PENDING:
    'Remote taxonomy updates are pending application. Run "emit pull" to synchronize local taxonomy definitions, or pass "--allow-unapplied-taxonomies" / "--force".',
  // G18
  DUPLICATE_SLUG_CONFLICT:
    'An article with this slug already exists in the same collection and locale. Choose a unique slug or specify a different --locale.',
  // G19
  DESTRUCTIVE_TAXONOMY_WIPE:
    'Pushing with an empty taxonomy set would wipe all remote categories/tags. Verify taxonomy assignments or specify explicit terms.',
  // G20
  MEDIA_IN_USE_PROTECTION:
    'Remove the image reference(s) from the referencing local article(s) and push the article changes before deleting this media asset.',
  // G21
  DRAFT_ONLY_DISCARD_FORBIDDEN:
    'This article is a draft without a published live version. Use "emit delete" instead of "emit discard-draft".',
  // G22
  REMOTE_CHANGED_BEFORE_PUBLISH:
    'The remote draft changed since your last sync. Run "emit pull" first to review the latest remote draft before publishing.',
  // G23
  ACTIVE_COEDITING_SESSION:
    'Wait until the browser editor closes the co-editing tab, or pass "--force" to proceed anyway (note: in push/discard-draft, "--force" also applies conflict/quarantine overrides).',
  // G24
  RESERVED_CUSTOM_FIELD_KEY:
    'Remove reserved keys (title, content, body, featured_image, featuredImage) from frontmatter.fields and use the corresponding top-level frontmatter field or Markdown body instead.',
  // Standing protections
  UNPUSHED_CHANGES_PROTECTION:
    'The article has unpushed modifications. Push changes first with "emit push" or pass "--discard-local-edits" (discardLocalEdits: true) if deletion is intentional.',
  PUBLISHED_ARTICLE_PROTECTION:
    'Deleting a published article is forbidden by default. Pass "--allow-delete-published" (allowDeletePublished: true) or unpublish remotely before deleting.',
  FRONTMATTER_PARSE_ERROR:
    'Fix YAML frontmatter syntax errors between the opening and closing --- fences.',
  // Operational errors
  SNAPSHOT_NOT_AVAILABLE:
    'No captured snapshot exists for this collection. Run "emit snapshot" while online before using --from-snapshot.',
  SNAPSHOT_MISS:
    'The requested article was not found in the local snapshot. Connect to the network and run "emit pull <id>", or refresh with "emit snapshot".',
  PULL_REQUIRED_BEFORE_PUSH:
    'This article was restored from an offline snapshot and lacks a live Track 1 _rev token. Run "emit pull" online first (local edits will be preserved), then push.',
  FEATURED_IMAGE_AMBIGUOUS_MEDIA_REFERENCE:
    "This featuredImage ULID matches multiple media records (e.g. a storageKey stem collision or both a record id and another record's storageKey). Replace it with the intended 26-char D1 media record id, or pass --force (force: true) to send it as-is — warning: forcing an ambiguous reference can resolve to the wrong hero image.",
  SEO_IMAGE_AMBIGUOUS_MEDIA_REFERENCE:
    'This seo.image ULID matches multiple media records. Set seo.image to null (inherits featuredImage) or to the exact canonical "/_emdash/api/media/file/<storageKey>" URL, or pass --force (force: true) to send it as-is.',
  SEO_IMAGE_UNRESOLVED_MEDIA_ID:
    'seo.image expects null (inherits featuredImage) or a "/_emdash/api/media/file/<storageKey>" URL — bare media ULIDs produce 404 og:image URLs on EmDash. Run "emit snapshot" so Emit can resolve the storageKey, or set seo.image to null or "/_emdash/api/media/file/<storageKey>".',
  LIVE_SEARCH_UNSUPPORTED_FILTER:
    'Live FTS search only accepts a non-empty keyword query without tag, category, date, or status filters. Omit --live / live to search the local workspace and snapshot index.',
  PUSH_CREATE_FAILED:
    'Remote article creation failed. Check network connectivity, permissions, and verify that the slug is not taken on remote.',
  PUSH_FAILED:
    'Remote article update failed. Check network connectivity or pull the latest version to resolve divergences.',
  ENTRY_LOCKED:
    'The article is currently locked by another operation or user. Wait for the lease to expire or try again later.',
  MEDIA_UPLOAD_URL_FAILED:
    'Failed to obtain media upload URL from remote. Check remote permissions and storage settings.',
  MEDIA_BINARY_UPLOAD_FAILED:
    'Binary upload to remote storage failed. Check network stability and try pushing again.',
  MEDIA_CONFIRM_FAILED:
    'Failed to confirm media upload with remote CMS. Verify remote media service health.',
  MEDIA_METADATA_UPDATE_FAILED:
    'Failed to update media metadata on remote. Verify that the 26-character D1 media record ID exists and check network connectivity.',
  MEDIA_METADATA_UPDATE_REQUIRED:
    'Provide --alt and/or --caption explicitly, or run "emit pull-media" first so a local companion YAML is available.',
  INVALID_MEDIA_COMPANION:
    'Ensure the target is a valid media/<stem>.yaml companion file containing a 26-character D1 media record ID ("id:").',
  MEDIA_COMPANION_NOT_FOUND:
    'Verify the companion YAML path under media/<stem>.yaml or run "emit pull-media" to mirror remote media metadata.',
  REMOTE_MEDIA_DELETE_FAILED:
    'Remote media deletion failed. Verify network connectivity, token permissions, and remote media service status.',
  MEDIA_DELETE_PRECONDITION_FAILED:
    'Only "ready" media records can be deleted via delete-media. Pending or failed upload records are managed automatically by upload compensation.',
  DISCARD_DRAFT_FAILED:
    'Remote draft discard failed. Check network connectivity, lock status, or run "emit pull" to inspect the current remote state.',
  TAXONOMY_CREATE_FAILED:
    'Remote taxonomy term creation failed. Your staged draft YAML in categories/drafts/ or tags/drafts/ was preserved; verify network/permissions or run "emit pull" if the term already exists.',
  TAXONOMY_UPDATE_FAILED:
    'Remote taxonomy term update failed. Verify network connectivity, taxonomy permissions, and that the target term or new slug does not conflict with another term.',
  TAXONOMY_SLUG_MISMATCH:
    'Remote taxonomy creation normalized the slug to a different value than requested. Run "emit pull" to inspect the created term, update article frontmatter to match, and remove the local draft YAML.',
  DUPLICATE_TERM_SLUG:
    'A taxonomy term with the same slug already exists in this locale (either synced or staged in drafts/). Use the existing term or choose a distinct slug.',
  MEDIA_FORCE_PRUNE_DIRTY_TREE:
    'Resolve unpushed edits (push, revert, or repair invalid files) so "emit status" is clean before running "emit prune-media".',
  FORCE_PRUNE_MODE_CONFLICT:
    'Do not combine prune-media / forcePrune with --article or --storage-key.',
};

/**
 * Returns an actionable remediation suggestion for a known guard, operational,
 * or protection error code. Returns null if no specific remediation is registered.
 */
export function remediationFor(code: string): string | null {
  return REMEDIATION_MAP[code] ?? null;
}
