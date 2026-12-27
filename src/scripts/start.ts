/**
 * Where an exploration without a history starts: one question, and the
 * genres in orbit around it.
 *
 * It is drawn in the same terms as the System that comes next (a middle,
 * orbits, a sector per kind of music), but in real buttons: there are few
 * enough of them, and they have to be found by keyboard and screen reader.
 */
import * as api from "../lib/artists.ts";
import type { GenreFile } from "../lib/genres.ts";
import { SKY } from "../lib/sky.ts";
import type { Place } from "../lib/viewstate.ts";
import { fold, wireFinder } from "./finder.ts";
import { artistRow, NOTHING_BY_THAT_NAME, suggestPlaces } from "./explorer.ts";
import { isNarrow, keyIsTaken } from "./panel.ts";

export interface StartHost {
  genres: GenreFile;
  /** `from` is where the chosen star is, in stage pixels. */
  onChoose: (place: Place, from?: { x: number; y: number }) => void;
  onExit: () => void;
  /** Something to say first: what was asked for doesn't exist. */
  note?: string;
}

export interface Start {
  say(note: string): void;
  destroy(): void;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

/** Too small for every genre at once: the families first, then one of them. */
const isSmall = () =>
  window.matchMedia(
    "(max-width: 44rem), (max-height: 38rem), (max-width: 56rem) and (max-height: 44rem)",
  ).matches;

/** More than this from one family, and the big sky turns into a wall. */
const PER_FAMILY = 5;
/** Radius of each star of a family. They differ only so as not to look stamped. */
const DISC = [17, 10, 12, 9, 11];

interface Star {
  button: HTMLButtonElement;
  orbit: number;
  /** Where along its orbit, in turns. */
  turn: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** From the middle of the button up to the middle of its disc. */
  sink: number;
}

export function showStart(host: StartHost): Start {
  const root = $("start");
  const ask = $("start-ask");
  const sky = $("start-sky");
  const input = $<HTMLInputElement>("start-search");
  const back = $("start-exit");
  const life = new AbortController();
  const { signal } = life;
  /** Something was chosen, and this is on its way out. */
  let chosen = false;
  const choose: StartHost["onChoose"] = (place, from) => {
    chosen = true;
    host.onChoose(place, from);
  };
  const note = $("start-note");
  function say(text: string) {
    chosen = false;
    note.textContent = text;
    note.hidden = !text;
  }
  say(host.note ?? "");
  /** The family that is open, on a small screen. */
  let open: number | null = null;

  root.hidden = false;

  function star(name: string, color: string, radius: number, lead: boolean) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "star" + (lead ? " star--lead" : "");
    button.style.setProperty("--c", color);
    const disc = document.createElement("span");
    disc.className = "star__disc";
    disc.style.width = disc.style.height = `${2 * radius}px`;
    const label = document.createElement("span");
    label.className = "star__name";
    label.textContent = name;
    button.append(disc, label);
    sky.append(button);
    return button;
  }

  function genreStar(name: string, color: string, radius: number, lead: boolean) {
    const button = star(name, color, radius, lead);
    button.addEventListener("click", () => {
      const disc = button.firstElementChild!.getBoundingClientRect();
      const stage = root.getBoundingClientRect();
      choose(
        { kind: "genre", name },
        { x: disc.left + disc.width / 2 - stage.left, y: disc.top + disc.height / 2 - stage.top },
      );
    });
    return button;
  }

  const put = (button: HTMLElement, x: number, y: number) => {
    button.style.transform =
      `translate(${(x - button.offsetWidth / 2).toFixed(1)}px, ${(y - button.offsetHeight / 2).toFixed(1)}px)`;
  };

