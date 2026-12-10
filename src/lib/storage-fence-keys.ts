export function derivativeKeys(eventId: string, photoId: string, attempt: number, fenced: boolean) {
  const filename = `${photoId}${fenced ? "_f1" : ""}_a${attempt}.webp`;
  return { webKey: `events/${eventId}/web/${filename}`, thumbKey: `events/${eventId}/thumbs/${filename}` };
}

export const originalObjectName = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const fencedDerivativeName = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}_f1_a[1-9][0-9]*\.webp$/;
