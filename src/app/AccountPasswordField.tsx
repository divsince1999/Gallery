"use client";

import { useId, useState } from "react";
import { Eye, EyeOff } from "lucide-react";

export default function AccountPasswordField({ label, name, autoComplete, minLength, maxLength = 72, help }: {
  label: string;
  name: string;
  autoComplete: "current-password" | "new-password" | "off";
  minLength?: number;
  maxLength?: number;
  help?: string;
}) {
  const id = useId();
  const [visible, setVisible] = useState(false);

  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-gray-900">{label}</label>
      <div className="mt-1 flex rounded-md border border-gray-300 bg-white focus-within:ring-2 focus-within:ring-blue-600">
        <input id={id} name={name} type={visible ? "text" : "password"} required minLength={minLength} maxLength={maxLength}
          autoComplete={autoComplete} autoCapitalize="none" spellCheck={false} aria-describedby={help ? `${id}-help` : undefined}
          className="min-h-11 min-w-0 flex-1 rounded-l-md px-3 text-sm text-gray-900 outline-none" />
        <button type="button" onClick={() => setVisible(!visible)} aria-label={`${visible ? "Hide" : "Show"} ${label.toLowerCase()}`}
          className="grid size-11 shrink-0 place-items-center rounded-md text-gray-700 hover:bg-gray-100">
          {visible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
        </button>
      </div>
      {help && <p id={`${id}-help`} className="mt-1 text-xs text-gray-600">{help}</p>}
    </div>
  );
}
