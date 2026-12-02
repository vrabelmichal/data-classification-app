# Convex database usage optimization — Codex handoff

Date: 2026-12-02  
Status: audited against source and hosted telemetry. Sections 1–9 preserve the original handoff and its proposed work. The audit below takes precedence where the findings differ.

## Verification on 2026-12-02

Convex deployment metadata confirmed the two frontend endpoints as dev and production. Both local environment files carried the same `dev:` setting and a project-scoped key, so deployment selection used the independently verified endpoints. The audit read existing execution logs, current usage, effective refresh settings and table-size metadata. Production and hosted dev received no changes.

| Observed | Dev | Production |
| --- | ---: | ---: |
| Galaxies | 11,004 | 61,195 |
| Classifications | 66 | 84,146 |
| Sequences | 7 | 34 |
| Blacklist rows | 1 | 1,376 |
| Skips | 9 | 116 |
| Profiles | 7 | 36 |
| Overview automatic refresh | Enabled, every 5 days | Enabled, every hour |
| Coverage automatic refresh | Enabled, every 5 days | Enabled, every 4 hours |
| Last Convex code push (UTC) | 2026-06-05 14:21 | 2026-11-26 20:30 |

The latest 1,000 production completions covered 04:36–10:27 UTC. They recorded 271,343,385 database I/O bytes and zero failed completions. The window shows recent scheduled activity, with no classification submissions observed. Longer-term usage remains unverified. The corresponding dev log sample spanned nearly 13 hours and contained no full refresh of either snapshot. Both samples showed the five-minute checks. Production had five completed overview refreshes and one coverage refresh within its sample. Those windows differ in duration, code, refresh settings and data size. The deployment dates do not establish an exact Git SHA. Convex Insights returned no rows for the roughly three-day lookback on either deployment.

| Original finding | Audit result |
| --- | --- |
| Periodic refreshes recompute unchanged data | Confirmed time and enablement checks with no dependency check in both source paths. Both are enabled in production. The 60-minute coverage default and the monthly example do not describe the effective production cadence. |
| Coverage scans the large tables | Confirmed. One production run read 61,195 galaxies, 84,146 classifications, 116 skips, 1,376 blacklist rows and sequence data. The coverage functions together accounted for ~60 MB of database I/O in the sample. The live path also computes and saves the snapshot. |
| Overview mixes workloads and rolling windows | Confirmed. The per-paper query pages through **galaxies** using `by_misc_paper` and summarizes their classification counters. Its 310 completions used 184.0 MB, or 67.8% of sample I/O, making it the first target for larger savings. Recency uses moving 24-hour and 7-day windows and publishes bucket boundaries. The frontend displays section timestamps, including per-paper scope timestamps. |
| Cached coverage may still read all sequences | Confirmed in both modes. The dashboard requests the directory on mount. The action paginates sequences, loads accounts and profiles, and discards the sequence arrays after receiving them. The recent sample contained no directory request. Cached and compute paths also differ in how they break equal creation-time ties, which matters when changing membership lookup. |
| User stats are dirty-driven | Partly. Dirty lookups use an index. Any remaining cron capacity pages through profiles and checks their snapshots. The cursor wraps on completion, so the backfill work recurs during idle periods. It read ~175 KB in five production ticks in this sample. The rolling `thisWeek` field uses a cutoff at recomputation time and can age while the snapshot is clean. |
| Navigation performs full-history reads | Confirmed for the next-galaxy query and its mutation, which the UI calls after classification and skipping. The current-ID navigation path still reads blacklist and sequence data. The nine navigation calls in the sample logged 1.67 MB in total. The handoff's quadratic example depends on invoking the full-history path on each new classification. |
| Sequence documents and aggregate writes amplify usage | Confirmed in source. Sequence arrays and progress share documents. The app registers 27 aggregate components, and classification inserts and edits use seven classification aggregates. The sample does not quantify the monthly cost of any component or assignment write path. |
| Browse, export, assignment and subscription overhead | Confirmed indexed browsing with additional filtering, separate export and assignment paths, and root subscriptions for settings and profile. Usage varies with traffic and arguments. These paths did not account for the observed idle I/O hotspot. |
| Images are served independently from Convex | Confirmed the R2 provider builds image URLs separately. This audit did not require a change to image delivery. |

### First change and rollout

The global overview calculated totals and progress buckets in one query transaction, but each calculation independently scanned the blacklist and looked up its galaxies. Both calculations now share one in-flight lookup in the scheduled overview and live target-progress query. The two paths apply the existing subtraction and bucketing rules to the same rows. The change needs no new index or data migration. The existing Convex backend revision can be redeployed to roll back the code.

