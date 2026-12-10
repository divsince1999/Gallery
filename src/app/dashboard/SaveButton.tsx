"use client";

import { useFormStatus } from "react-dom";

export default function SaveButton({ label, pendingLabel }: { label: string; pendingLabel: string }) {
  const { pending } = useFormStatus();

  return (
    <button type="submit" disabled={pending}
      className="rounded-md bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60">
      {pending ? pendingLabel : label}
    </button>
  );
}
