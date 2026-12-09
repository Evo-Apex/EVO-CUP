import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

interface TabsCtx {
  value: string;
  setValue: (next: string) => void;
}

const TabsContext = createContext<TabsCtx | null>(null);

export function Tabs({
  value,
  defaultValue,
  onValueChange,
  className,
  children,
}: {
  value?: string;
  defaultValue: string;
  onValueChange?: (value: string) => void;
  className?: string;
  children: ReactNode;
}) {
  const [internal, setInternal] = useState(defaultValue);
  const current = value ?? internal;

  const ctx = useMemo<TabsCtx>(
    () => ({
      value: current,
      setValue: (next) => {
        if (value === undefined) setInternal(next);
        onValueChange?.(next);
      },
    }),
    [current, value, onValueChange],
  );

  return (
    <TabsContext.Provider value={ctx}>
      <div className={className}>{children}</div>
    </TabsContext.Provider>
  );
}

export function TabsList({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        "inline-flex flex-wrap gap-1 border border-line/80 bg-void/40 p-1",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function TabsTrigger({
  value,
  className,
  children,
}: {
  value: string;
  className?: string;
  children: ReactNode;
}) {
  const ctx = useContext(TabsContext);
  const active = ctx?.value === value;
  return (
    <button
      type="button"
      onClick={() => ctx?.setValue(value)}
      className={cn(
        "px-3 py-1.5 font-display text-xs font-semibold uppercase tracking-[0.16em] transition-colors",
        active
          ? "bg-ember text-[color:var(--on-accent)]"
          : "text-muted hover:bg-white/5 hover:text-ink",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function TabsContent({
  value,
  className,
  children,
}: {
  value: string;
  className?: string;
  children: ReactNode;
}) {
  const ctx = useContext(TabsContext);
  if (ctx?.value !== value) return null;
  return <div className={className}>{children}</div>;
}
