import Link from "next/link";
import { CalendarPlus, Check, ImagePlus, Palette } from "lucide-react";

type Draft = { id: string; name: string; photoCount: number; expired: boolean };
const action = "inline-flex min-h-10 items-center font-semibold text-blue-700 underline underline-offset-4 hover:text-blue-900";

export default function GettingStarted({ branded, draft, canCreate }: {
  branded: boolean;
  draft: Draft | null;
  canCreate: boolean;
}) {
  const eventPath = draft ? `/dashboard/events/${draft.id}` : null;

  return (
    <section aria-labelledby="getting-started-title" className="overflow-hidden rounded-lg border border-blue-100 bg-white shadow-sm">
      <div className="border-b border-blue-100 bg-blue-50 px-4 py-4 sm:px-6">
        <h2 id="getting-started-title" className="text-xl font-semibold text-gray-900">Create your first gallery</h2>
        <p className="mt-1 text-sm text-gray-700">Set up your studio, prepare an event and send your client a gallery they can open without an account.</p>
      </div>
      <ol className="divide-y divide-gray-100 px-4 sm:px-6">
        <li className="flex items-start gap-3 py-3">
          <span className="mt-1 grid size-9 shrink-0 place-items-center rounded-md bg-blue-50 text-blue-700">
            {branded ? <Check size={17} aria-hidden="true" /> : <Palette size={17} aria-hidden="true" />}
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-gray-900">{branded ? "Studio branding saved" : "Set up your studio branding"}</h3>
            <p className="mt-1 text-sm text-gray-600">Your studio name and colours appear on client galleries.</p>
            {!branded && <Link href="/dashboard/brand-kit" className={action}>Set up studio branding</Link>}
          </div>
        </li>
        <li className="flex items-start gap-3 py-3">
          <span className="mt-1 grid size-9 shrink-0 place-items-center rounded-md bg-blue-50 text-blue-700">
            {draft ? <Check size={17} aria-hidden="true" /> : <CalendarPlus size={17} aria-hidden="true" />}
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-gray-900 [overflow-wrap:anywhere]">{draft ? `Event created: ${draft.name}` : "Create an event"}</h3>
            <p className="mt-1 text-sm text-gray-600">Choose anyone-with-the-link or password access. Set an expiry if you need one.</p>
            {eventPath ? <Link href={`${eventPath}/edit`} className={action}>Review access and expiry</Link>
              : canCreate ? <Link href="/dashboard/events/new" className={action}>Create event</Link>
                : <a href="#retained-event-usage" className={action}>Review your event allowance</a>}
          </div>
        </li>
        <li className="flex items-start gap-3 py-3">
          <span className="mt-1 grid size-9 shrink-0 place-items-center rounded-md bg-blue-50 text-blue-700"><ImagePlus size={17} aria-hidden="true" /></span>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-gray-900">Upload, publish and share</h3>
            <p className="mt-1 text-sm text-gray-600">Wait for photos to be ready before publishing. Send the link on WhatsApp or share the QR code. Send any password separately.</p>
            {draft && eventPath && (draft.expired
              ? <p className="mt-2 text-sm text-amber-800">Update the expired date before publishing.</p>
              : <Link href={eventPath} className={action}>{draft.photoCount > 0 ? "Publish and share" : "Open event to upload photos"}</Link>)}
          </div>
        </li>
      </ol>
      <details className="border-t border-gray-100 px-4 py-3 text-sm text-gray-700 sm:px-6">
        <summary className="cursor-pointer font-semibold">Storage, expiry and deletion</summary>
        <p className="mt-2 leading-relaxed">The dashboard shows retained event slots, and each event shows its photo and original storage usage. Expiry and unpublishing do not release a slot. A deletion request closes the gallery, but the slot is released only after verified cleanup.</p>
      </details>
    </section>
  );
}
