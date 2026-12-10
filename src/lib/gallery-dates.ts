const dateFormat = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeZone: "Asia/Kolkata",
});

const expiryFormat = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Kolkata",
});

export function formatEventDate(date: Date | string) {
  return dateFormat.format(new Date(date));
}

export function formatGalleryExpiry(date: Date | string) {
  return `${expiryFormat.format(new Date(date))} IST`;
}
