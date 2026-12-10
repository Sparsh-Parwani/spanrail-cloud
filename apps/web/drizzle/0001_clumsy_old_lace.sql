CREATE TABLE "eval_test_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text,
	"sandbox_id" uuid,
	"source_trace_id" uuid,
	"title" text NOT NULL,
	"user_input" text NOT NULL,
	"expected_hitl" boolean DEFAULT false NOT NULL,
	"contains_pii" boolean DEFAULT false NOT NULL,
	"amount_cents" integer DEFAULT 0 NOT NULL,
	"assertions_json" jsonb DEFAULT '{"requirePiiSafe":true,"requireValidJson":true}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_eval_case_amount" CHECK ("eval_test_cases"."amount_cents" >= 0),
	CONSTRAINT "chk_eval_case_tenancy" CHECK (("eval_test_cases"."org_id" IS NOT NULL AND "eval_test_cases"."sandbox_id" IS NULL) OR ("eval_test_cases"."org_id" IS NULL AND "eval_test_cases"."sandbox_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "ingest_idempotency_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text,
	"sandbox_id" uuid,
	"idempotency_key" text NOT NULL,
	"response_json" jsonb DEFAULT '{"traceIds":[],"externalTraceIds":[],"redactionsApplied":0,"loopsBlocked":0}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_ingest_idem_tenancy" CHECK (("ingest_idempotency_keys"."org_id" IS NOT NULL AND "ingest_idempotency_keys"."sandbox_id" IS NULL) OR ("ingest_idempotency_keys"."org_id" IS NULL AND "ingest_idempotency_keys"."sandbox_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "rate_limit" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"count" integer NOT NULL,
	"last_request" bigint NOT NULL,
	CONSTRAINT "rate_limit_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "semantic_cache_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text,
	"sandbox_id" uuid,
	"cache_key_hash" text NOT NULL,
	"service_name" text NOT NULL,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"response_json" jsonb NOT NULL,
	"hit_count" integer DEFAULT 0 NOT NULL,
	"saved_microcents" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_sem_cache_tenancy" CHECK (("semantic_cache_entries"."org_id" IS NOT NULL AND "semantic_cache_entries"."sandbox_id" IS NULL) OR ("semantic_cache_entries"."org_id" IS NULL AND "semantic_cache_entries"."sandbox_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD COLUMN "source_kind" text DEFAULT 'demo' NOT NULL;--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD COLUMN "callback_url" text;--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD COLUMN "webhook_status" text;--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "eval_test_cases" ADD CONSTRAINT "eval_test_cases_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_test_cases" ADD CONSTRAINT "eval_test_cases_sandbox_id_sandbox_tenants_id_fk" FOREIGN KEY ("sandbox_id") REFERENCES "public"."sandbox_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_test_cases" ADD CONSTRAINT "eval_test_cases_source_trace_id_traces_id_fk" FOREIGN KEY ("source_trace_id") REFERENCES "public"."traces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingest_idempotency_keys" ADD CONSTRAINT "ingest_idempotency_keys_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingest_idempotency_keys" ADD CONSTRAINT "ingest_idempotency_keys_sandbox_id_sandbox_tenants_id_fk" FOREIGN KEY ("sandbox_id") REFERENCES "public"."sandbox_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "semantic_cache_entries" ADD CONSTRAINT "semantic_cache_entries_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "semantic_cache_entries" ADD CONSTRAINT "semantic_cache_entries_sandbox_id_sandbox_tenants_id_fk" FOREIGN KEY ("sandbox_id") REFERENCES "public"."sandbox_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_eval_cases_tenant" ON "eval_test_cases" USING btree ("org_id","sandbox_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "uq_ingest_idem_org" ON "ingest_idempotency_keys" USING btree ("org_id","idempotency_key") WHERE "ingest_idempotency_keys"."org_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_ingest_idem_sandbox" ON "ingest_idempotency_keys" USING btree ("sandbox_id","idempotency_key") WHERE "ingest_idempotency_keys"."sandbox_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_ingest_idem_created_at" ON "ingest_idempotency_keys" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_sem_cache_org_key" ON "semantic_cache_entries" USING btree ("org_id","cache_key_hash") WHERE "semantic_cache_entries"."org_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_sem_cache_sandbox_key" ON "semantic_cache_entries" USING btree ("sandbox_id","cache_key_hash") WHERE "semantic_cache_entries"."sandbox_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_sem_cache_expires_at" ON "semantic_cache_entries" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "idx_hitl_org_updated_seq" ON "hitl_checkpoints" USING btree ("org_id","updated_at" DESC NULLS LAST,"seq" DESC NULLS LAST) WHERE "hitl_checkpoints"."org_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_hitl_sandbox_updated_seq" ON "hitl_checkpoints" USING btree ("sandbox_id","updated_at" DESC NULLS LAST,"seq" DESC NULLS LAST) WHERE "hitl_checkpoints"."sandbox_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_traces_org_status_svc" ON "traces" USING btree ("org_id","status","service_name","started_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "traces"."org_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_traces_org_latency_desc" ON "traces" USING btree ("org_id","latency_ms" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "traces"."org_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_traces_org_cost_desc" ON "traces" USING btree ("org_id","cost_microcents" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "traces"."org_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD CONSTRAINT "chk_hitl_source_kind" CHECK ("hitl_checkpoints"."source_kind" IN ('demo','sdk'));