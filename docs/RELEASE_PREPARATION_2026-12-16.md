# External release preparation

Owner: Sparsh Parwani. These are reviewable follow-up steps, not actions performed by the remediation. No production migration, deployment, package publication, remote CI configuration or billing/provider configuration change occurred.

## Database and application release

Prepared migrations are `apps/web/drizzle/0003_fresh_titanium_man.sql` and `0004_curved_skullbuster.sql`. The first permits truthful rejected SDK decisions. The second adds OTLP source identities, their uniqueness constraint, the checkpoint change cursor and its tenant-serialized trigger. Both applied successfully to the explicitly supplied Neon test branch; 12 integration tests passed there.

After explicit production authorization and target review, use the existing migration runner: `pnpm --filter web db:migrate`. This loads the configured application migration URL; do not use the isolated-test runner for production. Review migration locking time for the existing checkpoint table before scheduling the release. The new cursor replays legacy event IDs safely. Existing OTLP spans have no original source identity and cannot be backfilled from invented identities.

Release the compatible application code with the schema. Older checkpoint consumers must accept `REJECTED`, nullable `executionResult` and a nullable `resumedSpanId`. Approval authorizes the customer's worker; it never proves that the tool ran. Telemetry reports the subsequent outcome.

## SDK publication

The current locally packed artifact is `C:/dev/spanrail-sdk-package/spanrail-sdk-0.2.0.tgz`. It contains ESM/CJS code, types, source maps, license, README and package metadata. It was reinstalled in `C:/dev/spanrail-sdk-consumer`, then passed ESM delivery and CJS import checks after the final retry-buffer fix. The SDK has 12 passing unit tests.

Public publication remains unperformed. An authorized release requires npm ownership/authentication, version availability review, and review of the package metadata/exports. The prepared publication command is `pnpm --filter @spanrail/sdk publish --access public`; do not execute it without explicit authorization. The working public instructions use checkout → build → pack → local tarball installation until that release is available. No registry installation is promised in the current quickstart.

## CI activation

The prepared `.github/workflows/ci.yml` includes a serialized isolated-Neon database and production-browser job. Configure repository secrets `NEON_TEST_DATABASE_URL`, `TEST_AUTH_SECRET` and `TEST_SANDBOX_SECRET` only after external configuration is authorized. Use independent test secrets, not production auth secrets. The test database guard rejects the configured application database, refuses to fall back to DATABASE_URL and disables OAuth, Gemini and billing credentials. The browser job owns its server and refuses reuse of an existing server.

After the first remote run passes, make the `verify` and `database-and-browser` jobs required checks through the repository's branch protection settings. Local evidence is 12 PostgreSQL integration tests plus the production browser suite; it does not imply that GitHub ran these jobs. The dependency audit workflow is prepared separately.

## Accounts and providers

The user selected GitHub for new persistent accounts. Password signup is disabled; existing password sign-in remains and explicitly discloses the lack of email verification/recovery. Existing GitHub client/callback configuration was not changed. GitHub client ID and secret are absent locally (presence checked without printing values), so an OAuth round trip requires those credentials. A real OAuth round trip and real provider success/catalog check remain external verification steps.

The isolated environment intentionally disables provider credentials. Tests prove unavailable/failed/incomplete provider evaluations fail closed, and that simulation cannot pass the CI endpoint. They do not claim a successful real model call. Customer webhook delivery, Polar checkout and external settlement were not executed. The billing duplicate test is a local database replay, explicitly labeled as a test.

## Manual verification outside this workstation

The phone checks use Chromium at 390×844 with touch/reduced-motion emulation, plus rendered screenshots. Physical OnePlus 12R and NVDA testing remain manual verification. The documented SSE cap is per process, SDK delivery buffering is in memory, and captured query plans apply to their captured workloads. These are intentional limits, not claims of distributed leases, durable client queues or universal performance.
