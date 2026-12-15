import { mount } from "svelte";
import "@fontsource/cairo/400.css";
import "@fontsource/cairo/600.css";
import "@fontsource/cairo/700.css";
import "@fontsource/ibm-plex-sans-arabic/400.css";
import "@fontsource/ibm-plex-sans-arabic/600.css";
import "@fontsource/ibm-plex-sans-arabic/700.css";
import "./app.css";
import App from "./App.svelte";
import StickyNote from "./components/StickyNote.svelte";

const target = document.getElementById("app");
if (!target) {
  throw new Error("عنصر #app غير موجود");
}

/**
 * Outside the Tauri webview (a plain browser) the UI talks to a preview backend
 * instead of the Rust one. It is imported only there: in the installed app the
 * module would otherwise be parsed on every start for nothing.
 */
async function start() {
  if (!("__TAURI_INTERNALS__" in window)) {
    const { installBrowserBackend } = await import("./lib/browserBackend");
    installBrowserBackend();
  }
  const stickyParam = new URLSearchParams(window.location.search).get("sticky");
  const stickyId = stickyParam ? Number(stickyParam) : 0;
  if (Number.isInteger(stickyId) && stickyId > 0) {
    mount(StickyNote, { target, props: { noteId: stickyId } });
  } else {
    mount(App, { target });
  }
  // The app owns the window now: the startup skeleton has done its job.
  document.getElementById("boot")?.remove();
}

void start();
