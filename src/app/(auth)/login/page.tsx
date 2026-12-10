"use client";

import { useState, useEffect } from "react";
import { signIn } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";

import { Suspense } from "react";

function LoginContent() {
  const searchParams = useSearchParams();
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const registered = searchParams.get("registered");
  const passwordResult = searchParams.get("password");

  // History trap: prevent back navigation to protected dashboard routes after logout.
  // Push a new state on mount so the user can't go back, and re-push on every popstate.
  useEffect(() => {
    window.history.pushState(null, "", window.location.href);
    const handlePopState = () => {
      window.history.pushState(null, "", window.location.href);
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting) return;
    const formData = new FormData(e.currentTarget);
    const email = formData.get("email") as string;
    const password = formData.get("password") as string;

    setIsSubmitting(true);
    setError("");
    try {
      const res = await signIn("credentials", { redirect: false, email, password });
      if (!res) throw new Error("Empty sign-in response");
      if (res.error) {
        setError("Invalid email or password");
        return;
      }
      // The dashboard may have redirected before sign-in. Read the new session
      // on a fresh request rather than reusing that unauthenticated navigation.
      window.location.replace("/dashboard");
    } catch {
      setError("Couldn’t sign in. Check your connection and try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50">
      <div className="max-w-md w-full space-y-8 p-8 bg-white shadow rounded-lg">
        <div>
          <Link href="/" className="text-sm font-medium text-blue-700 hover:underline">Back to Gallery</Link>
          <h1 className="mt-6 text-center text-3xl font-extrabold text-gray-900">
            Log in to your account
          </h1>
        </div>
        <form className="mt-8 space-y-6" method="post" onSubmit={handleSubmit}>
          {(passwordResult === "changed" || passwordResult === "recovered") && (
            <div role="status" className="rounded bg-green-50 p-2 text-sm text-green-800">
              Password updated. Sign in with your new password.{passwordResult === "recovered" && " If your account was suspended, it is still suspended."}
            </div>
          )}
          {registered && (
            <div role="status" className="text-green-800 text-sm text-center bg-green-50 p-2 rounded">
              Registration successful! Please log in.
            </div>
          )}
          <div className="rounded-md shadow-sm -space-y-px">
            <div>
              <label htmlFor="email-address" className="sr-only">Email address</label>
              <input
                id="email-address"
                name="email"
                type="email"
                autoComplete="email"
                required
                className="appearance-none rounded-none relative block w-full px-3 py-2 border border-gray-300 placeholder-gray-500 text-gray-900 rounded-t-md focus:outline-none focus:ring-blue-500 focus:border-blue-500 focus:z-10 sm:text-sm"
                placeholder="Email address"
              />
            </div>
            <div>
              <label htmlFor="password" className="sr-only">Password</label>
              <input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                className="appearance-none rounded-none relative block w-full px-3 py-2 border border-gray-300 placeholder-gray-500 text-gray-900 rounded-b-md focus:outline-none focus:ring-blue-500 focus:border-blue-500 focus:z-10 sm:text-sm"
                placeholder="Password"
              />
            </div>
          </div>

          {error && <div role="alert" className="text-red-700 text-sm text-center">{error}</div>}

          <div>
            <button
              type="submit"
              disabled={isSubmitting}
              className="group relative w-full flex justify-center py-2 px-4 border border-transparent text-sm font-medium rounded-md text-white bg-blue-600 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-60"
            >
              {isSubmitting ? "Signing in…" : "Sign in"}
            </button>
          </div>
          
          <div className="flex flex-wrap justify-center gap-x-4 gap-y-2 text-center text-sm">
            <Link href="/signup" className="font-medium text-blue-600 hover:text-blue-500">
              Photographer account access
            </Link>
            <Link href="/recover" className="font-medium text-blue-600 hover:text-blue-500">Have a recovery code?</Link>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center bg-gray-50">Loading...</div>}>
      <LoginContent />
    </Suspense>
  );
}
