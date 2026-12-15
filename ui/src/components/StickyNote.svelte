<script lang="ts">
  import { onMount, tick } from "svelte";
  import { api } from "../lib/api";
  import type { Note } from "../lib/types";
  import { getCurrentWindow } from "@tauri-apps/api/window";

  export let noteId: number;

  const appWindow = getCurrentWindow();
  let note: Note | null = null;
  let text = "";
  let title = "";
  let loading = true;
  let error = "";
  let locked = false;
  let dirty = false;
  let saving = false;
  let saved = true;
  let textarea: HTMLTextAreaElement | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  $: direction =
    note?.direction === "ltr" ? "ltr" : note?.direction === "rtl" ? "rtl" : "auto";

  onMount(() => {
    void load();
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      clearTimeout(saveTimer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  });

  async function load() {
    try {
      note = await api.getNote(noteId);
      locked = note.isLocked;
      text = note.content;
      title = note.title;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      loading = false;
    }
    await tick();
    if (note && !locked) textarea?.focus();
  }

  function onInput(event: Event) {
    text = (event.currentTarget as HTMLTextAreaElement).value;
    dirty = true;
    saved = false;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void save(), 600);
  }

  async function save() {
    if (!note || locked || !dirty) return;
    clearTimeout(saveTimer);
    const value = text;
    dirty = false;
    saving = true;
    try {
      const updated = note.sourcePath
        ? await api.saveExternalFile(note.id, value)
        : await api.updateNoteContent(note.id, value);
      if (value === text) note = updated;
      title = updated.title;
      saved = true;
      error = "";
    } catch (err) {
      dirty = true;
      error = err instanceof Error ? err.message : String(err);
    } finally {
      saving = false;
    }
  }

  function onBlur() {
    if (dirty) void save();
  }

  function onFocus() {
    if (textarea && !locked && document.activeElement !== textarea) {
      textarea.focus({ preventScroll: true });
    }
  }

  function startDrag(event: PointerEvent) {
    if (event.button !== 0) return;
    void appWindow.startDragging().catch(() => undefined);
  }

  function startResize() {
    void appWindow.startResizeDragging("SouthEast").catch(() => undefined);
  }

  async function openInMain() {
    await save();
    void api.openNoteInMain(noteId).catch(() => undefined);
  }

  async function close() {
    await save();
    void api.closeStickyNote().catch(() => undefined);
  }
</script>

<div class="sticky" class:locked>
  <header class="bar" on:pointerdown={startDrag} on:dblclick={openInMain}>
    <span class="title" dir="auto">{title.trim() || "ملاحظة صغيرة"}</span>
    <span class="spacer"></span>
    <span class="state" title={saved ? "محفوظة" : "جارٍ الحفظ"}>
      {saving ? "…" : saved ? "✓" : "•"}
    </span>
    <button
      class="icon"
      title="فتح في التطبيق"
      aria-label="فتح في التطبيق"
      on:pointerdown|stopPropagation
      on:click={openInMain}
      >↗</button
    >
    <button
      class="icon close"
      title="إغلاق"
      aria-label="إغلاق"
      on:pointerdown|stopPropagation
      on:click={close}
      >✕</button
    >
  </header>

  {#if loading}
    <div class="center">جارٍ التحميل…</div>
  {:else if error && !note}
    <div class="center error">{error}</div>
  {:else if locked}
    <div class="center">🔒 هذه الملاحظة مقفلة.</div>
  {:else}
    <textarea
      bind:this={textarea}
      class="sheet"
      value={text}
      dir={direction}
      spellcheck="false"
      placeholder="اكتب هنا…"
      on:input={onInput}
      on:blur={onBlur}
    ></textarea>
    {#if error}
      <div class="error-bar">{error}</div>
    {/if}
  {/if}

  <div
    class="resize"
    role="presentation"
    title="اسحب لتغيير الحجم"
    on:pointerdown={(event) => {
      event.preventDefault();
      startResize();
    }}
  ></div>
</div>

<style>
  :global(html),
  :global(body) {
    margin: 0;
    height: 100%;
    background: #fdf29a;
    overflow: hidden;
  }

  .sticky {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100vh;
    background: #fdf29a;
    color: #2b2918;
    font-family: "Cairo", "Segoe UI", "Noto Naskh Arabic", system-ui, sans-serif;
    font-size: 15px;
    border: 1px solid #d9c95f;
    box-sizing: border-box;
  }

  .bar {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 30px;
    padding: 0 6px 0 10px;
    background: #f6e27a;
    border-bottom: 1px solid #e2d071;
    cursor: move;
    user-select: none;
    flex: 0 0 auto;
  }

  .title {
    font-size: 0.78em;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .spacer {
    flex: 1;
  }

  .state {
    font-size: 0.7em;
    color: #7a6c2a;
    padding: 0 4px;
  }

  .icon {
    width: 22px;
    height: 22px;
    display: grid;
    place-items: center;
    padding: 0;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: #5f5320;
    font-family: inherit;
    font-size: 0.82em;
    cursor: pointer;
  }

  .icon:hover {
    background: rgba(0, 0, 0, 0.08);
    color: #2b2918;
  }

  .icon.close:hover {
    background: #e0553f;
    color: #fff;
  }

  .sheet {
    flex: 1;
    min-height: 0;
    width: 100%;
    box-sizing: border-box;
    border: none;
    outline: none;
    resize: none;
    padding: 12px 14px;
    background: transparent;
    color: inherit;
    font-family: inherit;
    font-size: 1em;
    line-height: 1.7;
    scrollbar-width: thin;
  }

  .sheet::placeholder {
    color: #9a8c45;
  }

  .center {
    flex: 1;
    display: grid;
    place-items: center;
    padding: 16px;
    text-align: center;
    color: #6b5f27;
    font-size: 0.9em;
  }

  .center.error,
  .error-bar {
    color: #a3301d;
  }

  .error-bar {
    padding: 4px 10px;
    font-size: 0.72em;
    background: rgba(163, 48, 29, 0.1);
  }

  .resize {
    position: absolute;
    right: 0;
    bottom: 0;
    width: 16px;
    height: 16px;
    cursor: nwse-resize;
    background: linear-gradient(
      135deg,
      transparent 0,
      transparent 45%,
      rgba(107, 95, 39, 0.55) 45%,
      rgba(107, 95, 39, 0.55) 55%,
      transparent 55%,
      transparent 70%,
      rgba(107, 95, 39, 0.55) 70%,
      rgba(107, 95, 39, 0.55) 80%,
      transparent 80%
    );
  }
</style>
