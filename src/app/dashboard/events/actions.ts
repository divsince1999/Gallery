"use server";

import { prisma } from "@/lib/db";
import { requireActivePhotographer } from "@/lib/auth-guards";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { randomBytes } from "crypto";
import { Prisma } from "@prisma/client";

function generatePublicId() {
  // Cryptographically secure random identifier
  return randomBytes(16).toString("hex");
}

export async function createEvent(formData: FormData) {
  const account = await requireActivePhotographer();

  const name = formData.get("name") as string;
  const clientName = formData.get("clientName") as string;
  const dateStr = formData.get("date") as string;
  const expiryDateRaw = formData.get("expiryDate");

  if (!name || !clientName || !dateStr) {
    throw new Error("Missing required fields");
  }

  const date = new Date(dateStr);
  if (isNaN(date.getTime())) {
    throw new Error("Invalid date");
  }

  let expiryDate: Date | null = null;
  if (expiryDateRaw && typeof expiryDateRaw === "string" && expiryDateRaw.trim() !== "") {
    const parsedExpiry = new Date(expiryDateRaw.trim());
    if (isNaN(parsedExpiry.getTime())) {
      throw new Error("Invalid expiry date");
    }
    expiryDate = parsedExpiry;
  }

  let createdEvent;
  let retries = 3;

  while (retries > 0) {
    try {
      const publicId = generatePublicId();
      createdEvent = await prisma.$transaction(async (tx) => {
        // Serialized check: verify photographer is still ACTIVE under lock
        const [locked] = await tx.$queryRaw<Array<{ status: string }>>`
          SELECT "status" FROM "Photographer" WHERE "id" = ${account.id} FOR UPDATE
        `;
        if (!locked || locked.status !== "ACTIVE") {
          throw new Error("Account is suspended");
        }

        return tx.event.create({
          data: {
            publicId,
            name,
            clientName,
            date,
            expiryDate,
            photographerId: account.id,
          },
        });
      });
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
        throw error;
      }
    }
  }

  if (createdEvent) {
    revalidatePath("/dashboard");
    redirect(`/dashboard/events/${createdEvent.id}`);
  }
}
