"use client";

import { signOut } from "next-auth/react";
import { useState, type FormEvent } from "react";
import AccountPasswordField from "@/app/AccountPasswordField";
import { changePasswordAction } from "./password-action";

export default function PasswordChangeForm() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const result = await changePasswordAction(form);
      if (result.success) {
        const loginUrl = "/login?password=changed";
        await signOut({ callbackUrl: loginUrl }).catch(() => {
            window.location.replace(loginUrl);
        });
        return;
      }
      setError(result.error || "Couldn’t change your password.");
    } catch {
      setError("Couldn’t change your password. Check your connection and try again.");
    }
    setPending(false);
  }

  return (
    <section aria-labelledby="change-password-title" className="max-w-2xl rounded-lg border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
      <h2 id="change-password-title" className="text-xl font-semibold text-gray-900">Change account password</h2>
      <p className="mt-1 text-sm text-gray-600">This signs you out of all devices. It does not change any client gallery passwords.</p>
      <form method="post" onSubmit={submit} className="mt-4 space-y-4">
        <AccountPasswordField label="Current password" name="currentPassword" autoComplete="current-password" />
        <AccountPasswordField label="New password" name="newPassword" autoComplete="new-password" minLength={12} help="At least 12 characters, up to 72 UTF-8 bytes." />
        <AccountPasswordField label="Confirm new password" name="confirmPassword" autoComplete="new-password" minLength={12} />
        {error && <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        <button type="submit" disabled={pending} className="rounded-md bg-blue-600 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-60">
          {pending ? "Changing password…" : "Change password"}
        </button>
      </form>
    </section>
  );
}
