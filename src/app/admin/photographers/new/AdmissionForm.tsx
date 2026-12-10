"use client";

import { useActionState } from "react";
import { admitPhotographer } from "./actions";

const inputClass = "mt-1 block w-full rounded-md border border-gray-300 px-3 py-2.5 text-sm text-gray-900";

export default function AdmissionForm() {
  const [state, action, pending] = useActionState(admitPhotographer, null);
  return (
    <form action={action} className="space-y-4 rounded-lg border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
      <div>
        <label htmlFor="name" className="text-sm font-medium text-gray-900">Photographer name</label>
        <input id="name" name="name" autoComplete="off" required maxLength={100} className={inputClass} />
      </div>
      <div>
        <label htmlFor="email" className="text-sm font-medium text-gray-900">Verified email address</label>
        <input id="email" name="email" type="email" autoComplete="off" required maxLength={254} className={inputClass} />
      </div>
      <div>
        <label htmlFor="password" className="text-sm font-medium text-gray-900">Initial password</label>
        <input id="password" name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={72}
          aria-describedby="initial-password-help" className={inputClass} />
        <p id="initial-password-help" className="mt-1 text-sm text-gray-600">Use a unique password of at least 12 characters. Share it through a trusted channel; it won’t be shown again.</p>
      </div>
      {state?.error && <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800">{state.error}</p>}
      <button type="submit" disabled={pending} className="rounded-md bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60">
        {pending ? "Admitting…" : "Admit photographer"}
      </button>
    </form>
  );
}
