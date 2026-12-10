import Link from "next/link";
import { notFound } from "next/navigation";
import { requireActivePhotographer } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { updateEventDetails } from "../../actions";
import EventForm from "../../EventForm";

export default async function EditEventPage({ params }: { params: Promise<{ id: string }> }) {
  const account = await requireActivePhotographer();
  const { id } = await params;
  const event = await prisma.event.findFirst({
    where: { id, photographerId: account.id, isBlocked: false },
    select: { name: true, clientName: true, date: true, expiryDate: true, galleryPasswordHash: true },
  });
  if (!event) notFound();

  const backTo = `/dashboard/events/${id}`;
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <Link href={backTo} className="text-sm font-medium text-blue-700 hover:underline">Back to event</Link>
      <h1 className="text-3xl font-bold text-gray-900">Edit event details</h1>
      <p className="text-sm text-gray-600">Changes appear at the same client link. If a published gallery has expired, extending or removing its expiry makes that link available again.</p>
      <EventForm action={updateEventDetails.bind(null, id)} event={{
        name: event.name, clientName: event.clientName, date: event.date, expiryDate: event.expiryDate,
        isPasswordProtected: event.galleryPasswordHash !== null,
      }} backTo={backTo} />
    </div>
  );
}
