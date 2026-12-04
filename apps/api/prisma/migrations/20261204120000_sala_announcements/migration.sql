-- CreateTable
CREATE TABLE "sala_announcements" (
    "id" UUID NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "description" VARCHAR(2000) NOT NULL,
    "event_date" DATE,
    "event_time" TIME(0),
    "expires_on" DATE NOT NULL,
    "requires_participation" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "withdrawn_at" TIMESTAMPTZ(6),

    CONSTRAINT "sala_announcements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sala_announcements_created_by_id_idx" ON "sala_announcements"("created_by_id");

-- AddForeignKey
ALTER TABLE "sala_announcements" ADD CONSTRAINT "sala_announcements_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "internal_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Enforce that an event time always has a calendar date.
ALTER TABLE "sala_announcements" ADD CONSTRAINT "sala_announcements_event_time_requires_date"
    CHECK ("event_time" IS NULL OR "event_date" IS NOT NULL);
