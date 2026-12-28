import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { configureTestDatabase } from "../../scripts/test-environment";
import { createDirectDb } from "./client";
import { ensureTrigramIndexes } from "./trigram-indexes";

// Plans are read on the test database only; the guard refuses the application's own.
configureTestDatabase();

const DUMMY_SANDBOX_UUID = "00000000-0000-4000-8000-000000000001";
const DUMMY_ORG_ID = "org_explain_probe";
const PROBE_ROWS = 10_000;
const PROBE_WORKSPACES = 21;
const SHOULD_WRITE = process.argv.includes("--write");

async function capturePlan(
  title: string,
  targetIndex: string,
  query: ReturnType<typeof sql>,
  executeFn: (q: ReturnType<typeof sql>) => Promise<{ rows: Array<{ "QUERY PLAN": string }> }>
) {
  console.log(`\n=== ${title} ===`);
  const res = await executeFn(query);
  const lines = res.rows.map((r) => r["QUERY PLAN"]);
  for (const line of lines) {
    console.log(line);
  }
  return { title, targetIndex, lines };
}

type Exec = Parameters<typeof capturePlan>[3];

class RollbackProbe extends Error {}

/**
 * Plans for the approval queue, read over PROBE_ROWS requests in PROBE_WORKSPACES workspaces. The rows
 * exist only inside a transaction that is always rolled back.
 */
async function captureQueuePlans(db: ReturnType<typeof createDirectDb>["db"]) {
  const plans: Awaited<ReturnType<typeof capturePlan>>[] = [];
  try {
    await db.transaction(async (tx) => {
      const exec: Exec = (q) => tx.execute<{ "QUERY PLAN": string }>(q);
      const orgOf = sql`${DUMMY_ORG_ID} || CASE WHEN n % ${PROBE_WORKSPACES}::int = 0 THEN '' ELSE '_' || n % ${PROBE_WORKSPACES}::int END`;
      await tx.execute(sql`
        INSERT INTO organization (id, name, slug)
        SELECT ${orgOf}, 'Plan probe', ${orgOf} FROM generate_series(1, ${PROBE_WORKSPACES}::int) AS n
      `);
      await tx.execute(sql`
        INSERT INTO traces (org_id, external_trace_id, service_name, environment, prompt_version, model, provider, status, latency_ms, started_at)
        SELECT id, 'tr_plan_probe', 'probe', 'production', 'v1', 'probe', 'custom', 'pending_approval', 1, now()
        FROM organization WHERE name = 'Plan probe'
      `);
      await tx.execute(sql`
        INSERT INTO hitl_checkpoints (org_id, trace_id, source_kind, agent_name, tool_name, risk_reason, proposed_payload, state, expires_at)
        SELECT t.org_id, t.id, 'sdk', 'probe', 'probe', 'Plan probe', '{}'::jsonb,
          CASE WHEN n % 50 = 0 THEN 'PENDING_APPROVAL' ELSE 'APPROVED' END,
          now() + (n % 1000 - 100) * interval '1 minute'
        FROM generate_series(1, ${PROBE_ROWS}::int) AS n
        JOIN traces t ON t.external_trace_id = 'tr_plan_probe' AND t.org_id = ${orgOf}
        ORDER BY n
      `);
      await tx.execute(sql`
        INSERT INTO hitl_deliveries (checkpoint_id, event, status, next_attempt_at)
        SELECT id, 'decided', CASE WHEN random() < 0.02 THEN 'pending' ELSE 'delivered' END, now() - interval '1 minute'
        FROM hitl_checkpoints WHERE risk_reason = 'Plan probe' AND state = 'APPROVED'
      `);
      await tx.execute(sql`ANALYZE hitl_checkpoints`);
      await tx.execute(sql`ANALYZE hitl_deliveries`);
      const latest = await tx.execute<{ seq: string }>(
        sql`SELECT change_seq AS seq FROM hitl_checkpoints WHERE org_id = ${DUMMY_ORG_ID} ORDER BY change_seq DESC OFFSET 10 LIMIT 1`
      );
      const cursor = Number(latest.rows[0]!.seq);

      plans.push(
        await capturePlan(
          "4a. Live Queue Poll, Up To Date (getHitlCheckpointsDelta: change_seq > $1, 10 new rows)",
          "hitl_checkpoints_change_seq_unique (change_seq): near the end, reading a few rows of other workspaces is cheapest",
          sql`
            EXPLAIN (ANALYZE, BUFFERS)
            SELECT * FROM hitl_checkpoints
            WHERE org_id = ${DUMMY_ORG_ID} AND change_seq > ${cursor}
            ORDER BY change_seq ASC
            LIMIT 50
          `,
          exec
        ),
        await capturePlan(
          "4b. Live Queue Poll, From The Start (getHitlCheckpointsDelta: change_seq > 0)",
          "idx_hitl_org_change (org_id, change_seq); at this size Postgres prefers hitl_checkpoints_change_seq_unique and skips the rows of other workspaces",
          sql`
            EXPLAIN (ANALYZE, BUFFERS)
            SELECT * FROM hitl_checkpoints
            WHERE org_id = ${DUMMY_ORG_ID} AND change_seq > 0
            ORDER BY change_seq ASC
            LIMIT 50
          `,
          exec
        ),
        await capturePlan(
          "6. Overdue Requests In Every Workspace (expireOverdueEverywhere)",
          "idx_hitl_overdue (expires_at) WHERE state = 'PENDING_APPROVAL' AND expires_at IS NOT NULL",
          sql`
            EXPLAIN (ANALYZE, BUFFERS)
            SELECT DISTINCT org_id, sandbox_id FROM hitl_checkpoints
            WHERE state = 'PENDING_APPROVAL' AND expires_at IS NOT NULL AND expires_at <= statement_timestamp()
            LIMIT 50
          `,
          exec
        ),
        await capturePlan(
          "7. Messages That Are Due (sendDueMessages)",
          "idx_hitl_delivery_due (next_attempt_at) WHERE status = 'pending'",
          sql`
            EXPLAIN (ANALYZE, BUFFERS)
            SELECT id FROM hitl_deliveries
            WHERE status = 'pending' AND next_attempt_at <= statement_timestamp() AND id IN (
              SELECT q.id FROM (
                SELECT d.id, d.next_attempt_at, c.org_id IS NULL AS demo,
                  row_number() OVER (PARTITION BY c.org_id, c.sandbox_id ORDER BY d.next_attempt_at, d.id) AS place
                FROM hitl_deliveries d JOIN hitl_checkpoints c ON c.id = d.checkpoint_id
                WHERE d.status = 'pending' AND d.next_attempt_at <= statement_timestamp()
              ) q WHERE q.place <= 2 ORDER BY q.place, q.demo, q.next_attempt_at LIMIT 10)
            ORDER BY next_attempt_at
            LIMIT 10
            FOR UPDATE SKIP LOCKED
          `,
          exec
        )
      );
      throw new RollbackProbe();
    });
  } catch (error) {
    if (!(error instanceof RollbackProbe)) throw error;
  }
  return plans;
}

