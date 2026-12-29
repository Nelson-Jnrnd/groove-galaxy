/**
 * The page of one artist: the screen cut into slices of colour, one for each
 * family of styles, with the artist in the middle and those close to them
 * around. The explorer decides who is on it; this only sets the page.
 *
 * It is made of real buttons and links, so it needs no second version for a
 * keyboard or a screen reader.
 */
import { SKY, MORE, familyColor, familyOf } from "../lib/sky.ts";
import type { ExploreNode } from "../lib/explore.ts";

export interface Page {
  name: string;
  image: string;
  /** What is known about them, in a line. */
  facts: string;
  /** Their styles, or what is close to a genre. */
  styles: string[];
  color: string;
  links: { site: string; href: string }[];
  nodes: ExploreNode[];
  /** Who is around them is still being looked up. */
  waiting: boolean;
  /** The one family that is open, if one is. */
  only: string | null;
  /** Whether "new to you" means anything here. */
  marksNew: boolean;
  shown: (name: string) => string;
  go: (node: ExploreNode) => void;
  open: (family: string) => void;
  /** Where a style leads, when it is a place of its own. */
  visit?: (style: string) => void;
}

const BIG = '900 100px "Sofia Sans Extra Condensed"';
const SMALL = '700 100px "Sofia Sans"';
const pen = document.createElement("canvas").getContext("2d")!;
/** How wide some words are at a size, in pixels. */
function wide(text: string, size: number, font = BIG) {
  pen.font = font;
  return (pen.measureText(text).width * size) / 100;
}

/** The biggest a name can be in a width, over at most `most` lines. */
function fit(name: string, width: number, max: number, most = 2) {
  const words = name.split(" ");
  let best = { size: 0, lines: [name] };
  const ways: string[][] = [[name]];
  for (let i = 1; i < words.length && most > 1; i++) {
    ways.push([words.slice(0, i).join(" "), words.slice(i).join(" ")]);
    for (let j = i + 1; j < words.length && most > 2; j++) {
      ways.push([words.slice(0, i).join(" "), words.slice(i, j).join(" "), words.slice(j).join(" ")]);
    }
  }
  for (const lines of ways) {
    const size = Math.min(max / (lines.length > 1 ? 1.25 : 1), width / Math.max(...lines.map((l) => wide(l, 1))));
    // Another line has to be worth the height it takes.
    if (size > best.size * (lines.length > best.lines.length ? 1.3 : 1.02)) best = { size, lines };
  }
  return best;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, name = "", text?: string) {
  const node = document.createElement(tag);
  if (name) node.className = name;
  if (text !== undefined) node.textContent = text;
  return node;
}

/* ── placing things around the artist ── */

interface Item {
  /** The middle of its box, which holds a cover and the name under it. */
  x: number; y: number; w: number; h: number;
  r: number;
  start: number; end: number;
  node?: ExploreNode;
  family: string;
  text: string[];
  size: number;
}
interface Room { left: number; top: number; right: number; bottom: number }

/** How far the edge of the room is from a point, in a direction. */
function reach(room: Room, cx: number, cy: number, angle: number) {
  const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
  const across = dx > 0.0001 ? (room.right - cx) / dx : dx < -0.0001 ? (room.left - cx) / dx : 1e9;
  const along = dy > 0.0001 ? (room.bottom - cy) / dy : dy < -0.0001 ? (room.top - cy) / dy : 1e9;
  return Math.min(across, along);
}

const twoLines = (name: string, size: number, most: number) => {
  if (wide(name, size, SMALL) <= most || !name.includes(" ")) return [name];
  const words = name.split(" ");
  let best = [name, ""], least = Infinity;
  for (let i = 1; i < words.length; i++) {
    const lines = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    const w = Math.max(...lines.map((l) => wide(l, size, SMALL)));
    if (w < least) [best, least] = [lines, w];
  }
  return best;
};

/**
 * Everybody in the slice of their own style, the closest nearest the middle,
 * moved apart until no name covers another. Sizes are how well known they are.
 */
