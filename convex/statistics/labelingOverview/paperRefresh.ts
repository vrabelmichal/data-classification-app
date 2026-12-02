import type { Infer } from "convex/values";
import type { Doc } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { getSequenceBlacklistStatsVersion } from "../../lib/sequenceBlacklistStats";
import type {
  overviewPaperInputRevisionValidator,
  overviewPublishedPaperSnapshotValidator,
} from "./cacheValidators";

const PAPER_SNAPSHOT_ALGORITHM_VERSION = 1;

export type PaperInputRevision = Infer<typeof overviewPaperInputRevisionValidator>;
type PublishedPaperSnapshot = Infer<typeof overviewPublishedPaperSnapshotValidator>;

export function getPaperRefreshGeneration() {
  const generation = process.env.OVERVIEW_PAPER_SNAPSHOT_GENERATION?.trim();
  return generation ? `${PAPER_SNAPSHOT_ALGORITHM_VERSION}:${generation}` : null;
}

function getRefreshState(ctx: QueryCtx, paper: string | null) {
  return ctx.db
    .query("overviewPaperRefreshStates")
    .withIndex("by_paper", (q) => q.eq("paper", paper))
    .unique();
}

// A null paper invalidates every scope. An empty string is a real paper scope.
export async function invalidatePaperOverview(ctx: MutationCtx, paper: string | null) {
  if (getPaperRefreshGeneration() === null) return;

  const state = await getRefreshState(ctx, paper);
  if (state) {
    await ctx.db.patch(state._id, { revision: state.revision + 1n });
  } else {
    await ctx.db.insert("overviewPaperRefreshStates", { paper, revision: 1n });
  }
}

export async function readPaperOverviewInputs(ctx: QueryCtx, paper: string) {
  const generation = getPaperRefreshGeneration();
  if (generation === null) return null;

  const [catalogueState, paperState, blacklistVersion] = await Promise.all([
    getRefreshState(ctx, null),
    getRefreshState(ctx, paper),
    getSequenceBlacklistStatsVersion(ctx),
  ]);
  const inputs: PaperInputRevision = {
    generation,
    catalogueRevision: catalogueState?.revision ?? 0n,
    paperRevision: paperState?.revision ?? 0n,
    blacklistVersion,
  };
  return { inputs, paperState };
}

export function samePaperOverviewInputs(a: PaperInputRevision, b: PaperInputRevision) {
  return a.generation === b.generation &&
    a.catalogueRevision === b.catalogueRevision &&
    a.paperRevision === b.paperRevision &&
    a.blacklistVersion === b.blacklistVersion;
}

export async function savePaperOverviewMarker(
  ctx: MutationCtx,
  paper: string,
  state: Doc<"overviewPaperRefreshStates"> | null,
  lastPublished: PublishedPaperSnapshot,
) {
  if (state) {
    await ctx.db.patch(state._id, { lastPublished });
  } else {
    await ctx.db.insert("overviewPaperRefreshStates", { paper, revision: 0n, lastPublished });
  }
}

export async function clearPaperOverviewMarker(ctx: MutationCtx, paper: string | null) {
  if (paper === null || getPaperRefreshGeneration() === null) return;
  const state = await getRefreshState(ctx, paper);
  if (state?.lastPublished) {
    await ctx.db.patch(state._id, { lastPublished: undefined });
  }
}
