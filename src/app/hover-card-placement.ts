// TypeScript | src/app/hover-card-placement.ts | Where a hover card goes relative to its trigger

export interface HoverPlacement {
  left: number;
  top: number;
}

interface Box {
  width: number;
  height: number;
}

interface Anchor extends Box {
  left: number;
  top: number;
  bottom: number;
}

const GAP_PX = 8;
const MARGIN_PX = 8;

/**
 * Centers the card over the trigger and puts it above. A card that does not
 * fit above goes below; one that fits neither way keeps the viewport margin.
 */
export function placeHoverCard(anchor: Anchor, card: Box, viewport: Box): HoverPlacement {
  const maxLeft = Math.max(MARGIN_PX, viewport.width - card.width - MARGIN_PX);
  const centered = anchor.left + anchor.width / 2 - card.width / 2;
  const left = Math.min(Math.max(MARGIN_PX, centered), maxLeft);
  const above = anchor.top - GAP_PX - card.height;
  if (above >= MARGIN_PX) return { left, top: above };
  const maxTop = Math.max(MARGIN_PX, viewport.height - card.height - MARGIN_PX);
  return { left, top: Math.min(anchor.bottom + GAP_PX, maxTop) };
}
