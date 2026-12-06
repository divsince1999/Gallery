BEGIN;

-- 1. Pre-Migration Data Validation: explicitly detect NULL or invalid Event.status values
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "Event"
    WHERE "status" IS NULL OR "status" NOT IN ('DRAFT', 'PUBLISHED')
  ) THEN
    RAISE EXCEPTION 'Pre-migration assertion failed: NULL or invalid Event.status values found in database';
  END IF;
END $$;

-- 2. Add authorization and suspension columns to Photographer
ALTER TABLE "Photographer"
  ADD COLUMN "role" TEXT NOT NULL DEFAULT 'PHOTOGRAPHER',
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN "suspendedAt" TIMESTAMP(3),
  ADD COLUMN "suspensionReason" TEXT;

-- 3. Add administrative blocking columns to Event
ALTER TABLE "Event"
  ADD COLUMN "isBlocked" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "blockedAt" TIMESTAMP(3),
  ADD COLUMN "blockedReason" TEXT;

-- 4. Add processing lease column to Photo
ALTER TABLE "Photo"
  ADD COLUMN "processingLeaseExpiresAt" TIMESTAMP(3);

-- 5. Add PostgreSQL CHECK constraints
ALTER TABLE "Photographer"
  ADD CONSTRAINT "Photographer_role_check"
  CHECK ("role" IN ('PHOTOGRAPHER', 'ADMIN'));

ALTER TABLE "Photographer"
  ADD CONSTRAINT "Photographer_status_check"
  CHECK ("status" IN ('ACTIVE', 'SUSPENDED'));

ALTER TABLE "Event"
  ADD CONSTRAINT "Event_status_check"
  CHECK ("status" IN ('DRAFT', 'PUBLISHED'));

-- 6. Create append-only AuditLog table (no foreign keys to preserve history on user deletion)
CREATE TABLE "AuditLog" (
  "id" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "actorEmail" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "targetType" TEXT NOT NULL,
  "targetId" TEXT NOT NULL,
  "reason" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AuditLog_targetType_check" CHECK ("targetType" IN ('PHOTOGRAPHER', 'EVENT'))
);

-- 7. Create indexes (aligned 1-to-1 with prisma/schema.prisma and verified via preflight inspection)
CREATE INDEX IF NOT EXISTS "Photographer_role_idx" ON "Photographer"("role");
CREATE INDEX IF NOT EXISTS "Photographer_status_idx" ON "Photographer"("status");
CREATE INDEX IF NOT EXISTS "Event_isBlocked_idx" ON "Event"("isBlocked");
CREATE INDEX IF NOT EXISTS "Photo_eventId_status_createdAt_idx" ON "Photo"("eventId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "Photo_status_processingLeaseExpiresAt_idx" ON "Photo"("status", "processingLeaseExpiresAt");
CREATE INDEX IF NOT EXISTS "AuditLog_targetType_targetId_idx" ON "AuditLog"("targetType", "targetId");
CREATE INDEX IF NOT EXISTS "AuditLog_actorId_idx" ON "AuditLog"("actorId");
CREATE INDEX IF NOT EXISTS "AuditLog_action_idx" ON "AuditLog"("action");
CREATE INDEX IF NOT EXISTS "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

COMMIT;
