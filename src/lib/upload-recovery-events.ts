export const UPLOAD_ACTIVITY_EVENT = "gallery-upload-activity";
export const RESELECT_PENDING_UPLOAD_EVENT = "gallery-reselect-pending-upload";

export type UploadActivity = { eventId: string; photoId: string; active: boolean };
export type PendingUploadSelection = { eventId: string; photoId: string; file: File };
