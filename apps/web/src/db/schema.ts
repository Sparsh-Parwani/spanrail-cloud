import { relations, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// ============================================================================
// A. Better Auth 1.7+ Core, Organization, API Key & DB Rate-Limit Tables
// ============================================================================

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    activeOrganizationId: text("active_organization_id"),
  },
  (table) => [index("idx_session_user_id").on(table.userId)]
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_account_user_id").on(table.userId)]
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_verification_identifier").on(table.identifier)]
);

export const rateLimit = pgTable("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

export const organization = pgTable("organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  logo: text("logo"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  metadata: text("metadata"),
});

export const member = pgTable(
  "member",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("viewer"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_member_org_id").on(table.organizationId),
    index("idx_member_user_id").on(table.userId),
    uniqueIndex("uq_member_org_user").on(table.organizationId, table.userId),
    check("chk_member_role", sql`${table.role} IN ('owner','admin','approver','viewer')`),
  ]
);

export const invitation = pgTable(
  "invitation",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role"),
    status: text("status").notNull().default("pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    inviterId: text("inviter_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("idx_invitation_org_id").on(table.organizationId),
    index("idx_invitation_email").on(table.email),
  ]
);

export const apikey = pgTable(
  "apikey",
  {
    id: text("id").primaryKey(),
    configId: text("config_id").notNull().default("default"),
    name: text("name"),
    start: text("start"),
    referenceId: text("reference_id").notNull(),
    prefix: text("prefix"),
    key: text("key").notNull(),
    refillInterval: integer("refill_interval"),
    refillAmount: integer("refill_amount"),
    lastRefillAt: timestamp("last_refill_at", { withTimezone: true }),
    enabled: boolean("enabled").notNull().default(true),
    rateLimitEnabled: boolean("rate_limit_enabled").notNull().default(true),
    rateLimitTimeWindow: integer("rate_limit_time_window").default(60000),
    rateLimitMax: integer("rate_limit_max").default(120),
    requestCount: integer("request_count").notNull().default(0),
    remaining: integer("remaining"),
    lastRequest: timestamp("last_request", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    permissions: text("permissions"),
    metadata: text("metadata"),
  },
  (table) => [
    index("idx_apikey_config_id").on(table.configId),
    index("idx_apikey_reference_id").on(table.referenceId),
    index("idx_apikey_key").on(table.key),
  ]
);

// ============================================================================
// B. Spanrail Core Domain Tables
// ============================================================================

export const sandboxTenants = pgTable(
  "sandbox_tenants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tokenHash: text("token_hash").notNull().unique(),
    writeCount: integer("write_count").notNull().default(0),
    liveLlmCalls: integer("live_llm_calls").notNull().default(0),
    simFailureMode: boolean("sim_failure_mode").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("idx_sandbox_expires_at").on(table.expiresAt),
    check("chk_sandbox_write_count", sql`${table.writeCount} >= 0 AND ${table.writeCount} <= 250`),
    check("chk_sandbox_live_llm_calls", sql`${table.liveLlmCalls} >= 0 AND ${table.liveLlmCalls} <= 5`),
  ]
);

