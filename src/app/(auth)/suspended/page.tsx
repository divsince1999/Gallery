import { requireAuthenticatedUser } from "@/lib/auth-guards";
import { redirect } from "next/navigation";
import LogoutButton from "./LogoutButton";
import { AlertOctagon } from "lucide-react";

export default async function SuspendedPage() {
  let account;
  try {
    account = await requireAuthenticatedUser();
  } catch {
    redirect("/login");
  }

  // If the account has been reactivated in the database, automatically redirect to dashboard
  if (account.status === "ACTIVE") {
    redirect("/dashboard");
  }

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col justify-center py-12 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="flex justify-center">
          <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center">
            <AlertOctagon className="w-10 h-10 text-red-600" />
          </div>
        </div>
        <h2 className="mt-6 text-center text-3xl font-extrabold text-gray-900">
          Account Suspended
        </h2>
        <p className="mt-2 text-center text-sm text-gray-600">
          Your photographer account has been administratively suspended.
        </p>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white py-8 px-4 shadow sm:rounded-lg sm:px-10 space-y-6">
          <div className="rounded-md bg-red-50 p-4 border border-red-200">
            <div className="text-sm text-red-800">
              <p className="font-medium">Suspension Details</p>
              <p className="mt-1 text-xs text-red-700">
                {account.suspensionReason ||
                  "No specific reason provided. Please contact platform administration."}
              </p>
              {account.suspendedAt && (
                <p className="mt-2 text-xs text-red-500">
                  Suspended on: {new Date(account.suspendedAt).toLocaleString()}
                </p>
              )}
            </div>
          </div>

          <div className="text-sm text-gray-600 space-y-2">
            <p>
              While suspended, you cannot create events, upload or process photos, or publish galleries. Existing public galleries will return 404 Not Found to visitors.
            </p>
            <p>
              If your account is reactivated by an administrator, refreshing this page will automatically return you to your dashboard.
            </p>
          </div>

          <div className="pt-4 border-t border-gray-200 flex justify-center">
            <LogoutButton />
          </div>
        </div>
      </div>
    </div>
  );
}

