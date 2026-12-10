"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireActivePhotographer } from "@/lib/auth-guards";
import { deleteOwnedEvent } from "@/lib/event-deletion";

export async function deleteEventAction(eventId: string, confirmation: string) {
  const actor = await requireActivePhotographer();
  const result = await deleteOwnedEvent(actor, eventId, confirmation);
  if (result !== "restricted" && result !== "confirmation") {
    revalidatePath("/dashboard");
    revalidatePath(`/dashboard/events/${eventId}`);
    revalidatePath("/admin/events");
  }
  if (result === "fenced-complete") redirect("/dashboard?deleted=photos");
  if (result === "complete") redirect("/dashboard?deleted=1");
  return result;
}
