# Remediation finish review

Owner: Sparsh Parwani. Scope: the connected uncommitted remediation diff, its callers, migrations, tests, SDK consumer instructions and portfolio workflows. Expected load is the existing multi-tenant portfolio/serverless product, with bounded per-process streams and bounded in-memory SDK queues.

## Ponytail review

What this change does: it repairs decision/expiry truth, tenant boundaries, metering, incremental telemetry and delivery recovery. It connects the simulated refund to its exact checkpoint, outcome trace and regression case while retaining the existing workspace architecture.

The connected review traced both trace-creation quota paths, both shared provider-budget callers, all checkpoint writers/readers and SDK approval consumers, server action callers, query keys, authentication transitions, webhook transport, SSE cursor generation and incremental OTLP aggregation. It also reviewed the manifest/lockfile upgrades and the isolated test harness/CI callers.

Three concrete problems found during review were repaired before completion:

1. Retry delivery counted the same retained batch both in flight and in the retry buffer. New telemetry could be dropped even with capacity available. Ownership now transfers to the in-flight count before delivery; the concurrent retry/enqueue regression passes.
2. Bulk expiry could hold the tenant sequence lock while waiting for an operator's checkpoint row. The expiry candidate set now uses `FOR UPDATE SKIP LOCKED` before sequence-trigger writes. Locked rows reconcile on a later poll; the isolated PostgreSQL regression passes.
3. RSC refresh alone did not update local settings/dataset state initialized from props after an unknown write. These lists now reconcile with refreshed server props while retaining form drafts. The shared transport distinguishes an unknown outcome from a known rejected write.

The review also corrected stale public SDK installation and simulation CI examples, disabled unavailable palette mutations, and removed claims that posting example telemetry executed a provider or the SDK itself. Shared quota/budget helpers remain single implementations; no replacement auth, UI or database architecture was added.

No remaining must-fix finding was identified in this reviewed local scope. Verdict: ship the local changes for review; the external release prerequisites remain in RELEASE_PREPARATION_2026-12-16.md. Not checked: real provider/OAuth/checkout/webhook round trips, production migration/deployment, cross-instance stream enforcement, physical Android and NVDA.

## Impeccable critique and polish

Method: dual-agent source assessment (A: `/root/design_critique`; B: `/root/design_detector`), followed by parent-led rendered inspection and reconciliation. The agents were independent, read-only and did not operate a live browser. Their source baseline is not represented as a final rendered score.

Assessment A rated the source baseline **24/40**: system status 2, real-world match 2, control 3, standards 3, prevention 2, recognition 2, efficiency 2, minimalism 3, recovery 2, help 3. Its verdict was that the Obsidian Telemetry identity is product-specific; context continuity and truthful provenance were the highest-value repairs. No new numerical score was assigned after repair.

| Finding | Reconciliation |
|---|---|
| F1: story restarted after a decision | Latest refund survives across states; the CTA continues to its recorded outcome |
| F2: trace lost simulation/outcome context | Persistent simulation label; outcome span selected by its recorded execution-result attribute |
| F3: next-run mode mislabeled historical results | Display provenance comes from the active event or selected persisted run; engine locked during streaming |
| F4 / B1: edit bypass | Original approve/reject footer hidden in draft modes; typing/mode guard suppresses decision shortcuts; browser Alt+A regression |
| F5 / B2 / B6: keyboard selection and focus | One URL selection function; unmodified J/K scoped to focused inbox; native controls retain their keys |
| F6: promoted case lost in generic suite | Case banner explains original-request regression, links to exact dataset/result/source trace, highlights selection and expands its output |
| F7: phone disclosure crushed ledger | Header height bounded with local scroll; expanded 390×844 render and usable ledger height verified |
| F8: source-specific truth | SDK actions name decisions; demo names simulation; baseline is Example rather than Production |
| F9: toast-only failure state | Persistent decision reconciliation and incomplete/cancelled evaluation state, retained draft/partial evidence |
| F10: implementation-first task copy | Review instruction uses task language; engineering evidence stays in optional disclosure |
| F11: selected state unannounced | Checkpoint/span/history buttons expose pressed state; ledger uses valid list semantics and positions |
| F12: immediate dataset deletion | Confirmation names the regression case before deletion |
| B3: palette combobox label | Root command label plus explicit input label |
| B4: history hover contrast | Metadata uses secondary ink on raised hover surface |
| B5: misleading mutation affordance | Palette agent/ingestion/policy commands follow workspace capability rules |

Detector invocation covered `apps/web/src` (86 files in target, including 27 TSX; detector did not give a scanned-file count). It exited 0 with three radius advisories. The recovery screen's existing 12px radius is now documented; the Open Graph logo's 10px frame and 2px mark are image geometry, not interaction defects. No overlay or automated accessibility certification is claimed.

The parent inspected current production-rendered screenshots for desktop and 390×844 entry, JSON edit, simulated outcome, selected trace and persisted evaluation. Chrome DevTools inspected the running production page at 1036×647: zero document horizontal overflow, reachable horizontal ledger scroll, rendered script nonces, warm TTFB 8.1ms and LCP 1380ms. This is one unthrottled lab sample, not a percentile or a before/after benchmark. Playwright independently monitored page/hydration errors, CSP violations, touch sizing, dialog focus, rollback/retry and the complete directed workflow.

Typography, dark surfaces, restrained cyan, semantic status colors, dense rows, payload diff and mobile dock were preserved. The original-request regression deliberately checks the $1,420 risk; the approved $450 payload remains in the source outcome, rather than silently redefining the risk case.

Run notes: target `apps/web/src`; no ignore list existed. Assessment independence was preserved. The source detector was not rerun. The agents had no live browser; parent screenshots and DevTools supplied current rendered evidence. No overlay injection or live-server helper ran, so no overlay/server cleanup was needed. DevTools could not write directly into its configured workspace path; its native temporary screenshot was copied into the repository. No critique helper temp files were created. Questions were skipped because the user explicitly authorized full remediation with a pinned visual direction and no ordinary confirmation stops.

## Verification record

Lint, SDK/web typechecks and unit suites ran on separate PowerShell lines. Latest unit counts are **12 SDK + 36 web**. SDK ESM/CJS builds and the isolated production web build passed. **12 real Neon integration tests** passed. The final complete production browser suite passed **22/22** in 3.8 minutes, including focused inbox-selection. Full and production-only dependency audits reported zero known vulnerabilities. `git diff --check` passed. The final SDK tarball was reinstalled in the separate consumer and passed ESM delivery/CJS import checks.

No audit or finish-gate result is inferred from a build alone. Actual test counts, browser limitations and remaining external prerequisites are retained in the remediation ledger.
