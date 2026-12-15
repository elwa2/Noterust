<script lang="ts">
  import { onMount, tick } from "svelte";
  import { api } from "../lib/api";
  import type { Note } from "../lib/types";
  import { getCurrentWindow } from "@tauri-apps/api/window";

  export let noteId: number;

  const appWindow = getCurrentWindow();
  const STICKY_COLORS = [
    { id: "yellow", label: "أصفر", dot: "#f2d64b", bg: "#fdf29a", bar: "#f6e27a", border: "#d9c95f", ink: "#2b2918", muted: "#7a6c2a", placeholder: "#9a8c45", resize: "rgba(107, 95, 39, 0.55)" },
    { id: "green", label: "أخضر", dot: "#8cc56b", bg: "#dff2c2", bar: "#d0e8ad", border: "#b5d18c", ink: "#233016", muted: "#5c7045", placeholder: "#83966b", resize: "rgba(70, 90, 45, 0.5)" },
    { id: "blue", label: "أزرق", dot: "#6bb5e0", bg: "#d7ebf7", bar: "#c3e0f2", border: "#a4c9df", ink: "#172b38", muted: "#4c6a7d", placeholder: "#7893a5", resize: "rgba(50, 80, 100, 0.5)" },
    { id: "pink", label: "وردي", dot: "#ee8fa6", bg: "#fbdce4", bar: "#f6c9d4", border: "#dda8b5", ink: "#3a1f27", muted: "#7e5461", placeholder: "#a17884", resize: "rgba(120, 70, 85, 0.5)" },
    { id: "purple", label: "بنفسجي", dot: "#b48ce8", bg: "#eadff7", bar: "#ddcdf0", border: "#c3aedd", ink: "#2c1f3b", muted: "#69547f", placeholder: "#8e7aa3", resize: "rgba(90, 70, 120, 0.5)" },
    { id: "orange", label: "برتقالي", dot: "#f5a524", bg: "#ffe4c4", bar: "#ffd6a6", border: "#e3b581", ink: "#3a2614", muted: "#805f3d", placeholder: "#a3825e", resize: "rgba(120, 85, 45, 0.5)" },
  ];
  const COLOR_KEY = `noterust.sticky.color.${noteId}`;
  let colorId = readColor();
  let paletteOpen = false;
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
  $: palette = STICKY_COLORS.find((item) => item.id === colorId) ?? STICKY_COLORS[0];
  $: applyColor(palette);

  function readColor(): string {
    try {
      const saved = localStorage.getItem(COLOR_KEY);
      if (saved && STICKY_COLORS.some((item) => item.id === saved)) return saved;
    } catch {
      /* storage is optional */
    }
    return "yellow";
  }

  function applyColor(palette: (typeof STICKY_COLORS)[number]) {
    if (typeof document === "undefined") return;
    const root = document.documentElement.style;
    root.setProperty("--sticky-bg", palette.bg);
    root.setProperty("--sticky-bar", palette.bar);
    root.setProperty("--sticky-border", palette.border);
    root.setProperty("--sticky-ink", palette.ink);
    root.setProperty("--sticky-muted", palette.muted);
    root.setProperty("--sticky-placeholder", palette.placeholder);
    root.setProperty("--sticky-resize", palette.resize);
  }

  function chooseColor(id: string) {
    colorId = id;
    paletteOpen = false;
    try {
      localStorage.setItem(COLOR_KEY, id);
    } catch {
      /* storage is optional */
    }
  }

  function closePalette() {
    paletteOpen = false;
  }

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
      class="icon color"
      title="تغيير لون الملاحظة"
      aria-label="تغيير لون الملاحظة"
      aria-expanded={paletteOpen}
      on:pointerdown|stopPropagation
      on:click={() => (paletteOpen = !paletteOpen)}
    >
      <span class="color-dot" style={`background:${palette.dot}`}></span>
    </button>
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

  {#if paletteOpen}
    <div
      class="palette"
      role="menu"
      aria-label="لون الملاحظة"
      on:pointerdown|stopPropagation
    >
      {#each STICKY_COLORS as option (option.id)}
        <button
          class="swatch"
          class:active={option.id === colorId}
          style={`background:${option.dot}`}
          title={option.label}
          aria-label={option.label}
          aria-pressed={option.id === colorId}
          on:click={() => chooseColor(option.id)}
        ></button>
      {/each}
    </div>
  {/if}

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
      on:focus={closePalette}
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
    background: var(--sticky-bg, #fdf29a);
    overflow: hidden;
  }

  .sticky {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100vh;
    background: var(--sticky-bg, #fdf29a);
    color: var(--sticky-ink, #2b2918);
    font-family: "Cairo", "Segoe UI", "Noto Naskh Arabic", system-ui, sans-serif;
    font-size: 15px;
    border: 1px solid var(--sticky-border, #d9c95f);
    box-sizing: border-box;
  }

  .bar {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 30px;
    padding: 0 6px 0 10px;
    background: var(--sticky-bar, #f6e27a);
    border-bottom: 1px solid var(--sticky-border, #e2d071);
    cursor: move;
    user-select: none;
    flex: 0 0 auto;
  }

  .palette {
    position: absolute;
    top: 34px;
    left: 8px;
    z-index: 5;
    display: flex;
    gap: 6px;
    padding: 6px 8px;
    background: var(--sticky-bar, #f6e27a);
    border: 1px solid var(--sticky-border, #d9c95f);
    border-radius: 9px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.18);
  }

  .swatch {
    width: 22px;
    height: 22px;
    padding: 0;
    border-radius: 50%;
    border: 2px solid rgba(0, 0, 0, 0.18);
    cursor: pointer;
  }

  .swatch.active {
    border-color: rgba(0, 0, 0, 0.65);
    box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.55);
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
    color: var(--sticky-muted, #7a6c2a);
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
    color: var(--sticky-muted, #5f5320);
    font-family: inherit;
    font-size: 0.82em;
    cursor: pointer;
  }

  .color-dot {
    width: 13px;
    height: 13px;
    border-radius: 50%;
    border: 1px solid rgba(0, 0, 0, 0.28);
  }

  .icon:hover {
    background: rgba(0, 0, 0, 0.08);
    color: var(--sticky-ink, #2b2918);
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
    color: var(--sticky-placeholder, #9a8c45);
  }

  .center {
    flex: 1;
    display: grid;
    place-items: center;
    padding: 16px;
    text-align: center;
    color: var(--sticky-muted, #6b5f27);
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
      var(--sticky-resize, rgba(107, 95, 39, 0.55)) 45%,
      var(--sticky-resize, rgba(107, 95, 39, 0.55)) 55%,
      transparent 55%,
      transparent 70%,
      var(--sticky-resize, rgba(107, 95, 39, 0.55)) 70%,
      var(--sticky-resize, rgba(107, 95, 39, 0.55)) 80%,
      transparent 80%
    );
  }
</style>
