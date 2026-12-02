import { v } from "convex/values";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "../../_generated/server";
import { internal } from "../../_generated/api";
import { requireAdmin, requireConfirmedUser } from "../../lib/auth";
import { hasPermissionForRole } from "../../lib/permissions";
import { loadMergedSystemSettings } from "../../lib/systemSettings";
import {
  getPaperCountsPayload,
  getAvailablePapers,
  getTopClassifiers,
  getUniqueBlacklistedGalaxyExternalIds,
} from "./shared";
import {
  buildClassificationBucketsFromHistogram,
  loadGlobalTotalsAndClassificationBuckets,
} from "./totalsAndPapers";
import { loadRecencyStats } from "./recency";
import { loadClassificationStats } from "./classificationStats";
import {
  cachedOverviewResponseValidator,
  classificationStatsValidator,
  overviewCatalogValidator,
  OVERVIEW_BUCKET_COUNT,
  OVERVIEW_GLOBAL_SCOPE_KEY,
  OVERVIEW_SHARED_SNAPSHOT_KEY,
  overviewPaperInputRevisionValidator,
  recencyStatsValidator,
  topClassifierValidator,
  totalsValidator,
} from "./cacheValidators";
import {
  clearPaperOverviewMarker,
  getPaperRefreshGeneration,
  readPaperOverviewInputs,
  samePaperOverviewInputs,
  savePaperOverviewMarker,
  type PaperInputRevision,
} from "./paperRefresh";
import {
  DEFAULT_OVERVIEW_AUTO_REFRESH_ENABLED,
  DEFAULT_OVERVIEW_AUTO_REFRESH_INTERVAL_MINUTES,
} from "../../lib/defaults";

type CatalogPayload = {
  availablePapers: string[];
  paperCounts: Record<string, { total: number; blacklisted: number; adjusted: number }>;
};

type Totals = {
  galaxies: number;
  classifiedGalaxies: number;
  unclassifiedGalaxies: number;
  totalClassifications: number;
  progress: number;
  avgClassificationsPerGalaxy: number;
};

type SharedSnapshotWriteArgs = {
  catalog?: CatalogPayload;
  recency?: {
    classificationsLast7d: number;
    classificationsLast24h: number;
    activeClassifiers: number;
    activePast7d: number;
    dailyCounts: Array<{ start: number; end: number; count: number }>;
  };
  topClassifiers?: Array<{
    userId: string;
    profileId: string;
    name?: string | null;
    classifications: number;
    lastActiveAt?: number;
  }>;
  classificationStats?: {
    flags: {
      awesome: number;
      visibleNucleus: number;
      failedFitting: number;
      validRedshift: number;
    };
    lsbClass: {
      nonLSB: number;
      LSB: number;
    };
    morphology: {
      featureless: number;
      irregular: number;
      spiral: number;
      elliptical: number;
    };
  };
};

type ScopeSnapshotWriteArgs = {
  paper: string | null;
  totals: Totals;
  classificationBuckets: number[];
};

type PaperClassificationPage = {
  classifiedGalaxies: number;
  totalClassifications: number;
  processedGalaxies: number;
  classificationHistogram: Record<string, number>;
  isDone: boolean;
  continueCursor: string | null;
};

function scopeKeyFromPaper(paper: string | null) {
  return paper ?? OVERVIEW_GLOBAL_SCOPE_KEY;
}

function normalizeClassificationBuckets(rawBuckets: number[]) {
  const buckets = Array.from({ length: OVERVIEW_BUCKET_COUNT }, (_, index) => {
    const value = rawBuckets[index] ?? 0;
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  });

  if (rawBuckets.length > OVERVIEW_BUCKET_COUNT) {
    for (let index = OVERVIEW_BUCKET_COUNT; index < rawBuckets.length; index += 1) {
      const value = rawBuckets[index] ?? 0;
      if (Number.isFinite(value) && value > 0) {
        buckets[OVERVIEW_BUCKET_COUNT - 1] += Math.floor(value);
      }
    }
  }

  return buckets;
}

