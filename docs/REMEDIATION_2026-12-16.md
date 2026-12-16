# Audit remediation ledger

Owner: Sparsh Parwani. Source: [audit](AUDIT_2026-12-16.md). Started 16 December 2026.

The audit is evidence to verify, not an implementation specification. Existing untracked audit and media are preserved. No AGENTS.md existed at intake; Next's dev runner later generated apps/web/AGENTS.md, whose local-framework documentation requirements were followed. The chat's engineering rules apply. No production data, provider/billing configuration, deployment, or package publishing is authorized.

## Plan and safety boundary

1. Verify connected code; repair redirects, expiry/decision truth, CI provenance, tenant cache boundaries, quotas/budgets, incremental ingestion, queue cursors, and SDK installation. Upgrade affected tooling with compatibility checks.
2. Repair SDK accounting/run scope/delivery, webhook hardening, secret concurrency, CSP and account scope; then keyboard, transport recovery, layout, URL state, hydration, loading and dataset consistency. Add real database and browser gates.
3. Capture PRODUCT.md and incumbent DESIGN.md, then connect the directed simulated refund → edit/review → outcome → trace → regression workflow. Preserve the existing identity.
4. Run the finish gate and rendered desktop/mobile workflows. Record evidence and unresolved external prerequisites honestly.

Database/browser writes require a separately identified test database. Never infer that a configured DATABASE_URL is safe. Local checks may run without database access. External SDK setup uses a reviewed local tarball until publishing is authorized.

## Findings

Status starts as `verifying`; final classifications are `fixed`, `partially fixed`, `deferred`, or `not reproduced`. A code fix without the required database/browser evidence remains partial.

