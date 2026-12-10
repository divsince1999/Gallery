"use client";

import { useState, type FormEvent } from "react";
import AccountPasswordField from "@/app/AccountPasswordField";
import { redeemRecoveryAction } from "./actions";

export default function RecoveryForm() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const result = await redeemRecoveryAction(form);
      if (result.success) {
        window.location.replace("/login?password=recovered");
        return;
      }
      setError(result.error || "Couldn’t complete recovery.");
    } catch {
      setError("Couldn’t confirm recovery. If the code is no longer valid, check with the administrator who issued it.");
    }
    setPending(false);
  }

  return (
    <form method="post" className="mt-5 space-y-4" onSubmit={submit}>
      <AccountPasswordField name="code" label="Recovery code" autoComplete="off" minLength={47} maxLength={47} />
      <AccountPasswordField name="newPassword" label="New password" autoComplete="new-password" minLength={12} help="At least 12 characters, up to 72 UTF-8 bytes." />
      <AccountPasswordField name="confirmPassword" label="Confirm new password" autoComplete="new-password" minLength={12} />
      {error && <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      <button type="submit" disabled={pending} className="rounded-md bg-blue-600 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-60">
        {pending ? "Resetting password…" : "Set new password"}
      </button>
    </form>
  );
}
