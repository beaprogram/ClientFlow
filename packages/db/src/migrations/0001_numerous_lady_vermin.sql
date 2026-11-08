ALTER TABLE "review_issues" ADD COLUMN "field" "field_name";--> statement-breakpoint
ALTER TABLE "review_issues" ADD COLUMN "details" jsonb DEFAULT '{}'::jsonb NOT NULL;