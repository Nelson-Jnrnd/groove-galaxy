/**
 * The search box, as used by the map and by Exploration Mode.
 *
 * Both work the same way: names already on screen are matched as you type,
 * and MusicBrainz is asked for others after a short pause. What a choice *does*
 * is up to whoever owns the box.
 */

export interface Suggestion {
  name: string;
  /** Said on the right-hand side, e.g. "47 plays". */
  note: string;
  /** Colour of the dot; without one it is drawn as an empty ring. */
  color?: string;
  /** Tells a genre from an artist of the same name, and draws it as a ring. */
  kind?: "genre";
  /** This is what was typed, though it is spelled another way ("rnb"). */
  meant?: boolean;
  /** Close to what was typed, but not it: only for choosing by hand. */
  guess?: boolean;
  /** `byKeyboard` tells whether to move the focus to what this opens. */
  run: (byKeyboard: boolean) => void;
}

export interface FinderOptions {
  input: HTMLInputElement;
  list: HTMLUListElement;
  signal: AbortSignal;
  /** Matches among what is already loaded. `query` is folded already. */
  local: (query: string) => Suggestion[];
  /** Matches from further away, for the text exactly as typed. */
  remote?: (text: string) => Promise<Suggestion[]>;
  /** The text changed; null once the box is empty or a choice was made. */
  onQuery?: (query: string | null) => void;
  empty: string;
  /** Enter waits a moment for the further answers when none here is exact. */
  patient?: boolean;
}

export interface Finder {
  /** Empty the box and close the list. */
  clear(): void;
  close(): void;
  /** Answer again whatever is in the box, now that this finder owns it. */
  rerun(): void;
}

const MAX_LOCAL = 8;
/** How long Enter waits for a better answer than the ones on hand. */
const GUESSES = "Nothing by exactly that name. Did you mean one of these?";
const PATIENCE_MS = 1500;
const FAILED = "Couldn't look further just now. Press Enter to try again.";
/** How long to wait after the last keystroke before asking further. */
const REMOTE_DELAY_MS = 350;
const MIN_REMOTE_CHARS = 2;

/** Accent- and case-insensitive, for search matching. */
export const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

const sameItem = (a: Suggestion, b: Suggestion) =>
  a.kind === b.kind && fold(a.name) === fold(b.name);

