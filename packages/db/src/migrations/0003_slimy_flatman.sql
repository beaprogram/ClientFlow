ALTER TABLE "processing_jobs" ADD COLUMN "receive_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "processing_jobs" ADD COLUMN "visible_at" timestamp with time zone;