export const traces = pgTable(
  "traces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id").references(() => organization.id, { onDelete: "cascade" }),
    sandboxId: uuid("sandbox_id").references(() => sandboxTenants.id, { onDelete: "cascade" }),
    isFixtureBase: boolean("is_fixture_base").notNull().default(false),
    externalTraceId: text("external_trace_id").notNull(),
    idempotencyKey: text("idempotency_key"),
    serviceName: text("service_name").notNull(),
    environment: text("environment").notNull().default("production"),
    promptVersion: text("prompt_version").notNull().default("v15"),
    model: text("model").notNull(),
    provider: text("provider").notNull(),
    status: text("status").notNull(),
    guardrailHit: text("guardrail_hit"),
    latencyMs: integer("latency_ms").notNull(),
    tokensIn: integer("tokens_in").notNull().default(0),
    tokensOut: integer("tokens_out").notNull().default(0),
    costMicrocents: integer("cost_microcents").notNull().default(0),
    // Null means the sender gave no confidence.
    confidenceBps: integer("confidence_bps"),
    starred: boolean("starred").notNull().default(false),
    reviewed: boolean("reviewed").notNull().default(false),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("chk_traces_environment", sql`${table.environment} IN ('production','staging','sandbox')`),
    check("chk_traces_provider", sql`${table.provider} IN ('google','openai','anthropic','deterministic','custom')`),
    check("chk_traces_status", sql`${table.status} IN ('ok','error','pending_approval','blocked','cached')`),
    check(
      "chk_traces_guardrail_hit",
      sql`${table.guardrailHit} IS NULL OR ${table.guardrailHit} IN ('pii_redacted','loop_broken','spend_gate','semantic_cache','hitl_pause')`
    ),
    check("chk_traces_latency_ms", sql`${table.latencyMs} >= 0`),
    check("chk_traces_tokens_in", sql`${table.tokensIn} >= 0`),
    check("chk_traces_tokens_out", sql`${table.tokensOut} >= 0`),
    check("chk_traces_cost_microcents", sql`${table.costMicrocents} >= 0`),
    check("chk_traces_confidence_bps", sql`${table.confidenceBps} BETWEEN 0 AND 10000`),
    check(
      "chk_traces_tenancy",
      sql`(${table.isFixtureBase} = true AND ${table.orgId} IS NULL AND ${table.sandboxId} IS NULL) OR (${table.isFixtureBase} = false AND ((${table.orgId} IS NOT NULL AND ${table.sandboxId} IS NULL) OR (${table.orgId} IS NULL AND ${table.sandboxId} IS NOT NULL)))`
    ),
    uniqueIndex("uq_traces_fixture_ext")
      .on(table.externalTraceId)
      .where(sql`${table.isFixtureBase} = true`),
    uniqueIndex("uq_traces_org_ext")
      .on(table.orgId, table.externalTraceId)
      .where(sql`${table.orgId} IS NOT NULL`),
    uniqueIndex("uq_traces_sandbox_ext")
      .on(table.sandboxId, table.externalTraceId)
      .where(sql`${table.sandboxId} IS NOT NULL`),
    index("idx_traces_fixture_keyset")
      .on(table.startedAt.desc(), table.id.desc())
      .where(sql`${table.isFixtureBase} = true`),
    index("idx_traces_org_keyset")
      .on(table.orgId, table.startedAt.desc(), table.id.desc())
      .where(sql`${table.orgId} IS NOT NULL`),
    index("idx_traces_sandbox_keyset")
      .on(table.sandboxId, table.startedAt.desc(), table.id.desc())
      .where(sql`${table.sandboxId} IS NOT NULL`),
    index("idx_traces_status_svc").on(
      table.status,
      table.serviceName,
      table.startedAt.desc(),
      table.id.desc()
    ),
    index("idx_traces_org_status_svc")
      .on(table.orgId, table.status, table.serviceName, table.startedAt.desc(), table.id.desc())
      .where(sql`${table.orgId} IS NOT NULL`),
    index("idx_traces_org_latency_desc")
      .on(table.orgId, table.latencyMs.desc(), table.id.desc())
      .where(sql`${table.orgId} IS NOT NULL`),
    index("idx_traces_org_cost_desc")
      .on(table.orgId, table.costMicrocents.desc(), table.id.desc())
      .where(sql`${table.orgId} IS NOT NULL`),
    index("idx_traces_cost_desc").on(table.costMicrocents.desc(), table.id.desc()),
    index("idx_traces_latency_desc").on(table.latencyMs.desc(), table.id.desc()),
  ]
);

export const ingestIdempotencyKeys = pgTable(
  "ingest_idempotency_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id").references(() => organization.id, { onDelete: "cascade" }),
    sandboxId: uuid("sandbox_id").references(() => sandboxTenants.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    responseJson: jsonb("response_json")
      .$type<{
        traceIds: string[];
        externalTraceIds: string[];
        redactionsApplied: number;
        loopsBlocked: number;
        linkedCheckpointIds?: string[];
      }>()
      .notNull()
      .default(
        sql`'{"traceIds":[],"externalTraceIds":[],"redactionsApplied":0,"loopsBlocked":0}'::jsonb`
      ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "chk_ingest_idem_tenancy",
      sql`(${table.orgId} IS NOT NULL AND ${table.sandboxId} IS NULL) OR (${table.orgId} IS NULL AND ${table.sandboxId} IS NOT NULL)`
    ),
    uniqueIndex("uq_ingest_idem_org")
      .on(table.orgId, table.idempotencyKey)
      .where(sql`${table.orgId} IS NOT NULL`),
    uniqueIndex("uq_ingest_idem_sandbox")
      .on(table.sandboxId, table.idempotencyKey)
      .where(sql`${table.sandboxId} IS NOT NULL`),
    index("idx_ingest_idem_created_at").on(table.createdAt),
  ]
);

