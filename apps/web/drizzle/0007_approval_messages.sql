CREATE TABLE "hitl_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"checkpoint_id" uuid NOT NULL,
	"event" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"last_error" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_hitl_delivery_event" CHECK ("hitl_deliveries"."event" IN ('decided','expired')),
	CONSTRAINT "chk_hitl_delivery_status" CHECK ("hitl_deliveries"."status" IN ('pending','delivered','failed','blocked')),
	CONSTRAINT "chk_hitl_delivery_attempts" CHECK ("hitl_deliveries"."attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "hitl_deliveries" ADD CONSTRAINT "hitl_deliveries_checkpoint_id_hitl_checkpoints_id_fk" FOREIGN KEY ("checkpoint_id") REFERENCES "public"."hitl_checkpoints"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_hitl_delivery_event" ON "hitl_deliveries" USING btree ("checkpoint_id","event");--> statement-breakpoint
CREATE INDEX "idx_hitl_delivery_due" ON "hitl_deliveries" USING btree ("next_attempt_at") WHERE "hitl_deliveries"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "idx_hitl_overdue" ON "hitl_checkpoints" USING btree ("expires_at") WHERE "hitl_checkpoints"."state" = 'PENDING_APPROVAL' AND "hitl_checkpoints"."expires_at" IS NOT NULL;