async function upsertSharedSnapshot(
  ctx: MutationCtx,
  args: SharedSnapshotWriteArgs
) {
  const now = Date.now();
  const existing = await ctx.db
    .query("overviewSharedSnapshots")
    .withIndex("by_key", (q) => q.eq("key", OVERVIEW_SHARED_SNAPSHOT_KEY))
    .unique();

  const patch: Record<string, unknown> = { updatedAt: now };
  if (args.catalog !== undefined) {
    patch.catalog = args.catalog;
    patch.catalogUpdatedAt = now;
  }
  if (args.recency !== undefined) {
    patch.recency = args.recency;
    patch.recencyUpdatedAt = now;
  }
  if (args.topClassifiers !== undefined) {
    patch.topClassifiers = args.topClassifiers;
    patch.topClassifiersUpdatedAt = now;
  }
  if (args.classificationStats !== undefined) {
    patch.classificationStats = args.classificationStats;
    patch.classificationStatsUpdatedAt = now;
  }

  if (existing) {
    await ctx.db.patch(existing._id, patch);
  } else {
    await ctx.db.insert("overviewSharedSnapshots", {
      key: OVERVIEW_SHARED_SNAPSHOT_KEY,
      updatedAt: now,
      ...(args.catalog !== undefined
        ? { catalog: args.catalog, catalogUpdatedAt: now }
        : {}),
      ...(args.recency !== undefined
        ? { recency: args.recency, recencyUpdatedAt: now }
        : {}),
      ...(args.topClassifiers !== undefined
        ? { topClassifiers: args.topClassifiers, topClassifiersUpdatedAt: now }
        : {}),
      ...(args.classificationStats !== undefined
        ? {
            classificationStats: args.classificationStats,
            classificationStatsUpdatedAt: now,
          }
        : {}),
    });
  }

  return { updatedAt: now };
}

async function upsertScopeSnapshot(
  ctx: MutationCtx,
  args: ScopeSnapshotWriteArgs
) {
  const now = Date.now();
  const scopeKey = scopeKeyFromPaper(args.paper);
  const normalizedBuckets = normalizeClassificationBuckets(args.classificationBuckets);
  const existing = await ctx.db
    .query("overviewScopeSnapshots")
    .withIndex("by_scope_key", (q) => q.eq("scopeKey", scopeKey))
    .unique();

  if (existing) {
    await ctx.db.patch(existing._id, {
      paper: args.paper,
      totals: args.totals,
      classificationBuckets: normalizedBuckets,
      updatedAt: now,
    });
    return { snapshotId: existing._id, updatedAt: now };
  }

  const snapshotId = await ctx.db.insert("overviewScopeSnapshots", {
    scopeKey,
    paper: args.paper,
    totals: args.totals,
    classificationBuckets: normalizedBuckets,
    updatedAt: now,
  });
  return { snapshotId, updatedAt: now };
}

async function ensureCanAccessCachedOverview(ctx: QueryCtx) {
  const settings = await loadMergedSystemSettings(ctx);
  const { profile } = await requireConfirmedUser(ctx);

  if (
    !hasPermissionForRole(profile.role, settings, "viewOverviewStatistics") &&
    !settings.allowPublicOverview
  ) {
    throw new Error("Cached overview is only available to administrators");
  }
}

