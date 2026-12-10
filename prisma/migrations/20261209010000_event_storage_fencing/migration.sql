BEGIN;

ALTER TABLE "Event"
  ADD COLUMN "fencedStorageWrites" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "deletionFenceCursor" TEXT;

COMMIT;
