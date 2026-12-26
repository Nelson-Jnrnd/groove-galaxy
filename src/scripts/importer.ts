/**
 * Bringing in a listening history, and taking it away again.
 *
 * The file is read right here and stays here. What the page knows about it
 * is in lib/library.ts; how the file is read, in lib/spotify.ts.
 */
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
  const switchBtn = $<HTMLButtonElement>("import-switch");

  let shown: LibraryId = "example";
  let busy = false;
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
    error.hidden = true;
    status.hidden = true;
    refresh();
    if (!dialog.open) dialog.showModal();
  }

  openBtn.addEventListener("click", () => {
    if (shown === "example" && host.mine()) host.onShow("mine");
    else open();
  });
  $("import-close").addEventListener("click", () => dialog.close());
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
    dialog.close();
    host.onDeleted();
    refresh();
  });

  function fail(message: string) {
    status.hidden = true;
    error.hidden = false;
    error.textContent = message;
  }

  async function take(files: File[]) {
    if (busy || !files.length) return;
    busy = true;
    input.disabled = true;
    error.hidden = true;
    status.hidden = false;
    status.textContent = "Reading the file…";
    try {
      const library = await importFiles(files, (done, total) => {
        if (total > 1) status.textContent = `Reading the file: part ${Math.min(done + 1, total)} of ${total}…`;
      });
      kept = await saveMine(library);
      dialog.close();
      host.onImported(library);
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
