CREATE TABLE "jev_providers" (
	"name" text PRIMARY KEY NOT NULL,
	"base_url" text NOT NULL,
	"model" text NOT NULL,
	"ciphertext" text,
	"wrapped_data_key" text,
	"kek_id" text,
	"key_hint" text,
	"active" boolean DEFAULT false NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jev_providers_sealed_key" CHECK (("jev_providers"."ciphertext" is null and "jev_providers"."wrapped_data_key" is null and "jev_providers"."kek_id" is null and "jev_providers"."key_hint" is null)
         or ("jev_providers"."ciphertext" is not null and "jev_providers"."wrapped_data_key" is not null and "jev_providers"."kek_id" is not null and "jev_providers"."key_hint" is not null)),
	CONSTRAINT "jev_providers_base_url" CHECK ("jev_providers"."base_url" ~ '^https?://[^/]+(/.*)?$')
);
--> statement-breakpoint
ALTER TABLE "jev_providers" ADD CONSTRAINT "jev_providers_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;