async function main() {
  const { db, pool } = createDirectDb();
  try {
    const exec = (q: ReturnType<typeof sql>) => db.execute<{ "QUERY PLAN": string }>(q);

    await ensureTrigramIndexes(db);
    await db.execute(sql`ANALYZE traces`);
    await db.execute(sql`ANALYZE hitl_checkpoints`);

    const versionRes = await db.execute<{ version: string }>(sql`SELECT version()`);
    const pgVersion = versionRes.rows[0]?.version ?? "PostgreSQL";

    const plans = [
      await capturePlan(
        "1. Sandbox 10,000-Row Pushed-Down Hybrid CTE Keyset Fetch (LIMIT 101, Zero Seq Scan)",
        "idx_traces_fixture_keyset + idx_traces_sandbox_keyset + pk_sandbox_trace_overrides",
        sql`
          EXPLAIN (ANALYZE, BUFFERS)
          WITH top_candidates AS (
            (
              SELECT
                t.id, t.external_trace_id, t.service_name, t.status, t.guardrail_hit,
                t.latency_ms, t.cost_microcents, t.starred, t.reviewed, t.started_at, t.is_fixture_base
              FROM traces t
              WHERE t.sandbox_id = ${DUMMY_SANDBOX_UUID}::uuid
              ORDER BY t.started_at DESC NULLS LAST, t.id DESC NULLS LAST
              LIMIT 101
            )
            UNION ALL
            (
              SELECT
                t.id, t.external_trace_id, t.service_name, t.status, t.guardrail_hit,
                t.latency_ms, t.cost_microcents, t.starred, t.reviewed, t.started_at, t.is_fixture_base
              FROM traces t
              WHERE t.is_fixture_base = true
                AND NOT EXISTS (
                  SELECT 1
                  FROM sandbox_trace_overrides o
                  WHERE o.sandbox_id = ${DUMMY_SANDBOX_UUID}::uuid
                    AND o.trace_id = t.id
                    AND o.deleted = true
                )
              ORDER BY t.started_at DESC NULLS LAST, t.id DESC NULLS LAST
              LIMIT 101
            )
          ),
          page_rows AS (
            SELECT *
            FROM top_candidates t
            ORDER BY t.started_at DESC NULLS LAST, t.id DESC NULLS LAST
            LIMIT 101
          )
          SELECT
            p.id, p.external_trace_id, p.service_name, p.status, p.latency_ms, p.cost_microcents,
            CASE WHEN p.is_fixture_base THEN COALESCE(o.starred, p.starred) ELSE p.starred END AS starred,
            CASE WHEN p.is_fixture_base THEN COALESCE(o.reviewed, p.reviewed) ELSE p.reviewed END AS reviewed,
            p.started_at
          FROM page_rows p
          LEFT JOIN sandbox_trace_overrides o
            ON p.is_fixture_base = true AND o.sandbox_id = ${DUMMY_SANDBOX_UUID}::uuid AND o.trace_id = p.id
          ORDER BY p.started_at DESC NULLS LAST, p.id DESC NULLS LAST
        `,
        exec
      ),
      await capturePlan(
        "2. Sandbox Faceted Filter (status = 'blocked' AND service_name = 'refund-agent', LIMIT 101)",
        "idx_traces_status_svc (status, service_name, started_at DESC NULLS LAST, id DESC NULLS LAST)",
        sql`
          EXPLAIN (ANALYZE, BUFFERS)
          SELECT t.id, t.external_trace_id, t.started_at, t.latency_ms, t.cost_microcents
          FROM traces t
          WHERE t.is_fixture_base = true
            AND t.status = 'blocked'
            AND t.service_name = 'refund-agent'
            AND NOT EXISTS (
              SELECT 1
              FROM sandbox_trace_overrides o
              WHERE o.sandbox_id = ${DUMMY_SANDBOX_UUID}::uuid
                AND o.trace_id = t.id
                AND o.deleted = true
            )
          ORDER BY t.started_at DESC NULLS LAST, t.id DESC NULLS LAST
          LIMIT 101
        `,
        exec
      ),
      await capturePlan(
        "3. Signed-In Organization Faceted Trace Lookup (LIMIT 101)",
        "idx_traces_org_status_svc (org_id, status, service_name, started_at DESC NULLS LAST, id DESC NULLS LAST)",
        sql`
          EXPLAIN (ANALYZE, BUFFERS)
          SELECT id, external_trace_id, service_name, status, started_at, latency_ms, cost_microcents
          FROM traces
          WHERE org_id = ${DUMMY_ORG_ID}
            AND status = 'ok'
            AND service_name = 'refund-agent'
          ORDER BY started_at DESC NULLS LAST, id DESC NULLS LAST
          LIMIT 101
        `,
        exec
      ),
      await capturePlan(
        "5. Trigram Substring Search (ILIKE '%tr_fx_0099%', LIMIT 101)",
        "idx_traces_svc_trgm / idx_traces_ext_trgm / idx_traces_model_trgm (pg_trgm GIN)",
        sql`
          EXPLAIN (ANALYZE, BUFFERS)
          SELECT id, external_trace_id, service_name, model, started_at
          FROM traces
          WHERE is_fixture_base = true
            AND (external_trace_id ILIKE '%tr_fx_0099%' OR service_name ILIKE '%tr_fx_0099%' OR model ILIKE '%tr_fx_0099%')
          ORDER BY started_at DESC NULLS LAST, id DESC NULLS LAST
          LIMIT 101
        `,
        exec
      ),
    ];

    plans.push(...(await captureQueuePlans(db)));
    plans.sort((a, b) => a.title.localeCompare(b.title));

    if (SHOULD_WRITE) {
      const fence = "\x60\x60\x60";
      const docPath = path.resolve(process.cwd(), "../../docs/QUERY_PLANS.md");
      const sections = plans.map(
        (p) =>
          `## ${p.title}\n\n- Target index: \`${p.targetIndex}\`\n\n${fence}text\n${p.lines.join("\n")}\n${fence}\n`
      );
      const markdown = [
        "# Spanrail Cloud — PostgreSQL Query Plan Verification",
        "",
        `Captured verbatim via \`pnpm --filter web db:explain -- --write\` on ${new Date().toISOString()}.`,
        "",
        `- Server: \`${pgVersion}\``,
        "- Database: the isolated test database, never production. Plans 1, 2, 3 and 5 use its seeded traces.",
        `- Plans 4a, 4b, 6 and 7 use ${PROBE_ROWS.toLocaleString("en-US")} generated requests, mixed over ${PROBE_WORKSPACES} workspaces, inside a transaction that is rolled back.`,
        "",
        ...sections,
      ].join("\n");

      fs.writeFileSync(docPath, markdown, "utf8");
      console.log(`\n[explain] Wrote real EXPLAIN (ANALYZE, BUFFERS) capture to ${docPath}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[explain] Failed:", err);
  process.exitCode = 1;
});