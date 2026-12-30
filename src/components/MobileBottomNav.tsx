export interface MobileNavItem {
  key: string;
  label: string;
  icon: React.ReactNode;
  badge?: string | number;
}

export default function MobileBottomNav({
  items,
  activeKey,
  onSelect,
}: {
  items: MobileNavItem[];
  activeKey: string;
  onSelect: (key: string) => void;
}) {
  return (
    <nav
      aria-label="Mobile Bottom Navigation"
      className="telegram-bottom-nav pb-safe fixed inset-x-0 bottom-0 z-40 lg:hidden"
    >
      <div className="mx-auto flex max-w-lg items-stretch justify-around px-1 pt-1">
        {items.map((item) => {
          const active = item.key === activeKey;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onSelect(item.key)}
              className={`relative flex min-h-[54px] min-w-0 flex-1 touch-manipulation flex-col items-center justify-center gap-0.5 rounded-xl py-1 transition-colors ${
                active ? 'text-[#34D399]' : 'text-[#94A3B8] hover:text-[#F1F5F9]'
              }`}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 h-0.5 w-8 rounded-full bg-[#10B981]"
                />
              )}
              <div
                className={`relative flex h-7 w-10 items-center justify-center rounded-full transition-colors ${
                  active ? 'bg-emerald-500/15' : ''
                }`}
              >
                {item.icon}
                {item.badge !== undefined && Number(item.badge) > 0 && (
                  <span className="absolute -top-0.5 right-0 rounded-full bg-[#10B981] px-1.5 font-mono text-[10px] font-bold tabular-nums text-[#04120B]">
                    {item.badge}
                  </span>
                )}
              </div>
              <span className="max-w-full truncate px-1 text-[11px] font-semibold tracking-tight">
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
