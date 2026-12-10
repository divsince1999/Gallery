import Link from "next/link";
import { PILOT_SIGNUP_CLOSED, publicPhotographerSignupEnabled } from "@/lib/photographer-pilot";
import SignupForm from "./SignupForm";

export default function SignupPage() {
  if (publicPhotographerSignupEnabled()) return <SignupForm />;

  return (
    <main className="grid min-h-dvh place-items-center bg-gray-50 px-4 py-8">
      <div className="w-full max-w-md space-y-4 rounded-lg bg-white p-6 shadow sm:p-8">
        <Link href="/" className="text-sm font-medium text-blue-700 hover:underline">Back to Gallery</Link>
        <h1 className="text-2xl font-bold text-gray-900">Photographer pilot access</h1>
        <p className="text-sm text-gray-700">{PILOT_SIGNUP_CLOSED}</p>
        <p className="text-sm text-gray-700">If you already have an account, you can sign in as usual.</p>
        <Link href="/login" className="inline-flex rounded-md bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700">Log in</Link>
      </div>
    </main>
  );
}