async function buildPaperScopeSnapshot(
  ctx: ActionCtx,
  paper: string,
  blacklistedIds: string[]
): Promise<ScopeSnapshotWriteArgs & { paper: string }> {
  let cursor: string | undefined;
  let classifiedGalaxies = 0;
  let totalClassifications = 0;
  let totalGalaxies = 0;
  const classificationHistogram: Record<string, number> = {};

  while (true) {
    const page: PaperClassificationPage = await ctx.runQuery(
      internal.statistics.labelingOverview.totalsAndPapers.getPaperClassificationStatsPageInternal,
      { paper, cursor, blacklistedIds }
    );

    classifiedGalaxies += page.classifiedGalaxies;
    totalClassifications += page.totalClassifications;
    totalGalaxies += page.processedGalaxies;

    for (const [key, value] of Object.entries(page.classificationHistogram)) {
      classificationHistogram[key] = (classificationHistogram[key] ?? 0) + value;
    }

    if (page.isDone) {
      break;
    }

    cursor = page.continueCursor ?? undefined;
  }

  const totals: Totals = {
    galaxies: totalGalaxies,
    classifiedGalaxies,
    unclassifiedGalaxies: Math.max(totalGalaxies - classifiedGalaxies, 0),
    totalClassifications,
    progress: totalGalaxies > 0 ? (classifiedGalaxies / totalGalaxies) * 100 : 0,
    avgClassificationsPerGalaxy:
      totalGalaxies > 0 ? totalClassifications / totalGalaxies : 0,
  };

  return {
    paper,
    totals,
    classificationBuckets: buildClassificationBucketsFromHistogram(classificationHistogram),
  };
}

export const getAvailablePapersForCache = internalQuery({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => {
    return await getAvailablePapers(ctx);
  },
});

export const computeSharedSnapshot = internalQuery({
  args: {},
  returns: v.object({
    catalog: v.optional(overviewCatalogValidator),
    recency: v.optional(recencyStatsValidator),
    topClassifiers: v.optional(v.array(topClassifierValidator)),
    classificationStats: v.optional(classificationStatsValidator),
  }),
  handler: async (ctx) => {
    const [catalogPayload, recency, topClassifiers, classificationStats] = await Promise.all([
      getPaperCountsPayload(ctx, undefined),
      loadRecencyStats(ctx),
      getTopClassifiers(ctx, 5),
      loadClassificationStats(ctx),
    ]);

    return {
      catalog: {
        availablePapers: catalogPayload.availablePapers,
        paperCounts: catalogPayload.paperCounts,
      },
      recency,
      topClassifiers,
      classificationStats,
    };
  },
});

export const computeGlobalScopeSnapshot = internalQuery({
  args: {},
  returns: v.object({
    paper: v.union(v.string(), v.null()),
    totals: totalsValidator,
    classificationBuckets: v.array(v.number()),
  }),
  handler: async (ctx) => {
    const [totals, classificationBuckets] =
      await loadGlobalTotalsAndClassificationBuckets(ctx);

    return {
      paper: null,
      totals,
      classificationBuckets,
    };
  },
});

export const saveSharedSnapshotInternal = internalMutation({
  args: {
    catalog: v.optional(overviewCatalogValidator),
    recency: v.optional(recencyStatsValidator),
    topClassifiers: v.optional(v.array(topClassifierValidator)),
    classificationStats: v.optional(classificationStatsValidator),
  },
  returns: v.object({ updatedAt: v.number() }),
  handler: async (ctx, args) => {
    return await upsertSharedSnapshot(ctx, args);
  },
});

export const saveScopeSnapshotInternal = internalMutation({
  args: {
    paper: v.union(v.string(), v.null()),
    totals: totalsValidator,
    classificationBuckets: v.array(v.number()),
  },
  returns: v.object({ updatedAt: v.number() }),
  handler: async (ctx, args) => {
    const { updatedAt } = await upsertScopeSnapshot(ctx, args);
    await clearPaperOverviewMarker(ctx, args.paper);
    return { updatedAt };
  },
});

export const getPaperInputsIfRefreshNeeded = internalQuery({
  args: { paper: v.string() },
  returns: v.union(overviewPaperInputRevisionValidator, v.null()),
  handler: async (ctx, { paper }): Promise<PaperInputRevision | null> => {
    const state = await readPaperOverviewInputs(ctx, paper);
    if (!state) return null;

    const marker = state.paperState?.lastPublished;
    if (marker && samePaperOverviewInputs(state.inputs, marker.inputs)) {
      const snapshot = await ctx.db.get("overviewScopeSnapshots", marker.snapshotId);
      if (snapshot?.paper === paper && snapshot.updatedAt === marker.updatedAt) {
        return null;
      }
    }

    return state.inputs;
  },
});