  /**
   * Three ellipses around the question. Every family has its own direction;
   * its broadest genre rides the inner orbit. Names slide along their orbit
   * until none touches another, and never leave it. False when they can't.
   */
  function drawWide(): boolean {
    const W = sky.clientWidth;
    const H = sky.clientHeight;
    const outer = { x: Math.min(W / 2 - 62, H * 0.86), y: H / 2 - 44 };
    const inner = {
      x: Math.min(ask.offsetWidth / 2 + 74, outer.x * 0.66),
      y: ask.offsetHeight / 2 + (H > 620 ? 58 : 50),
    };
    const orbits = [0, 0.5, 1].map((t) => ({
      rx: inner.x + (outer.x - inner.x) * t,
      ry: inner.y + (outer.y - inner.y) * t,
    }));

    // Even steps along the ellipse and not in angle, or its flat top and
    // bottom would crowd.
    const STEPS = 720;
    const lengths = orbits.map(({ rx, ry }) => {
      const sum = [0];
      for (let i = 1; i <= STEPS; i++) {
        const a = ((i - 1) / STEPS) * Math.PI * 2;
        const b = (i / STEPS) * Math.PI * 2;
        sum.push(
          sum[i - 1] +
            Math.hypot(rx * (Math.cos(b) - Math.cos(a)), ry * (Math.sin(b) - Math.sin(a))),
        );
      }
      return sum;
    });
    const at = (orbit: number, turn: number) => {
      const sum = lengths[orbit];
      const wanted = (((turn % 1) + 1) % 1) * sum[STEPS];
      let i = 0;
      while (i < STEPS - 1 && sum[i + 1] < wanted) i++;
      const a = (i / STEPS) * Math.PI * 2;
      return {
        x: W / 2 + orbits[orbit].rx * Math.cos(a),
        y: H / 2 + orbits[orbit].ry * Math.sin(a),
      };
    };

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("sky__lines");
    svg.setAttribute("aria-hidden", "true");
    const rings = orbits.map(({ rx, ry }) => {
      const ring = document.createElementNS(svg.namespaceURI, "ellipse") as SVGEllipseElement;
      for (const [k, v] of Object.entries({ cx: W / 2, cy: H / 2, rx, ry })) {
        ring.setAttribute(k, String(v));
      }
      svg.append(ring);
      return ring;
    });
    sky.append(svg);

    const stars: Star[] = [];
    SKY.forEach((family, f) => {
      family.genres.slice(0, PER_FAMILY).forEach((genre, i) => {
        const button = genreStar(genre, family.color, DISC[i], i === 0);
        const orbit = i === 0 ? 0 : i < 3 ? 1 : 2;
        const aside = i === 0 ? 0 : i % 2 ? -0.25 : 0.25;
        const disc = button.firstElementChild as HTMLElement;
        const item: Star = {
          button,
          orbit,
          // Rock, the second family, is straight up.
          turn: (f + 0.5 + aside + (orbit === 2 ? 0.12 : 0)) / SKY.length - 0.25 - 1.5 / SKY.length,
          x: 0,
          y: 0,
          width: button.offsetWidth,
          height: button.offsetHeight,
          sink: button.offsetHeight / 2 - disc.offsetHeight / 2,
        };
        settle(item);
        stars.push(item);
        const light = (on: boolean) => {
          rings[orbit].classList.toggle("is-near", on);
          rings[orbit].style.setProperty("--c", family.color);
        };
        button.addEventListener("mouseenter", () => light(true));
        button.addEventListener("mouseleave", () => light(false));
        button.addEventListener("focus", () => light(true));
        button.addEventListener("blur", () => light(false));
      });
    });

    function settle(s: Star) {
      const p = at(s.orbit, s.turn);
      s.x = p.x;
      s.y = p.y + s.sink;
    }
    /** Which way along its orbit takes a star away from a point. */
    function away(s: Star, from: { x: number; y: number }) {
      const ahead = at(s.orbit, s.turn + 0.004);
      const behind = at(s.orbit, s.turn - 0.004);
      return (
        Math.sign((ahead.x - behind.x) * (s.x - from.x) + (ahead.y - behind.y) * (s.y - from.y)) || 1
      );
    }

    // Things that stay put: the way out, and the question itself.
    const origin = sky.getBoundingClientRect();
    const fixed = [back, ask].map((node) => {
      const r = node.getBoundingClientRect();
      return {
        x: r.left - origin.left + r.width / 2,
        y: r.top - origin.top + r.height / 2,
        width: r.width,
        height: r.height,
      };
    });
    const touching = (a: Omit<Star, "button" | "orbit" | "turn" | "sink">, b: typeof a) =>
      Math.abs(a.x - b.x) < (a.width + b.width) / 2 + 5 &&
      Math.abs(a.y - b.y) < (a.height + b.height) / 2 + 2;
    const STEP = 0.0011;
    let settled = false;
    for (let pass = 0; pass < 500; pass++) {
      let moved = false;
      stars.forEach((a, i) => {
        for (const b of stars.slice(i + 1)) {
          if (!touching(a, b)) continue;
          const [da, db] = [away(a, b), away(b, a)];
          a.turn += da * STEP;
          b.turn += db * STEP;
          settle(a);
          settle(b);
          moved = true;
        }
        for (const b of fixed) {
          if (!touching(a, b)) continue;
          a.turn += away(a, b) * STEP;
          settle(a);
          moved = true;
        }
      });
      if (!moved) {
        settled = true;
        break;
      }
    }
    for (const s of stars) put(s.button, s.x, s.y);
    return settled;
  }

