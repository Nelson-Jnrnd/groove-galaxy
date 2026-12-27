/**
 * Bringing in a listening history, and taking it away again.
 *
 * The file is read right here and stays here. What the page knows about it
 * is in lib/library.ts; how the file is read, in lib/spotify.ts.
 */
import { isMappable } from "../lib/build.ts";
import * as cache from "../lib/cache.ts";
import { dayLabel } from "../lib/history.ts";
import {
  deleteMine,
  firstPlay,
  lastPlay,
  saveMine,
  type Library,
  type LibraryId,
} from "../lib/library.ts";
import { importFiles, ImportError } from "../lib/spotify.ts";

const $ = <T extends HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const plural = (n: number, one: string) =>
  `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

export interface ImporterHost {
  mine: () => Library | null;
  onImported: (library: Library) => void;
  onDeleted: () => void;
  onShow: (library: LibraryId) => void;
  /** Something to do while the file is on its way. */
  onDiscover: () => void;
}

export function wireImporter(host: ImporterHost) {
  const dialog = $<HTMLDialogElement>("import");
  const openBtn = $<HTMLButtonElement>("import-open");
  const input = $<HTMLInputElement>("import-file");
  const drop = $<HTMLLabelElement>("import-drop");
  const status = $<HTMLParagraphElement>("import-status");
  const error = $<HTMLParagraphElement>("import-error");
  const own = $<HTMLDivElement>("import-own");
  const ownText = $<HTMLParagraphElement>("import-own-text");
  const removeBtn = $<HTMLButtonElement>("import-delete");
  const choice = $<HTMLParagraphElement>("import-choice");
  const switchBtn = $<HTMLButtonElement>("import-switch");

  let shown: LibraryId = "example";
  let busy = false;
  /** A history that would replace a longer one, waiting for a yes. */
  let pending: Library | null = null;
  /** Whether this history will still be here after the page is closed. */
  let kept = true;

  function refresh() {
    const mine = host.mine();
    openBtn.textContent =
      shown === "mine" ? "Your history" : mine ? "Back to your map" : "Map your own Spotify listening";
    openBtn.classList.toggle("caption__go", shown === "example");
    own.hidden = !mine;
    if (mine) {
      ownText.textContent =
        `${plural(mine.at.length, "play")} from ${dayLabel(firstPlay(mine))} to ` +
        `${dayLabel(lastPlay(mine))}` +
        (kept ? ", kept in this browser." : ". This browser won't keep it once the page is closed.");
    }
    switchBtn.textContent = shown === "mine" ? "See the example" : "See your map";
    armed = false;
    removeBtn.textContent = "Delete it";
  }

  function open() {
    if (!busy) {
      error.hidden = true;
      status.hidden = true;
    }
    choice.hidden = true;
    pending = null;
    refresh();
    if (!dialog.open) dialog.showModal();
  }

  openBtn.addEventListener("click", () => {
    if (shown === "example" && host.mine()) host.onShow("mine");
    else open();
  });
  $("import-close").addEventListener("click", () => dialog.close());
  $("import-discover").addEventListener("click", () => {
    dialog.close();
    host.onDiscover();
  });
  switchBtn.addEventListener("click", () => {
    dialog.close();
    host.onShow(shown === "mine" ? "example" : "mine");
  });

  // Asked twice in place: the file can be imported again, but only by
  // somebody who still has it.
  let armed = false;
  removeBtn.addEventListener("click", async () => {
    if (!armed) {
      armed = true;
      removeBtn.textContent = "Delete it for good?";
      return;
    }
    try {
      await deleteMine();
    } catch {
      if (kept) {
        fail("This browser wouldn't delete it. Clearing the site's data does the same.");
        return;
      }
    }
    // Which artists were looked up says as much as the history did.
    await cache.clear();
    dialog.close();
    host.onDeleted();
    refresh();
  });

  function fail(message: string) {
    status.hidden = true;
    error.hidden = false;
    error.textContent = message;
    // The import went on after the dialog was closed; its answer still counts.
    if (!dialog.open) dialog.showModal();
  }

  async function take(files: File[]) {
    if (busy || !files.length) return;
    busy = true;
    input.disabled = true;
    error.hidden = true;
    choice.hidden = true;
    pending = null;
    status.hidden = false;
    status.textContent = "Reading the file…";
    try {
      const library = await importFiles(files, (done, total) => {
        if (total > 1) status.textContent = `Reading the file: part ${Math.min(done + 1, total)} of ${total}…`;
      });
      if (!isMappable(library)) {
        throw new ImportError(
          `This history has ${plural(library.at.length, "play")} in it, which is too little for a map. ` +
            "It takes at least three artists played more than once.",
        );
      }
      const mine = host.mine();
      if (mine && library.at.length < mine.at.length) {
        pending = library;
        status.textContent =
          `This file has ${plural(library.at.length, "play")}. The history you have here has ` +
          `${mine.at.length.toLocaleString("en-US")}, and would be replaced.`;
        choice.hidden = false;
        if (!dialog.open) dialog.showModal();
        return;
      }
      await adopt(library);
    } catch (err) {
      fail(
        err instanceof ImportError
          ? err.message
          : "The file couldn't be read. Try choosing it again.",
      );
    } finally {
      busy = false;
      input.disabled = false;
      input.value = ""; // so that choosing the same file again counts
    }
  }

  async function adopt(library: Library) {
    kept = await saveMine(library);
    dialog.close();
    host.onImported(library);
  }

  $("import-replace").addEventListener("click", () => {
    if (pending) void adopt(pending);
  });
  $("import-keep").addEventListener("click", () => {
    pending = null;
    choice.hidden = true;
    status.hidden = true;
  });

  input.addEventListener("change", () => void take([...(input.files ?? [])]));

  // A file dropped anywhere is meant for here. Without this the browser
  // would leave the page to open it.
  const carriesFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files");
  window.addEventListener("dragover", (e) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    if (!dialog.open) open();
    drop.classList.add("is-over");
  });
  window.addEventListener("dragleave", (e) => {
    if (!e.relatedTarget) drop.classList.remove("is-over");
  });
  window.addEventListener("drop", (e) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    drop.classList.remove("is-over");
    void take([...(e.dataTransfer?.files ?? [])]);
  });

  return {
    /** Which library is on screen now. */
    sync(library: LibraryId) {
      shown = library;
      refresh();
    },
  };
}