| # | Finding | Status / current verification | Implementation | Verification evidence | Remaining gaps |
|---|---|---|---|---|---|
| 1 | Bootstrap redirect | Fixed | Canonical parsing rejects controls/backslashes and verifies local origin | Redirect unit attacks and fresh filtered bootstrap browser check passed | No external destination used |
| 2 | Checkpoint expiry | Fixed | Expiry in atomic predicate; queue/poll reconciliation; DTO deadline | Real Neon overdue decision and concurrent decision tests passed | Production migration is prepared, not applied |
| 3 | Fabricated external execution | Fixed | SDK decision states with no synthetic execution/usage/settlement; UI labels worker pending | Real Neon exactly-one-decision and unchanged span count passed; unit branch regression | External outcomes must be reported as telemetry; no worker execution claimed |
| 4 | CI evaluation fallback | Fixed | Real CI requires completed provider results, complete result count and per-case provenance; simulation explicit | Seven CI route regressions, provider outage DAL regressions and completed/interrupted browser simulations passed | Successful real provider/catalog run not exercised; test environment disables provider credentials |
| 5 | Tenant query caches | Fixed | Workspace/user/role keys, cleared query cache and fresh document at auth boundary; provider remount | Same browser account A → sandbox → account B passed against Neon; no private A trace after transitions | Deliberate document navigation discards prior identity's route cache |
| 6 | Checkpoint quota bypass | Fixed | Shared org quota reservation used by both creation paths | Real Neon last-slot race/rollback; HTTP checkpoint and ingestion both returned 402 at exhausted quota | No external billing configuration changed |
| 7 | Shared AI budget debit | Fixed | Agent/eval shared transactional reservation rolls back both counters on denial | Real Neon repeated exhausted-tenant requests left global pool unchanged | Budget is conservatively reserved per attempted run |
| 8 | Webhook DNS rebinding | Fixed | Native HTTPS socket lookup pins validated address; original host/SNI/TLS checks retained; redirects not followed | Unit verified actual request options and pinned lookup; mixed public/private DNS rejected; builds passed | Original finding was conditional; no hostile external callback or external delivery performed |
| 9 | Webhook secret race | Fixed | Initialize conditionally; reread stored secret, including insert conflict/rotation | Real Neon 8 concurrent initializations returned committed secret | No external webhook delivery performed |
| 10 | Inline CSP | Fixed | Per-response nonce passed to Next render and production policy | Production browser verified script nonces match final response, change per response, hydrate with zero CSP violations; DevTools confirmed rendered nonce use | Style inline allowance retained for current architecture |
| 11 | Account recovery/verification | Fixed | User chose GitHub-only new accounts; password signup disabled; legacy recovery limit disclosed | Typecheck/build and Better Auth docs verified | GitHub configuration untouched; no new email provider needed |
| 12 | Incremental OTLP loss | Fixed | Incremental OTLP mode reuses locked trace; stable source identity; late-parent reconciliation; aggregates | Real Neon two exports/overlap retained both spans with correct parent/timing/usage | Existing pre-migration OTLP spans have no source identity |
| 13 | Queue cursor skips | Fixed | Tenant-serialized change sequence, oldest-first pages, per-item v2 cursor; expiry skips locked rows | Real Neon 65-row burst/resume, uncommitted concurrent-change cursor, locked expiry/recovery passed | Sequence trigger requires prepared migration 0004; cursor describes latest row state, not a full historical event log |
| 14 | Instance-local stream cap | Fixed | Explicitly documented per-process best-effort stream cap; durable reconnect bucket retained | Source verified; no global concurrency claim | Bounded product policy; no new distributed lease infrastructure |
| 15 | SDK timing/usage | Fixed | Captured lifecycle offsets, completion-based default offsets, authoritative call usage | SDK lifecycle regression passed | Hook coverage is dependent on caller wiring |
| 16 | SDK loop lifetime | Fixed | Trace-scoped tracker shared across tools; unscoped wrappers keep no cross-request history | Alternating A/B blocked; independent trace and repeated unscoped requests passed | Caller must pass the run trace to enable cross-call detection |
| 17 | SDK delivery loss | Fixed | Retryable batches retained with original identity; callback/counter/warning; bounded memory | Automatic failure plus later healthy flush test passed | Queue is in memory, not durable across process exit |
| 18 | Unavailable public SDK | Partially fixed | Root/SDK/UI docs use checkout/build/pack and local tarball; publishing work prepared | Tarball installed in a separate consumer; ESM flush and CJS import passed | Public registry availability still requires explicitly authorized publication; no package published |
| 19 | Dataset order mismatch | Fixed | Display/execution both newest 24 by createdAt + ID; results identify cases | Real Neon 25 equal-time cases: displayed IDs equal executed custom IDs in order | Dataset limit remains 24 persisted custom cases per run |
| 20 | Cache provider identity | Fixed | Key includes selected provider/model/mode/policy; punctuation/Unicode preserved; no fallback cache storage; UI names exact cache | Unit distinguishes providers, models, simulation and prompt changes; build passed | Existing semantic_cache storage/API names preserved for compatibility |
| 21 | Keyboard hijack | Fixed | Ledger shortcuts focus scoped, ignore native controls; inbox J/K shares URL selection; draft modes suppress decision shortcuts | Native Enter/reset, URL inbox selection/focus scope and editor Alt+A safety passed; inspector focus checks passed | No physical screen-reader certification |
| 22 | Transport rollback | Fixed | Shared rejected-transport catch; authoritative snapshot/query/RSC refresh; local settings/dataset props reconcile; pending cleanup; persistent decision/run recovery | Dropped policy POST, unit unknown-vs-conflict, trace retry and interrupted evaluation browser checks passed | One-time API key plaintext cannot be recovered after a lost response; saved key list permits revocation |
| 23 | Hidden desktop columns | Fixed | Intentional ledger horizontal scroll and existing inspector dialog at all widths | Browser checks passed at 1024,1100,1280,1440; actual desktop screenshot inspected | Responsive widths may scroll; content is reachable |
| 24 | Search reset | Fixed | URL drives defaults; draft sync and dirty flag consumed once | Reset and Back/Forward browser regressions passed | No known local gap |
| 25 | Fresh deep links | Fixed | Full encoded local entry query survives bootstrap | Fresh isolated-browser blocked/refund deep link passed | Private tenant traces remain tenant checked |
| 26 | HITL hydration | Fixed | Deterministic initial clock; absolute UTC default timestamps | Hard navigation across five routes in reduced-motion touch context had no page/hydration errors; production hydration passed | Audit did not identify original mismatch node; current reproduction is clear, without claiming the old deployed cause is proved |
| 27 | Trace query error state | Fixed | Pending/error/empty/page-failure states and cancellation signal | Browser forced HTTP 503, saw load error rather than empty data, restored network and retried successfully | No known local gap |
| 28 | Blocking loading boundary | Fixed | Visible route fallback plus genuinely async TraceContent under Suspense; fetch begins alongside shell work | Production build/browser passed; DevTools sample LCP 1380ms, warm TTFB 8.1ms at 1036×647 | Single unthrottled lab samples only; no field percentile or slow-network guarantee |
| 29 | Touch target floor | Fixed | Coarse-pointer 44px hit areas, 16px inputs; phone header scroll bounded | Five-route touch-context scan passed; full 390×844 workflow inspected; no page horizontal overflow | Physical OnePlus 12R test not performed |
| 30 | JS reduced motion | Fixed | MotionConfig user preference plus existing CSS policy | Reduced-motion touch browser context and production hydration passed; rendered inspector inspected | Motion amplitude was not instrumented on physical Android |
| 31 | Ledger semantics | Fixed | Valid labeled virtualized list, positions and field-named controls; decorative headers hidden; selected checkpoint/span state exposed | Browser accessibility tree and keyboard/dialog behavior inspected | NVDA/physical screen-reader certification not performed |
| 32 | Missing DB/browser CI gate | Partially fixed | Guarded isolated Neon integration + production browser CI job, serialized test branch; refuses existing server | 12 real Neon tests and complete 22-test production browser suite passed locally | GitHub secrets and required-check settings require external configuration; no remote workflow triggered |
| 33 | Tooling advisories | Fixed | Vitest4.1.12/tsup9; scoped legacy esbuild override; scheduled audit | Full/prod audit zero; lint, both typechecks, 48 unit tests and both builds passed | No speculative architecture/package migration |
| 34 | Directed portfolio workflow | Fixed | Product/design direction captured first; exact refund→edit→simulated outcome→trace→highlighted regression→evaluation/reload; source/result links and persistent provenance | Full 1440px and 390px workflows passed; actual screenshots inspected; phone disclosure leaves ledger usable | Regression covers original risky request; reviewed payload/outcome remain in linked trace. No money/tool/provider execution claimed |