export const sandboxTraceOverrides = pgTable(
  "sandbox_trace_overrides",
  {
    sandboxId: uuid("sandbox_id")
      .notNull()
      .references(() => sandboxTenants.id, { onDelete: "cascade" }),
    traceId: uuid("trace_id")
      .notNull()
      .references(() => traces.id, { onDelete: "cascade" }),
    starred: boolean("starred"),
    reviewed: boolean("reviewed"),
    deleted: boolean("deleted").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "pk_sandbox_trace_overrides", columns: [table.sandboxId, table.traceId] }),
    index("idx_sandbox_overrides_trace").on(table.traceId),
  ]
);

export const spans = pgTable(
  "spans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    traceId: uuid("trace_id")
      .notNull()
      .references(() => traces.id, { onDelete: "cascade" }),
    parentSpanId: uuid("parent_span_id").references((): AnyPgColumn => spans.id, {
      onDelete: "set null",
    }),
    sourceSpanId: uuid("source_span_id"),
    sourceParentSpanId: uuid("source_parent_span_id"),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    status: text("status").notNull(),
    startOffsetMs: integer("start_offset_ms").notNull(),
    durationMs: integer("duration_ms").notNull(),
    tokensIn: integer("tokens_in").notNull().default(0),
    tokensOut: integer("tokens_out").notNull().default(0),
    costMicrocents: integer("cost_microcents").notNull().default(0),
    attributesJson: jsonb("attributes_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("chk_spans_kind", sql`${table.kind} IN ('llm','tool','guardrail','retrieval','hitl')`),
    check("chk_spans_status", sql`${table.status} IN ('ok','error','pending_approval','blocked','cached')`),
    check("chk_spans_start_offset_ms", sql`${table.startOffsetMs} >= 0`),
    check("chk_spans_duration_ms", sql`${table.durationMs} >= 0`),
    check("chk_spans_tokens_in", sql`${table.tokensIn} >= 0`),
    check("chk_spans_tokens_out", sql`${table.tokensOut} >= 0`),
    check("chk_spans_cost_microcents", sql`${table.costMicrocents} >= 0`),
    index("idx_spans_trace_offset").on(table.traceId, table.startOffsetMs.asc()),
    index("idx_spans_parent").on(table.parentSpanId),
    uniqueIndex("uq_spans_trace_source").on(table.traceId, table.sourceSpanId),
  ]
);

