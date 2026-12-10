import type { Metadata } from "next";
import Link from "next/link";
import RecoveryForm from "./RecoveryForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Account recovery | Gallery", robots: { index: false, follow: false, noarchive: true } };

export default function RecoverPage() {
  return (
    <main className="grid min-h-dvh place-items-center bg-gray-50 px-4 py-8">
      <section className="w-full max-w-md rounded-lg bg-white p-6 shadow sm:p-8" aria-labelledby="recover-title">
        <Link href="/login" className="text-sm font-medium text-blue-700 hover:underline">Back to sign in</Link>
        <h1 id="recover-title" className="mt-4 text-2xl font-bold text-gray-900">Recover your photographer account</h1>
        <p className="mt-2 text-sm leading-relaxed text-gray-700">Enter the one-time code a Gallery administrator gave you through a verified private channel. This page cannot request a code or reset a client gallery password.</p>
        <RecoveryForm />
      </section>
    </main>
  );
}
