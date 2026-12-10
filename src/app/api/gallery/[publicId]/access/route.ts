import bcrypt from "bcryptjs";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import {
  createGallerySession, galleryAccessSecret, galleryCookieName, galleryCookieOptions, galleryIsAvailable,
  PRIVATE_GALLERY_CACHE_CONTROL, PUBLIC_GALLERY_ID, validGalleryPassword,
} from "@/lib/gallery-access";
import { readGalleryGate } from "@/lib/gallery-access-db";
import { GALLERY_RETRY_SECONDS, galleryRequestSource, reserveGalleryPasswordAttempt } from "@/lib/gallery-password-attempts";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ publicId: string }> };

function reply(status: number, error?: string) {
  return NextResponse.json(error ? { error } : { ok: true }, {
    status,
    headers: {
      "Cache-Control": PRIVATE_GALLERY_CACHE_CONTROL,
      ...(status === 429 ? { "Retry-After": String(GALLERY_RETRY_SECONDS) } : {}),
    },
  });
}

const unavailable = "This gallery is unavailable. Check the link or contact your photographer.";
const tryAgain = "Couldn’t unlock the gallery right now. Please try again shortly.";

export async function POST(request: NextRequest, { params }: Context) {
  const { publicId } = await params;
  if (request.headers.get("origin") !== request.nextUrl.origin) return reply(403, unavailable);
  if (!PUBLIC_GALLERY_ID.test(publicId)) return reply(404, unavailable);
  if (request.headers.get("content-type")?.split(";", 1)[0] !== "application/json") return reply(415, tryAgain);

  let password: unknown;
  try {
    const body = await request.text();
    if (body.length <= 1024) password = JSON.parse(body)?.password;
  } catch {
    return reply(400, "Enter the password your photographer provided.");
  }
  if (!validGalleryPassword(password)) return reply(400, "Enter the password your photographer provided.");

  const secret = galleryAccessSecret();
  const source = galleryRequestSource(request.headers, request.nextUrl.hostname);
  if (!secret || !source) return reply(503, tryAgain);

  try {
    const gate = await readGalleryGate(publicId);
    if (!gate?.isPasswordProtected || !galleryIsAvailable(gate)) return reply(404, unavailable);
    if (!await reserveGalleryPasswordAttempt(publicId, source, secret)) {
      return reply(429, "Too many attempts. Wait up to 15 minutes before trying again, or check the password with your photographer.");
    }

    const credential = await prisma.event.findFirst({
      where: { id: gate.id, galleryAccessRevision: gate.galleryAccessRevision },
      select: { galleryPasswordHash: true },
    });
    if (!credential?.galleryPasswordHash) return reply(404, unavailable);
    if (!await bcrypt.compare(password, credential.galleryPasswordHash)) {
      return reply(401, "That password didn’t match. Check the password with your photographer and try again.");
    }

    const current = await readGalleryGate(publicId);
    if (!current || current.galleryAccessRevision !== gate.galleryAccessRevision) return reply(404, unavailable);
    const session = createGallerySession(current);
    if (!session) return reply(404, unavailable);
    const response = reply(200);
    response.cookies.set(galleryCookieName(publicId), session.value, galleryCookieOptions(session.maxAge));
    return response;
  } catch {
    // Never include submitted passwords, hashes, cookie values or Prisma errors.
    return reply(503, tryAgain);
  }
}

export async function DELETE(request: NextRequest, { params }: Context) {
  const { publicId } = await params;
  if (request.headers.get("origin") !== request.nextUrl.origin) return reply(403, unavailable);
  if (!PUBLIC_GALLERY_ID.test(publicId)) return reply(404, unavailable);
  const response = reply(200);
  response.cookies.set(galleryCookieName(publicId), "", galleryCookieOptions(0));
  return response;
}