function arrange(page: Page, room: Room, cx: number, cy: number, middle: { w: number; h: number }) {
  const roomy = Math.min((room.right - room.left) / 390, (room.bottom - room.top) / 560);
  const scale = Math.max(room.right > 760 ? (room.bottom - room.top < 480 ? 1 : 1.2) : 0.86, Math.min(1.7, roomy));
  // A very small screen has room for the closest few only.
  const fits = ((room.right - room.left) * (room.bottom - room.top)) / 14000;
  const most = scale > 1.25 ? 20 : Math.max(6, Math.min(12, Math.floor(fits)));
  const nodes = page.nodes.slice().sort((a, b) => (b.match ?? 0) - (a.match ?? 0)).slice(0, most);
  const families = [...new Set(nodes.map((n) => familyOf(n.tag)))]
    .map((name) => ({ name, nodes: nodes.filter((n) => familyOf(n.tag) === name) }))
    .sort((a, b) => SKY.findIndex((s) => s.name === a.name) - SKY.findIndex((s) => s.name === b.name));
  const shares = families.map((f) => f.nodes.length + 1.3);
  // A whole turn, from the top.
  const from = -Math.PI / 2, to = from + 2 * Math.PI;
  const all = shares.reduce((a, b) => a + b, 0);
  // By the room there is in a direction and not by its angle alone: a phone
  // has far more of it above and below than on the sides.
  const STEPS = 360;
  const room2 = [0];
  for (let i = 0; i < STEPS; i++) {
    const far = reach(room, cx, cy, from + ((i + 0.5) / STEPS) * (to - from));
    room2.push(room2[i] + far ** 1.5);
  }
  const turn = (share: number) => {
    let i = 0;
    while (i < STEPS && room2[i + 1] < share * room2[STEPS]) i++;
    return from + (Math.min(i, STEPS) / STEPS) * (to - from);
  };
  let used = 0;
  const logs = nodes.map((n) => Math.log10(Math.max(n.listeners ?? 3000, 10)));
  const [low, high] = [Math.min(...logs), Math.max(...logs)];
  const items: Item[] = [];
  const sectors: { family: string; start: number; end: number }[] = [];
  let at = from;
  families.forEach((family, f) => {
    used += shares[f];
    const [start, end] = [at, f === families.length - 1 ? to : turn(used / all)];
    at = end;
    sectors.push({ family: family.name, start, end });
    family.nodes.forEach((node, i) => {
      const rank = nodes.indexOf(node) / Math.max(nodes.length - 1, 1);
      const angle = start + ((i + 0.5) / family.nodes.length) * (end - start);
      const inner = reach({ left: cx - middle.w / 2, right: cx + middle.w / 2, top: cy - middle.h / 2, bottom: cy + middle.h / 2 }, cx, cy, angle);
      const outer = reach(room, cx, cy, angle);
      const far = inner + (outer - inner) * (0.3 + 0.55 * rank);
      const share = high - low < 0.3 ? 0.5 : (logs[nodes.indexOf(node)] - low) / (high - low);
      const r = (17 + 12 * share) * scale;
      const size = Math.round(13 * Math.min(scale, 1.2));
      const text = twoLines(page.shown(node.name), size, 88 * scale);
      items.push({
        x: cx + Math.cos(angle) * far, y: cy + Math.sin(angle) * far,
        w: Math.max(2 * r, ...text.map((t) => wide(t, size, SMALL))) + 8, h: 2 * r + text.length * size * 1.12 + 8,
        r, start, end, node, family: family.name, text, size,
      });
    });
    if (family.name !== MORE) {
      const angle = (start + end) / 2;
      const far = reach(room, cx, cy, angle) * 0.9;
      const size = 25 * scale;
      const text = family.name.includes(" & ") ? family.name.replace(" & ", " &\n").split("\n") : [family.name];
      items.push({
        x: cx + Math.cos(angle) * far, y: cy + Math.sin(angle) * far,
        w: Math.max(...text.map((t) => wide(t, size))) + 10, h: text.length * size * 0.9 + 8,
        r: 0, start, end, family: family.name, text, size,
      });
    }
  });

  const spot = (i: Item) => i.y - i.h / 2 + (i.r || i.h / 2);
  const inside = (i: Item) => {
    i.x = Math.min(Math.max(i.x, room.left + i.w / 2), room.right - i.w / 2);
    i.y = Math.min(Math.max(i.y, room.top + i.h / 2), room.bottom - i.h / 2);
  };
  const ROUNDS = 420;
  for (let round = 0; round < ROUNDS; round++) {
    for (const i of items) {
      // Within its own slice, the disc and not only the name.
      if (round < ROUNDS - 60 && i.end - i.start < Math.PI * 1.9) {
        const dx = i.x - cx, dy = spot(i) - cy;
        const far = Math.hypot(dx, dy);
        const mid = (i.start + i.end) / 2;
        let off = Math.atan2(dy, dx) - mid;
        off -= Math.round(off / (2 * Math.PI)) * 2 * Math.PI;
        const edge = Math.max((i.end - i.start) / 2 - Math.asin(Math.min(1, ((i.r || i.w * 0.3) + 5) / Math.max(far, 1))), 0);
        if (Math.abs(off) > edge) {
          const turned = mid + Math.sign(off) * (edge + (Math.abs(off) - edge) * 0.7);
          i.x += cx + Math.cos(turned) * far - i.x;
          i.y += cy + Math.sin(turned) * far - spot(i);
        }
      }
      const ox = (i.w + middle.w) / 2 - Math.abs(i.x - cx);
      const oy = (i.h + middle.h) / 2 - Math.abs(i.y - cy);
      if (ox > 0 && oy > 0) {
        // On a low screen there may be no room above or below the artist.
        const beside = (room.bottom - room.top - middle.h) / 2 < i.h + 4 && room.right > 760;
        if (ox < oy || beside) i.x += Math.sign(i.x - cx || 1) * ox;
        else i.y += Math.sign(i.y - cy || 1) * oy;
      }
      inside(i);
    }
    for (let a = 0; a < items.length; a++) {
      for (let b = a + 1; b < items.length; b++) {
        const [p, q] = [items[a], items[b]];
        const ox = (p.w + q.w) / 2 - Math.abs(p.x - q.x);
        const oy = (p.h + q.h) / 2 - Math.abs(p.y - q.y);
        if (ox <= 0 || oy <= 0) continue;
        // Where it is narrow there is nowhere to go sideways.
        if (ox * (room.right < 760 ? 2.4 : 1) < oy) {
          const push = (Math.sign(p.x - q.x || 1) * ox) / 2;
          p.x += push; q.x -= push;
        } else {
          const push = (Math.sign(p.y - q.y || 1) * oy) / 2;
          p.y += push; q.y -= push;
        }
        inside(p); inside(q);
      }
    }
  }
  return { items, sectors, spot };
}

