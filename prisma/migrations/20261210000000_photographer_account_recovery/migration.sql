BEGIN;

ALTER TABLE "Photographer"
  ADD COLUMN "sessionRevision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "recoveryHash" TEXT,
  ADD COLUMN "recoveryExpiresAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "Photographer_recoveryHash_key" ON "Photographer" ("recoveryHash");

COMMIT;
