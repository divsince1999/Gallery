import { EVENT_LIMIT_REACHED, EVENT_LIMIT_UNAVAILABLE } from "@/lib/photographer-pilot";

export default function RetainedEventUsage({ retained, limit }: { retained: number; limit: number | null }) {
  const remaining = limit === null ? null : Math.max(0, limit - retained);
  return (
    <section aria-labelledby="retained-event-usage" className="space-y-3 rounded-lg border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
      <h2 id="retained-event-usage" className="text-lg font-semibold text-gray-900">Event allowance</h2>
      <dl className="grid grid-cols-3 gap-2 text-sm">
        <div><dt className="text-gray-600">Retained events</dt><dd className="text-xl font-semibold text-gray-900">{retained}</dd></div>
        <div><dt className="text-gray-600">Maximum events</dt><dd className="text-xl font-semibold text-gray-900">{limit ?? "—"}</dd></div>
        <div><dt className="text-gray-600">Slots remaining</dt><dd className="text-xl font-semibold text-gray-900">{remaining ?? "—"}</dd></div>
      </dl>
      {remaining === null || remaining === 0 ? (
        <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-950">
          {remaining === null ? EVENT_LIMIT_UNAVAILABLE : `${EVENT_LIMIT_REACHED} You can still manage your existing events.`}
        </p>
      ) : (
        <p className="text-sm text-gray-600">Unpublishing or letting an event expire does not free a slot.</p>
      )}
    </section>
  );
}