/* ── the page itself ── */

/** `from` is where the artist was pressed, in stage pixels. */
export function mountFocus(stage: HTMLElement, signal: AbortSignal, from?: { x: number; y: number }) {
  const root = el("section", "focus");
  root.id = "focus";
  const everyone = el("button", "focus__all");
  everyone.type = "button";
  everyone.hidden = true;
  everyone.addEventListener("click", () => {
    if (!page?.only) return;
    page.open(page.only);
    // This button is gone now, and a keyboard would be left nowhere.
    root.querySelector<HTMLElement>(".focus__name")?.focus({ preventScroll: true });
  });
  stage.append(everyone, root);
  let page: Page | null = null;
  /** The cover that was pressed, for the next page to start from. */
  let pressed: { x: number; y: number; width: number; name?: string } | null = null;
  if (from) {
    const at = stage.getBoundingClientRect();
    pressed = { x: at.x + from.x, y: at.y + from.y, width: 60 };
  }
  let last = "";
  let waited = false;
  /** Kept between two drawings, so that a cover doesn't blink. */
  const covers = new Map<string, HTMLImageElement>();
  const failed = new Set<string>();
  const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** A round cover, or the first letter until there is one. */
  function disc(className: string, name: string, image: string, size: number, letter: number) {
    const face = el("span", className);
    face.style.width = face.style.height = `${size}px`;
    const initial = el("span", "face__letter", page!.shown(name).replace(/^the /i, "").charAt(0).toUpperCase());
    initial.style.fontSize = `${letter}px`;
    face.append(initial);
    if (image && !failed.has(image)) {
      const key = `${className} ${name} ${image}`;
      let img = covers.get(key);
      if (!img) {
        const made = img = new Image();
        made.referrerPolicy = "no-referrer";
        made.alt = "";
        made.onerror = () => { failed.add(image); covers.delete(key); made.remove(); };
        made.src = image;
        covers.set(key, made);
      }
      face.append(img);
    }
    return face;
  }

  function person({ node, r, text, size }: Item & { node: ExploreNode }) {
    const p = page!;
    const button = el("button", "who");
    button.type = "button";
    button.dataset.name = node.name;
    button.style.fontSize = `${size}px`;
    const face = disc("face", node.name, node.image, 2 * r, r * 1.25);
    if (p.marksNew && node.status !== "galaxy") face.append(el("span", "face__new", "+"));
    const label = el("span", "who__name");
    text.forEach((line, i) => label.append(...(i ? [el("br")] : []), line));
    button.append(face, label);
    button.setAttribute("aria-label", [
      p.shown(node.name),
      node.tag ?? "",
      p.marksNew ? (node.status === "galaxy" ? "on your map" : "new to you") : "",
    ].filter(Boolean).join(", "));
    button.addEventListener("click", () => {
      const at = face.getBoundingClientRect();
      pressed = { x: at.x + at.width / 2, y: at.y + at.height / 2, width: at.width, name: node.name };
      p.go(node);
    });
    return button;
  }

  function family(name: string, text: string[]) {
    const button = el("button", "family");
    button.type = "button";
    text.forEach((line, i) => button.append(...(i ? [el("br")] : []), line));
    button.setAttribute("aria-label", page!.only ? "Show every style again" : `Only ${name}`);
    button.addEventListener("click", () => page!.open(name));
    return button;
  }

  function foot() {
    const p = page!;
    const box = el("div", "focus__foot");
    const words = el("p", "focus__facts", p.facts);
    p.styles.forEach((style, i) => {
      const text = i ? style : style.charAt(0).toUpperCase() + style.slice(1);
      words.append(i ? ", " : p.facts ? " " : "");
      if (p.visit) {
        const button = el("button", "focus__style", text);
        button.type = "button";
        button.addEventListener("click", () => p.visit!(style));
        words.append(button);
      } else words.append(text);
      if (i === p.styles.length - 1) words.append(".");
    });
    if (p.marksNew && p.nodes.some((n) => n.status !== "galaxy")) {
      words.append(" ", el("span", "face__new", "+"), " is new to you.");
    }
    const links = el("p", "focus__links");
    p.links.forEach(({ site, href }, i) => {
      const a = el("a", i ? "hear" : "hear hear--first", site);
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.setAttribute("aria-label", `Listen on ${site} (opens a new tab)`);
      links.append(a);
    });
    box.append(words, links);
    return box;
  }

  function put(node: HTMLElement, x: number, y: number) {
    node.style.left = `${x.toFixed(1)}px`;
    node.style.top = `${y.toFixed(1)}px`;
    return node;
  }

  function slice(cx: number, cy: number, far: number, start: number, end: number, color: string) {
    const at = (t: number) => `${(cx + Math.cos(t) * far).toFixed(1)} ${(cy + Math.sin(t) * far).toFixed(1)}`;
    const mid = [0.25, 0.5, 0.75].map((t) => `L${at(start + (end - start) * t)}`).join("");
    return `<path d="M${cx} ${cy}L${at(start)}${mid}L${at(end)}Z" fill="${color}" stroke="#fff" stroke-width="5" stroke-linejoin="round"/>`;
  }

  function write(W: number, H: number) {
    const p = page!;
    const bar = foot();
    root.append(bar);
    const bottom = H - bar.offsetHeight;
    const big = W > 760;
    const across = big ? Math.min(210, bottom * 0.36) : Math.min(122, bottom * 0.3);
    const { size, lines } = fit(p.shown(p.name), big ? 400 : 204, big ? Math.min(92, bottom * 0.17) : Math.min(54, bottom * 0.16));
    const tall = size * 0.86 * lines.length;
    const h = el("h1", "focus__name");
    h.tabIndex = -1;
    h.style.fontSize = `${size}px`;
    h.setAttribute("aria-label", p.shown(p.name));
    lines.forEach((line, i) => h.append(...(i ? [el("br")] : []), line));

    const cx = W / 2, cy = bottom / 2;
    const w = Math.max(across, ...lines.map((l) => wide(l, size))) + 30;
    const middle = put(el("div", "middle"), cx, cy);
    const face = disc("star-face", p.name, p.image, across, across * 0.7);
    face.style.background = p.color;
    middle.append(face, h);

    const ground = el("div", "focus__ground");
    const around: HTMLElement[] = [];
    if (p.nodes.length) {
      const all = arrange(p, { left: 6, top: 8, right: W - 6, bottom: bottom - 6 }, cx, cy, { w, h: across + tall + 14 });
      ground.innerHTML = `<svg width="${W}" height="${bottom}" viewBox="0 0 ${W} ${bottom}" aria-hidden="true">${
        all.sectors.map((s) => slice(cx, cy, W + H, s.start, s.end, familyColor(s.family))).join("")
      }</svg>`;
      for (const i of all.items) {
        around.push(i.node
          ? put(person({ ...i, node: i.node }), i.x, all.spot(i) - i.r)
          : put(family(i.family, i.text), i.x, i.y));
      }
    }
    // Who it is about comes first for somebody who hears the page.
    root.prepend(ground, middle, ...around);
  }

  function draw() {
    if (!page || signal.aborted) return;
    const { only, name } = page;
    root.className = `focus${only ? " is-only" : ""}`;
    root.setAttribute("aria-label", page.shown(name));
    everyone.hidden = !only;
    everyone.textContent = `Only ${only}. Show every style`;
    const W = root.clientWidth, H = root.clientHeight;
    if (!W || !H) return;
    const arrived = last !== name;
    const { activeElement } = document;
    const held = activeElement instanceof HTMLElement && root.contains(activeElement)
      ? activeElement.getAttribute("aria-label") ?? activeElement.textContent : null;
    const before = new Map(arrived ? [] : [...root.querySelectorAll<HTMLElement>(".who")]
      .map((n) => [n.dataset.name, n.getBoundingClientRect()] as const));
    root.replaceChildren();
    write(W, H);
    if (held !== null) {
      const same = [...root.querySelectorAll<HTMLElement>("button, a")]
        .find((b) => (b.getAttribute("aria-label") ?? b.textContent) === held);
      (same ?? root.querySelector<HTMLElement>(".focus__name"))?.focus({ preventScroll: true });
    }
    if (!still()) {
      const face = root.querySelector<HTMLElement>(".star-face")!;
      if (arrived && pressed && (!pressed.name || pressed.name === name)) {
        // The cover that was pressed is the one that is now in the middle.
        const now = face.getBoundingClientRect();
        face.animate([
          { transform: `translate(${pressed.x - now.x - now.width / 2}px, ${pressed.y - now.y - now.height / 2}px) scale(${pressed.width / now.width})` },
          { transform: "none" },
        ], { duration: 420, easing: "cubic-bezier(.2,.8,.2,1)" });
      }
      for (const n of root.querySelectorAll<HTMLElement>(".who, .family")) {
        const was = n.dataset.name && before.get(n.dataset.name);
        const now = n.getBoundingClientRect();
        if (was) {
          n.animate([{ translate: `${was.x + was.width / 2 - now.x - now.width / 2}px ${was.y - now.y}px` }, { translate: "0 0" }],
            { duration: 300, easing: "ease-out" });
        } else if (arrived || waited) {
          n.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: 120, fill: "backwards" });
        }
      }
    }
    if (arrived) pressed = null;
    last = name;
    waited = page.waiting;
  }

  // Turning a phone or a typeface arriving changes what fits.
  const size = new ResizeObserver(() => draw());
  size.observe(root);
  document.fonts?.addEventListener("loadingdone", draw, { signal });
  return {
    paint(next: Page) {
      if (page && page.name !== next.name) covers.clear();
      page = next;
      draw();
    },
    destroy() {
      size.disconnect();
      root.remove();
      everyone.remove();
    },
  };
}