export function wireFinder(options: FinderOptions): Finder {
  const { input, list, signal } = options;
  let shown: Suggestion[] = [];
  let cursor = -1;
  let timer = 0;
  /** The further answers haven't come yet. */
  let asking = false;
  /** The further answers couldn't be had, so Enter asks again. */
  let failed = false;
  /** Enter was pressed before there was anything sure to choose. */
  let eager = false;
  /** Bumped on every keystroke; an answer to an older one is dropped. */
  let turn = 0;

  function close() {
    turn++;
    asking = false;
    eager = false;
    window.clearTimeout(timer);
    list.hidden = true;
    list.replaceChildren();
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    cursor = -1;
    shown = [];
  }

  function clear() {
    input.value = "";
    options.onQuery?.(null);
    close();
  }

  function choose(item: Suggestion, byKeyboard: boolean) {
    clear();
    item.run(byKeyboard);
  }

  function message(text: string) {
    const li = document.createElement("li");
    li.className = "finder__empty";
    li.setAttribute("role", "presentation");
    li.textContent = text;
    return li;
  }

  function render(items: Suggestion[], notice: string) {
    // Late answers are added below what is there, so the row somebody has
    // already moved to stays where it is.
    const held = cursor >= 0 ? shown[cursor] : undefined;
    shown = items;
    cursor = held ? items.findIndex((i) => sameItem(i, held)) : -1;
    list.replaceChildren();
    items.forEach((item, i) => {
      const li = document.createElement("li");
      li.className = "finder__result";
      li.id = `${list.id}-${i}`;
      li.setAttribute("role", "option");
      const dot = document.createElement("span");
      const ring = item.kind === "genre";
      dot.className =
        "finder__dot" + (ring ? " finder__dot--genre" : item.color ? "" : " finder__dot--beyond");
      if (item.color) dot.style[ring ? "borderColor" : "background"] = item.color;
      dot.setAttribute("aria-hidden", "true");
      const name = document.createElement("span");
      name.className = "finder__name";
      name.textContent = item.name;
      const note = document.createElement("span");
      note.className = "finder__plays";
      note.textContent = item.note;
      li.append(dot, name, note);
      li.addEventListener("mousedown", (e) => {
        e.preventDefault();
        choose(item, false);
      });
      list.append(li);
    });
    if (notice) list.append(message(notice));
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    mark();
  }

  const isExact = (item?: Suggestion) =>
    item?.meant || fold(item?.name ?? "") === fold(input.value.trim());

  function mark() {
    [...list.querySelectorAll('[role="option"]')].forEach((row, i) => {
      const on = i === cursor;
      row.setAttribute("aria-selected", on ? "true" : "false");
      row.classList.toggle("is-active", on);
      if (on) row.scrollIntoView({ block: "nearest" });
    });
    if (cursor >= 0) {
      input.setAttribute("aria-activedescendant", `${list.id}-${cursor}`);
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function run() {
    const text = input.value.trim();
    const query = fold(text);
    if (!query) {
      clear();
      return;
    }
    const mine = ++turn;
    window.clearTimeout(timer);
    options.onQuery?.(query);
    cursor = -1;
    eager = false;
    failed = false;

    const all = options.local(query);
    const local = all.slice(0, MAX_LOCAL);
    const more =
      all.length > local.length
        ? `${all.length - local.length} more — keep typing to narrow it down`
        : "";
    const ask = options.remote && text.length >= MIN_REMOTE_CHARS;
    asking = Boolean(ask);
    const sure = local.some((i) => !i.guess);
    render(
      local,
      more || (sure ? "" : ask ? "Looking further…" : local.length ? GUESSES : options.empty),
    );
    if (!ask) return;

    timer = window.setTimeout(() => {
      void options.remote!(text)
        .catch(() => null)
        .then((found) => {
          if (mine !== turn || signal.aborted) return;
          asking = false;
          failed = !found;
          const extra = (found ?? []).filter((i) => !local.some((l) => sameItem(l, i)));
          const items = [...local, ...extra].sort(
            (a, b) => Number(a.guess ?? false) - Number(b.guess ?? false),
          );
          const sure = items.filter((i) => !i.guess);
          if (eager && cursor < 0 && sure.length) {
            choose(sure.find(isExact) ?? sure[0], true);
            return;
          }
          render(
            items,
            more ||
              (items.length ? (sure.length ? "" : GUESSES) : found ? options.empty : FAILED),
          );
        });
    }, REMOTE_DELAY_MS);
  }

  function move(delta: number) {
    if (!shown.length) return;
    cursor =
      cursor < 0
        ? delta > 0
          ? 0
          : shown.length - 1
        : (cursor + delta + shown.length) % shown.length;
    mark();
  }

  input.addEventListener("input", run, { signal });
  input.addEventListener("focus", () => {
    if (input.value.trim()) run();
  }, { signal });
  // Late enough for a tap on a result to land first.
  input.addEventListener("blur", () => window.setTimeout(close, 120), { signal });
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = shown[Math.max(cursor, 0)];
      // Half a match on hand is no reason to skip the very artist who was
      // typed and is still being looked for.
      const vague = cursor < 0 && (!target || target.guess || (options.patient && !isExact(target)));
      if (asking && vague && !eager) {
        eager = true;
        const mine = turn;
        // But only for a moment, when there is something to fall back on.
        if (target && !target.guess) {
          window.setTimeout(() => {
            if (mine === turn && eager && cursor < 0) choose(target, true);
          }, PATIENCE_MS);
        }
      } else if (target) choose(target, true);
      else if (failed) run();
    } else if (e.key === "Escape" && input.value) {
      // Clearing the box is all this Escape does; the next one can close
      // whatever is open behind it.
      e.preventDefault();
      e.stopPropagation();
      clear();
    }
  }, { signal });

  return {
    clear,
    close,
    rerun() {
      const query = fold(input.value.trim());
      if (!query) return;
      if (document.activeElement === input) run();
      else options.onQuery?.(query);
    },
  };
}
