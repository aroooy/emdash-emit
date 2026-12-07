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
import { extractRev, unwrapItem } from '../../client/api.js';
import { ApiError } from '../../client/error.js';
import {
  createAuthedFetch,
  fetchPreviewAndLiveUrls,
  verifyLivePageAndOgImage,
} from '../../client/http.js';
import { withEntryLock } from '../../client/lock.js';
import { localToApiPayload } from '../../client/mapper.js';
import { readBaselineExtraData } from '../../db/baseline.js';
import { articleContentEndpoint } from '../../client/endpoints.js';
import { parseMarkdown, type TaxonomyCandidates } from '../../utils/frontmatter.js';
import { syncRemoteBylines } from '../bylines.js';
import { loadLocalTaxonomyCandidates, loadLocalTaxonomyMaps } from '../taxonomies.js';
import {
  PushValidationError,
  assertNotQuarantinedCopy,
  evaluatePrePreflightGuards,
  evaluatePostPreflightGuards,
} from './guards.js';
import { executePreflightStage } from './preflight_stage.js';
import {
  canonicalizeFrontmatterTaxonomies,
  promoteDraftTaxonomiesForArticle,
  syncArticleTaxonomies,
} from './taxonomy_plan.js';
import {
  preserveOrResolveFeaturedImage,
  resolveFeaturedImageMediaId,
  resolveSeoImageValue,
  uploadAndRewriteDraftImages,
} from './media_stage.js';
import { readBaselineFrontmatter } from '../../db/baseline.js';
import { computeTaxonomyHash } from '../terms.js';
import { auditRemoteTaxonomies } from './tax_audit.js';
import { resolveConflictAndMerge } from './merge_stage.js';
import { commitPostPush } from './commit.js';
import { throwRemoteArticleDeleted } from './transport.js';
import type {
  PushOptions,
  PushResult,
  PushTimingsMs,
  ResolvedTaxonomyItem,
  TaxonomyResolutionStrategy,
} from './types.js';

export {
  PushValidationError,
  type PushOptions,
  type PushResult,
  type TaxonomyResolutionStrategy,
  type ResolvedTaxonomyItem,
};

/**
 * Pushes a local markdown article to remote EmDash with full preflight guards,
 * two-tier lock lease protection, and automatic 3-way merge on conflict.
 */
