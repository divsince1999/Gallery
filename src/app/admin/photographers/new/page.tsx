import Link from "next/link";
import { requireAdmin } from "@/lib/auth-guards";
import AdmissionForm from "./AdmissionForm";

export default async function NewPhotographerPage() {
  await requireAdmin();
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <Link href="/admin/photographers" className="text-sm font-medium text-blue-700 hover:underline">Back to photographers</Link>
      <h1 className="text-2xl font-bold text-gray-900">Admit a pilot photographer</h1>
      <p className="text-sm text-gray-600">Confirm the photographer’s identity and email address before creating their account. They can sign in immediately after admission.</p>
      <AdmissionForm />
    </div>
  );
}
