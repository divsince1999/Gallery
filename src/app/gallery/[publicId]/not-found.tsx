export default function GalleryNotFound() {
  return (
    <main className="grid min-h-dvh place-items-center bg-neutral-950 px-5 py-12 text-neutral-100">
      <div className="max-w-md rounded-2xl border border-neutral-800 bg-neutral-900 p-6 sm:p-8">
        <h1 className="text-2xl font-semibold">Gallery unavailable</h1>
        <p className="mt-3 text-sm leading-relaxed text-neutral-300">
          This link may be incorrect, expired or no longer shared. Check that you opened the full link, or ask your photographer for the current one.
        </p>
      </div>
    </main>
  );
}