export const publishScheduledPaperSnapshot = internalMutation({
  args: {
    paper: v.string(),
    totals: totalsValidator,
    classificationBuckets: v.array(v.number()),
    inputs: overviewPaperInputRevisionValidator,
  },
  returns: v.boolean(),
  handler: async (ctx, { inputs, ...snapshot }) => {
    const current = await readPaperOverviewInputs(ctx, snapshot.paper);
    if (!current || !samePaperOverviewInputs(inputs, current.inputs)) {
      return false;
    }

    const published = await upsertScopeSnapshot(ctx, snapshot);
    await savePaperOverviewMarker(ctx, snapshot.paper, current.paperState, { ...published, inputs });
    return true;
  },
});

export const saveSharedSnapshotFromLive = mutation({
  args: {
    catalog: v.optional(overviewCatalogValidator),
    recency: v.optional(recencyStatsValidator),
    topClassifiers: v.optional(v.array(topClassifierValidator)),
    classificationStats: v.optional(classificationStatsValidator),
  },
  returns: v.object({ updatedAt: v.number() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await upsertSharedSnapshot(ctx, args);
  },
});

export const saveScopeSnapshotFromLive = mutation({
  args: {
    paper: v.union(v.string(), v.null()),
    totals: totalsValidator,
    classificationBuckets: v.array(v.number()),
  },
  returns: v.object({ updatedAt: v.number() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const { updatedAt } = await upsertScopeSnapshot(ctx, args);
    await clearPaperOverviewMarker(ctx, args.paper);
    return { updatedAt };
  },
});

export const refreshAllSnapshots = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const sharedSnapshot: SharedSnapshotWriteArgs = await ctx.runQuery(
      internal.statistics.labelingOverview.cache.computeSharedSnapshot,
      {}
    );
    await ctx.runMutation(
      internal.statistics.labelingOverview.cache.saveSharedSnapshotInternal,
      sharedSnapshot
    );

    const globalScopeSnapshot: ScopeSnapshotWriteArgs = await ctx.runQuery(
      internal.statistics.labelingOverview.cache.computeGlobalScopeSnapshot,
      {}
    );
    await ctx.runMutation(
      internal.statistics.labelingOverview.cache.saveScopeSnapshotInternal,
      globalScopeSnapshot
    );

    const reusePaperSnapshots = getPaperRefreshGeneration() !== null;
    let blacklist: { version: number | null; ids: string[] } | undefined;
    for (const paper of new Set(sharedSnapshot.catalog?.availablePapers ?? [])) {
      const inputs: PaperInputRevision | null = reusePaperSnapshots
        ? await ctx.runQuery(
          internal.statistics.labelingOverview.cache.getPaperInputsIfRefreshNeeded,
          { paper },
        )
        : null;
      if (reusePaperSnapshots && !inputs) continue;

      const blacklistVersion = inputs?.blacklistVersion ?? null;
      if (!blacklist || blacklist.version !== blacklistVersion) {
        blacklist = {
          version: blacklistVersion,
          ids: await ctx.runQuery(
            internal.statistics.labelingOverview.cache.getBlacklistedIdsForRefresh,
            {},
          ),
        };
      }

      const paperSnapshot = await buildPaperScopeSnapshot(ctx, paper, blacklist.ids);
      if (inputs) {
        const published: boolean = await ctx.runMutation(
          internal.statistics.labelingOverview.cache.publishScheduledPaperSnapshot,
          { ...paperSnapshot, inputs },
        );
        if (!published) {
          console.warn("Overview paper inputs changed during refresh. Retrying at the next scheduled refresh.");
        }
      } else {
        await ctx.runMutation(
          internal.statistics.labelingOverview.cache.saveScopeSnapshotInternal,
          paperSnapshot,
        );
      }
    }

    return null;
  },
});

export const getBlacklistedIdsForRefresh = internalQuery({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => {
    return await getUniqueBlacklistedGalaxyExternalIds(ctx);
  },
});

function normalizeRefreshIntervalMinutes(rawValue: number | null | undefined) {
  if (!Number.isFinite(rawValue)) {
    return DEFAULT_OVERVIEW_AUTO_REFRESH_INTERVAL_MINUTES;
  }

  return Math.max(5, Math.floor(rawValue as number));
}