On an isolated Convex backend (`precompiled-2026-11-30-e48d3c8`), a synthetic fixture exercised 1,376 blacklist entries with matching galaxies and 100 additional galaxies. The payloads matched exactly. Database read bytes fell from 2,319,097 to 1,269,788 (45.2%) and document reads fell from 5,705 to 2,953. Redeploying the original code against the same fixture restored the baseline bytes, document count and payload. The comparison used one uncached execution per version. It measures the global query on a production-sized blacklist, with a much smaller catalogue and aggregate tree. Full production latency and total savings still need measurement.

The full suite passed before the change (73 tests) and after it (74 tests) with `NODE_OPTIONS=--no-webstorage` on Node 26. The baseline also passed on Node 22. Plain Node 26 had missing localStorage in jsdom, which broke the baseline test setup. Convex type checking passed, and Vite built with a chunk-size warning. The explicit frontend TypeScript check reported existing diagnostics.

### Production release on 2026-12-02

The backend release went live at 10:49:30 UTC. It used the backend at `b143446` with the two overview source changes. The deployment bundle kept the production version of the transitive dependency `oauth4webapi` (3.8.8) in the isolated release directory. Matching generated chunk names by their sources confirmed that the rollback build from `b143446` reproduced the previous production function code. The candidate bundle changed only the two overview modules and their generated dependency chunk. Convex validated the release with no index changes, and all 122 deployed function and dependency module hashes matched the verified release bundle.

A direct read-only production check returned identical totals and buckets before and after deployment. Database I/O fell from 2,488,658 to 1,502,754 bytes (39.6%) and document reads fell from 5,898 to 3,146. Each measurement was one uncached execution of the global overview query. A rollback can redeploy the verified baseline backend with the same dependencies and leaves persisted classifications and snapshots in place.

### Per-paper Overview reuse

The hourly job can now reuse an individual paper scope once it has published a snapshot for the current inputs. An indexed state table tracks per-paper revisions from new classifications and a catalogue revision from ingestion, catalogue deletion and counter repair. Blacklist changes use the existing blacklist version. A classification edit that only changes labels or comments keeps the per-paper revision stable. Legacy records without a paper remain outside the empty-string paper scope, as in the original indexed scan.

The job checks the inputs again in the transaction that publishes a scanned result. If the inputs changed during the scan, it keeps the previous result and the next scheduled refresh checks that scope again. Manual saves clear the marker, so the scheduled job verifies their result independently. Reused paper scopes retain their last calculation timestamp. The rolling statistics and shared and global snapshots continue on their existing schedule.

The code is opt-in. Leaving `OVERVIEW_PAPER_SNAPSHOT_GENERATION` unset runs the original per-paper scan. Set a new unique value after deploying to enable reuse and let the next normal refresh initialize the markers. To roll back, remove the variable. Existing result documents use the same schema and no backfill is required.

