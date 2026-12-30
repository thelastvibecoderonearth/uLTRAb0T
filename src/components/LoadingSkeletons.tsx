export function SkeletonBlock({ className = '' }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse rounded-lg bg-slate-700/35 ${className}`}
    />
  );
}

export function CompactListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-2 py-2" role="status" aria-label="Loading items">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="flex items-center justify-between gap-3 rounded-lg border border-slate-400/10 bg-[#0D121A] px-3 py-2.5"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <SkeletonBlock className="h-4 w-28 shrink-0" />
            <SkeletonBlock className="h-3.5 w-44 max-w-full" />
          </div>
          <SkeletonBlock className="h-6 w-16 shrink-0" />
        </div>
      ))}
    </div>
  );
}

export function CustomerWorkspaceSkeleton() {
  return (
    <div
      className="flex min-h-screen flex-col bg-[#080B10] text-[#F1F5F9] lg:flex-row"
      role="status"
      aria-label="Loading workspace"
    >
      <aside className="hidden w-64 shrink-0 flex-col justify-between border-r border-slate-400/15 bg-[#0C1118] p-5 lg:flex">
        <div className="space-y-6">
          <div className="flex items-center gap-3">
            <img src="/icon.svg" alt="Ultimate Bot" className="h-9 w-9 rounded-xl" />
            <div className="space-y-1.5">
              <SkeletonBlock className="h-4 w-24" />
              <SkeletonBlock className="h-3 w-28" />
            </div>
          </div>
          <div className="space-y-2">
            {Array.from({ length: 5 }).map((_, i) => (
              <SkeletonBlock key={i} className="h-9 w-full rounded-xl" />
            ))}
          </div>
        </div>
        <div className="space-y-2.5 border-t border-slate-400/15 pt-4">
          <SkeletonBlock className="h-4 w-32" />
          <SkeletonBlock className="h-8 w-full rounded-xl" />
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <header className="pt-safe flex items-center justify-between border-b border-slate-400/15 bg-[#0C1118]/90 px-3.5 py-2.5 sm:px-6 sm:py-3.5">
          <SkeletonBlock className="h-5 w-36" />
          <div className="flex items-center gap-2">
            <SkeletonBlock className="h-8 w-20" />
            <SkeletonBlock className="h-8 w-20" />
          </div>
        </header>

        <main className="mx-auto max-w-5xl space-y-5 p-3.5 sm:space-y-6 sm:p-6">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="rounded-xl border border-slate-400/15 bg-[#10151D] p-3">
                <SkeletonBlock className="h-3 w-20" />
                <SkeletonBlock className="mt-2 h-4 w-28" />
              </div>
            ))}
          </div>

          <div className="space-y-4 rounded-2xl border border-slate-400/15 bg-[#10151D] p-4 sm:p-6">
            <div className="flex items-center justify-between">
              <SkeletonBlock className="h-5 w-44" />
              <SkeletonBlock className="h-8 w-24" />
            </div>
            <CompactListSkeleton rows={4} />
          </div>
        </main>
      </div>
    </div>
  );
}

export function AdminWorkspaceSkeleton() {
  return (
    <div
      className="min-h-screen bg-[#080B10] text-[#F1F5F9]"
      role="status"
      aria-label="Loading Admin Console"
    >
      <header className="pt-safe border-b border-slate-400/15 bg-[#0C1118]/90 px-3.5 py-2.5 sm:px-6">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <img src="/icon.svg" alt="Ultimate Bot" className="h-8 w-8 rounded-lg" />
            <span className="font-display text-sm font-semibold text-[#F1F5F9] sm:text-base">
              Ultimate Bot Admin
            </span>
          </div>
          <div className="hidden items-center gap-2 lg:flex">
            {Array.from({ length: 5 }).map((_, i) => (
              <SkeletonBlock key={i} className="h-7 w-24" />
            ))}
          </div>
          <div className="flex items-center gap-2">
            <SkeletonBlock className="h-8 w-8" />
            <SkeletonBlock className="h-8 w-20" />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-5 p-3.5 sm:p-6">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="rounded-2xl border border-slate-400/15 bg-[#10151D] p-3.5 sm:p-4">
              <SkeletonBlock className="h-3 w-24" />
              <SkeletonBlock className="mt-2 h-7 w-20" />
              <SkeletonBlock className="mt-2 h-3 w-32" />
            </div>
          ))}
        </div>

        <div className="space-y-3 rounded-2xl border border-slate-400/15 bg-[#10151D] p-4 sm:p-5">
          <div className="flex items-center justify-between gap-3">
            <SkeletonBlock className="h-5 w-44" />
            <SkeletonBlock className="h-8 w-44" />
          </div>
          <CompactListSkeleton rows={6} />
        </div>
      </main>
    </div>
  );
}
