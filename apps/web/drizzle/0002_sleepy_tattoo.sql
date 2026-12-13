ALTER TABLE "guardrail_policies" ADD COLUMN IF NOT EXISTS "webhook_signing_secret" text;--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD COLUMN IF NOT EXISTS "callback_secret" text;