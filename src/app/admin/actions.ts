"use server";

import { requireAdmin, AuthError } from "@/lib/auth-guards";
import {
  suspendPhotographer,
  reactivatePhotographer,
  blockEvent,
  unblockEvent,
} from "@/lib/admin-service";
import { revalidatePath } from "next/cache";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SAFE_DOMAIN_ERRORS: Record<string, string> = {
  "Cannot suspend your own account": "You cannot suspend your own administrator account.",
  "Cannot suspend the last active administrator": "Cannot suspend this account: at least one active administrator must remain.",
  "Photographer is already suspended": "This photographer is already suspended.",
  "Photographer is already active": "This photographer is already active.",
  "Event is already blocked": "This event is already administratively blocked.",
  "Event is not blocked": "This event is not currently blocked.",
  "Event deletion is pending": "An event pending deletion cannot be unblocked.",
  "Target photographer not found": "The requested photographer was not found.",
  "Target event not found": "The requested event was not found.",
  "Reason must be between 5 and 500 characters": "Reason must be between 5 and 500 characters.",
};

function sanitizeError(error: unknown, actionName: string): string {
  if (error instanceof AuthError) {
    return error.message;
  }
  if (error instanceof Error) {
    if (SAFE_DOMAIN_ERRORS[error.message]) {
      return SAFE_DOMAIN_ERRORS[error.message];
    }
  }
  console.error(`[AdminActionError:${actionName}]`, error);
  return "An unexpected error occurred while processing the administrative request. Please try again or contact system support.";
}

function validateInputs(id: string, reason: string): { valid: true; trimmedReason: string } | { valid: false; error: string } {
  if (!id || typeof id !== "string" || !UUID_REGEX.test(id)) {
    return { valid: false, error: "Invalid identifier format (valid UUID required)." };
  }
  if (!reason || typeof reason !== "string") {
    return { valid: false, error: "Reason is required (between 5 and 500 characters)." };
  }
  const trimmedReason = reason.trim();
  if (trimmedReason.length < 5 || trimmedReason.length > 500) {
    return { valid: false, error: "Reason must be between 5 and 500 characters." };
  }
  return { valid: true, trimmedReason };
}

export async function suspendPhotographerAction(targetId: string, reason: string) {
  try {
    const actor = await requireAdmin();

    const validation = validateInputs(targetId, reason);
    if (!validation.valid) {
      return { error: validation.error };
    }

    await suspendPhotographer(actor, targetId, validation.trimmedReason);

    revalidatePath("/admin");
    revalidatePath("/admin/photographers");
    revalidatePath(`/admin/photographers/${targetId}`);
    revalidatePath("/admin/audit-logs");

    return { success: true };
  } catch (error) {
    return { error: sanitizeError(error, "suspendPhotographerAction") };
  }
}

export async function reactivatePhotographerAction(targetId: string, reason: string) {
  try {
    const actor = await requireAdmin();

    const validation = validateInputs(targetId, reason);
    if (!validation.valid) {
      return { error: validation.error };
    }

    await reactivatePhotographer(actor, targetId, validation.trimmedReason);

    revalidatePath("/admin");
    revalidatePath("/admin/photographers");
    revalidatePath(`/admin/photographers/${targetId}`);
    revalidatePath("/admin/audit-logs");

    return { success: true };
  } catch (error) {
    return { error: sanitizeError(error, "reactivatePhotographerAction") };
  }
}

export async function blockEventAction(eventId: string, reason: string) {
  try {
    const actor = await requireAdmin();

    const validation = validateInputs(eventId, reason);
    if (!validation.valid) {
      return { error: validation.error };
    }

    await blockEvent(actor, eventId, validation.trimmedReason);

    revalidatePath("/admin");
    revalidatePath("/admin/events");
    revalidatePath(`/admin/events/${eventId}`);
    revalidatePath(`/dashboard/events/${eventId}`);
    revalidatePath("/admin/audit-logs");

    return { success: true };
  } catch (error) {
    return { error: sanitizeError(error, "blockEventAction") };
  }
}

export async function unblockEventAction(eventId: string, reason: string) {
  try {
    const actor = await requireAdmin();

    const validation = validateInputs(eventId, reason);
    if (!validation.valid) {
      return { error: validation.error };
    }

    await unblockEvent(actor, eventId, validation.trimmedReason);

    revalidatePath("/admin");
    revalidatePath("/admin/events");
    revalidatePath(`/admin/events/${eventId}`);
    revalidatePath(`/dashboard/events/${eventId}`);
    revalidatePath("/admin/audit-logs");

    return { success: true };
  } catch (error) {
    return { error: sanitizeError(error, "unblockEventAction") };
  }
}

