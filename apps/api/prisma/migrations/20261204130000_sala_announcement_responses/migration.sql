-- CreateTable
CREATE TABLE "sala_announcement_responses" (
    "announcement_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "participates" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "sala_announcement_responses_pkey" PRIMARY KEY ("announcement_id","person_id")
);

-- CreateIndex
CREATE INDEX "sala_announcement_responses_person_id_idx" ON "sala_announcement_responses"("person_id");

-- AddForeignKey
ALTER TABLE "sala_announcement_responses" ADD CONSTRAINT "sala_announcement_responses_announcement_id_fkey" FOREIGN KEY ("announcement_id") REFERENCES "sala_announcements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sala_announcement_responses" ADD CONSTRAINT "sala_announcement_responses_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