  /** Three by three, a little uneven, the way a sky is. */
  const SPOTS = [
    [0.17, 0.17], [0.5, 0.12], [0.83, 0.19],
    [0.83, 0.52], [0.82, 0.85], [0.5, 0.8],
    [0.18, 0.86], [0.17, 0.51], [0.5, 0.46],
  ];

  function drawFamilies() {
    const W = sky.clientWidth;
    const H = sky.clientHeight;
    // Bigger letters need bigger places.
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
    const tall = Math.min(118 * rem, H / 3 - 4);
    const radius = Math.max(9, Math.min(25, tall * 0.21));
    SKY.forEach((family, f) => {
      const button = star(family.name, family.color, radius, true);
      button.classList.add("star--family");
      button.style.width = `${Math.min(112 * rem, W / 3)}px`;
      button.style.minHeight = `${tall}px`;
      button.setAttribute("aria-label", `${family.name}, ${family.genres.length} genres`);
      for (let i = 0; i < 4; i++) {
        const angle = 2.75 + i * 1.12 + (f % 3) * 0.16;
        const r = 3.5 + ((i * 7 + f) % 3);
        const moon = document.createElement("span");
        moon.className = "star__moon";
        moon.style.width = moon.style.height = `${2 * r}px`;
        moon.style.left = `${radius - 1.4 + Math.cos(angle) * (radius + 13) - r}px`;
        moon.style.top = `${radius - 1.4 + Math.sin(angle) * (radius + 9) - r}px`;
        button.firstElementChild!.append(moon);
      }
      button.addEventListener("click", () => {
        open = f;
        draw();
        sky.querySelector<HTMLElement>(".sky__up")?.focus({ preventScroll: true });
      });
      const [x, y] = SPOTS[f];
      const half = button.offsetHeight / 2;
      put(button, x * W, Math.min(Math.max(y * H, half + 4), H - half - 2));
    });
  }

  function drawFamily(f: number) {
    const family = SKY[f];
    const cx = sky.clientWidth / 2;
    const cy = sky.clientHeight / 2 + 6;
    const R = { x: Math.min(sky.clientWidth * 0.36, 210), y: sky.clientHeight * 0.36 };

    const up = document.createElement("button");
    up.type = "button";
    up.className = "explore__btn sky__up";
    up.textContent = "← All genres";
    up.addEventListener("click", () => closeFamily());
    const orbit = document.createElement("div");
    orbit.className = "sky__orbit";
    orbit.style.cssText =
      `left:${cx - R.x}px;top:${cy - R.y}px;width:${2 * R.x}px;height:${2 * R.y}px`;
    const title = document.createElement("h2");
    title.className = "sky__title";
    title.textContent = family.name;
    title.style.left = `${cx}px`;
    title.style.top = `${cy}px`;
    sky.append(up, orbit, title);

    family.genres.forEach((genre, i) => {
      const button = genreStar(genre, family.color, i ? 17 : 23, i === 0);
      const angle = -Math.PI / 2 + (i / family.genres.length) * Math.PI * 2;
      const disc = button.firstElementChild as HTMLElement;
      put(
        button,
        cx + Math.cos(angle) * R.x,
        // The disc sits on the orbit, and its name below it.
        cy + Math.sin(angle) * R.y + button.offsetHeight / 2 - disc.offsetHeight / 2,
      );
    });
  }

  function closeFamily() {
    const was = open;
    open = null;
    draw();
    if (was !== null) {
      sky.querySelectorAll<HTMLElement>(".star")[was]?.focus({ preventScroll: true });
    }
  }

  /** The room there was when the sky was last drawn. */
  let size = "";
  const skySize = () => `${sky.clientWidth}x${sky.clientHeight}`;

