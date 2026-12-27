/**
 * Small things the map and Exploration Mode both need from the page.
 */

/**
 * Rewrite a panel's contents without moving the person reading it.
 *
 * Panels are rebuilt whenever a detail arrives in the background, such as a
 * tag or a cover. Without this, each arrival would scroll the panel back to
 * the top and drop the keyboard focus out of it.
 */
export function rewriteInPlace(panel: HTMLElement, write: () => void) {
  const top = panel.scrollTop;
  const active = document.activeElement;
  const inside = active instanceof HTMLElement && active !== panel && panel.contains(active);
  const nameOf = (node: Element) =>
    node.getAttribute("aria-label") || node.textContent || "";
  const held = inside ? nameOf(active) : null;

  write();

  panel.scrollTop = top;
  if (held === null) return;
  const same = [...panel.querySelectorAll<HTMLElement>("button, a[href]")].find(
    (node) => nameOf(node) === held,
  );
  (same ?? panel).focus({ preventScroll: true });
}

/**
 * Whether a key press belongs to a text box or an open dialog. Escape has
 * nothing to do in an empty box, so there it goes to what is behind it.
 */
export function keyIsTaken(e: KeyboardEvent): boolean {
  if (document.querySelector("dialog[open]")) return true;
  return (
    e.target instanceof HTMLInputElement &&
    !(e.key === "Escape" && !e.target.value)
  );
}

/** Show a cover in a panel, or a note in its place when there is none to show. */
export function showCover(box: HTMLElement, url: string) {
  const none = () => {
    box.classList.add("detail__art--empty");
    box.textContent = "♪";
  };
  if (!url) return none();
  // A background says nothing when it fails, so an image finds out first.
  const image = new Image();
  image.onload = () => { box.style.backgroundImage = `url("${url}")`; };
  image.onerror = none;
  image.src = url;
}

/** The phone layout, where panels are sheets along the bottom. */
export const isNarrow = () => window.matchMedia("(max-width: 44rem)").matches;

/** …which exploring without a Galaxy also does on a tablet held upright. */
export const isSheet = () =>
  isNarrow() || window.matchMedia("(max-width: 60rem) and (orientation: portrait)").matches;
