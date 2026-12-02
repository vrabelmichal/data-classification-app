// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import aggregateTest from "@convex-dev/aggregate/test";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { DAY_MS } from "./statistics/labelingOverview/shared";

const modules = import.meta.glob("./**/*.ts");
const cache = internal.statistics.labelingOverview.cache;
const generationKey = "OVERVIEW_PAPER_SNAPSHOT_GENERATION";
const classification = {
  galaxyExternalId: "gal-new",
  lsb_class: 0,
  morphology: 0,
  awesome_flag: false,
  valid_redshift: false,
  timeSpent: 0,
};
const galaxyAttributes = {
  ra: 0,
  dec: 0,
  reff: 1,
  reff_pixels: 1,
  q: 1,
  pa: 0,
  nucleus: false,
};

async function setup() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T10:00:00Z"));
  vi.stubEnv(generationKey, "test-generation");

  const t = convexTest({ schema, modules, transactionLimits: true });
  for (const component of [
    "aggregate",
    "classificationsByCreated",
    "classificationsByAwesomeFlag",
    "classificationsByVisibleNucleus",
    "classificationsByFailedFitting",
    "classificationsByValidRedshift",
    "classificationsByLsbClass",
    "classificationsByMorphology",
    "galaxiesById",
    "galaxiesByRa",
    "galaxiesByDec",
    "galaxiesByReff",
    "galaxiesByQ",
    "galaxiesByPa",
    "galaxiesByNucleus",
    "galaxiesByMag",
    "galaxiesByMeanMue",
    "galaxiesByNumericId",
    "galaxiesByPaper",
    "galaxiesByTotalClassifications",
    "galaxiesByNumAwesomeFlag",
    "galaxiesByNumVisibleNucleus",
    "galaxiesByNumFailedFitting",
    "galaxyBlacklistByExternalId",
    "userProfilesByClassificationsCount",
    "userProfilesByLastActive",
  ]) {
    aggregateTest.register(t, component);
  }
  const userId = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    await ctx.db.insert("userProfiles", {
      userId,
      role: "admin",
      isActive: true,
      isConfirmed: true,
      classificationsCount: 0,
      joinedAt: 0,
      lastActiveAt: 0,
    });
    for (const paper of ["", "new", "old", undefined]) {
      await ctx.db.insert("galaxies", {
        id: `gal-${paper}`,
        ...galaxyAttributes,
        misc: { paper },
      });
    }
    return userId;
  });
  const admin = t.withIdentity({ subject: userId });
  return {
    t,
    admin,
    refresh: () => t.action(cache.refreshSnapshotsIfDue, {}),
    inputs: (paper: string) => t.query(cache.getPaperInputsIfRefreshNeeded, { paper }),
    cached: (paper: string) => admin.query(api.statistics.labelingOverview.cache.get, { paper }),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test("reuses verified paper scopes while the due job advances rolling recency", async () => {
  const { refresh, cached, inputs, admin } = await setup();
  await admin.mutation(api.classification.submitClassification, classification);
  vi.stubEnv(generationKey, undefined);
  await refresh();
  const old = await cached("");
  expect(old.scopeSnapshot?.totals.galaxies).toBe(1);

  vi.stubEnv(generationKey, "test-generation");
  expect(await inputs("")).not.toBeNull();
  vi.setSystemTime(Date.now() + DAY_MS);
  await refresh();
  const initialized = await cached("");
  expect(initialized.scopeSnapshot?.updatedAt).toBeGreaterThan(old.scopeSnapshot!.updatedAt);
  expect(await inputs("")).toBeNull();

  vi.setSystemTime(Date.now() + DAY_MS);
  await refresh();
  const reused = await cached("");
  expect(reused.scopeSnapshot).toEqual(initialized.scopeSnapshot);
  expect(reused.sharedSnapshot?.recency?.dailyCounts).not.toEqual(
    initialized.sharedSnapshot?.recency?.dailyCounts,
  );
  expect(reused.sharedSnapshot?.recency?.classificationsLast24h).toBe(0);

  vi.stubEnv(generationKey, undefined);
  vi.setSystemTime(Date.now() + DAY_MS);
  await refresh();
  expect((await cached("")).scopeSnapshot?.updatedAt).toBeGreaterThan(reused.scopeSnapshot!.updatedAt);
});

test("invalidates the affected scope on classification and all scopes on blacklist changes", async () => {
  const { t, refresh, cached, inputs, admin } = await setup();
  const pending = (await inputs("new"))!;
  await refresh();
  const before = (await cached("new")).scopeSnapshot!;

  await admin.mutation(api.classification.submitClassification, classification);
  expect(await inputs("new")).not.toBeNull();
  expect(await inputs("old")).toBeNull();
  expect(await t.mutation(cache.publishScheduledPaperSnapshot, {
    paper: "new",
    totals: before.totals,
    classificationBuckets: before.classificationBuckets!,
    inputs: pending,
  })).toBe(false);
  expect((await cached("new")).scopeSnapshot).toEqual(before);

  vi.setSystemTime(Date.now() + DAY_MS);
  await refresh();
  expect((await cached("new")).scopeSnapshot?.totals).toMatchObject({
    galaxies: 1, totalClassifications: 1,
  });

  await admin.mutation(api.classification.submitClassification, { ...classification, comments: "Edited" });
  expect(await inputs("new")).toBeNull();
  await admin.mutation(api.galaxyBlacklist.addToBlacklist, { galaxyExternalId: classification.galaxyExternalId });
  expect(await inputs("new")).not.toBeNull();
  expect(await inputs("old")).not.toBeNull();
  vi.setSystemTime(Date.now() + DAY_MS);
  await refresh();
  expect((await cached("new")).scopeSnapshot?.totals.galaxies).toBe(0);

  await admin.mutation(api.galaxyBlacklist.removeFromBlacklist, { galaxyExternalId: classification.galaxyExternalId });
  expect(await inputs("new")).not.toBeNull();
});

test("refreshes after a manual save, snapshot deletion, or generation change", async () => {
  const { t, admin, refresh, cached, inputs } = await setup();
  await refresh();
  const original = (await cached("new")).scopeSnapshot!;
  // The fake clock makes both writes share a timestamp.
  await admin.mutation(api.statistics.labelingOverview.cache.saveScopeSnapshotFromLive, {
    paper: "new",
    totals: original.totals,
    classificationBuckets: original.classificationBuckets!,
  });
  expect(await inputs("new")).not.toBeNull();
  expect(await inputs("old")).toBeNull();

  await t.run(async (ctx) => {
    const old = await ctx.db.query("overviewScopeSnapshots")
      .withIndex("by_scope_key", (q) => q.eq("scopeKey", "old")).unique();
    await ctx.db.delete("overviewScopeSnapshots", old!._id);
  });
  expect(await inputs("old")).not.toBeNull();
  expect(await inputs("")).toBeNull();
  vi.stubEnv(generationKey, "new-import-generation");
  expect(await inputs("")).not.toBeNull();
});

test("refreshes paper membership after ingestion and counts after a counter repair", async () => {
  const { t, admin, refresh, cached, inputs } = await setup();
  await refresh();
  const ingest = internal.galaxies.batch_ingest;
  const galaxy = { id: "batch-galaxy", ...galaxyAttributes };
  await t.mutation(ingest.insertGalaxiesBatchInternal, {
    galaxies: [{ galaxy: { ...galaxy, misc: { paper: "new" }, totalClassifications: 2n } }],
  });
  expect(await inputs("new")).not.toBeNull();
  vi.setSystemTime(Date.now() + DAY_MS);
  await refresh();
  expect((await cached("new")).scopeSnapshot?.totals).toMatchObject({
    galaxies: 2,
    totalClassifications: 2,
  });

  await t.mutation(ingest.updateGalaxiesBatchInternal, {
    galaxies: [{ galaxy: { ...galaxy, misc: { paper: "old" } } }],
  });
  expect(await inputs("new")).not.toBeNull();
  expect(await inputs("old")).not.toBeNull();
  vi.setSystemTime(Date.now() + DAY_MS);
  await refresh();
  expect((await cached("new")).scopeSnapshot?.totals.galaxies).toBe(1);
  expect((await cached("old")).scopeSnapshot?.totals.totalClassifications).toBe(2);

  await admin.mutation(api.galaxies.maintenance.backfillGalaxyClassificationStats, {});
  expect(await inputs("old")).not.toBeNull();
  vi.setSystemTime(Date.now() + DAY_MS);
  await refresh();
  expect((await cached("old")).scopeSnapshot?.totals.totalClassifications).toBe(0);
});