  function draw() {
    sky.replaceChildren();
    root.classList.remove("is-beside");
    if (!isSmall() && drawWide()) open = null;
    else {
      // Also where the names turned out not to fit, as with large letters.
      sky.replaceChildren();
      root.classList.toggle("is-beside", !isNarrow());
      if (open === null) drawFamilies();
      else drawFamily(open);
    }
    size = skySize();
    const first = sky.querySelector<HTMLElement>(".star");
    if (first) reach(first);
    dim(input.value.trim() ? fold(input.value.trim()) : null);
  }

  /** While something is being typed, only the genres that match stay lit. */
  function dim(query: string | null) {
    const wanted = query && fold(query).replace(/[^\p{L}\p{N}]/gu, "");
    const fits = (name: string) =>
      !wanted || fold(name).replace(/[^\p{L}\p{N}]/gu, "").includes(wanted);
    for (const button of sky.querySelectorAll<HTMLElement>(".star")) {
      const name = button.querySelector(".star__name")!.textContent!;
      const family = button.classList.contains("star--family")
        ? SKY.find((c) => c.name === name)
        : null;
      button.classList.toggle("is-off", !(family ? family.genres.some(fits) : fits(name)));
    }
  }

  const finder = wireFinder({
    input,
    list: $<HTMLUListElement>("start-results"),
    signal,
    local: (query) => suggestPlaces(host.genres, query, choose),
    remote: async (text) =>
      (await api.searchArtists(text, 8)).map((artist) => artistRow(artist, choose, text)),
    patient: true,
    onQuery: dim,
    empty: NOTHING_BY_THAT_NAME,
  });

  // One stop for the Tab key, with the arrows to look around from there:
  // forty buttons in a row would bury whatever comes after them.
  function reach(button: HTMLElement) {
    for (const other of sky.querySelectorAll<HTMLElement>(".star")) other.tabIndex = -1;
    button.tabIndex = 0;
  }
  sky.addEventListener("focusin", (e) => {
    const button = (e.target as HTMLElement).closest<HTMLElement>(".star");
    if (button) reach(button);
  }, { signal });
  const WAYS: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
  };
  sky.addEventListener("keydown", (e) => {
    const way = WAYS[e.key];
    const from = (e.target as HTMLElement).closest<HTMLElement>(".star");
    if (!way || !from || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const middle = (node: HTMLElement) => {
      const r = node.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    };
    const [x, y] = middle(from);
    let best: HTMLElement | null = null;
    let least = Infinity;
    for (const star of sky.querySelectorAll<HTMLElement>(".star")) {
      const [sx, sy] = middle(star);
      const ahead = (sx - x) * way[0] + (sy - y) * way[1];
      const aside = Math.abs((sx - x) * way[1]) + Math.abs((sy - y) * way[0]);
      if (ahead < 4 || ahead + 2 * aside >= least) continue;
      best = star;
      least = ahead + 2 * aside;
    }
    best?.focus({ preventScroll: true });
  }, { signal });

  back.addEventListener("click", host.onExit, { signal });
  for (const button of ask.querySelectorAll<HTMLButtonElement>("[data-artist]")) {
    button.addEventListener("click", () => {
      const name = button.dataset.artist!;
      choose({ kind: "artist", name, id: api.knownId(name) });
    }, { signal });
  }
  window.addEventListener("keydown", (e) => {
    if (keyIsTaken(e)) return;
    if (e.key === "Escape" && open !== null) closeFamily();
    else if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      input.focus();
    }
  }, { signal });

  const observer = new ResizeObserver(() => {
    // A phone's keyboard opening over the page isn't a new sky.
    if (skySize() !== size && !chosen) draw();
  });
  observer.observe(sky);
  // Names are measured to keep them apart, so measure them in their own type.
  void document.fonts?.ready.then(() => {
    if (!signal.aborted && !chosen) draw();
  });
  // On a touch screen this would bring up the keyboard over the sky.
  if (!isNarrow() && !window.matchMedia("(pointer: coarse)").matches) {
    input.focus({ preventScroll: true });
  } else $("start-h").focus({ preventScroll: true });

  return {
    say,
    destroy() {
      life.abort();
      observer.disconnect();
      finder.clear();
      sky.replaceChildren();
      root.hidden = true;
    },
  };
}
