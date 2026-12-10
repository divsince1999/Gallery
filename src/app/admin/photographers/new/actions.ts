"use server";

import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { AuthError, requireAdmin } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { ACCOUNT_PASSWORD_COST, ACCOUNT_PASSWORD_HELP, validNewAccountPassword } from "@/lib/account-password-policy";

type AdmissionState = { error: string } | null;
const forbidden = "Only an active administrator can admit pilot photographers.";

export async function admitPhotographer(_previous: AdmissionState, form: FormData): Promise<AdmissionState> {
  let admittedId: string;
  try {
    const administrator = await requireAdmin();
    const name = form.get("name");
    const email = form.get("email");
    const password = form.get("password");
    const address = typeof email === "string" ? email.trim().toLowerCase() : "";
    if (typeof name !== "string" || !name.trim() || name.trim().length > 100) {
      return { error: "Enter a name of up to 100 characters." };
    }
    if (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      return { error: "Enter a valid email address." };
    }
    if (!validNewAccountPassword(password)) {
      return { error: ACCOUNT_PASSWORD_HELP };
    }

    const passwordHash = await bcrypt.hash(password, ACCOUNT_PASSWORD_COST);
    const admitted = await prisma.$transaction(async (tx) => {
      const [actor] = await tx.$queryRaw<Array<{ role: string; status: string; email: string; sessionRevision: number }>>`
        SELECT "role", "status", "email", "sessionRevision" FROM "Photographer" WHERE "id" = ${administrator.id} FOR UPDATE
      `;
      if (actor?.role !== "ADMIN" || actor.status !== "ACTIVE" || actor.sessionRevision !== administrator.sessionRevision) return null;

      const existing = await tx.photographer.findFirst({
        where: { email: { equals: address, mode: "insensitive" } }, select: { id: true },
      });
      if (existing) return { error: "This email already has an account. No existing credentials or status were changed." };

      const result = await tx.photographer.create({
        data: { email: address, name: name.trim(), passwordHash, role: "PHOTOGRAPHER", status: "ACTIVE" },
        select: { id: true },
      });
      await tx.auditLog.create({
        data: {
          actorId: administrator.id, actorEmail: actor.email, action: "PHOTOGRAPHER_PROVISIONED",
          targetType: "PHOTOGRAPHER", targetId: result.id, reason: "Controlled pilot admission",
          metadata: { role: "PHOTOGRAPHER", status: "ACTIVE" },
        },
        select: { id: true },
      });
      return result;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 5_000, timeout: 15_000 });
    if (!admitted) return { error: forbidden };
    if ("error" in admitted) return { error: admitted.error ?? "Couldn’t admit the photographer." };
    admittedId = admitted.id;
  } catch (error) {
    if (error instanceof AuthError) return { error: forbidden };
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { error: "This email already has an account. No existing credentials or status were changed." };
    }
    // Do not log Prisma inputs or return credential details.
    return { error: "Couldn’t admit the photographer. Please try again." };
  }

  revalidatePath("/admin");
  revalidatePath("/admin/photographers");
  revalidatePath("/admin/audit-logs");
  redirect(`/admin/photographers/${admittedId}?admitted=1`);
}
