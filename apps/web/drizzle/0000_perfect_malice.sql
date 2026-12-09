CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "apikey" (
	"id" text PRIMARY KEY NOT NULL,
	"config_id" text DEFAULT 'default' NOT NULL,
	"name" text,
	"start" text,
	"reference_id" text NOT NULL,
	"prefix" text,
	"key" text NOT NULL,
	"refill_interval" integer,
	"refill_amount" integer,
	"last_refill_at" timestamp with time zone,
	"enabled" boolean DEFAULT true NOT NULL,
	"rate_limit_enabled" boolean DEFAULT true NOT NULL,
	"rate_limit_time_window" integer DEFAULT 60000,
	"rate_limit_max" integer DEFAULT 120,
	"request_count" integer DEFAULT 0 NOT NULL,
	"remaining" integer,
	"last_request" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"permissions" text,
	"metadata" text
);
--> statement-breakpoint
CREATE TABLE "billing_webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text DEFAULT 'polar' NOT NULL,
	"webhook_id" text NOT NULL,
	"event_type" text NOT NULL,
	"org_id" text,
	"status" text NOT NULL,
	"payload_hash" text NOT NULL,
	"error_message" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "billing_webhook_events_webhook_id_unique" UNIQUE("webhook_id"),
	CONSTRAINT "chk_webhook_status" CHECK ("billing_webhook_events"."status" IN ('processed','ignored','failed'))
);
--> statement-breakpoint
CREATE TABLE "eval_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text,
	"sandbox_id" uuid,
	"name" text NOT NULL,
	"baseline_prompt_version" text NOT NULL,
	"candidate_prompt_version" text NOT NULL,
	"baseline_prompt" text NOT NULL,
	"candidate_prompt" text NOT NULL,
	"mode" text NOT NULL,
	"model" text NOT NULL,
	"status" text NOT NULL,
	"cases_total" integer NOT NULL,
	"cases_passed_baseline" integer DEFAULT 0 NOT NULL,
	"cases_passed_candidate" integer DEFAULT 0 NOT NULL,
	"avg_latency_delta_ms" integer DEFAULT 0 NOT NULL,
	"cost_delta_microcents" integer DEFAULT 0 NOT NULL,
	"results_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "chk_eval_mode" CHECK ("eval_runs"."mode" IN ('live_gemini','byok_openai','byok_anthropic','byok_google','deterministic_replay')),
	CONSTRAINT "chk_eval_status" CHECK ("eval_runs"."status" IN ('queued','running','completed','failed')),
	CONSTRAINT "chk_eval_cases_total" CHECK ("eval_runs"."cases_total" > 0),
	CONSTRAINT "chk_eval_cases_passed_baseline" CHECK ("eval_runs"."cases_passed_baseline" >= 0),
	CONSTRAINT "chk_eval_cases_passed_candidate" CHECK ("eval_runs"."cases_passed_candidate" >= 0),
	CONSTRAINT "chk_eval_tenancy" CHECK (("eval_runs"."org_id" IS NOT NULL AND "eval_runs"."sandbox_id" IS NULL) OR ("eval_runs"."org_id" IS NULL AND "eval_runs"."sandbox_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "guardrail_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text,
	"sandbox_id" uuid,
	"semantic_cache_enabled" boolean DEFAULT true NOT NULL,
	"pii_redaction_enabled" boolean DEFAULT true NOT NULL,
	"loop_breaker_enabled" boolean DEFAULT true NOT NULL,
	"hitl_spend_threshold_cents" integer DEFAULT 50000 NOT NULL,
	"hitl_min_confidence_bps" integer DEFAULT 8200 NOT NULL,
	"sim_failure_mode" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_policy_spend_threshold" CHECK ("guardrail_policies"."hitl_spend_threshold_cents" >= 0),
	CONSTRAINT "chk_policy_min_confidence" CHECK ("guardrail_policies"."hitl_min_confidence_bps" BETWEEN 0 AND 10000),
	CONSTRAINT "chk_policy_tenancy" CHECK (("guardrail_policies"."org_id" IS NOT NULL AND "guardrail_policies"."sandbox_id" IS NULL) OR ("guardrail_policies"."org_id" IS NULL AND "guardrail_policies"."sandbox_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "hitl_checkpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigserial NOT NULL,
	"org_id" text,
	"sandbox_id" uuid,
	"trace_id" uuid NOT NULL,
	"span_id" uuid,
	"agent_name" text NOT NULL,
	"tool_name" text NOT NULL,
	"risk_reason" text NOT NULL,
	"irreversible" boolean DEFAULT true NOT NULL,
	"confidence_bps" integer NOT NULL,
	"estimated_impact_cents" integer DEFAULT 0 NOT NULL,
	"proposed_payload" jsonb NOT NULL,
	"edited_payload" jsonb,
	"state" text DEFAULT 'PENDING_APPROVAL' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"decided_by_user_id" text,
	"decided_by_label" text,
	"decision_note" text,
	"execution_result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "hitl_checkpoints_seq_unique" UNIQUE("seq"),
	CONSTRAINT "chk_hitl_confidence_bps" CHECK ("hitl_checkpoints"."confidence_bps" BETWEEN 0 AND 10000),
	CONSTRAINT "chk_hitl_impact_cents" CHECK ("hitl_checkpoints"."estimated_impact_cents" >= 0),
	CONSTRAINT "chk_hitl_state" CHECK ("hitl_checkpoints"."state" IN ('PENDING_APPROVAL','APPROVED','EDITED_APPROVED','REJECTED_RETRYING','COMPLETED','EXPIRED')),
	CONSTRAINT "chk_hitl_version" CHECK ("hitl_checkpoints"."version" >= 1),
	CONSTRAINT "chk_hitl_tenancy" CHECK (("hitl_checkpoints"."org_id" IS NOT NULL AND "hitl_checkpoints"."sandbox_id" IS NULL) OR ("hitl_checkpoints"."org_id" IS NULL AND "hitl_checkpoints"."sandbox_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "invitation" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"email" text NOT NULL,
	"role" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"inviter_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text DEFAULT 'viewer' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_member_role" CHECK ("member"."role" IN ('owner','admin','approver','viewer'))
);
--> statement-breakpoint
CREATE TABLE "org_billing_meters" (
	"org_id" text PRIMARY KEY NOT NULL,
	"plan_slug" text DEFAULT 'free' NOT NULL,
	"polar_customer_id" text,
	"polar_subscription_id" text,
	"subscription_status" text DEFAULT 'active' NOT NULL,
	"monthly_trace_limit" integer DEFAULT 10000 NOT NULL,
	"traces_used_period" integer DEFAULT 0 NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_billing_plan_slug" CHECK ("org_billing_meters"."plan_slug" IN ('free','pro','scale')),
	CONSTRAINT "chk_billing_subscription_status" CHECK ("org_billing_meters"."subscription_status" IN ('active','trialing','past_due','canceled')),
	CONSTRAINT "chk_billing_monthly_limit" CHECK ("org_billing_meters"."monthly_trace_limit" > 0),
	CONSTRAINT "chk_billing_traces_used" CHECK ("org_billing_meters"."traces_used_period" >= 0)
);
--> statement-breakpoint
CREATE TABLE "organization" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"metadata" text,
	CONSTRAINT "organization_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "rate_limit_buckets" (
	"key" text PRIMARY KEY NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"reset_at" timestamp with time zone NOT NULL,
	CONSTRAINT "chk_rate_limit_count" CHECK ("rate_limit_buckets"."count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sandbox_tenants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"write_count" integer DEFAULT 0 NOT NULL,
	"live_llm_calls" integer DEFAULT 0 NOT NULL,
	"sim_failure_mode" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "sandbox_tenants_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "chk_sandbox_write_count" CHECK ("sandbox_tenants"."write_count" >= 0 AND "sandbox_tenants"."write_count" <= 250),
	CONSTRAINT "chk_sandbox_live_llm_calls" CHECK ("sandbox_tenants"."live_llm_calls" >= 0 AND "sandbox_tenants"."live_llm_calls" <= 5)
);
--> statement-breakpoint
CREATE TABLE "sandbox_trace_overrides" (
	"sandbox_id" uuid NOT NULL,
	"trace_id" uuid NOT NULL,
	"starred" boolean,
	"reviewed" boolean,
	"deleted" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_sandbox_trace_overrides" PRIMARY KEY("sandbox_id","trace_id")
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	"active_organization_id" text,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "spans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trace_id" uuid NOT NULL,
	"parent_span_id" uuid,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"start_offset_ms" integer NOT NULL,
	"duration_ms" integer NOT NULL,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL,
	"cost_microcents" integer DEFAULT 0 NOT NULL,
	"attributes_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_spans_kind" CHECK ("spans"."kind" IN ('llm','tool','guardrail','retrieval','hitl')),
	CONSTRAINT "chk_spans_status" CHECK ("spans"."status" IN ('ok','error','pending_approval','blocked','cached')),
	CONSTRAINT "chk_spans_start_offset_ms" CHECK ("spans"."start_offset_ms" >= 0),
	CONSTRAINT "chk_spans_duration_ms" CHECK ("spans"."duration_ms" >= 0),
	CONSTRAINT "chk_spans_tokens_in" CHECK ("spans"."tokens_in" >= 0),
	CONSTRAINT "chk_spans_tokens_out" CHECK ("spans"."tokens_out" >= 0),
	CONSTRAINT "chk_spans_cost_microcents" CHECK ("spans"."cost_microcents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "traces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text,
	"sandbox_id" uuid,
	"is_fixture_base" boolean DEFAULT false NOT NULL,
	"external_trace_id" text NOT NULL,
	"idempotency_key" text,
	"service_name" text NOT NULL,
	"environment" text DEFAULT 'production' NOT NULL,
	"prompt_version" text DEFAULT 'v15' NOT NULL,
	"model" text NOT NULL,
	"provider" text NOT NULL,
	"status" text NOT NULL,
	"guardrail_hit" text,
	"latency_ms" integer NOT NULL,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL,
	"cost_microcents" integer DEFAULT 0 NOT NULL,
	"confidence_bps" integer DEFAULT 10000 NOT NULL,
	"starred" boolean DEFAULT false NOT NULL,
	"reviewed" boolean DEFAULT false NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_traces_environment" CHECK ("traces"."environment" IN ('production','staging','sandbox')),
	CONSTRAINT "chk_traces_provider" CHECK ("traces"."provider" IN ('google','openai','anthropic','deterministic','custom')),
	CONSTRAINT "chk_traces_status" CHECK ("traces"."status" IN ('ok','error','pending_approval','blocked','cached')),
	CONSTRAINT "chk_traces_guardrail_hit" CHECK ("traces"."guardrail_hit" IS NULL OR "traces"."guardrail_hit" IN ('pii_redacted','loop_broken','spend_gate','semantic_cache','hitl_pause')),
	CONSTRAINT "chk_traces_latency_ms" CHECK ("traces"."latency_ms" >= 0),
	CONSTRAINT "chk_traces_tokens_in" CHECK ("traces"."tokens_in" >= 0),
	CONSTRAINT "chk_traces_tokens_out" CHECK ("traces"."tokens_out" >= 0),
	CONSTRAINT "chk_traces_cost_microcents" CHECK ("traces"."cost_microcents" >= 0),
	CONSTRAINT "chk_traces_confidence_bps" CHECK ("traces"."confidence_bps" BETWEEN 0 AND 10000),
	CONSTRAINT "chk_traces_tenancy" CHECK (("traces"."is_fixture_base" = true AND "traces"."org_id" IS NULL AND "traces"."sandbox_id" IS NULL) OR ("traces"."is_fixture_base" = false AND (("traces"."org_id" IS NOT NULL AND "traces"."sandbox_id" IS NULL) OR ("traces"."org_id" IS NULL AND "traces"."sandbox_id" IS NOT NULL))))
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_runs" ADD CONSTRAINT "eval_runs_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_runs" ADD CONSTRAINT "eval_runs_sandbox_id_sandbox_tenants_id_fk" FOREIGN KEY ("sandbox_id") REFERENCES "public"."sandbox_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guardrail_policies" ADD CONSTRAINT "guardrail_policies_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guardrail_policies" ADD CONSTRAINT "guardrail_policies_sandbox_id_sandbox_tenants_id_fk" FOREIGN KEY ("sandbox_id") REFERENCES "public"."sandbox_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD CONSTRAINT "hitl_checkpoints_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD CONSTRAINT "hitl_checkpoints_sandbox_id_sandbox_tenants_id_fk" FOREIGN KEY ("sandbox_id") REFERENCES "public"."sandbox_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD CONSTRAINT "hitl_checkpoints_trace_id_traces_id_fk" FOREIGN KEY ("trace_id") REFERENCES "public"."traces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD CONSTRAINT "hitl_checkpoints_span_id_spans_id_fk" FOREIGN KEY ("span_id") REFERENCES "public"."spans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD CONSTRAINT "hitl_checkpoints_decided_by_user_id_user_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_inviter_id_user_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_billing_meters" ADD CONSTRAINT "org_billing_meters_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_trace_overrides" ADD CONSTRAINT "sandbox_trace_overrides_sandbox_id_sandbox_tenants_id_fk" FOREIGN KEY ("sandbox_id") REFERENCES "public"."sandbox_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_trace_overrides" ADD CONSTRAINT "sandbox_trace_overrides_trace_id_traces_id_fk" FOREIGN KEY ("trace_id") REFERENCES "public"."traces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spans" ADD CONSTRAINT "spans_trace_id_traces_id_fk" FOREIGN KEY ("trace_id") REFERENCES "public"."traces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spans" ADD CONSTRAINT "spans_parent_span_id_spans_id_fk" FOREIGN KEY ("parent_span_id") REFERENCES "public"."spans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "traces" ADD CONSTRAINT "traces_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "traces" ADD CONSTRAINT "traces_sandbox_id_sandbox_tenants_id_fk" FOREIGN KEY ("sandbox_id") REFERENCES "public"."sandbox_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_account_user_id" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "idx_apikey_config_id" ON "apikey" USING btree ("config_id");--> statement-breakpoint
CREATE INDEX "idx_apikey_reference_id" ON "apikey" USING btree ("reference_id");--> statement-breakpoint
CREATE INDEX "idx_apikey_key" ON "apikey" USING btree ("key");--> statement-breakpoint
CREATE INDEX "idx_webhook_org_received" ON "billing_webhook_events" USING btree ("org_id","received_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_eval_runs_tenant" ON "eval_runs" USING btree ("org_id","sandbox_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "uq_policy_org" ON "guardrail_policies" USING btree ("org_id") WHERE "guardrail_policies"."org_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_policy_sandbox" ON "guardrail_policies" USING btree ("sandbox_id") WHERE "guardrail_policies"."sandbox_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_hitl_org_state_seq" ON "hitl_checkpoints" USING btree ("org_id","state","seq" DESC NULLS LAST) WHERE "hitl_checkpoints"."org_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_hitl_sandbox_state_seq" ON "hitl_checkpoints" USING btree ("sandbox_id","state","seq" DESC NULLS LAST) WHERE "hitl_checkpoints"."sandbox_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_hitl_updated_seq" ON "hitl_checkpoints" USING btree ("updated_at" DESC NULLS LAST,"seq" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_hitl_trace_id" ON "hitl_checkpoints" USING btree ("trace_id");--> statement-breakpoint
CREATE INDEX "idx_invitation_org_id" ON "invitation" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "idx_invitation_email" ON "invitation" USING btree ("email");--> statement-breakpoint
CREATE INDEX "idx_member_org_id" ON "member" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "idx_member_user_id" ON "member" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_member_org_user" ON "member" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX "idx_rate_limit_reset_at" ON "rate_limit_buckets" USING btree ("reset_at");--> statement-breakpoint
CREATE INDEX "idx_sandbox_expires_at" ON "sandbox_tenants" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "idx_sandbox_overrides_trace" ON "sandbox_trace_overrides" USING btree ("trace_id");--> statement-breakpoint
CREATE INDEX "idx_session_user_id" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "idx_spans_trace_offset" ON "spans" USING btree ("trace_id","start_offset_ms");--> statement-breakpoint
CREATE INDEX "idx_spans_parent" ON "spans" USING btree ("parent_span_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_traces_fixture_ext" ON "traces" USING btree ("external_trace_id") WHERE "traces"."is_fixture_base" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_traces_org_ext" ON "traces" USING btree ("org_id","external_trace_id") WHERE "traces"."org_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_traces_sandbox_ext" ON "traces" USING btree ("sandbox_id","external_trace_id") WHERE "traces"."sandbox_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_traces_fixture_keyset" ON "traces" USING btree ("started_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "traces"."is_fixture_base" = true;--> statement-breakpoint
CREATE INDEX "idx_traces_org_keyset" ON "traces" USING btree ("org_id","started_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "traces"."org_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_traces_sandbox_keyset" ON "traces" USING btree ("sandbox_id","started_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "traces"."sandbox_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_traces_status_svc" ON "traces" USING btree ("status","service_name","started_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_traces_cost_desc" ON "traces" USING btree ("cost_microcents" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_traces_latency_desc" ON "traces" USING btree ("latency_ms" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_verification_identifier" ON "verification" USING btree ("identifier");