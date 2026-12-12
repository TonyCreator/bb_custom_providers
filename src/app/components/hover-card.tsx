import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { placeHoverCard, type HoverPlacement } from "../hover-card-placement.ts";

interface HoverCardProps {
  children: ReactNode;
  content: ReactNode;
  className?: string;
}

/** The composer clips plugin actions; the tooltip must render outside that container. */
export function HoverCard({ children, content, className }: HoverCardProps) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const surfaceId = useId();
  const [placement, setPlacement] = useState<HoverPlacement | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const leaveTimer = useRef<number | undefined>(undefined);
  const open = !dismissed && (hovered || focused);

  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);

  useLayoutEffect(() => {
    if (!open) return;
    const anchor = anchorRef.current;
    const card = cardRef.current;
    if (!anchor || !card) return;
    const place = () => {
      const next = placeHoverCard(anchor.getBoundingClientRect(), card.getBoundingClientRect(), {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      setPlacement((previous) => previous?.left === next.left && previous.top === next.top ? previous : next);
    };
    place();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(anchor);
    observer?.observe(card);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDismissed(true);
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const onMouseEnter = () => {
    window.clearTimeout(leaveTimer.current);
    setDismissed(false);
    setHovered(true);
  };
  const onMouseLeave = () => {
    // Let the pointer cross the gap to the card without closing it.
    window.clearTimeout(leaveTimer.current);
    leaveTimer.current = window.setTimeout(() => setHovered(false), 160);
  };

  return (
    <>
      <span
        ref={anchorRef}
        className={className}
        tabIndex={0}
        aria-describedby={open ? surfaceId : undefined}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        onFocus={() => { setFocused(true); setDismissed(false); }}
        onBlur={() => setFocused(false)}
      >
        {children}
      </span>
      {open ? createPortal(
        <div
          id={surfaceId}
          ref={cardRef}
          role="tooltip"
          onMouseEnter={onMouseEnter}
          onMouseLeave={onMouseLeave}
          className="fixed z-[60] max-h-[calc(100dvh-1rem)] w-[min(23rem,calc(100vw-1rem))] overflow-auto rounded-lg border border-border bg-popover p-3 text-xs text-popover-foreground shadow-md"
          style={{ left: placement?.left, top: placement?.top, visibility: placement ? "visible" : "hidden" }}
        >
          {content}
        </div>,
        document.body,
      ) : null}
    </>
  );
}
