<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { displayDigits } from "../lib/format";
  import BackButton from "./BackButton.svelte";

  /** One plain scratch pad; the text and the caret live on this device. */
  const KEY = "noterust.notepad";

  interface SavedPad {
    text: string;
    caret: number;
  }

  function read(): SavedPad {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return { text: "", caret: 0 };
      const parsed = JSON.parse(raw) as Partial<SavedPad>;
      return {
        text: typeof parsed.text === "string" ? parsed.text : "",
        caret: typeof parsed.caret === "number" ? parsed.caret : 0,
      };
    } catch {
      return { text: "", caret: 0 };
    }
  }

  const first = read();
  let text = first.text;
  let area: HTMLTextAreaElement | null = null;
  let line = 1;
  let column = 1;
  let lastCaret = first.caret;
  let saveState: "saved" | "saving" | "error" = "saved";
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  $: characters = text.length;
  $: words = text.trim() === "" ? 0 : text.trim().split(/\s+/).length;

  /** Line and column of the caret, like a plain text editor. */
  function updatePosition() {
    if (!area) return;
    lastCaret = area.selectionStart ?? 0;
    const before = text.slice(0, lastCaret);
    const lines = before.split("\n");
    line = lines.length;
    column = (lines[lines.length - 1] ?? "").length + 1;
  }

  function save() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    if (area) lastCaret = area.selectionStart ?? lastCaret;
    try {
      localStorage.setItem(KEY, JSON.stringify({ text, caret: lastCaret }));
      saveState = "saved";
    } catch {
      // Storage is full or blocked; the text stays on screen.
      saveState = "error";
    }
  }

  function onInput() {
    text = area?.value ?? text;
    updatePosition();
    saveState = "saving";
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 400);
  }

  onMount(() => {
    void tick().then(() => {
      if (!area) return;
      area.focus();
      const caret = Math.min(Math.max(first.caret, 0), text.length);
      area.setSelectionRange(caret, caret);
      updatePosition();
    });
  });

  onDestroy(() => {
    save();
  });
</script>

<section class="view-page">
  <header class="page-head">
    <BackButton />
    <div>
      <h1>المفكرة</h1>
      <p class="muted">نص عادي بلا تنسيق — يُحفظ تلقائياً على هذا الجهاز.</p>
    </div>
    <span class="spacer"></span>
    <span
      class="state"
      class:pending={saveState === "saving"}
      class:error={saveState === "error"}
    >
      {saveState === "error" ? "تعذر الحفظ" : saveState === "saving" ? "جارٍ الحفظ…" : "محفوظ"}
    </span>
  </header>

  <div class="pad">
    <textarea
      bind:this={area}
      bind:value={text}
      class="sheet"
      dir="auto"
      spellcheck="false"
      placeholder="اكتب هنا…"
      on:input={onInput}
      on:blur={save}
      on:keyup={updatePosition}
      on:click={updatePosition}
      on:select={updatePosition}
    ></textarea>
  </div>

  <footer class="status">
    <span>سطر {displayDigits(line)}، عمود {displayDigits(column)}</span>
    <span class="sep"></span>
    <span>{displayDigits(characters)} حرفاً</span>
    <span class="sep"></span>
    <span>{displayDigits(words)} كلمة</span>
    <span class="spacer"></span>
    <span>نص عادي</span>
    <span class="sep"></span>
    <span>UTF-8</span>
  </footer>
</section>

<style>
  .view-page {
    grid-column: 3 / -1;
    grid-row: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    background: var(--bg);
  }

  .page-head {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 20px 26px 14px;
    border-bottom: 1px solid var(--border);
  }

  h1 {
    margin: 0;
    font-size: 1.28em;
  }

  .page-head p {
    margin: 2px 0 0;
    font-size: 0.82em;
  }

  .state {
    font-size: 0.78em;
    color: var(--saved);
    white-space: nowrap;
  }

  .state.pending {
    color: var(--text-muted);
  }

  .state.error {
    color: var(--danger);
  }

  .pad {
    flex: 1;
    min-height: 0;
    display: flex;
    padding: 14px 18px;
  }

  .sheet {
    flex: 1;
    width: 100%;
    min-height: 0;
    resize: none;
    border: none;
    border-radius: 0;
    padding: 8px 10px;
    background: transparent;
    color: var(--text);
    font-family: var(--font-family);
    font-size: 1em;
    line-height: 1.8;
    caret-color: var(--accent);
    unicode-bidi: plaintext;
    overflow-y: auto;
  }

  .sheet:focus {
    border: none;
    outline: none;
  }

  .status {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 24px;
    border-top: 1px solid var(--border);
    background: var(--bg-elevated);
    color: var(--text-muted);
    font-size: 0.76em;
    white-space: nowrap;
  }

  .sep {
    width: 1px;
    height: 12px;
    background: var(--border-strong);
    opacity: 0.6;
  }
</style>
