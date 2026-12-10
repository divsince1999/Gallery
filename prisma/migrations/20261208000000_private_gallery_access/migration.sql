BEGIN;

ALTER TABLE "Event"
  ADD COLUMN "galleryPasswordHash" TEXT,
  ADD COLUMN "galleryAccessRevision" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "GalleryPasswordAttempt" (
  "key" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL,
  "resetAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "GalleryPasswordAttempt_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "GalleryPasswordAttempt_resetAt_idx" ON "GalleryPasswordAttempt"("resetAt");

COMMIT;
