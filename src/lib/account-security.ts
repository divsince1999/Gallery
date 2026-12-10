import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import type { AuthenticatedAccount } from "./auth-guards";
import { ACCOUNT_PASSWORD_COST, ACCOUNT_PASSWORD_HELP, fitsBcrypt, validNewAccountPassword } from "./account-password-policy";
import { RECOVERY_MINUTES, recoveryReasons } from "./account-recovery-policy";

const invalidRecovery = "This recovery code is invalid, expired or already used.";
const transaction = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 5_000, timeout: 15_000 };
const recoveryDigest = (code: string) => createHash("sha256").update(code, "utf8").digest("hex");
type Account = Pick<AuthenticatedAccount, "id" | "role" | "sessionRevision">;

function passwordError(password: unknown, confirmation: unknown) {
  if (!validNewAccountPassword(password)) return ACCOUNT_PASSWORD_HELP;
  if (password !== confirmation) return "The new passwords don’t match.";
  return null;
}

export async function changeOwnPassword(account: Account, currentPassword: unknown, password: unknown, confirmation: unknown) {
  const validation = passwordError(password, confirmation);
  if (validation) return { error: validation };
  if (!fitsBcrypt(currentPassword)) return { error: "Enter your current password. If it was longer than 72 bytes, use administrator-assisted recovery." };
  if (currentPassword === password) return { error: "Choose a different new password." };

  const where = { id: account.id, role: account.role, status: "ACTIVE", sessionRevision: account.sessionRevision };
  const existing = await prisma.photographer.findFirst({ where, select: { passwordHash: true } });
  if (!existing || !await bcrypt.compare(currentPassword, existing.passwordHash)) return { error: "The current password is incorrect or your session is no longer active." };

  const passwordHash = await bcrypt.hash(password as string, ACCOUNT_PASSWORD_COST);
  // Bind the update to the same password, active role and session snapshot. A
  // concurrent recovery, password change or suspension can win, but not both.
  const result = await prisma.photographer.updateMany({ where: { ...where, passwordHash: existing.passwordHash }, data: {
    passwordHash, sessionRevision: { increment: 1 }, recoveryHash: null, recoveryExpiresAt: null,
  } });
  return result.count === 1 ? { success: true } as const : { error: "The account changed while you were working. Sign in and try again." };
}

export async function issuePhotographerRecovery(actor: Account, targetId: string, reasonValue: unknown, verified: boolean) {
  const reason = recoveryReasons.find(candidate => candidate.value === reasonValue);
  if (!verified || !reason) return { error: "Confirm the photographer’s identity and choose a recovery reason." };
  if (actor.role !== "ADMIN" || actor.id === targetId || typeof targetId !== "string" ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(targetId)) {
    return { error: "Recovery is only available for photographer accounts." };
  }

  const code = `gr1_${randomBytes(32).toString("base64url")}`;
  const hash = recoveryDigest(code);
  const expires = await prisma.$transaction(async (tx) => {
    // Share the admin-service hierarchy, then lock both account rows in order.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin_role_membership_lock'))`;
    const accounts = await tx.$queryRaw<Array<{ id: string; role: string; status: string; email: string; sessionRevision: number }>>`
      SELECT "id", "role", "status", "email", "sessionRevision" FROM "Photographer"
      WHERE "id" IN (${actor.id}, ${targetId}) ORDER BY "id" FOR UPDATE
    `;
    const admin = accounts.find(row => row.id === actor.id);
    const target = accounts.find(row => row.id === targetId);
    if (admin?.role !== "ADMIN" || admin.status !== "ACTIVE" || admin.sessionRevision !== actor.sessionRevision ||
        target?.role !== "PHOTOGRAPHER") return null;

    const [updated] = await tx.$queryRaw<Array<{ recoveryExpiresAt: Date }>>`
      UPDATE "Photographer" SET "recoveryHash" = ${hash},
        "recoveryExpiresAt" = (clock_timestamp() AT TIME ZONE 'UTC') + make_interval(mins => ${RECOVERY_MINUTES}::integer),
        "sessionRevision" = "sessionRevision" + 1, "updatedAt" = clock_timestamp() AT TIME ZONE 'UTC'
      WHERE "id" = ${targetId} RETURNING "recoveryExpiresAt"
    `;
    await tx.auditLog.create({ data: { actorId: admin.id, actorEmail: admin.email, targetId,
      targetType: "PHOTOGRAPHER", action: "PHOTOGRAPHER_RECOVERY_ISSUED", reason: reason.label,
      metadata: { validForMinutes: RECOVERY_MINUTES, sessionsRevoked: true, identityConfirmed: true },
    }, select: { id: true } });
    return updated.recoveryExpiresAt;
  }, transaction);
  if (!expires) return { error: "Only an active administrator can issue recovery for a photographer account." };
  return { code, expiresAt: expires.toISOString() };
}

export async function redeemPhotographerRecovery(code: unknown, password: unknown, confirmation: unknown) {
  if (typeof code !== "string" || code.length !== 47 || !/^gr1_[A-Za-z0-9_-]{43}$/.test(code)) return { error: invalidRecovery };
  const validation = passwordError(password, confirmation);
  if (validation) return { error: validation };

  const hash = recoveryDigest(code);
  // Do not run bcrypt for guessed, expired or already consumed codes.
  const [target] = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Photographer" WHERE "recoveryHash" = ${hash} AND "role" = 'PHOTOGRAPHER'
      AND "recoveryExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
  `;
  if (!target) return { error: invalidRecovery };
  const passwordHash = await bcrypt.hash(password as string, ACCOUNT_PASSWORD_COST);

  const updated = await prisma.$transaction(async tx => {
    // PostgreSQL rechecks this predicate after obtaining the row lock; a
    // concurrent redemption or replacement makes the losing code invalid.
    const [winner] = await tx.$queryRaw<Array<{ id: string; email: string }>>`
      UPDATE "Photographer" SET "passwordHash" = ${passwordHash}, "sessionRevision" = "sessionRevision" + 1,
        "recoveryHash" = NULL, "recoveryExpiresAt" = NULL, "updatedAt" = clock_timestamp() AT TIME ZONE 'UTC'
      WHERE "id" = ${target.id} AND "recoveryHash" = ${hash} AND "role" = 'PHOTOGRAPHER'
        AND "recoveryExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
      RETURNING "id", "email"
    `;
    if (!winner) return false;
    await tx.auditLog.create({ data: { actorId: winner.id, actorEmail: winner.email, targetId: winner.id,
      targetType: "PHOTOGRAPHER", action: "PHOTOGRAPHER_RECOVERY_COMPLETED",
      metadata: { sessionsRevoked: true },
    }, select: { id: true } });
    return true;
  }, transaction);
  return updated ? { success: true } as const : { error: invalidRecovery };
}
