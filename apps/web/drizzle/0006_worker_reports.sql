ALTER TABLE "hitl_checkpoints" ADD COLUMN "worker_status" text;--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD COLUMN "worker_trace_id" uuid;--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD COLUMN "worker_reported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD CONSTRAINT "hitl_checkpoints_worker_trace_id_traces_id_fk" FOREIGN KEY ("worker_trace_id") REFERENCES "public"."traces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_hitl_worker_trace_id" ON "hitl_checkpoints" USING btree ("worker_trace_id");--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD CONSTRAINT "chk_hitl_worker_status" CHECK ("hitl_checkpoints"."worker_status" IS NULL OR "hitl_checkpoints"."worker_status" IN ('succeeded','failed'));