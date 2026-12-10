export const PILOT_SIGNUP_CLOSED = "Public registration is closed during the pilot. An administrator must set up your photographer account.";
export const EVENT_LIMIT_REACHED = "You’ve reached your retained-event limit. Unpublishing or letting an event expire does not free a slot.";
export const EVENT_LIMIT_UNAVAILABLE = "New events are temporarily unavailable. Your existing events are not affected.";

export function retainedEventLimit(env = process.env) {
  const value = env.GALLERY_PHOTOGRAPHER_MAX_RETAINED_EVENTS;
  if (value === undefined) return 3;
  if (!/^[1-9]\d{0,9}$/.test(value)) return null;
  const limit = Number(value);
  return limit <= 2_147_483_647 ? limit : null;
}

export function publicPhotographerSignupEnabled(env = process.env) {
  return env.GALLERY_PHOTOGRAPHER_REGISTRATION === "open";
}
