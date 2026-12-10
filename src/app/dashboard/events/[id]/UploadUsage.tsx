import { eventUploadLimits, summarizeOriginalUsage } from "@/lib/upload-quota";

const number = new Intl.NumberFormat("en-IN");

function storageLabel(bytes: bigint) {
  for (const [divisor, unit] of [[BigInt(1_000_000_000), "GB"], [BigInt(1_000_000), "MB"], [BigInt(1_000), "KB"]] as const) {
    if (bytes >= divisor) return `${number.format(Number(bytes * BigInt(100) / divisor) / 100)} ${unit}`;
  }
  return `${number.format(bytes)} B`;
}

export default function UploadUsage({ usage }: { usage: ReturnType<typeof summarizeOriginalUsage> }) {
  const limits = eventUploadLimits();
  const used = usage.committedBytes + usage.reservedBytes;
  const remaining = used < limits.originalBytes ? limits.originalBytes - used : BigInt(0);
  const storagePercent = Number(used * BigInt(100) / limits.originalBytes);
  const storageFull = remaining === BigInt(0);
  const photosFull = usage.registeredPhotos >= limits.photos;
  const full = storageFull || photosFull;
  const near = storagePercent >= 90 || usage.registeredPhotos * 10 >= limits.photos * 9;
  const limitMessage = storageFull && photosFull ? "Both upload limits have been reached."
    : storageFull ? "The original storage limit has been reached." : "The registered photo limit has been reached.";

  const storage = (bytes: bigint) => <span title={`${number.format(bytes)} bytes`}>{storageLabel(bytes)}</span>;
  return (
    <section aria-labelledby="upload-usage-heading" className="space-y-3 rounded-lg border border-gray-200 bg-white p-4 shadow sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="upload-usage-heading" className="text-xl font-semibold text-gray-900">Event upload usage</h2>
        <p className="text-sm font-medium text-gray-700">{number.format(usage.registeredPhotos)} of {number.format(limits.photos)} photos registered</p>
      </div>
      <div>
        <p className="text-sm font-medium text-gray-800">{storage(used)} of {storage(limits.originalBytes)} original storage allowance</p>
        <progress className={`mt-1.5 h-2 w-full ${near ? "accent-amber-600" : "accent-blue-600"}`} max={100}
          value={Math.min(storagePercent, 100)} aria-label="Original storage used" />
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm sm:grid-cols-3">
        <div><dt className="text-gray-600">Committed</dt><dd className="font-medium text-gray-900">{storage(usage.committedBytes)}</dd></div>
        <div><dt className="text-gray-600">Reserved</dt><dd className="font-medium text-gray-900">{storage(usage.reservedBytes)}</dd></div>
        <div><dt className="text-gray-600">Available storage</dt><dd className="font-medium text-gray-900">{storage(remaining)}</dd></div>
      </dl>
      {near && <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-950">
        {full ? `${limitMessage} Existing uploads can still be recovered.`
          : "This event is approaching an upload limit. Larger files or batches may not fit."}
      </p>}
      <p className="text-xs text-gray-600">Committed means verified originals. Reserved includes unfinished uploads. Previews and thumbnails do not use this allowance.</p>
    </section>
  );
}
