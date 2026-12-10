"use server";

import { prisma } from "@/lib/db";
import { requireActivePhotographer } from "@/lib/auth-guards";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { randomBytes } from "crypto";
import { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { validGalleryPassword } from "@/lib/gallery-access";
import { EVENT_LIMIT_REACHED, EVENT_LIMIT_UNAVAILABLE, retainedEventLimit } from "@/lib/photographer-pilot";

type AccessUpdate = { mode: "unchanged" } | { mode: "link"; confirmed: boolean } | { mode: "password"; hash: string | null };

async function readAccessUpdate(formData: FormData, creating: boolean): Promise<AccessUpdate | { error: string }> {
  const mode = formData.get("galleryAccessMode");
  if (mode === null && !creating) return { mode: "unchanged" };
  if (mode === "link") return { mode, confirmed: formData.get("confirmGalleryLinkAccess") === "yes" };
  if (mode !== "password") return { error: "Choose how clients can access this gallery." };

  const password = formData.get("galleryPassword");
  if (!creating && (password === "" || password === null)) return { mode, hash: null };
  if (!validGalleryPassword(password)) {
    return { error: "Enter a gallery password with at least 10 characters and no more than 72 UTF-8 bytes, or use Generate password." };
  }
  return { mode, hash: await bcrypt.hash(password, 12) };
}

function generatePublicId() {
  // Cryptographically secure random identifier
  return randomBytes(16).toString("hex");
}

function readEventDetails(formData: FormData) {
  const name = formData.get("name");
  const clientName = formData.get("clientName");
  const dateStr = formData.get("date");
  const expiryDateStr = formData.get("expiryDate");

  if (typeof name !== "string" || !name.trim() ||
      typeof clientName !== "string" || !clientName.trim() || typeof dateStr !== "string") {
    throw new Error("Missing required fields");
  }

  const date = parseDate(dateStr);
  const expiryDate = expiryDateStr === "" || expiryDateStr === null ? null : parseDate(expiryDateStr);
  return { name: name.trim(), clientName: clientName.trim(), date, expiryDate };
}

function parseDate(value: FormDataEntryValue) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("Enter a valid date");
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error("Enter a valid date");
  }
  return date;
}

export async function createEvent(formData: FormData) {
  const account = await requireActivePhotographer();
  const limit = retainedEventLimit();
  if (limit === null) return { error: EVENT_LIMIT_UNAVAILABLE };
  const details = readEventDetails(formData);
  const access = await readAccessUpdate(formData, true);
  if ("error" in access) return access;

  let createdEvent;
  let retries = 3;

  while (retries > 0) {
    try {
      const publicId = generatePublicId();
      createdEvent = await prisma.$transaction(async (tx) => {
        // All event creation for this owner serializes on the photographer row.
        const [locked] = await tx.$queryRaw<Array<{ status: string }>>`
          SELECT "status" FROM "Photographer" WHERE "id" = ${account.id} FOR UPDATE
        `;
        if (!locked || locked.status !== "ACTIVE") {
          throw new Error("Account is suspended");
        }
        const retained = await tx.event.count({ where: { photographerId: account.id } });
        if (retained >= limit) return null;

        return tx.event.create({
          data: {
            publicId,
            ...details,
            photographerId: account.id,
            fencedStorageWrites: process.env.GALLERY_FENCED_STORAGE_WRITES === "1",
            galleryPasswordHash: access.mode === "password" ? access.hash : null,
          },
          select: { id: true },
        });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 5_000, timeout: 15_000 });
      break; // Success
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        retries--;
        if (retries === 0) {
          throw new Error("Failed to generate a unique public event ID");
        }
      } else {
        throw new Error("Couldn’t create the event. Please try again.");
      }
    }
  }

  if (!createdEvent) return { error: EVENT_LIMIT_REACHED };
  revalidatePath("/dashboard");
  redirect(`/dashboard/events/${createdEvent.id}`);
}

export async function updateEventDetails(eventId: string, formData: FormData) {
  const account = await requireActivePhotographer();
  const details = readEventDetails(formData);
  const access = await readAccessUpdate(formData, false);
  if ("error" in access) return access;

  const result = await prisma.$transaction(async (tx) => {
    const [owner] = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT "status" FROM "Photographer" WHERE "id" = ${account.id} FOR UPDATE
    `;
    if (owner?.status !== "ACTIVE") return { kind: "suspended" } as const;

    const [current] = await tx.$queryRaw<Array<{
      isBlocked: boolean;
      date: Date;
      expiryDate: Date | null;
      isPasswordProtected: boolean;
    }>>`
      SELECT "isBlocked", "date", "expiryDate", "galleryPasswordHash" IS NOT NULL AS "isPasswordProtected" FROM "Event"
      WHERE "id" = ${eventId} AND "photographerId" = ${account.id} FOR UPDATE
    `;
    if (!current || current.isBlocked) return { kind: "not-found" } as const;

    let passwordHash: string | null | undefined;
    if (access.mode === "link" && current.isPasswordProtected) {
      if (!access.confirmed) return { error: "Confirm that anyone with the link will be able to view and download." };
      passwordHash = null;
    }
    if (access.mode === "password") {
      if (!access.hash && !current.isPasswordProtected) return { error: "Set a password to enable gallery protection." };
      if (access.hash) passwordHash = access.hash;
    }

    // Editing a label must not alter older timestamps when their date fields are unchanged.
    const preserveTime = (next: Date | null, previous: Date | null) =>
      next?.toISOString().slice(0, 10) === previous?.toISOString().slice(0, 10) ? previous : next;

    const expiryDate = preserveTime(details.expiryDate, current.expiryDate);
    const revoke = passwordHash !== undefined || (current.isPasswordProtected && expiryDate?.getTime() !== current.expiryDate?.getTime());
    const updated = await tx.event.update({
      where: { id: eventId },
      data: {
        ...details,
        date: preserveTime(details.date, current.date) ?? details.date,
        expiryDate,
        ...(passwordHash !== undefined ? { galleryPasswordHash: passwordHash } : {}),
        ...(revoke ? { galleryAccessRevision: { increment: 1 } } : {}),
      },
      select: { publicId: true },
    });
    return { kind: "saved", publicId: updated.publicId } as const;
  }).catch(() => { throw new Error("Couldn’t save your event. Please try again."); });

  if ("error" in result) return { error: result.error };
  if (result.kind === "not-found") notFound();
  if (result.kind === "suspended") throw new Error("Account is suspended");

  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/events/${eventId}`);
  revalidatePath(`/gallery/${result.publicId}`);
  redirect(`/dashboard/events/${eventId}`);
}
