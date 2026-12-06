import { photoProcessingState, processingPollDelay, processingSummary, type ProcessingRestrictions, type ProcessingSnapshot } from "./processing-status";

/** Browser observation plus bounded supplementary owner-route recovery. No internal tick access. */
export function createProcessingPoller(eventId: string, callbacks: {
  onSnapshot: (snapshot: ProcessingSnapshot) => void;
  onRestriction: (restriction: ProcessingRestrictions) => void;
  onError: () => void;
}, dependencies: {
  fetch?: typeof fetch; now?: () => number;
  setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout;
  visible?: () => boolean;
} = {}) {
  const request = dependencies.fetch ?? fetch;
  const now = dependencies.now ?? Date.now;
  const setTimer = dependencies.setTimer ?? setTimeout;
  const clearTimer = dependencies.clearTimer ?? clearTimeout;
  const visible = dependencies.visible ?? (() => true);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let statusController: AbortController | null = null;
  let recoveryController: AbortController | null = null;
  let stopped = false, polling = false, wakePending = false;
  let failures = 0;
  let lastRecovery = now(); // Give server-side upload/page triggers the first opportunity.

  function schedule(delay: number | null) {
    if (timer !== null) clearTimer(timer);
    timer = null;
    if (!stopped && visible() && delay !== null) timer = setTimer(() => { timer = null; void poll(); }, delay);
  }

  async function recover(snapshot: ProcessingSnapshot) {
    if (recoveryController || now() - lastRecovery < 30_000 || processingSummary(snapshot.photos, now()).processing >= 2) return;
    const photos = new Map(snapshot.photos.map((photo) => [photo.id, photo]));
    const candidate = snapshot.photosToProcess.find(({ id }) => {
      const photo = photos.get(id);
      if (!photo || photo.retry?.eligible !== true) return false;
      return ["queued", "retryable", "expired"].includes(photoProcessingState(photo, now()));
    });
    if (!candidate) return;
    lastRecovery = now();
    const controller = new AbortController();
    recoveryController = controller;
    try {
      const response = await request(`/api/photos/${encodeURIComponent(candidate.id)}/process`, { method: "POST", signal: controller.signal });
      await response.body?.cancel();
    } catch { /* Polling, not this request's result, is the state authority. */ }
    finally {
      recoveryController = null;
      if (!stopped && visible()) wake();
    }
  }

  async function poll() {
    if (stopped || !visible() || polling) return;
    polling = true;
    statusController = new AbortController();
    let delay: number | null = null;
    try {
      const response = await request(`/api/events/${encodeURIComponent(eventId)}/processing-status`, { cache: "no-store", signal: statusController.signal });
      if (stopped || !visible()) return;
      if ([400, 401, 403, 404].includes(response.status)) {
        const body = await response.json().catch(() => ({}));
        if (!stopped) callbacks.onRestriction({ blocked: body.restrictions?.blocked === true, suspended: body.restrictions?.suspended === true,
          unauthorized: response.status !== 403 || (!body.restrictions?.blocked && !body.restrictions?.suspended) });
        return;
      }
      if (!response.ok) throw new Error("STATUS_UNAVAILABLE");
      const snapshot: ProcessingSnapshot = await response.json();
      if (stopped || !visible()) return;
      if (!Array.isArray(snapshot.photos) || !Array.isArray(snapshot.photosToProcess) || !snapshot.restrictions) throw new Error("INVALID_STATUS");
      failures = 0;
      callbacks.onSnapshot(snapshot);
      delay = processingPollDelay(snapshot, now());
      if (delay !== null && !snapshot.restrictions.blocked && !snapshot.restrictions.suspended && !snapshot.restrictions.unauthorized) {
        // Tracked, single in-flight browser request. Server continuation remains independent.
        void recover(snapshot);
      }
    } catch {
      if (!stopped && visible() && !statusController?.signal.aborted) {
        callbacks.onError();
        delay = Math.min(30_000, 5_000 * 2 ** Math.min(failures++, 3));
      }
    } finally {
      polling = false;
      statusController = null;
      if (!stopped) {
        schedule(wakePending ? 0 : delay);
        wakePending = false;
      }
    }
  }

  function wake(newWork = false) {
    if (stopped) return;
    if (newWork) lastRecovery = now();
    if (polling) wakePending = true;
    else schedule(0);
  }

  return {
    wake,
    pause() { schedule(null); statusController?.abort(); recoveryController?.abort(); },
    stop() { stopped = true; schedule(null); statusController?.abort(); recoveryController?.abort(); },
  };
}
