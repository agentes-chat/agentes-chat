ALTER TABLE "call_meetings" ADD COLUMN "people" jsonb;--> statement-breakpoint
ALTER TABLE "call_utterances" ADD COLUMN "speaker_name" text;--> statement-breakpoint
ALTER TABLE "organization_members" ADD COLUMN "meeting_name" text;