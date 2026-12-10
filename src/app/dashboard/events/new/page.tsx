import Link from "next/link";
import { requireActivePhotographer } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { retainedEventLimit } from "@/lib/photographer-pilot";
import { createEvent } from "../actions";
import EventForm from "../EventForm";
import RetainedEventUsage from "../../RetainedEventUsage";

export default async function NewEventPage() {
  const account = await requireActivePhotographer();
  const limit = retainedEventLimit();
  const retained = await prisma.event.count({ where: { photographerId: account.id } });
  const canCreate = limit !== null && retained < limit;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <Link href="/dashboard" className="text-sm font-medium text-blue-700 hover:underline">Back to events</Link>
      <h1 className="text-3xl font-bold text-gray-900">Create an event</h1>
      {canCreate ? <>
        <p className="text-sm text-gray-600">New events are drafts. Clients can’t open the gallery until you publish it.</p>
        <EventForm action={createEvent} backTo="/dashboard" />
      </> : <RetainedEventUsage retained={retained} limit={limit} />}
    </div>
  );
}