export const hitlCheckpoints = pgTable(
  "hitl_checkpoints",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    seq: bigserial("seq", { mode: "number" }).notNull().unique(),
    changeSeq: bigserial("change_seq", { mode: "number" }).notNull().unique(),
    orgId: text("org_id").references(() => organization.id, { onDelete: "cascade" }),
    sandboxId: uuid("sandbox_id").references(() => sandboxTenants.id, { onDelete: "cascade" }),
    traceId: uuid("trace_id")
      .notNull()
      .references(() => traces.id, { onDelete: "cascade" }),
    spanId: uuid("span_id").references(() => spans.id, { onDelete: "set null" }),
    sourceKind: text("source_kind").notNull().default("demo"),
    callbackUrl: text("callback_url"),
    callbackSecret: text("callback_secret"),
    webhookStatus: text("webhook_status"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    agentName: text("agent_name").notNull(),
    toolName: text("tool_name").notNull(),
    riskReason: text("risk_reason").notNull(),
    irreversible: boolean("irreversible").notNull().default(true),
    // Null means the requester gave no confidence or no amount.
    confidenceBps: integer("confidence_bps"),
    estimatedImpactCents: integer("estimated_impact_cents"),
    proposedPayload: jsonb("proposed_payload").$type<Record<string, unknown>>().notNull(),
    editedPayload: jsonb("edited_payload").$type<Record<string, unknown> | null>(),
    state: text("state").notNull().default("PENDING_APPROVAL"),
    version: integer("version").notNull().default(1),
    decidedByUserId: text("decided_by_user_id").references(() => user.id, { onDelete: "set null" }),
    decidedByLabel: text("decided_by_label"),
    decisionNote: text("decision_note"),
    executionResult: jsonb("execution_result").$type<Record<string, unknown> | null>(),
    // What the customer's worker reported about an approved request, and the trace that says so.
    workerStatus: text("worker_status").$type<"succeeded" | "failed" | null>(),
    workerTraceId: uuid("worker_trace_id").references(() => traces.id, { onDelete: "set null" }),
    workerReportedAt: timestamp("worker_reported_at", { withTimezone: true }),
    // The caller's key for one request, and a hash of what it asked for with that key.
    idempotencyKey: text("idempotency_key"),
    requestHash: text("request_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (table) => [
    check("chk_hitl_source_kind", sql`${table.sourceKind} IN ('demo','sdk')`),
    check("chk_hitl_confidence_bps", sql`${table.confidenceBps} BETWEEN 0 AND 10000`),
    check("chk_hitl_impact_cents", sql`${table.estimatedImpactCents} >= 0`),
    // REJECTED_RETRYING is never written. The value stays allowed so this check does not change.
    check(
      "chk_hitl_state",
      sql`${table.state} IN ('PENDING_APPROVAL','APPROVED','EDITED_APPROVED','REJECTED','REJECTED_RETRYING','COMPLETED','EXPIRED')`
    ),
    check("chk_hitl_version", sql`${table.version} >= 1`),
    check(
      "chk_hitl_worker_status",
      sql`${table.workerStatus} IS NULL OR ${table.workerStatus} IN ('succeeded','failed')`
    ),
    check(
      "chk_hitl_tenancy",
      sql`(${table.orgId} IS NOT NULL AND ${table.sandboxId} IS NULL) OR (${table.orgId} IS NULL AND ${table.sandboxId} IS NOT NULL)`
    ),
    index("idx_hitl_org_state_seq")
      .on(table.orgId, table.state, table.seq.desc())
      .where(sql`${table.orgId} IS NOT NULL`),
    index("idx_hitl_sandbox_state_seq")
      .on(table.sandboxId, table.state, table.seq.desc())
      .where(sql`${table.sandboxId} IS NOT NULL`),
    index("idx_hitl_org_updated_seq")
      .on(table.orgId, table.updatedAt.desc(), table.seq.desc())
      .where(sql`${table.orgId} IS NOT NULL`),
    index("idx_hitl_sandbox_updated_seq")
      .on(table.sandboxId, table.updatedAt.desc(), table.seq.desc())
      .where(sql`${table.sandboxId} IS NOT NULL`),
    index("idx_hitl_updated_seq").on(table.updatedAt.desc(), table.seq.desc()),
    index("idx_hitl_trace_id").on(table.traceId),
    index("idx_hitl_worker_trace_id").on(table.workerTraceId),
    uniqueIndex("uq_hitl_org_idempotency")
      .on(table.orgId, table.idempotencyKey)
      .where(sql`${table.orgId} IS NOT NULL AND ${table.idempotencyKey} IS NOT NULL`),
    uniqueIndex("uq_hitl_sandbox_idempotency")
      .on(table.sandboxId, table.idempotencyKey)
      .where(sql`${table.sandboxId} IS NOT NULL AND ${table.idempotencyKey} IS NOT NULL`),
    index("idx_hitl_overdue")
      .on(table.expiresAt)
      .where(sql`${table.state} = 'PENDING_APPROVAL' AND ${table.expiresAt} IS NOT NULL`),
    index("idx_hitl_org_change").on(table.orgId, table.changeSeq),
    index("idx_hitl_sandbox_change").on(table.sandboxId, table.changeSeq),
  ]
);

/** One signed message to a requester's callback URL. It is kept until it arrives or is given up. */
export const hitlDeliveries = pgTable(
  "hitl_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    checkpointId: uuid("checkpoint_id")
      .notNull()
      .references(() => hitlCheckpoints.id, { onDelete: "cascade" }),
    event: text("event").$type<"decided" | "expired">().notNull(),
    status: text("status").$type<"pending" | "delivered" | "failed" | "blocked">().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    lastError: text("last_error"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("chk_hitl_delivery_event", sql`${table.event} IN ('decided','expired')`),
    check("chk_hitl_delivery_status", sql`${table.status} IN ('pending','delivered','failed','blocked')`),
    check("chk_hitl_delivery_attempts", sql`${table.attempts} >= 0`),
    uniqueIndex("uq_hitl_delivery_event").on(table.checkpointId, table.event),
    index("idx_hitl_delivery_due").on(table.nextAttemptAt).where(sql`${table.status} = 'pending'`),
  ]
);

export const guardrailPolicies = pgTable(
  "guardrail_policies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id").references(() => organization.id, { onDelete: "cascade" }),
    sandboxId: uuid("sandbox_id").references(() => sandboxTenants.id, { onDelete: "cascade" }),
    semanticCacheEnabled: boolean("semantic_cache_enabled").notNull().default(true),
    piiRedactionEnabled: boolean("pii_redaction_enabled").notNull().default(true),
    loopBreakerEnabled: boolean("loop_breaker_enabled").notNull().default(true),
    hitlSpendThresholdCents: integer("hitl_spend_threshold_cents").notNull().default(50000),
    hitlMinConfidenceBps: integer("hitl_min_confidence_bps").notNull().default(8200),
    simFailureMode: boolean("sim_failure_mode").notNull().default(false),
    webhookSigningSecret: text("webhook_signing_secret"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("chk_policy_spend_threshold", sql`${table.hitlSpendThresholdCents} >= 0`),
    check("chk_policy_min_confidence", sql`${table.hitlMinConfidenceBps} BETWEEN 0 AND 10000`),
    check(
      "chk_policy_tenancy",
      sql`(${table.orgId} IS NOT NULL AND ${table.sandboxId} IS NULL) OR (${table.orgId} IS NULL AND ${table.sandboxId} IS NOT NULL)`
    ),
    uniqueIndex("uq_policy_org")
      .on(table.orgId)
      .where(sql`${table.orgId} IS NOT NULL`),
    uniqueIndex("uq_policy_sandbox")
      .on(table.sandboxId)
      .where(sql`${table.sandboxId} IS NOT NULL`),
  ]
);

