import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const PUBLIC_GALLERY_ID = /^[a-zA-Z0-9_-]{8,64}$/;
export const GALLERY_PASSWORD_MIN = 10;
export const GALLERY_PASSWORD_MAX_BYTES = 72;
export const GALLERY_SESSION_SECONDS = 24 * 60 * 60;
export const PRIVATE_GALLERY_CACHE_CONTROL = "private, no-store, max-age=0";

export type GalleryAccessState = {
  publicId: string;
  eventStatus: string;
  isBlocked: boolean;
  expiryDate: Date | null;
  photographerStatus: string;
  isPasswordProtected: boolean;
  galleryAccessRevision: number;
};

export function validGalleryPassword(value: unknown): value is string {
  return typeof value === "string" && value.length <= GALLERY_PASSWORD_MAX_BYTES &&
    Buffer.byteLength(value, "utf8") <= GALLERY_PASSWORD_MAX_BYTES &&
    [...value.trim()].length >= GALLERY_PASSWORD_MIN && !/[\u0000-\u001f\u007f]/.test(value) &&
    value.isWellFormed();
}

export function galleryIsAvailable(state: GalleryAccessState, now = Date.now()) {
  return state.eventStatus === "PUBLISHED" && !state.isBlocked && state.photographerStatus === "ACTIVE" &&
    (!state.expiryDate || state.expiryDate.getTime() > now);
}

export function galleryAccessSecret() {
  return process.env.NEXTAUTH_SECRET || null;
}

export function galleryCookieName(publicId: string) {
  return `${process.env.NODE_ENV === "production" ? "__Host-" : ""}gallery-access-${publicId}`;
}

export function galleryCookieOptions(maxAge: number) {
  return { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path: "/", maxAge };
}

function sessionSignature(publicId: string, body: string, secret: string) {
  return createHmac("sha256", secret).update(`gallery-session:v1:${publicId}:${body}`).digest("base64url");
}

export function createGallerySession(state: GalleryAccessState, now = Date.now()) {
  const secret = galleryAccessSecret();
  if (!secret || !state.isPasswordProtected || !galleryIsAvailable(state, now)) return null;

  const expiry = Math.floor(Math.min(now + GALLERY_SESSION_SECONDS * 1000, state.expiryDate?.getTime() ?? Infinity) / 1000);
  const maxAge = Math.floor((expiry * 1000 - now) / 1000);
  if (maxAge < 1) return null;
  const body = `${state.galleryAccessRevision}.${expiry}.${randomBytes(16).toString("base64url")}`;
  return { value: `${body}.${sessionSignature(state.publicId, body, secret)}`, maxAge };
}

export function canViewGallery(state: GalleryAccessState, token?: string, now = Date.now()) {
  if (!galleryIsAvailable(state, now)) return false;
  if (!state.isPasswordProtected) return true;
  const secret = galleryAccessSecret();
  if (!secret || !token || token.length > 96) return false;
  const match = /^(\d{1,10})\.(\d{1,12})\.([\w-]{22})\.([\w-]{43})$/.exec(token);
  if (!match || Number(match[1]) !== state.galleryAccessRevision || Number(match[2]) * 1000 <= now) return false;

  const signature = sessionSignature(state.publicId, `${match[1]}.${match[2]}.${match[3]}`, secret);
  return timingSafeEqual(Buffer.from(match[4]), Buffer.from(signature));
}