Direct Convex imports, dashboard edits to galaxy or blacklist data, and database restores bypass application mutation hooks. Remove the variable before any of those operations and use a fresh generation if you enable reuse afterward. Rotate the generation after runs with the previous backend revision for the same reason. Normal application ingestion and maintenance already advance revisions in the writes that change the inputs. See [Convex deployment environment variables](https://docs.convex.dev/production/environment-variables).

On isolated Convex, the fixture contained 61,195 galaxies, 1,376 blacklist entries and three configured paper scopes. The local backend was restarted for the comparisons below to clear its query cache. The initialized and quiet per-paper totals and buckets matched the baseline. Increasing one galaxy's count refreshed just its paper. Removing the variable restored the full scan and produced the same revised numbers.

| Refresh run | Per-paper page calls | Per-paper scan bytes | Total Overview read bytes |
| --- | ---: | ---: | ---: |
| Reuse disabled | 63 | 26,841,499 | 29,591,937 |
| Reuse enabled, unchanged inputs | 0 | 0 | 2,419,206 |
| Reuse enabled, one paper changed | 21 | 8,987,839 | 11,738,766 |

These are single executions on a synthetic catalogue with smaller classification aggregates than production. The full suite passed (78 tests), Convex type checking passed, and Vite built.

The backend from `74e0c40` was deployed to production on 2026-12-02 at 11:48 UTC. Its 124 module hashes matched the verified release bundle, and the previous rollback build matched all 122 prior live modules. The release used the existing production OAuth dependency version. The only index change added an index on the new refresh-state table.

After enabling reuse, two controlled invocations of the scheduled refresh action verified initialization and reuse. Initialization scanned 62 pages across three configured papers. All paper totals and histograms matched the pre-release cache. The second invocation scanned zero pages, preserved all paper snapshots, and advanced the shared snapshot timestamp. The actions used 40,475,050 and 1,956,828 database read bytes respectively. These are measurements of the two production invocations. Monthly savings depend on data changes and cache behavior. Removing the generation environment variable restores the full-scan path.

### Remaining opportunities

The next measured idle workload is assignment coverage. Its refresh scans the entire catalogue, classifications, skips, sequences and blacklist. Its cache has separate data inputs and publication rules.

The proposed 90% target, synthetic fixture matrix, revision gating, migration options and acceptance tests in the original handoff are proposals. Their savings and correctness need candidate measurements. Team-level allowances, storage footprint and actual billing remain unverified. A short log sample can rank the visible functions, while a representative billing period is needed to estimate hosting savings. See [Convex fees and included usage](https://www.convex.dev/pricing), [read limits](https://docs.convex.dev/production/state/limits) and [usage metrics](https://docs.convex.dev/platform-apis/track-usage).

## 1. Owner objective and boundaries

The Galaxy Classification App is now largely dormant: new human classifications are rare, but the application must remain accessible and fully functional when needed. Reduce Convex database usage (especially database I/O during idle periods), while preserving existing behavior, scientific results, permissions, and data integrity. Do not migrate away from Convex, move the catalogue to another service, or remove functionality as part of this effort. Hosting migration is a separate decision only if measured savings prove insufficient.

**Development first.** The current dev deployment is much smaller than production and is not sufficient evidence for production safety. Test incrementally on dev and on a production-scale isolated test environment; obtain explicit owner approval before any production code/configuration/data change. Do not run `convex deploy`, production imports, rebuilds, destructive maintenance, or expensive live production diagnostic scans as part of initial work. Confirm deployment identity before every command that connects to Convex; fail closed when ambiguous. Read [AGENTS.md](../AGENTS.md) and [Convex rules](../.cursor/rules/convex_rules.mdc) first. Check current repository and deployment state; do not assume production runs the exact reviewed main revision.

This repository is public. Do not commit deployment credentials, tokens, exports, emails, user identities, password hashes, comments, private scientific data, or sensitive logs. Keep test data and measurement artifacts outside Git unless genuinely synthetic and safe to publish.

## 2. Findings from static review

These are source-confirmed mechanisms, not measured billing attribution. Production settings, actual database size, traffic, deployed revision, and usage dashboard were unavailable to the reviewer. Prioritize using measurements, not assumptions.

| Priority | Mechanism | Evidence / next action |
| --- | --- | --- |
| P0 | Periodic refreshes can recompute unchanged data | [crons.ts](../convex/crons.ts), [overview cache](../convex/statistics/labelingOverview/cache.ts), [coverage cache](../convex/statistics/paperAssignmentCoverage/cache.ts), [defaults](../convex/lib/defaults.ts). Both global refresh checks run every 5 minutes. They check enablement and elapsed time since last snapshot; they do not check for input changes. Default interval for both is 60 minutes and both default to enabled. Actual deployment overrides unknown. |
| P0 | Coverage refresh scans large tables | `computeSnapshotInternal` / snapshot computation in coverage cache uses paginated galaxy, sequence, classification and skipped pages plus blacklist. The same catalogue can be scanned repeatedly without new data. |
| P0 | Rolling time windows must not become stale | [recency.ts](../convex/statistics/labelingOverview/recency.ts) uses Date.now(), 24h/7d counts, active users over 7d, and seven rolling daily buckets with start/end timestamps. A revision-only skip of the entire overview changes behavior even without writes. |
| P1 | Overview refresh combines unlike workloads | `computeSharedSnapshot` loads catalogue counts, recency, top classifiers, classification stats; `computeGlobalScopeSnapshot` loads totals/buckets; `refreshAllSnapshots` refreshes global and paper scopes. Paper-specific statistics may scan pages. Cache fields already have individual timestamps in schema. |
| P1 | Cached coverage page may still scan sequences | `getCurrentUserDirectory` loops over `getSequencePage` to refresh display names, emails, roles, active flags and experience, even though numeric coverage is cached. Investigate actual frontend calls and whether lightweight metadata retrieval can preserve exact latest-sequence membership and filtering. |
| P1 | User statistics are dirty-driven, but time-dependent | [classification.ts](../convex/classification.ts) marks userStatsSnapshots dirty; [users.ts](../convex/users.ts) has hourly dirty refresh and a rolling thisWeek field. Inspect existing behavior, backfill, and expiry semantics; don't silently change existing product semantics or conflate this with global refresh. |
| P2 | Full-history navigation reads | [navigation.ts](../convex/galaxies/navigation.ts): getNextGalaxyToClassify and getNextGalaxyToClassifyMutation load classification/skipped history and blacklist; getGalaxyNavigation only reads classification/skipped history if no current external ID supplied, but returns entire sequence IDs and reads blacklist. Verify call frequency and active branches before optimizing. |
| P2 | Large sequence documents and mutation fanout | [schema.ts](../convex/schema.ts) stores ordered galaxyExternalIds arrays plus progress and blacklist counters. Reading/patching large docs and subscription invalidation can cost substantial I/O. [classification.ts](../convex/classification.ts) contains cached blacklist-stat fallback and multiple counter/aggregate updates. |
| P2 | Write amplification | [convex.config.ts](../convex/convex.config.ts) registers 27 aggregate components (26 named plus default). New classifications insert into seven classification aggregates, update galaxy/user counters and several corresponding aggregates, tracking rows, sequence and dirty snapshot. Edits replace classification aggregates and update counters when needed. Classifications are rare now, so do not prioritize this ahead of idle cost. |
| P2 | Browse, exports and other administrative scans | [browser query builder](../convex/galaxies/browser/queryBuilder.ts), [handlers](../convex/galaxies/browser/handlers.ts), special/classification filters, count/assignment/export/maintenance modules. Indexed pagination exists; inspect residual filters, page sizes, actual invocation and scanned bytes, not just returned rows. |
| P2 | Reactive subscription invalidation | [App.tsx](../src/App.tsx) subscribes to public settings and user profile; classification UI and browser use Convex React hooks. Identify actual expensive subscriptions and lifecycle; don't blanket replace reactive queries or break cross-tab updates. |
| Out of scope | Image hosting | [r2Provider.ts](../src/images/r2Provider.ts) already provides R2 image URLs independently of Convex. Don't move images or change provider for this task. |

Illustration: 30 days at default intervals imply 8,640 checks per five-minute job and up to ~720 due refreshes per global statistics system, even with no classifications. If a single full scan reads 100,000 records of 1 KB each, that alone is ~72 GB/month at hourly frequency. This is hypothetical, not actual production counts or billed bytes. Likewise, one full classification-history read after each of N classifications would be O(N²) cumulative reads; not all navigation paths do this and it is secondary for dormant usage.

Authoritative functional references: [overview statistics definitions](OVERVIEW_STATISTICS_LOGIC.md), [paper assignment coverage](PAPER_ASSIGNMENT_COVERAGE.md), [sequence blacklist effective counts](SEQUENCE_BLACKLIST_EFFECTIVE_COUNTS.md), [user email visibility](USER_EMAIL_VISIBILITY_PERMISSION.md), [classification-based assignment tests](CLASSIFICATION_BASED_ASSIGNMENT_TEST_RESULTS.md), [web application features](WEB_APPLICATION_FEATURES.md). Preserve these definitions, not merely visually similar numbers.

## 3. Phase 0 — Baseline and safe environment setup (before implementation)

1. Record commit, Convex CLI/backend version, deployment identities (redacted), enabled settings, effective refresh intervals and available metrics. Use existing read-only dashboard metrics/logs or owner-provided exports/screenshots for production; do not manufacture load on production. Determine billing dimensions and actual idle baseline: database read/write bytes and I/O charges, function calls by function, action compute, storage/index/component footprint, errors, retries and duration. Prefer a representative quiet week/month; separate scheduled, interactive, imports/maintenance traffic. If production metrics are unavailable, record as a blocker to attribution and use dev measurements as provisional.
2. Inventory all cron and scheduled functions, frontend entry points, cache readers/writers, and every mutation/import/backfill/repair path affecting each statistics section. Use the actual call graph; record dependencies and time-driven inputs. Measure whether the user stats job has residual work during idle.
3. Establish deterministic functional reference outputs on an unmodified baseline. Use a fixed clock for rolling windows and a common as-of time for comparisons. Compare canonical payloads (including counts, bucket arrays, ordering, IDs, pagination semantics, error behavior, permission filtering); normalize only irrelevant volatile metadata with an explicit justification. Keep original functions or independently computed reference results as oracle.
4. Run existing tests before changes: `npm ci`, `npm test`, TypeScript checks for frontend and backend, `npm run build` as appropriate. Inspect `package.json`: `npm run lint` currently includes `convex dev --once`, which can deploy to configured dev. Verify target first; do not run it blindly. Record pre-existing failures separately. Follow repo-specific guidance and do not claim a mocked test exercises real Convex limits.
5. Establish safe test limits: budget for dev cloud I/O, explicit run caps and cancellation, no automatic production fallback, no production secrets in test environments. Use an isolated disposable deployment or self-hosted/local Convex for large synthetic fixtures. A representative Convex Cloud dev/staging benchmark is still needed for actual platform limits and billed usage; local timings alone do not prove cloud behavior. Never test destructive operations against shared dev data without owner approval.

### Production-scale test data (mandatory)

Small dev data will conceal per-function read limits, large documents, timeouts, pagination, aggregate behavior and performance cliffs. Ask owner for approved read-only size/distribution metadata from production: counts per table and component, catalogue/paper sizes and overlap if relevant, sequence length distribution and maxima, per-user classifications/skips, blacklist counts, classification distribution, document sizes, large coverage bucket sizes, number of users and historical sequences. Use existing metrics or safe bounded reads if authorized; no full scans merely to size production.

Create reproducible seeded synthetic fixtures through realistic ingestion/mutation paths, or use an owner-approved sanitized snapshot in a private isolated environment. Prefer synthetic initially. If using a production-derived copy, obtain explicit authorization; strip auth secrets, sessions, emails, password hashes, private comments/issue reports, tokens and sensitive fields; preserve referential integrity and distribution; disable outbound email/webhooks, Cloudflare cache purge and other external effects; isolate environment and access. Never copy real account credentials into dev or commit exports. Do not import data into production or overwrite existing dev by default.

Fixture matrix:

| Fixture | Purpose |
| --- | --- |
| Tiny/empty | Existing dev, zero records, first snapshot, legacy fields, boundary cases |
| Medium | Typical use, multiple pages and realistic index/filter combinations |
| Production-equivalent | Actual measured catalogue size, all relevant child tables and indexes/aggregates, sequence and classification distributions, blacklist |
| Stress | Largest user/sequence/coverage bucket and skew; ~1.5–2x measured scale where feasible, explicit budget/stop conditions |
| Time/concurrency | Fixed timestamps near 24h/7d expiry, simultaneous edits/refreshes, job interruption and retries |

Include overlapping and nonoverlapping assignments, duplicate/legacy sequences as allowed by current semantics, unassigned/blacklisted galaxies, skipped then classified, edits, failed fits, all classification flags/classes, distinct user roles and inactive users, dense and sparse papers, missing optional data, large comments (synthetic), and long histories. Test actual aggregate component population and derived counters, not just rows in the galaxies table. Record seed, generator revision, counts, distributions and scale relative to production. If actual production scale is unknown, benchmark multiple sizes, label assumptions, and do not declare scale validation complete.

### Measurement protocol

Replay identical read-only workloads and controlled writes on equivalent fixtures, baseline vs candidate, using identical settings and as-of time. Warm/cold cache separately. Repeated trials (report median, p95 and worst where meaningful); capture database bytes read/written, document/index reads/writes where available, calls, action compute, duration, retries/conflicts, limit errors and payload bytes. Use Convex dashboard/function logs and available instrumentation; if exact per-function bytes aren't exposed, document proxy and limitations. Avoid logging records or adding expensive diagnostic queries to the normal path.

Core scenarios: 24h-equivalent idle schedule (controlled invocation/simulated clock where possible, plus representative actual scheduled run); idle with an open tab; one classification insert/edit; assignment and blacklist changes; live vs cached overview/coverage; manual refresh; large browse/filter/pagination; sequence navigation for a high-volume user; export; failure/retry. Reset state between runs or capture equivalent snapshots. Distinguish cron overhead from computation; record extrapolations separately from measured numbers.

Proposed target, subject to baseline: eliminate full unchanged-data coverage/catalogue refreshes; reduce idle I/O of the affected refresh jobs by at least 90% on representative data, and materially reduce total idle I/O (report actual percentage). Preserve correctness, freshness and permissions; do not optimize merely to hit a numeric target. No new limit errors or material latency regressions; investigate any regressions. Propose revised thresholds with evidence if necessary.

## 4. Phase 1 — Eliminate unnecessary scheduled work

Start with cache refresh mechanisms, in small independently reversible commits. Do not simply disable scheduled jobs, extend the default refresh interval, or change live/cached UX as a substitute for preserving functionality. Admin-configured settings and manual refresh semantics must remain supported.

### 4.1 Dependency inventory and revision tracking

Introduce a lightweight durable change token/revision mechanism, ideally separate domains for catalogue/paper membership, classification facts, assignment/sequence membership and skipped status, blacklist, and user/profile metadata; include relevant settings and aggregate/backfill/repair versions. Use the simplest conservative grouping that is correct, then refine only when measurements justify it. Include a cache algorithm/schema version so code changes can invalidate existing snapshots. Avoid expensive table scans or hashing all rows to detect changes.

Build a dependency matrix of snapshot fields -> tables/fields -> all modifying functions. Audit direct writes in classification, users/auth provisioning, galaxies ingest and maintenance, sequence creation/update/removal, classification-based assignment, skipped/blacklist mutations, user and system settings, imports/exports/repairs, aggregate rebuilds, admin and legacy entry points. External or out-of-band imports/repairs must have an explicit invalidation procedure; document it. Not every settings change must invalidate every section, but conservative over-invalidation is safer than missed updates.

Revision updates must be transactional with underlying relevant writes. No reliance on document creation time or maximum timestamp alone (edits/deletes can be missed). Revisions must advance on all relevant mutations, including edits and deletes that leave total counts unchanged. Avoid hot global counter contention when practical, but keep correctness first. No-op detection must not suppress a genuine change. Batch invalidations for batch operations where atomicity permits.

### 4.2 Assignment coverage first

Verify from [coverage specification](PAPER_ASSIGNMENT_COVERAGE.md) and code that numeric coverage is entirely data-driven; check any time-sensitive labels/fields before skipping. When enabled and due, compare the current dependency revision with the last successfully published snapshot's revision. If unchanged and compatible/complete, return without scanning galaxies, sequences, classifications or skips. Missing revision, snapshot, or required scope must trigger refresh; existing snapshots without revisions are unknown, not clean.

Preserve manual/live calculation, role and email filtering, cached availability, target slider behavior, bucket overflow/chunking, latest sequence selection and all blacklist/exclusion semantics. Preserve the existing configured refresh interval for changed data. Keep last successful computation timestamp distinct from last checked/validated timestamp; never relabel old values as newly computed. Review user-visible timestamp semantics and document any necessary distinction with owner if behavior would visibly change.

Multi-page actions are not a single database transaction. Capture input revisions at start, compute into an isolated result, and validate revisions again atomically with publication. If changes occurred while computing, do not mark the result as current; keep the prior coherent snapshot and schedule/allow a bounded retry. Prefer not publishing a mixed-revision snapshot at all. Guard concurrent cron/manual runs, stale writers and partial scope updates, with a run ID/lease or equivalent as necessary. Ensure crash recovery, idempotency, bounded retries and no permanent stuck state. A failed refresh must never advance the successful revision or discard the last good cache. Keep migrations additive and compatible with existing readers.

### 4.3 Overview: separate data-dependent and time-dependent work

Do NOT blindly apply a single unchanged-data gate to the whole overview. `loadRecencyStats` includes rolling 24h/7d counts, activePast7d and dailyCounts with exact start/end times; even a completely idle database has changing time windows and displayed periods. Preserve the existing refresh cadence/as-of semantics for time-sensitive values, including timestamp/bucket boundaries and active users aging out. Prefer running the existing relatively small recency computation at the current configured interval while skipping catalogue/paper-wide totals, classification histograms and other data-only sections whose dependencies haven't changed. Investigate whether any other overview fields depend on time. Preserve shared/global/paper scope consistency and partial snapshot field timestamps. If optimizing rolling windows further, prove exact equivalence with boundary tests; do not assume zero counts mean timestamps can stay frozen.

Manual refresh should still perform the requested live calculation or provide an exactly equivalent current result under the existing contract. Review cached vs live save paths (including client-driven save mutations) and ensure they cannot falsely mark a revision current, especially if source data changed during calculation. A snapshot built under an old algorithm must not be marked valid simply because data revisions match.

### 4.4 User statistics and lightweight checks

Inspect `refreshDirtyUserStatsSnapshots` and indexed dirty lookup; do not assume it scans all users. Measure idle path and any backfill behavior. Its rolling thisWeek calculation may age without classification changes; document existing semantics and test before changing. If a correctness bug is found, separate it from the cost optimization and ask owner before intentionally altering product semantics. Optimize lightweight due-check settings/snapshot metadata reads only after full scans are eliminated; consider avoiding reads of large stored payloads by maintaining a small status record. Preserve configured intervals, missing-snapshot initialization and restart recovery.

Phase 1 acceptance tests:

- Unchanged catalogue and classifications over multiple due intervals: expensive data-only computations not called; recency results/timestamps still follow baseline.
- Disabled/enabled auto-refresh, not due/due, missing/legacy snapshot, missing scope, algorithm-version mismatch, and manual force/live behavior.
- One mutation for every dependency category; classification edit/delete with unchanged total; assignment change, skip/unskip, blacklist add/remove, paper reassignment, ingestion, repair/rebuild, user/role/email/settings change as relevant. Exact correct affected snapshot on next allowed refresh.
- Rolling windows: data ages past 24h/7d boundaries with no writes, active user ages out, bucket boundaries and timestamp semantics preserved.
- Mutation during scan, concurrent manual/cron refresh, failure between scopes, stale writer, retry, repeated invalidation, restart. No incorrect clean marker, partial/mixed results, stale permission leak or unbounded retry.
- Golden output parity for all scopes, role-filtered payloads, and manual exports/details; scale measurements prove idle scans are avoided rather than hidden elsewhere.

After each subphase run relevant unit/integration tests, full regression suite, real dev checks, and representative scale benchmark. Stop and fix discrepancies before the next change. Update relevant docs to describe the actual behavior.

## 5. Phase 2 — Other measured idle/interactive costs

Only proceed after Phase 1 evidence, and prioritize by residual usage. Each item is separate, not authorization for a broad refactor.

- Coverage user directory: measure `getCurrentUserDirectory` and its frontend invocation in cached mode. Avoid transferring large galaxyExternalIds arrays to obtain user metadata; consider small sequence membership metadata/index or cached membership plus indexed current user/profile reads. Preserve latest sequence per user, roles, activity, experience, ordering and email visibility; permission filtering must happen server-side.
- Subscription audit: determine which expensive queries re-run when settings/profile/galaxy/sequence docs change and when inactive routes are mounted. Narrow dependencies and payloads, use existing skip/route gating, preserve error/recovery, multi-tab synchronization and real-time requirements. Don't replace all subscriptions with polling or one-time queries.
- Navigation: measure `getNextGalaxyToClassify`, its mutation counterpart, and no-current-ID branch of `getGalaxyNavigation`. Existing full-history scans may be expensive for large histories; current-ID path differs. Preserve first eligible position, sequence ordering, previous/next behavior, skip/classified/blacklist overlap, effective counts, revisiting and editing. Explore bounded indexed lookup, cached status/progress or separate sequence metadata/chunks; verify worst-case all-handled and large sparse sequences. Avoid replacing a single scan with an unbounded N+1 query loop. Do not delete existing API fields until all callers are migrated and compatibility established.
- Large sequence docs and counters: measure document bytes and index effects. If justified, design additive metadata/item migration with backfill, consistency checks, dual-read or versioned compatibility and rollback. Preserve sequence IDs/order and legacy cases. Do not introduce expensive migrations solely for theoretical savings.
- Classification aggregates: inventory all consumers of the 27 aggregate components, including count/rank/random-access, admin rebuilds, scientific stats. Where proven safe, avoid replacing unchanged aggregate keys or unnecessary document patches; preserve semantics for inserts, edits, deletes, old optional fields and missing aggregates. Do not remove any aggregate or index without measuring storage/read tradeoffs and providing correct replacements. Check transaction conflicts and counters against authoritative source records.
- Browse/count/export/assignment: inspect actual index/range usage, pagination and post-filter scans on production-shaped fixtures. Maintain stable order, cursor semantics, filter intersections, classified/unclassified views, role restrictions, exports and deterministic assignment behavior. Do not change scientific selection definitions or assignment algorithm to reduce reads. Separate admin-heavy workloads from dormant baseline.

## 6. Regression and validation matrix

Use existing Vitest/convex-test tests and add targeted ones; relevant files include `tests/overviewTotalsAndPapers.test.ts`, `tests/sequenceBlacklistStats.test.ts`, `tests/classificationBasedAssignmentCore.test.ts`, `tests/galaxyBrowseClassified.test.ts`, `tests/GalaxyBrowserSubscriptions.integration.test.tsx`, `tests/useGalaxyBrowsePage.integration.test.tsx`, `tests/StatisticsTab.test.tsx`, `tests/userEmailVisibility.test.ts` and `convex/classificationFilters.test.ts`. Check current test names before execution. Mocks are useful for invocation counts and race simulation but cannot establish Convex transaction limits or actual bandwidth.

| Area | Required behavior |
| --- | --- |
| Accounts | Existing roles/confirmation/permissions, anonymous policy, sign-in/out, password reset and email visibility |
| Classify | New classification, edit, all flags/classes, comments/timeSpent, no duplicate record/counter changes, retry and concurrent tabs |
| Sequences | Balanced/classification-based/manual assignment, extend/remove, latest sequence, cancellation/progress, exact order, blacklist and skip semantics |
| Overview | All papers/individual papers, live vs cached, totals, histogram overflow, throughput, active users, manual and automatic refresh |
| Coverage | All scopes/target values, assignment counts, unassigned/remaining IDs, pagination and CSV, role-filtered metadata |
| Browser | Search/range/filter/sort, classified by me, unclassified, pagination and stable URL/view state |
| Data/admin | Existing exports, ingestion, audit, rebuild/repair and maintenance behavior in isolated dev; notification/email side effects mocked or redirected |
| Robustness | Zero/legacy/missing values, limits on real deployment, concurrent writes, failures, retries, recovery, large documents and high cardinality |

Record exact expected vs observed outputs and metrics. Validate at both ordinary and production-equivalent scale. If staging cannot reproduce a production constraint, explicitly record that as a release blocker or obtain an owner-approved alternative with bounded risk. Do not assume passing tests on small dev means production is safe.

## 7. Rollout and rollback — owner approval required

Keep each change reviewable and independently reversible. Prefer additive optional fields/tables and a rollback-compatible feature flag if warranted; old snapshots must remain readable. Test the disabled/legacy path and rollback in dev. Do not remove old indexes/components/tables or run broad backfills early. Estimate one-time migration/backfill cost and enforce bounded batches, checkpoint/resume and cancellation before any production migration proposal.

Before proposing production rollout: provide baseline vs candidate measurements, correctness diffs, full test results, deployment IDs/redacted config, scale evidence, unresolved risks, migration plan and cost estimate, rollback steps, and owner decision points. Back up production data using an owner-approved procedure and verify restoration in isolation before production schema/data changes. Ensure scheduled jobs and old/new frontend/backend versions are compatible. Avoid destructive snapshot restore as routine rollback because it can erase classifications made after backup; prefer code/config rollback and additive schema, with a specific recovery plan for data corruption.

Only after explicit approval, stage rollout, observe idle and representative active paths, verify cached/live parity and dashboard metrics, watch errors/conflicts/limit failures, and compare equivalent time windows. Define rollback triggers (incorrect result/permissions, data integrity issue, failed jobs, usage/latency regression, limit errors). Do not silently deploy to production or merge implementation PRs that auto-deploy without approval. Document monitoring and rollback ownership.

## 8. Deliverables and working order

- First implementation PR: measurement/baseline tooling and reproducible fixture plan or generator, with no production changes.
- Next: coverage revision gate, tests and scale evidence; then overview section-level invalidation with time-driven recency preserved; then measured residual work in separate commits/PRs. The exact division may be adjusted with written rationale.
- Maintain a progress/run log (e.g. `docs/CONVEX_USAGE_OPTIMIZATION_RUNLOG.md`, sanitized) with commit, deployment class, fixture ID/size, commands, results, metrics, regressions, decisions and remaining blockers. Keep detailed/private artifacts outside Git. Update specifications when implementation changes.
- For each step: establish baseline -> write failing regression/measurement test -> implement minimal change -> test small dev -> test realistic scale -> compare results and usage -> review -> proceed or revert. Do not defer validation to the end.
- Report remaining idle costs and whether existing Convex plan can be retained; changing plan, hosting provider or refresh settings is a separate owner decision. Do not assume free tier eligibility without current usage and pricing.

Suggested run-log columns: date/commit | scenario/fixture | baseline and candidate read/write bytes | calls/compute | p50/p95/limits | functional parity | decision/blocker.

## 9. Open questions for the owner / initial investigation

Actual Convex billing breakdown and idle trend; production and dev deployment sizes and effective settings; budget for large cloud tests; whether a sanitized production-derived snapshot is permitted or only synthetic fixtures; acceptable downtime for a future approved rollout. These are not blockers to local investigation and safe synthetic tests, but are blockers to definitive billing claims and production rollout where relevant.

No production data, dashboard or runtime was accessed for this handoff. No tests were run by the reviewer; all findings above are from static source inspection. Do not interpret suggestions as already implemented fixes.
