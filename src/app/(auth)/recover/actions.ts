"use server";

import { redeemPhotographerRecovery } from "@/lib/account-security";

export async function redeemRecoveryAction(form: FormData) {
  try {
    return await redeemPhotographerRecovery(form.get("code"), form.get("newPassword"), form.get("confirmPassword"));
  } catch {
    return { error: "Couldn’t complete recovery. Try again or return to the administrator who issued the code." };
  }
}