## Batch log

- Intake: git status inspected. Only pre-existing untracked `docs/AUDIT_2026-12-16.md` and `docs/media/audit-2026-12-16/` were present. Read the complete audit. All external actions remain excluded.

- Batch 1: web typecheck passed; web test passed 25 tests (4 security/state regressions added); lint completed with one unused import warning to remove. No database operation was run. Migration generation is local only.

- Batch 2: isolated Neon migration + 8 integration tests passed. Full/prod dependency audits report zero advisories. Lint, both typechecks, 36 unit tests and both builds passed. SDK tarball clean-consumer ESM/CJS validation passed. First browser pass: 6/15 passed; fixture selector/devtools/rate-bucket issues corrected; directed trace-to-eval navigation is under investigation. No production migration or external tool execution occurred.

- Batch 3: sign-in/out now uses fresh documents at identity boundaries. The real browser A → sandbox → B test passed, including HTTP quota denials on both creation paths. Ten isolated Neon integration tests passed, adding 25-case dataset ordering and database deadline checks. Web unit tests passed 36; SDK tests passed 12 after fixing retry capacity double counting. Edited approval cannot bypass the draft; selection, provenance, persistent incomplete states, palette capabilities/labels, case emphasis and deletion confirmation were repaired. The desktop directed workflow reached a persisted simulation evaluation and survived reload.

- Batch 4: production browser verification exposed phone header compression; bounded header scrolling repaired it. Alert/hidden-text/renamed-button selectors were corrected after inspecting failures. Nonce/CSP hydration, trace error/retry, interrupted evaluation, Back/Forward, keyboard scope and edited-decision reload passed. Full production browser suite passed 22/22 in 3.8 minutes. Desktop and phone refund sequences reached the saved evaluation, with rendered screenshots inspected.

