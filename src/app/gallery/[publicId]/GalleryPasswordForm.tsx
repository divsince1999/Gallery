"use client";

import { useState, type FormEvent } from "react";
import { Eye, EyeOff, LockKeyhole } from "lucide-react";

type StudioBranding = { studioName: string; primaryColor: string; accentColor: string | null };

export default function GalleryPasswordForm({ publicId, brand }: { publicId: string; brand: StudioBranding | null }) {
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const password = new FormData(event.currentTarget).get("password");
    setPending(true);
    setError("");
    try {
      const response = await fetch(`/api/gallery/${publicId}/access`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
        cache: "no-store",
      });
      if (response.ok) {
        window.location.replace(`/gallery/${publicId}`);
        return;
      }
      const result: { error?: string } = await response.json();
      setError(result.error || "Couldn’t unlock the gallery. Please try again.");
    } catch {
      setError("Couldn’t unlock the gallery. Check your connection and try again.");
    }
    setPending(false);
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-neutral-950 px-5 py-10 text-neutral-100">
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-neutral-800 bg-neutral-900">
        <div className="flex h-1.5 justify-end" style={{ backgroundColor: brand?.primaryColor || "#334155" }}>
          {brand?.accentColor && <span className="w-1/4" style={{ backgroundColor: brand.accentColor }} />}
        </div>
        <div className="p-5 sm:p-8">
          <div className="flex items-center gap-2 text-sm font-medium text-neutral-300">
            <LockKeyhole className="size-4 shrink-0" aria-hidden="true" />
            <span className="[overflow-wrap:anywhere]">{brand?.studioName || "Studio Gallery"}</span>
          </div>
          <h1 className="mt-3 text-2xl font-semibold">This gallery is password protected</h1>
          <p className="mt-2 text-sm text-neutral-300">Enter the password your photographer sent you. You don’t need an account.</p>
          <form method="post" action={`/api/gallery/${publicId}/access`} onSubmit={unlock} className="mt-6 space-y-4">
            <div>
              <label htmlFor="gallery-password" className="block text-sm font-medium">Gallery password</label>
              <div className="mt-1 flex items-center gap-1 rounded-lg border border-neutral-600 bg-neutral-950 focus-within:ring-2 focus-within:ring-neutral-300">
                <input id="gallery-password" name="password" type={visible ? "text" : "password"} required maxLength={72}
                  autoComplete="current-password" autoCapitalize="none" spellCheck={false}
                  aria-describedby={error ? "gallery-password-error" : undefined}
                  className="min-h-11 min-w-0 flex-1 bg-transparent px-3 text-white outline-none" />
                <button type="button" onClick={() => setVisible(!visible)} aria-label={visible ? "Hide password" : "Show password"}
                  className="grid size-11 shrink-0 place-items-center rounded-lg text-neutral-300 hover:text-white">
                  {visible ? <EyeOff className="size-5" aria-hidden="true" /> : <Eye className="size-5" aria-hidden="true" />}
                </button>
              </div>
            </div>
            {error && <p id="gallery-password-error" role="alert" className="text-sm text-rose-300">{error}</p>}
            <button type="submit" disabled={pending} className="min-h-11 w-full rounded-lg bg-neutral-100 px-4 font-semibold text-neutral-950 hover:bg-white disabled:opacity-60">
              {pending ? "Unlocking…" : "Unlock gallery"}
            </button>
          </form>
          <p className="mt-4 text-sm text-neutral-400">Need the password? Ask your photographer.</p>
        </div>
      </div>
    </main>
  );
}
