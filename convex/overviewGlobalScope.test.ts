// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import aggregateTest from "@convex-dev/aggregate/test";
import { convexTest } from "convex-test";
import { expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import {
  classificationsByCreated,
  galaxiesById,
  galaxiesByTotalClassifications,
} from "./galaxies/aggregates";
import schema from "./schema";
import * as shared from "./statistics/labelingOverview/shared";
import {
  MAX_TARGET_CLASSIFICATIONS,
  OVERVIEW_BUCKET_COUNT,
} from "./statistics/labelingOverview/cacheValidators";

const modules = import.meta.glob("./**/*.ts");

test("global overview shares blacklist reads across totals and buckets", async () => {
  const t = convexTest({ schema, modules, transactionLimits: true });
  aggregateTest.register(t, "classificationsByCreated");
  aggregateTest.register(t, "galaxiesById");
  aggregateTest.register(t, "galaxiesByTotalClassifications");

  await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    for (const [id, count] of [
      ["unclassified", undefined],
      ["classified", 1],
      ["at-target", MAX_TARGET_CLASSIFICATIONS],
      ["over-target", MAX_TARGET_CLASSIFICATIONS + 1],
      ["blacklisted", 2],
    ] as const) {
      const galaxyId = await ctx.db.insert("galaxies", {
        id,
        ra: 0,
        dec: 0,
        reff: 1,
        reff_pixels: 1,
        q: 1,
        pa: 0,
        nucleus: false,
        misc: {},
        totalClassifications: count === undefined ? undefined : BigInt(count),
      });
      const galaxy = (await ctx.db.get("galaxies", galaxyId))!;
      await galaxiesById.insert(ctx, galaxy);
      await galaxiesByTotalClassifications.insert(ctx, galaxy);
      for (let i = 0; i < (count ?? 0); i++) {
        const classificationId = await ctx.db.insert("classifications", {
          userId,
          galaxyExternalId: id,
          lsb_class: 0,
          morphology: 0,
          awesome_flag: false,
          valid_redshift: false,
          timeSpent: 0,
        });
        const classification = (await ctx.db.get("classifications", classificationId))!;
        await classificationsByCreated.insert(ctx, classification);
      }
    }

    for (const externalId of ["blacklisted", "blacklisted", "missing"]) {
      await ctx.db.insert("galaxyBlacklist", {
        galaxyExternalId: externalId,
        addedAt: 0,
        addedBy: userId,
      });
    }
  });

  const readBlacklist = vi.spyOn(shared, "getUniqueBlacklistedGalaxyExternalIds");
  try {
    const result = await t.query(
      internal.statistics.labelingOverview.cache.computeGlobalScopeSnapshot,
      {},
    );
    const totalClassifications = MAX_TARGET_CLASSIFICATIONS * 2 + 2;
    expect(result).toEqual({
      paper: null,
      totals: {
        galaxies: 4,
        classifiedGalaxies: 3,
        unclassifiedGalaxies: 1,
        totalClassifications,
        progress: 75,
        avgClassificationsPerGalaxy: totalClassifications / 4,
      },
      classificationBuckets: Array.from({ length: OVERVIEW_BUCKET_COUNT }, (_, i) =>
        i < 2 ? 1 : i === MAX_TARGET_CLASSIFICATIONS ? 2 : 0,
      ),
    });
    expect(readBlacklist).toHaveBeenCalledTimes(1);
  } finally {
    readBlacklist.mockRestore();
  }
});
