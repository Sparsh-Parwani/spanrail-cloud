ALTER TABLE "hitl_checkpoints" ALTER COLUMN "confidence_bps" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ALTER COLUMN "estimated_impact_cents" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ALTER COLUMN "estimated_impact_cents" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "traces" ALTER COLUMN "confidence_bps" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "traces" ALTER COLUMN "confidence_bps" DROP NOT NULL;