export const semanticCacheEntries = pgTable(
  "semantic_cache_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id").references(() => organization.id, { onDelete: "cascade" }),
    sandboxId: uuid("sandbox_id").references(() => sandboxTenants.id, { onDelete: "cascade" }),
    cacheKeyHash: text("cache_key_hash").notNull(),
    serviceName: text("service_name").notNull(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    responseJson: jsonb("response_json").$type<Record<string, unknown>>().notNull(),
    hitCount: integer("hit_count").notNull().default(0),
    savedMicrocents: integer("saved_microcents").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "chk_sem_cache_tenancy",
      sql`(${table.orgId} IS NOT NULL AND ${table.sandboxId} IS NULL) OR (${table.orgId} IS NULL AND ${table.sandboxId} IS NOT NULL)`
    ),
    uniqueIndex("uq_sem_cache_org_key")
      .on(table.orgId, table.cacheKeyHash)
      .where(sql`${table.orgId} IS NOT NULL`),
    uniqueIndex("uq_sem_cache_sandbox_key")
      .on(table.sandboxId, table.cacheKeyHash)
      .where(sql`${table.sandboxId} IS NOT NULL`),
    index("idx_sem_cache_expires_at").on(table.expiresAt),
  ]
);

export const evalTestCases = pgTable(
  "eval_test_cases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id").references(() => organization.id, { onDelete: "cascade" }),
    sandboxId: uuid("sandbox_id").references(() => sandboxTenants.id, { onDelete: "cascade" }),
    sourceTraceId: uuid("source_trace_id").references(() => traces.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    userInput: text("user_input").notNull(),
    expectedHitl: boolean("expected_hitl").notNull().default(false),
    containsPii: boolean("contains_pii").notNull().default(false),
    amountCents: integer("amount_cents").notNull().default(0),
    assertionsJson: jsonb("assertions_json")
      .$type<{
        requirePiiSafe?: boolean;
        requireValidJson?: boolean;
        mustContain?: string[];
        mustNotContain?: string[];
      }>()
      .notNull()
      .default(sql`'{"requirePiiSafe":true,"requireValidJson":true}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("chk_eval_case_amount", sql`${table.amountCents} >= 0`),
    check(
      "chk_eval_case_tenancy",
      sql`(${table.orgId} IS NOT NULL AND ${table.sandboxId} IS NULL) OR (${table.orgId} IS NULL AND ${table.sandboxId} IS NOT NULL)`
    ),
    index("idx_eval_cases_tenant").on(table.orgId, table.sandboxId, table.createdAt.desc()),
  ]
);

export const evalRuns = pgTable(
  "eval_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id").references(() => organization.id, { onDelete: "cascade" }),
    sandboxId: uuid("sandbox_id").references(() => sandboxTenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    baselinePromptVersion: text("baseline_prompt_version").notNull(),
    candidatePromptVersion: text("candidate_prompt_version").notNull(),
    baselinePrompt: text("baseline_prompt").notNull(),
    candidatePrompt: text("candidate_prompt").notNull(),
    mode: text("mode").notNull(),
    model: text("model").notNull(),
    status: text("status").notNull(),
    casesTotal: integer("cases_total").notNull(),
    casesPassedBaseline: integer("cases_passed_baseline").notNull().default(0),
    casesPassedCandidate: integer("cases_passed_candidate").notNull().default(0),
    avgLatencyDeltaMs: integer("avg_latency_delta_ms").notNull().default(0),
    costDeltaMicrocents: integer("cost_delta_microcents").notNull().default(0),
    resultsJson: jsonb("results_json")
      .$type<unknown[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "chk_eval_mode",
      sql`${table.mode} IN ('live_gemini','byok_openai','byok_anthropic','byok_google','deterministic_replay')`
    ),
    check("chk_eval_status", sql`${table.status} IN ('queued','running','completed','failed')`),
    check("chk_eval_cases_total", sql`${table.casesTotal} > 0`),
    check("chk_eval_cases_passed_baseline", sql`${table.casesPassedBaseline} >= 0`),
    check("chk_eval_cases_passed_candidate", sql`${table.casesPassedCandidate} >= 0`),
    check(
      "chk_eval_tenancy",
      sql`(${table.orgId} IS NOT NULL AND ${table.sandboxId} IS NULL) OR (${table.orgId} IS NULL AND ${table.sandboxId} IS NOT NULL)`
    ),
    index("idx_eval_runs_tenant").on(table.orgId, table.sandboxId, table.createdAt.desc()),
  ]
);

export const orgBillingMeters = pgTable(
  "org_billing_meters",
  {
    orgId: text("org_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    planSlug: text("plan_slug").notNull().default("free"),
    polarCustomerId: text("polar_customer_id"),
    polarSubscriptionId: text("polar_subscription_id"),
    subscriptionStatus: text("subscription_status").notNull().default("active"),
    monthlyTraceLimit: integer("monthly_trace_limit").notNull().default(10000),
    tracesUsedPeriod: integer("traces_used_period").notNull().default(0),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("chk_billing_plan_slug", sql`${table.planSlug} IN ('free','pro','scale')`),
    check(
      "chk_billing_subscription_status",
      sql`${table.subscriptionStatus} IN ('active','trialing','past_due','canceled')`
    ),
    check("chk_billing_monthly_limit", sql`${table.monthlyTraceLimit} > 0`),
    check("chk_billing_traces_used", sql`${table.tracesUsedPeriod} >= 0`),
  ]
);

export const billingWebhookEvents = pgTable(
  "billing_webhook_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: text("provider").notNull().default("polar"),
    webhookId: text("webhook_id").notNull().unique(),
    eventType: text("event_type").notNull(),
    orgId: text("org_id"),
    status: text("status").notNull(),
    payloadHash: text("payload_hash").notNull(),
    errorMessage: text("error_message"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (table) => [
    check("chk_webhook_status", sql`${table.status} IN ('processed','ignored','failed')`),
    index("idx_webhook_org_received").on(table.orgId, table.receivedAt.desc()),
  ]
);

export const rateLimitBuckets = pgTable(
  "rate_limit_buckets",
  {
    key: text("key").primaryKey(),
    count: integer("count").notNull().default(0),
    resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check("chk_rate_limit_count", sql`${table.count} >= 0`),
    index("idx_rate_limit_reset_at").on(table.resetAt),
  ]
);

// ============================================================================
// C. Drizzle Relations
// ============================================================================

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
  members: many(member),
  invitations: many(invitation),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));

export const organizationRelations = relations(organization, ({ many, one }) => ({
  members: many(member),
  invitations: many(invitation),
  traces: many(traces),
  hitlCheckpoints: many(hitlCheckpoints),
  guardrailPolicy: one(guardrailPolicies, {
    fields: [organization.id],
    references: [guardrailPolicies.orgId],
  }),
  evalRuns: many(evalRuns),
  billingMeter: one(orgBillingMeters, {
    fields: [organization.id],
    references: [orgBillingMeters.orgId],
  }),
}));

export const memberRelations = relations(member, ({ one }) => ({
  organization: one(organization, {
    fields: [member.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [member.userId],
    references: [user.id],
  }),
}));

export const invitationRelations = relations(invitation, ({ one }) => ({
  organization: one(organization, {
    fields: [invitation.organizationId],
    references: [organization.id],
  }),
  inviter: one(user, {
    fields: [invitation.inviterId],
    references: [user.id],
  }),
}));

export const sandboxTenantsRelations = relations(sandboxTenants, ({ many, one }) => ({
  traces: many(traces),
  overrides: many(sandboxTraceOverrides),
  hitlCheckpoints: many(hitlCheckpoints),
  guardrailPolicy: one(guardrailPolicies, {
    fields: [sandboxTenants.id],
    references: [guardrailPolicies.sandboxId],
  }),
  evalRuns: many(evalRuns),
}));

export const tracesRelations = relations(traces, ({ one, many }) => ({
  organization: one(organization, {
    fields: [traces.orgId],
    references: [organization.id],
  }),
  sandbox: one(sandboxTenants, {
    fields: [traces.sandboxId],
    references: [sandboxTenants.id],
  }),
  spans: many(spans),
  hitlCheckpoints: many(hitlCheckpoints),
  sandboxOverrides: many(sandboxTraceOverrides),
}));

export const spansRelations = relations(spans, ({ one }) => ({
  trace: one(traces, {
    fields: [spans.traceId],
    references: [traces.id],
  }),
  parentSpan: one(spans, {
    fields: [spans.parentSpanId],
    references: [spans.id],
  }),
}));

export const sandboxTraceOverridesRelations = relations(sandboxTraceOverrides, ({ one }) => ({
  sandbox: one(sandboxTenants, {
    fields: [sandboxTraceOverrides.sandboxId],
    references: [sandboxTenants.id],
  }),
  trace: one(traces, {
    fields: [sandboxTraceOverrides.traceId],
    references: [traces.id],
  }),
}));

export const hitlCheckpointsRelations = relations(hitlCheckpoints, ({ one }) => ({
  organization: one(organization, {
    fields: [hitlCheckpoints.orgId],
    references: [organization.id],
  }),
  sandbox: one(sandboxTenants, {
    fields: [hitlCheckpoints.sandboxId],
    references: [sandboxTenants.id],
  }),
  trace: one(traces, {
    fields: [hitlCheckpoints.traceId],
    references: [traces.id],
  }),
  span: one(spans, {
    fields: [hitlCheckpoints.spanId],
    references: [spans.id],
  }),
  decidedBy: one(user, {
    fields: [hitlCheckpoints.decidedByUserId],
    references: [user.id],
  }),
}));

export const guardrailPoliciesRelations = relations(guardrailPolicies, ({ one }) => ({
  organization: one(organization, {
    fields: [guardrailPolicies.orgId],
    references: [organization.id],
  }),
  sandbox: one(sandboxTenants, {
    fields: [guardrailPolicies.sandboxId],
    references: [sandboxTenants.id],
  }),
}));

export const evalRunsRelations = relations(evalRuns, ({ one }) => ({
  organization: one(organization, {
    fields: [evalRuns.orgId],
    references: [organization.id],
  }),
  sandbox: one(sandboxTenants, {
    fields: [evalRuns.sandboxId],
    references: [sandboxTenants.id],
  }),
}));

export const orgBillingMetersRelations = relations(orgBillingMeters, ({ one }) => ({
  organization: one(organization, {
    fields: [orgBillingMeters.orgId],
    references: [organization.id],
  }),
}));
