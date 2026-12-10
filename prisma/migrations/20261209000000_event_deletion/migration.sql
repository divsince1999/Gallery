BEGIN;

ALTER TABLE "Event" ADD COLUMN "deletionRequestedAt" TIMESTAMP(3);

-- Keep existing upload, worker and public access guards closed while deleting.
ALTER TABLE "Event" ADD CONSTRAINT "Event_pending_deletion_restricted"
  CHECK ("deletionRequestedAt" IS NULL OR ("isBlocked" AND "status" = 'DRAFT'));

COMMIT;
