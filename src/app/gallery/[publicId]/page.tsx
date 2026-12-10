import { prisma } from "@/lib/db";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { cache } from "react";
import { canViewGallery, galleryCookieName, galleryIsAvailable, PUBLIC_GALLERY_ID } from "@/lib/gallery-access";
import { readGalleryGate } from "@/lib/gallery-access-db";
import ClientGallery from "./ClientGallery";
import GalleryPasswordForm from "./GalleryPasswordForm";

export const dynamic = "force-dynamic";

const unavailableMetadata: Metadata = { title: "Gallery unavailable", robots: { index: false, follow: false } };
const gateForRequest = cache((publicId: string) => PUBLIC_GALLERY_ID.test(publicId) ? readGalleryGate(publicId) : undefined);

function visibleEvent(gate: NonNullable<Awaited<ReturnType<typeof readGalleryGate>>>) {
  return {
    id: gate.id,
    galleryAccessRevision: gate.galleryAccessRevision,
    status: "PUBLISHED",
    isBlocked: false,
    OR: [{ expiryDate: null }, { expiryDate: { gt: new Date() } }],
    photographer: { status: "ACTIVE" },
  };
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ publicId: string }>;
}): Promise<Metadata> {
  const { publicId } = await params;

  const gate = await gateForRequest(publicId);
  if (!gate || !galleryIsAvailable(gate)) return unavailableMetadata;
  if (gate.isPasswordProtected) return { title: "Password-protected gallery", robots: { index: false, follow: false } };

  const event = await prisma.event.findFirst({
    where: visibleEvent(gate),
    select: {
      name: true,
      photographer: {
        select: {
          brandKit: {
            select: {
              studioName: true,
            },
          },
        },
      },
    },
  });

  if (!event) return unavailableMetadata;

  const studioName = event.photographer?.brandKit?.studioName;
  return {
    title: studioName ? `${event.name} | ${studioName}` : `${event.name} | Gallery`,
    description: `Photo gallery for ${event.name}`,
    robots: { index: false, follow: false },
  };
}

export default async function PublicGalleryPage({
  params,
}: {
  params: Promise<{ publicId: string }>;
}) {
  const { publicId } = await params;

  const gate = await gateForRequest(publicId);
  if (!gate || !galleryIsAvailable(gate)) notFound();

  const token = gate.isPasswordProtected ? (await cookies()).get(galleryCookieName(publicId))?.value : undefined;
  if (!canViewGallery(gate, token)) {
    if (!galleryIsAvailable(gate)) notFound();
    const brand = await prisma.brandKit.findUnique({
      where: { photographerId: gate.photographerId },
      select: { studioName: true, primaryColor: true, accentColor: true },
    });
    return <GalleryPasswordForm publicId={publicId} brand={brand} />;
  }

  // Recheck the admitted revision/state before loading any protected content.
  const event = await prisma.event.findFirst({
    where: visibleEvent(gate),
    select: {
      name: true,
      clientName: true,
      date: true,
      expiryDate: true,
      photographer: {
        select: {
          brandKit: { select: { studioName: true, logoUrl: true, primaryColor: true, accentColor: true } },
        },
      },
      photos: {
        where: { status: "READY" },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          thumbKey: true,
          webKey: true,
          fileName: true,
        },
      },
    },
  });

  if (!event) notFound();

  const clientEvent = {
    name: event.name,
    clientName: event.clientName,
    date: event.date.toISOString(),
    expiryDate: event.expiryDate?.toISOString() ?? null,
  };

  const clientBrandKit = event.photographer.brandKit
    ? {
        studioName: event.photographer.brandKit.studioName,
        logoUrl: event.photographer.brandKit.logoUrl,
        primaryColor: event.photographer.brandKit.primaryColor,
        accentColor: event.photographer.brandKit.accentColor,
      }
    : null;

  return (
    <ClientGallery
      publicId={publicId}
      isPasswordProtected={gate.isPasswordProtected}
      event={clientEvent}
      brandKit={clientBrandKit}
      photos={event.photos.map(({ id, fileName, thumbKey, webKey }) => ({
        id, fileName, hasThumbnail: Boolean(thumbKey), hasPreview: Boolean(webKey),
      }))}
    />
  );
}
