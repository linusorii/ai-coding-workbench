/**
 * Suspense fallback for lazily-loaded routes — mirrors the page grid so the
 * transition into real content does not shift layout.
 */
export default function RouteFallback() {
  return (
    <div className="grid grid-cols-12 gap-4" aria-busy="true" aria-label="Loading page">
      <div className="col-span-12 space-y-2">
        <div className="v-skeleton h-7 w-40" />
        <div className="v-skeleton h-4 w-72" />
      </div>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="col-span-12 sm:col-span-6 xl:col-span-3">
          <div className="v-skeleton h-[118px] w-full rounded-lg" />
        </div>
      ))}
      <div className="col-span-12 xl:col-span-8">
        <div className="v-skeleton h-[420px] w-full rounded-lg" />
      </div>
      <div className="col-span-12 xl:col-span-4">
        <div className="v-skeleton h-[420px] w-full rounded-lg" />
      </div>
    </div>
  );
}