export async function pushArticle(
  targetFilePath: string,
  options: PushOptions,
): Promise<PushResult> {
  const pushStartMs = Date.now();
  const timings: Omit<PushTimingsMs, 'totalMs'> = {};
  const fetchFn = createAuthedFetch(options);
  const fullPath = path.isAbsolute(targetFilePath)
    ? targetFilePath
    : path.join(options.workspaceRoot, targetFilePath);

  if (!fs.existsSync(fullPath)) {
    throw new Error(`Target file not found: ${targetFilePath}`);
  }

  const originalRelPath = path.relative(options.workspaceRoot, fullPath);

  // Rescue copies under "<collection>/conflicts/" are deliberately unpushable.
  assertNotQuarantinedCopy(originalRelPath);

  const rawContent = fs.readFileSync(fullPath, 'utf8');
  const parsed = parseMarkdown(rawContent, targetFilePath);
  const id = parsed.frontmatter.id;
  const collection = parsed.frontmatter.collection;

  // Retrieve sync state and base snapshot
  const syncState = options.cache.getSyncState(id);
  const baseSnapshot = options.cache.getBaseSnapshot(id);

  // Pre-load local taxonomy maps once for canonicalization, G4 guard, and remote sync (reuse shared maps from pushAll if provided)
  const taxonomyMaps = options.taxonomyMaps || loadLocalTaxonomyMaps(options.workspaceRoot);

  // Canonicalize frontmatter taxonomy terms in-place before preflight and payload creation
  const { resolvedTaxonomies } = canonicalizeFrontmatterTaxonomies(parsed, taxonomyMaps);

  // Pre-build taxonomy candidates with slugToName for frontmatter serialization with inline '# <Name>' comments
  const candidates: TaxonomyCandidates =
    options.candidates || loadLocalTaxonomyCandidates(options.workspaceRoot);

  // If knownTaxonomies is not explicitly passed, populate from local categories/ and tags/ (if present)
  let knownTaxonomies = options.knownTaxonomies;
  if (!knownTaxonomies) {
    const knownCats = Object.keys(taxonomyMaps.slugToId.category);
    const knownTags = Object.keys(taxonomyMaps.slugToId.tag);
    if (knownCats.length > 0 || knownTags.length > 0) {
      knownTaxonomies = {
        ...(knownCats.length > 0 ? { categories: knownCats } : {}),
        ...(knownTags.length > 0 ? { tags: knownTags } : {}),
      };
    }
  }

  // 1. Guard against snapshot-derived baselines lacking live Track 1 _rev and delete_pending (G15)
  evaluatePrePreflightGuards(syncState, options, collection, id, targetFilePath, baseSnapshot);

  // 2. Preflight Guards (including G6: UNRESOLVED_CONFLICT_MARKERS - T2-1 invariant)
  const preflight = executePreflightStage(
    targetFilePath,
    parsed,
    options,
    syncState,
    baseSnapshot,
    knownTaxonomies,
  );

  // 3 & 4. Post-preflight guards (G16: taxonomy conflict pending, G17: taxonomy apply pending)
  evaluatePostPreflightGuards(syncState, options, collection, id, targetFilePath);

  // 4.5. Promote any offline draft taxonomy terms referenced by this article before remote article writes
  const tPromote = Date.now();
  await promoteDraftTaxonomiesForArticle({
    parsed,
    taxonomyMaps,
    options,
    fetchFn,
  });
  timings.taxonomyPromoteMs = Date.now() - tPromote;

  // Track 1 (Transport Token): baseSnapshot holds the raw token from server. Prioritize it to prevent 409 conflicts.
  const currentRev = baseSnapshot?.rev || syncState?.remoteRev || '';
  const warnings = [...preflight.warnings];
  // v0.2.6 R6/R12: info-level push notices (ℹ️) — informational only, never actionable.
  const notices: string[] = [];

  // Warn (non-blocking, per Step 1 Gate) if article's locale has its own non-empty taxonomy map
  // and a referenced term only exists in another locale (fallback behavior).
  const articleLocale = parsed.frontmatter.locale?.trim().toLowerCase();
  const localePair = articleLocale ? taxonomyMaps.byLocale?.[articleLocale] : undefined;
  if (localePair && parsed.frontmatter.taxonomies) {
    for (const [key, kind] of [
      ['categories', 'category'],
      ['tags', 'tag'],
    ] as const) {
      const terms = parsed.frontmatter.taxonomies[key];
      if (!Array.isArray(terms) || terms.length === 0) continue;
      if (Object.keys(localePair.slugToId[kind]).length === 0) continue;
      for (const t of terms) {
        if (!localePair.slugToId[kind][t] && !localePair.idToSlug[kind][t]) {
          warnings.push(
            `🏷️ ${kind} "${t}" was not found in locale "${articleLocale}" (falling back to another locale). Run "emit new-term ${kind} ${t} -l ${articleLocale}" to create a locale-specific translation.`,
          );
        }
      }
    }
  }

  // Load local bylines map for converting frontmatter byline slugs to ULIDs
  let bylineSlugToId = options.bylineSlugToId;
  if (!bylineSlugToId) {
    const cachedMaps = options.cache.getBylineMaps();
    if (Object.keys(cachedMaps.slugToId).length > 0) {
      bylineSlugToId = cachedMaps.slugToId;
    } else {
      const tByline = Date.now();
      const freshMaps = await syncRemoteBylines({
        origin: options.origin,
        token: options.token,
        refreshToken: options.refreshToken,
        cache: options.cache,
        fetchFn: options.fetchFn,
      }).catch(() => ({ slugToId: {}, idToSlug: {} }));
      timings.bylineSyncMs = Date.now() - tByline;
      bylineSlugToId = freshMaps.slugToId;
    }
  }

  const effectiveOptions: PushOptions = {
    ...options,
    bylineSlugToId,
  };

  const isNewArticle = !syncState;

  if (isNewArticle) {
    // Upload/resolve standalone draft images and rewrite body
    const tMediaCreate = Date.now();
    const { body: rewrittenBody, uploadedByAbsPath } = await uploadAndRewriteDraftImages(
      parsed.body,
      preflight.draftImages,
      options,
      fetchFn,
    );
    timings.mediaMs = Date.now() - tMediaCreate;
    parsed.body = rewrittenBody;

    const fiResolution = resolveFeaturedImageMediaId(
      parsed.frontmatter.featuredImage,
      uploadedByAbsPath,
      targetFilePath,
      options.workspaceRoot,
    );
    if (fiResolution) {
      parsed.frontmatter.featuredImage = fiResolution.mediaId;
    } else if (parsed.frontmatter.featuredImage) {
      // Defensive guard (W1): preflight guarantees resolution, but fail-fast if an unresolved value reaches push
      throw new Error(
        `Failed to resolve featuredImage '${parsed.frontmatter.featuredImage}' to a media record ID during push.`,
      );
    }

    const payload = localToApiPayload(parsed, '', {
      ...effectiveOptions,
      includeTranslationOf: true,
    });
    const fiStage = preserveOrResolveFeaturedImage(
      payload,
      parsed.frontmatter.featuredImage,
      options.cache,
      id,
      options.workspaceRoot,
      {
        skipCompanionCheck: fiResolution?.autoUploaded,
        translationGroup: parsed.frontmatter.translationGroup,
        collection,
        force: options.force,
      },
    );
    warnings.push(...fiStage.warnings);
    notices.push(...fiStage.notices);
    if (fiStage.normalizedFeaturedImage) {
      parsed.frontmatter.featuredImage = fiStage.normalizedFeaturedImage;
    }
    const seoStage = resolveSeoImageValue(
      payload,
      parsed.frontmatter.seo?.image,
      options.cache,
      id,
      options.workspaceRoot,
      { collection, force: options.force },
    );
    warnings.push(...seoStage.warnings);
    notices.push(...seoStage.notices);
    if (seoStage.normalizedSeoImage && parsed.frontmatter.seo) {
      parsed.frontmatter.seo.image = seoStage.normalizedSeoImage;
    }
    const postUrl = articleContentEndpoint(options.origin, collection);

    const tPost = Date.now();
    const res = await fetchFn(postUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    timings.writeRequestMs = Date.now() - tPost;

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      const slugConflictDetail = 'slug-conflict-detail';
      let remoteSlug: string | undefined;
      let conflictSignal: string | boolean = false;
      try {
        const parsedJson = JSON.parse(errBody) as {
          error?: { code?: string; message?: string; details?: { slug?: string } };
          code?: string;
          message?: string;
          details?: { slug?: string };
        };
        const errObj = parsedJson?.error || parsedJson;
        remoteSlug = errObj?.details?.slug;
        if (errObj?.code === 'SLUG_CONFLICT') {
          conflictSignal = true;
        } else if (remoteSlug !== undefined) {
          conflictSignal = slugConflictDetail;
        } else if (!errObj?.code && (res.status === 409 || res.status === 422)) {
          conflictSignal = /slug/i.test(errObj?.message || '');
        }
      } catch {
        conflictSignal =
          (res.status === 409 || res.status === 422 ? /slug/i.test(errBody) : false) ||
          /slug.*(?:already exists|conflict)|unique constraint.*slug/i.test(errBody);
      }

      const isSlugConflict = conflictSignal === true || conflictSignal === slugConflictDetail;
      const suggestion = isSlugConflict
        ? [
            `An article with slug "${remoteSlug || parsed.frontmatter.slug}" already exists on remote.`,
            'Change the "slug" field in frontmatter and re-run',
            `"emit push ${targetFilePath}" (Emit will automatically update the filename and cache).`,
            'Note: EmDash keeps slugs reserved for trashed entries too, so a slug freed by deletion may still be taken.',
          ].join(' ')
        : 'Check if an article with this slug already exists or if token has create permissions.';

      throw new ApiError({
        message: `Create push failed: ${res.statusText} - ${errBody}`,
        code: 'PUSH_CREATE_FAILED',
        status: res.status,
        endpoint: postUrl,
        suggestion,
      });
    }

    const createdJson = await res.json();
    const createdItem = unwrapItem<Record<string, unknown>>(createdJson);
    const actualId = String(createdItem.id || id);
    const newRev = extractRev(createdJson, '1');

    parsed.frontmatter.id = actualId;
    const rawTranslationGroup =
      createdItem.translationGroup ??
      createdItem.translation_group ??
      createdItem.translationGroupId;
    if (typeof rawTranslationGroup === 'string' && rawTranslationGroup.length === 26) {
      parsed.frontmatter.translationGroup = rawTranslationGroup;
      delete parsed.frontmatter.translationOf;
    }

    const tTaxApplyCreate = Date.now();
    const taxFailures = await syncArticleTaxonomies({
      articleId: actualId,
      collection,
      parsed,
      taxonomyMaps,
      resolvedTaxonomies,
      baseSnapshot,
      options,
      fetchFn,
      warnings,
    });
    if (taxFailures.some((f) => f.status >= 400 && f.status < 500)) {
      options.cache.deleteSyncMetadata(
        `taxonomies_synced_at:${options.origin.trim().replace(/\/+$/, '')}`,
      );
    }
    timings.taxonomyApplyMs = Date.now() - tTaxApplyCreate;

    const tCommitCreate = Date.now();
    const createResult = await commitPostPush({
      mode: 'create',
      actualId,
      originalId: id,
      originalRelPath,
      fullPath,
      newRev,
      parsed,
      rawContent,
      draftImages: preflight.draftImages,
      uploadedByAbsPath,
      candidates,
      taxFailures,
      resolvedTaxonomies,
      options,
      fetchFn,
      warnings,
      notices,
      createdItemCreatedAt: (createdItem.createdAt as string) || null,
      updatedRawItem: createdJson,
    });
    timings.commitMs = Date.now() - tCommitCreate;
    if (
      createResult.success &&
      !createResult.conflict &&
      parsed.frontmatter.status === 'published' &&
      !createResult.hasDraftRevision
    ) {
      if (options.fetchPreviewUrl !== false) {
        const { liveUrl } = await fetchPreviewAndLiveUrls({
          origin: options.origin,
          collection,
          id: createResult.id,
          token: options.token,
          refreshToken: options.refreshToken,
          fetchFn: options.fetchFn,
        });
        if (liveUrl) createResult.liveUrl = liveUrl;
      }
      if (options.verifyLive) {
        createResult.liveCheck = await verifyLivePageAndOgImage(createResult.liveUrl, {
          fetchFn: options.fetchFn,
        });
      }
    }
    createResult.timingsMs = { ...timings, totalMs: Date.now() - pushStartMs };
    return createResult;
  }

  // Existing article: execute within full 7-minute entry lock lease
  const updateResult = await withEntryLock(
    collection,
    id,
    { ...options, allowActiveCoediting: Boolean(options.force) },
    async () => {
      const tMediaUpdate = Date.now();
      const { body: rewrittenBody, uploadedByAbsPath } = await uploadAndRewriteDraftImages(
        parsed.body,
        preflight.draftImages,
        options,
        fetchFn,
      );
      timings.mediaMs = Date.now() - tMediaUpdate;
      parsed.body = rewrittenBody;

      const fiResolution = resolveFeaturedImageMediaId(
        parsed.frontmatter.featuredImage,
        uploadedByAbsPath,
        targetFilePath,
        options.workspaceRoot,
      );
      if (fiResolution) {
        parsed.frontmatter.featuredImage = fiResolution.mediaId;
      } else if (parsed.frontmatter.featuredImage) {
        // Defensive guard (W1): preflight guarantees resolution, but fail-fast if an unresolved value reaches push
        throw new Error(
          `Failed to resolve featuredImage '${parsed.frontmatter.featuredImage}' to a media record ID during push.`,
        );
      }

      const opaqueExtraData = readBaselineExtraData(baseSnapshot);
      let payload = localToApiPayload(parsed, currentRev, {
        ...effectiveOptions,
        opaqueExtraData,
      });
      const fiStageUpdate = preserveOrResolveFeaturedImage(
        payload,
        parsed.frontmatter.featuredImage,
        options.cache,
        id,
        options.workspaceRoot,
        {
          skipCompanionCheck: fiResolution?.autoUploaded,
          translationGroup: parsed.frontmatter.translationGroup,
          collection,
          force: options.force,
        },
      );
      warnings.push(...fiStageUpdate.warnings);
      notices.push(...fiStageUpdate.notices);
      if (fiStageUpdate.normalizedFeaturedImage) {
        parsed.frontmatter.featuredImage = fiStageUpdate.normalizedFeaturedImage;
      }
      const seoStageUpdate = resolveSeoImageValue(
        payload,
        parsed.frontmatter.seo?.image,
        options.cache,
        id,
        options.workspaceRoot,
        { collection, force: options.force },
      );
      warnings.push(...seoStageUpdate.warnings);
      notices.push(...seoStageUpdate.notices);
      if (seoStageUpdate.normalizedSeoImage && parsed.frontmatter.seo) {
        parsed.frontmatter.seo.image = seoStageUpdate.normalizedSeoImage;
      }
      const putUrl = articleContentEndpoint(options.origin, collection, id);

      // Pre-PUT Taxonomy Audit
      const tAudit = Date.now();
      const { remoteTaxAudit, taxonomyDivergenceDetected } = await auditRemoteTaxonomies({
        collection,
        id,
        parsed,
        syncState,
        baseSnapshot,
        options,
        fetchFn,
        warnings,
      });
      timings.auditMs = Date.now() - tAudit;

      let res: Response | null = null;
      if (!taxonomyDivergenceDetected) {
        const tPut = Date.now();
        res = await fetchFn(putUrl, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${options.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        });
        timings.writeRequestMs = Date.now() - tPut;

        if (res.status === 404 || res.status === 410) {
          throwRemoteArticleDeleted(id, targetFilePath, putUrl);
        }
      }

      // Handle 409 Conflict or detected taxonomy divergence
      if (taxonomyDivergenceDetected || res?.status === 409) {
        const conflictOutcome = await resolveConflictAndMerge({
          collection,
          id,
          targetFilePath,
          fullPath,
          putUrl,
          res,
          taxonomyDivergenceDetected,
          parsed,
          syncState,
          baseSnapshot,
          remoteTaxAudit,
          candidates,
          options,
          fetchFn,
          warnings,
        });

        if (conflictOutcome.handled && conflictOutcome.pushResult) {
          return conflictOutcome.pushResult;
        }

        if (conflictOutcome.mergedParsed && conflictOutcome.remoteParsedRev) {
          parsed.frontmatter = conflictOutcome.mergedParsed.frontmatter;
          parsed.body = conflictOutcome.mergedParsed.body;
          payload = localToApiPayload(parsed, conflictOutcome.remoteParsedRev, {
            ...effectiveOptions,
            opaqueExtraData: conflictOutcome.remoteOpaqueExtraData ?? opaqueExtraData,
          });
          const fiStageRepush = preserveOrResolveFeaturedImage(
            payload,
            parsed.frontmatter.featuredImage,
            options.cache,
            id,
            options.workspaceRoot,
            {
              skipCompanionCheck:
                fiResolution?.mediaId === parsed.frontmatter.featuredImage &&
                fiResolution?.autoUploaded,
              translationGroup: parsed.frontmatter.translationGroup,
              collection,
              force: options.force,
            },
          );
          warnings.push(...fiStageRepush.warnings);
          notices.push(...fiStageRepush.notices);
          if (fiStageRepush.normalizedFeaturedImage) {
            parsed.frontmatter.featuredImage = fiStageRepush.normalizedFeaturedImage;
          }
          const seoStageRepush = resolveSeoImageValue(
            payload,
            parsed.frontmatter.seo?.image,
            options.cache,
            id,
            options.workspaceRoot,
            { collection, force: options.force },
          );
          warnings.push(...seoStageRepush.warnings);
          notices.push(...seoStageRepush.notices);
          if (seoStageRepush.normalizedSeoImage && parsed.frontmatter.seo) {
            parsed.frontmatter.seo.image = seoStageRepush.normalizedSeoImage;
          }

          res = await fetchFn(putUrl, {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${options.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
          });

          if (!res.ok) {
            if (res.status === 404 || res.status === 410) {
              throwRemoteArticleDeleted(id, targetFilePath, putUrl);
            }

            const errText = await res.text().catch(() => '');
            const mergeResult = conflictOutcome.mergeResult;
            if (
              (res.status === 400 || res.status === 422) &&
              ((mergeResult?.autoMergedTaxonomies && mergeResult.autoMergedTaxonomies.length > 0) ||
                (mergeResult?.strategyAdoptions && mergeResult.strategyAdoptions.length > 0))
            ) {
              const wasStrategy =
                mergeResult.strategyAdoptions && mergeResult.strategyAdoptions.length > 0;
              throw new ApiError({
                message: `Remote server rejected the merged taxonomy union (HTTP ${res.status}): ${errText || res.statusText}`,
                code: 'TAXONOMY_UNION_REJECTED',
                status: res.status,
                endpoint: putUrl,
                suggestion: wasStrategy
                  ? 'The remote server rejected the taxonomy adopted by your strategy (e.g. single-category constraint). Switch strategy with "--resolve-taxonomy=remote" or edit the frontmatter manually before pushing.'
                  : 'The remote server enforces constraints that reject combining local and remote taxonomy terms (e.g. single-category constraint). Resolve by explicitly choosing a side: "emit push <file> --resolve-taxonomy=local" (or remote), or edit the frontmatter manually.',
              });
            }

            throw new ApiError({
              message: `Retry push after auto-merge failed: ${res.statusText}${errText ? ` - ${errText}` : ''}`,
              code: 'PUSH_RETRY_FAILED',
              status: res.status,
              endpoint: putUrl,
              suggestion:
                'Another change might have been committed in the meantime. Try pulling again.',
            });
          }
        }
      }

      if (!res || !res.ok) {
        if (res && (res.status === 404 || res.status === 410)) {
          throwRemoteArticleDeleted(id, targetFilePath, putUrl);
        }
        const errText = res ? await res.text().catch(() => '') : '';
        throw new ApiError({
          message: `Push failed: ${res ? res.statusText : 'Request failed'}${errText ? ` - ${errText}` : ''}`,
          code: 'PUSH_FAILED',
          status: res ? res.status : 500,
          endpoint: putUrl,
          suggestion: 'Verify network connectivity, token permissions, and article status.',
        });
      }

      const updatedJson = await res.json().catch(() => ({}));
      const newRev = extractRev(updatedJson, currentRev);

      const baseFmForSkip = readBaselineFrontmatter(baseSnapshot);
      const localCatsForSkip = parsed.frontmatter.taxonomies?.categories;
      const localTagsForSkip = parsed.frontmatter.taxonomies?.tags;
      const localTaxHashForSkip = computeTaxonomyHash(localCatsForSkip, localTagsForSkip);
      const hasExplicitEmptyAxis =
        (Array.isArray(localCatsForSkip) && localCatsForSkip.length === 0) ||
        (Array.isArray(localTagsForSkip) && localTagsForSkip.length === 0);
      const canSkipTaxonomyPost = Boolean(
        baseSnapshot &&
        baseFmForSkip &&
        !hasExplicitEmptyAxis &&
        !taxonomyDivergenceDetected &&
        !syncState?.taxonomyApplyPending &&
        !options.resolveTaxonomy &&
        localTaxHashForSkip ===
          computeTaxonomyHash(
            baseFmForSkip.taxonomies?.categories,
            baseFmForSkip.taxonomies?.tags,
          ) &&
        (!syncState?.remoteTaxonomyHash || syncState.remoteTaxonomyHash === localTaxHashForSkip),
      );

      const tTaxApplyUpdate = Date.now();
      const taxFailures = canSkipTaxonomyPost
        ? []
        : await syncArticleTaxonomies({
            articleId: id,
            collection,
            parsed,
            taxonomyMaps,
            resolvedTaxonomies,
            baseSnapshot,
            options,
            fetchFn,
            warnings,
            remoteTaxAudit,
          });
      if (!canSkipTaxonomyPost) {
        if (taxFailures.some((f) => f.status >= 400 && f.status < 500)) {
          options.cache.deleteSyncMetadata(
            `taxonomies_synced_at:${options.origin.trim().replace(/\/+$/, '')}`,
          );
        }
        timings.taxonomyApplyMs = Date.now() - tTaxApplyUpdate;
      }

      const tCommitUpdate = Date.now();
      const committed = await commitPostPush({
        mode: 'update',
        actualId: id,
        originalId: id,
        originalRelPath,
        fullPath,
        newRev,
        parsed,
        rawContent,
        draftImages: preflight.draftImages,
        uploadedByAbsPath,
        candidates,
        taxFailures,
        resolvedTaxonomies,
        options,
        fetchFn,
        warnings,
        notices,
        syncState,
        baseSnapshot,
        updatedRawItem: updatedJson,
      });
      timings.commitMs = Date.now() - tCommitUpdate;
      return committed;
    },
  );
  if (
    updateResult.success &&
    !updateResult.conflict &&
    parsed.frontmatter.status === 'published' &&
    !updateResult.hasDraftRevision
  ) {
    if (options.fetchPreviewUrl !== false) {
      const { liveUrl } = await fetchPreviewAndLiveUrls({
        origin: options.origin,
        collection,
        id: updateResult.id,
        token: options.token,
        refreshToken: options.refreshToken,
        fetchFn: options.fetchFn,
      });
      if (liveUrl) updateResult.liveUrl = liveUrl;
    }
    if (options.verifyLive) {
      updateResult.liveCheck = await verifyLivePageAndOgImage(updateResult.liveUrl, {
        fetchFn: options.fetchFn,
      });
    }
  }
  updateResult.timingsMs = { ...timings, totalMs: Date.now() - pushStartMs };
  return updateResult;
}
