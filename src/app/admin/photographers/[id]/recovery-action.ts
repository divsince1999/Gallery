"use server";

import { AuthError, requireAdmin } from "@/lib/auth-guards";
import { issuePhotographerRecovery } from "@/lib/account-security";

export async function issueRecoveryAction(photographerId: string, reason: string, verified: boolean) {
  try {
    const admin = await requireAdmin();
    return await issuePhotographerRecovery(admin, photographerId, reason, verified === true);
  } catch (error) {
    if (error instanceof AuthError) return { error: "An active administrator sign-in is required." };
    return { error: "Couldn’t issue a recovery code. Try again; any replacement will invalidate the previous code." };
  }
}
