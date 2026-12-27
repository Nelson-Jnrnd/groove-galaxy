/**
 * Which names fit on the canvas.
 *
 * Every bubble big enough gets to ask for its name to be written, and where
 * two would land on top of each other neither can be read. So names are
 * placed one at a time, most important first, and one that would touch a
 * name already placed is left out until the visitor zooms in or hovers.
 *
 * No canvas here: the caller measures the text and does the drawing.
 */

export interface LabelBox {
  /** Centre of the text. */
  x: number;
  /** Top of the text. */
  y: number;
  width: number;
  height: number;
  /** Other spots to try, best first, when there is no room at the first. */
  elsewhere?: { x: number; y: number }[];
  /** Higher is placed first. Ties keep the order they came in. */
  priority: number;
  /** Drawn whatever it lands on: the name of what is being looked at. */
  always?: boolean;
}

/** The labels to draw, in the order they were given. */
export function fitLabels<T extends LabelBox>(labels: T[], gap = 3): T[] {
  const order = labels
    .map((label, i) => ({ label, i }))
    .sort(
      (a, b) =>
        Number(b.label.always ?? false) - Number(a.label.always ?? false) ||
        b.label.priority - a.label.priority ||
        a.i - b.i,
    );

  const placed: T[] = [];
  const kept = new Set<number>();
  for (const { label, i } of order) {
    const clearAt = ({ x, y }: { x: number; y: number }) =>
      placed.every(
        (p) =>
          Math.abs(p.x - x) >= (p.width + label.width) / 2 + gap ||
          y >= p.y + p.height + gap ||
          p.y >= y + label.height + gap,
      );
    if (!clearAt(label)) {
      const free = label.elsewhere?.find(clearAt);
      if (free) Object.assign(label, free);
      else if (!label.always) continue;
    }
    placed.push(label);
    kept.add(i);
  }
  return labels.filter((_, i) => kept.has(i));
}

/**
 * Where to centre a name so that it stays on the canvas. One whose bubble is
 * itself off the edge is left alone, to slide out of view along with it.
 */
export function insideX(x: number, textWidth: number, width: number, pad = 6): number {
  if (x < 0 || x > width) return x;
  const half = textWidth / 2 + pad;
  return half * 2 >= width ? width / 2 : Math.min(Math.max(x, half), width - half);
}

/** Names longer than this are cut on the canvas; the panel has them whole. */
const MAX_CHARS = 28;

export function shorten(name: string, max = MAX_CHARS): string {
  // By code point, so an emoji or a rare kanji is never cut in half.
  const chars = [...name];
  if (chars.length <= max) return name;
  return chars.slice(0, max - 1).join("").trimEnd() + "…";
}
