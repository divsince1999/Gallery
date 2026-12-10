import { requireActivePhotographer } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { redirect } from "next/navigation";
import SaveButton from "../SaveButton";

async function updateBrandKit(formData: FormData) {
  "use server";
  const account = await requireActivePhotographer();

  const studioName = formData.get("studioName") as string;
  const primaryColor = formData.get("primaryColor") as string;
  const accentColor = formData.get("accentColor") as string;

  await prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT "status" FROM "Photographer" WHERE "id" = ${account.id} FOR UPDATE
    `;
    if (!locked || locked.status !== "ACTIVE") {
      throw new Error("Account is suspended");
    }
    await tx.brandKit.upsert({
      where: { photographerId: account.id },
      update: { studioName, primaryColor, accentColor },
      create: { photographerId: account.id, studioName, primaryColor, accentColor },
    });
  });

  redirect("/dashboard/brand-kit?saved=1");
}

export default async function BrandKitPage({ searchParams }: { searchParams: Promise<{ saved?: string }> }) {
  const account = await requireActivePhotographer();
  const { saved } = await searchParams;

  const brandKit = await prisma.brandKit.findUnique({
    where: { photographerId: account.id },
  });

  return (
    <div>
      <h1 className="text-3xl font-bold text-gray-900">Brand Kit</h1>
      <p className="mb-6 mt-2 text-sm text-gray-600">Your studio name and colours appear on all of your client galleries.</p>
      <div className="bg-white shadow rounded-lg p-6 max-w-2xl">
        {saved === "1" && <p role="status" className="mb-5 rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">Brand kit saved.</p>}
        <form action={updateBrandKit} className="space-y-6">
          <div>
            <label htmlFor="studioName" className="block text-sm font-medium text-gray-700">
              Studio Name
            </label>
            <input
              type="text"
              id="studioName"
              name="studioName"
              required
              defaultValue={brandKit?.studioName || ""}
              className="mt-1 block w-full border border-gray-300 rounded-md shadow-sm py-2 px-3 focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm"
            />
          </div>
          <div>
            <label htmlFor="primaryColor" className="block text-sm font-medium text-gray-700">
              Primary Color
            </label>
            <div className="mt-1 flex items-center space-x-2">
              <input
                type="color"
                id="primaryColor"
                name="primaryColor"
                defaultValue={brandKit?.primaryColor || "#000000"}
                className="h-10 w-10 border-0 rounded-md shadow-sm p-0 cursor-pointer"
              />
              <span className="text-gray-600 text-sm">Main colour on the gallery header</span>
            </div>
          </div>
          <div>
            <label htmlFor="accentColor" className="block text-sm font-medium text-gray-700">
              Accent Color
            </label>
            <div className="mt-1 flex items-center space-x-2">
              <input
                type="color"
                id="accentColor"
                name="accentColor"
                defaultValue={brandKit?.accentColor || "#ffffff"}
                className="h-10 w-10 border-0 rounded-md shadow-sm p-0 cursor-pointer"
              />
              <span className="text-gray-600 text-sm">Secondary colour on the gallery header</span>
            </div>
          </div>
          <SaveButton label="Save Brand Kit" pendingLabel="Saving brand kit…" />
        </form>
      </div>
    </div>
  );
}