- Batch 5: connected Ponytail review found/fixed SDK retry capacity double counting and expiry/sequence lock ordering; 12 SDK unit tests and 12 real Neon integration tests passed. Impeccable independent source assessments were reconciled with actual rendered screens and polished without replacing the identity. Final local gate passed lint, both typechecks, 48 unit tests, both builds and zero full/prod dependency advisories. Final tarball reinstallation passed independent ESM delivery/CJS imports. See FINISH_REVIEW_2026-12-16.md for review evidence and RELEASE_PREPARATION_2026-12-16.md for restricted external follow-up.

## Audit qualifications and product decisions

- No finding was silently accepted as an instruction to replace the architecture. Connected callers confirmed the concrete behavior defects; no entire finding was already fixed at intake. The source identity fields and honest state handling required migrations/code, not newer architecture.
- Finding 8 was a conditional DNS rebinding risk rather than a demonstrated external exploit. The intended external SDK callback scope justified pinning the validated socket address.
- Finding 14 is resolved as an explicitly bounded per-process concurrency policy. Durable reconnect limiting remains; no global stream lease is claimed.
- Finding 26's original deployed hydration node was never isolated. Deterministic clock/timestamp candidates were repaired, and current hard-navigation/production checks reproduce no mismatch. This does not establish the historical node's cause.
- Finding 29's 44px measurements establish the project's touch-floor violation, not an automatic WCAG AA failure of every small control. Current touch emulation meets that project floor.
- Finding 33's advisory entries were tooling risks, not seven demonstrated deployed exploits. Compatible tooling fixes removed the audited versions; both audit scopes now return zero known advisories.
- Finding 11 required a product decision, supplied by the user: GitHub for new accounts; legacy password sign-in with explicit recovery limitations. No email provider/configuration was added.
- Finding 18 remains partial only for public registry availability; a verified local installation path is available. Finding 32 remains partial only for remote secrets/required-check activation. These restricted actions are prepared and reviewable.

## Final verification

Final local classifications: **32 fixed, 2 partially fixed (#18 and #32), 0 deferred, 0 whole findings not reproduced**. The historical root cause caveat for #26 and bounded-policy qualifications are explicit above. All 34 rows map implementation, evidence and remaining gaps.

- Lint: passed. SDK and web typechecks: passed, on separate PowerShell lines.
- Unit tests: 48 passed (12 SDK + 36 web).
- Isolated Neon integration: 12 passed, including concurrent decisions, quota rollback, idempotent ingestion, incremental OTLP, expiry, budget rollback, secret initialization, 25-case ordering, cursor commit order and locked-row recovery. Migrations 0003/0004 applied only to the supplied test branch.
- Production browser suite: 22/22 passed in one final run, including the full directed flow at 1440px and 390px, tenant transition, failure recovery, deadlines/quota HTTP behavior, responsive columns, focus/keyboard, hydration and nonce CSP. No reused external server.
- SDK ESM/CJS/types build and isolated production web build: passed. Repacked tarball installed in a separate consumer and passed ESM delivery plus CJS import.
- Full and production-only dependency audits: zero known vulnerabilities. Diff whitespace check passed; ignored test credential remains ignored and was not printed.
- Rendered desktop/phone screenshots inspected in docs/media/remediation-2026-12-16/. Chrome DevTools confirmed production rendered nonce use, zero document horizontal overflow and a 1036×647 warm lab LCP of 1380ms. Single samples are not field percentiles or universal query/performance claims.
- Finish gate: Impeccable critique/polish reconciliation and Ponytail connected review completed; details in FINISH_REVIEW_2026-12-16.md.
- Cleanup: two abandoned browser fixture accounts from the earlier failed run were removed from the guarded Neon test branch using the schema's organization/user models. Production data and existing application environment files were untouched.

No package publication, deployment, production migration, GitHub configuration, real provider success, external OAuth/checkout/webhook execution, or external money movement is claimed. Real provider failure is covered by fail-closed route/DAL regressions; physical Android/NVDA and successful external integration checks remain explicit verification limits.
