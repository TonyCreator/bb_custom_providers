// TypeScript | src/app/components/collapsible-section.tsx | Accessible collapsible accordion section hidden by default

import { useState, type ReactNode } from "react";

export interface CollapsibleSectionProps {
  title: string;
  summary?: string | null;
  defaultOpen?: boolean;
  children: ReactNode;
}

export function CollapsibleSection({
  title,
  summary,
  defaultOpen = false,
  children,
}: CollapsibleSectionProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className="rounded-lg border border-border bg-muted/20">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-muted/40"
      >
        <span className="flex min-w-0 items-center gap-2">
          <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${
              open ? "rotate-90" : ""
            }`}
            aria-hidden="true"
          >
            <path d="M6 3.5L10.5 8L6 12.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="truncate text-xs font-semibold text-foreground">{title}</span>
        </span>
        {summary && (
          <span className="max-w-[55%] truncate font-mono text-[11px] text-muted-foreground">
            {summary}
          </span>
        )}
      </button>

      <div className={open ? "space-y-3 border-t border-border/70 p-3" : "hidden"}>
        {children}
      </div>
    </div>
  );
}
