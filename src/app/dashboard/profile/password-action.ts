"use server";

import { requireActivePhotographer, AuthError } from "@/lib/auth-guards";
import { changeOwnPassword } from "@/lib/account-security";

export async function changePasswordAction(form: FormData) {
  try {
    const account = await requireActivePhotographer();
    return await changeOwnPassword(account, form.get("currentPassword"), form.get("newPassword"), form.get("confirmPassword"));
  } catch (error) {
    if (error instanceof AuthError) return { error: "An active sign-in is required to change your password." };
    return { error: "Couldn’t change your password. If this continues, sign in again or ask an administrator for help." };
  }
}