export const getSharedSnapshotUpdatedAtInternal = internalQuery({
  args: {},
  returns: v.union(v.number(), v.null()),
  handler: async (ctx) => {
    const existing = await ctx.db
      .query("overviewSharedSnapshots")
      .withIndex("by_key", (q) => q.eq("key", OVERVIEW_SHARED_SNAPSHOT_KEY))
      .unique();

    return existing?.updatedAt ?? null;
  },
});

export const refreshSnapshotsIfDue = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    const settings = await ctx.runQuery(
      internal.system_settings.loadMergedSystemSettingsInternal,
      {}
    );
    const autoRefreshEnabled =
      settings.overviewAutoRefreshEnabled
      ?? DEFAULT_OVERVIEW_AUTO_REFRESH_ENABLED;

    if (!autoRefreshEnabled) {
      return null;
    }

    const intervalMinutes = normalizeRefreshIntervalMinutes(
      settings.overviewAutoRefreshIntervalMinutes
    );
    const lastUpdatedAt = await ctx.runQuery(
      internal.statistics.labelingOverview.cache.getSharedSnapshotUpdatedAtInternal,
      {}
    );

    if (
      lastUpdatedAt !== null
      && Date.now() - lastUpdatedAt < intervalMinutes * 60 * 1000
    ) {
      return null;
    }

    await ctx.runAction(
      internal.statistics.labelingOverview.cache.refreshAllSnapshots,
      {}
    );

    return null;
  },
});

export const get = query({
  args: {
    paper: v.optional(v.string()),
  },
  returns: cachedOverviewResponseValidator,
  handler: async (ctx, args) => {
    await ensureCanAccessCachedOverview(ctx);

    const scopeKey = scopeKeyFromPaper(args.paper ?? null);
    const [sharedSnapshotDoc, scopeSnapshotDoc] = await Promise.all([
      ctx.db
        .query("overviewSharedSnapshots")
        .withIndex("by_key", (q) => q.eq("key", OVERVIEW_SHARED_SNAPSHOT_KEY))
        .unique(),
      ctx.db
        .query("overviewScopeSnapshots")
        .withIndex("by_scope_key", (q) => q.eq("scopeKey", scopeKey))
        .unique(),
    ]);

    const catalog = sharedSnapshotDoc?.catalog;
    const selectedCounts = args.paper !== undefined ? catalog?.paperCounts[args.paper] : undefined;
    const paperFilter =
      args.paper !== undefined && selectedCounts
        ? {
            paper: args.paper,
            galaxies: selectedCounts.total,
            blacklisted: selectedCounts.blacklisted,
            adjusted: selectedCounts.adjusted,
          }
        : null;

    return {
      sharedSnapshot: sharedSnapshotDoc
        ? {
            catalog: sharedSnapshotDoc.catalog,
            catalogUpdatedAt: sharedSnapshotDoc.catalogUpdatedAt,
            recency: sharedSnapshotDoc.recency,
            recencyUpdatedAt: sharedSnapshotDoc.recencyUpdatedAt,
            topClassifiers: sharedSnapshotDoc.topClassifiers,
            topClassifiersUpdatedAt: sharedSnapshotDoc.topClassifiersUpdatedAt,
            classificationStats: sharedSnapshotDoc.classificationStats,
            classificationStatsUpdatedAt: sharedSnapshotDoc.classificationStatsUpdatedAt,
            updatedAt: sharedSnapshotDoc.updatedAt,
          }
        : null,
      scopeSnapshot: scopeSnapshotDoc
        ? {
            scopeKey: scopeSnapshotDoc.scopeKey,
            paper: scopeSnapshotDoc.paper,
            totals: scopeSnapshotDoc.totals,
            classificationBuckets: normalizeClassificationBuckets(
              scopeSnapshotDoc.classificationBuckets
            ),
            updatedAt: scopeSnapshotDoc.updatedAt,
          }
        : null,
      paperFilter,
    };
  },
});
