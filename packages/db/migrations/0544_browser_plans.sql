-- deploy-safe: the previous version inserts with ON CONFLICT DO NOTHING on no column in particular. Without the constraint it only places a command where it would have said the browser is busy.
ALTER TABLE "browser_device_calls" DROP CONSTRAINT "browser_device_calls_deviceId_unique";--> statement-breakpoint
ALTER TABLE "browser_devices" ADD COLUMN "protocol" smallint DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE INDEX "browser_device_calls_device_id_index" ON "browser_device_calls" USING btree ("device_id");