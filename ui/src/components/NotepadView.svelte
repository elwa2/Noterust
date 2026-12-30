<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { displayDigits } from "../lib/format";
  import { repairMojibake } from "../lib/mojibake";
  import * as notepad from "../lib/notepad";
  import { activeNotepad, notepadTabs } from "../lib/notepad";
  import BackButton from "./BackButton.svelte";

  let area: HTMLTextAreaElement | null = null;
  let line = 1;
  let column = 1;
  let focusedId = "";
  let pendingCaret: number | null = null;

  $: active = $activeNotepad;
  $: text = active?.text ?? "";
  $: characters = text.length;
  $: words = text.trim() === "" ? 0 : text.trim().split(/\s+/).length;

  $: if (active && active.id !== focusedId) {
    focusedId = active.id;
    pendingCaret = active.caret;
    void focusActive();
  }

  async function focusActive() {
    await tick();
    if (!area || !active) return;
    area.focus();
    const caret = Math.min(Math.max(pendingCaret ?? 0, 0), text.length);
    area.setSelectionRange(caret, caret);
    updatePosition();
  }

  function updatePositionFor(value: string, caret: number) {
    const before = value.slice(0, caret);
    const lines = before.split("\n");
    line = lines.length;
    column = (lines[lines.length - 1] ?? "").length + 1;
  }

  function updatePosition() {
    if (!area || !active) return;
    const caret = area.selectionStart ?? 0;
    updatePositionFor(area.value, caret);
    notepad.setNotepadCaret(active.id, caret);
  }

  function onInput() {
    if (!area || !active) return;
    const raw = area.value;
    const value = repairMojibake(raw);
    let caret = area.selectionStart ?? 0;
    if (value !== raw) {
      // Keep the caret after the repaired text.
      caret = Math.max(0, Math.min(value.length, caret + value.length - raw.length));
      area.value = value;
      area.setSelectionRange(caret, caret);
    }
    notepad.updateNotepadTab(active.id, value, caret);
    updatePositionFor(value, caret);
  }

  onMount(() => {
    void tick().then(() => focusActive());
  });

  onDestroy(() => {
    notepad.flushNotepad();
  });
</script>

<section class="view-page">
  <header class="page-head">
    <BackButton />
    <div>
      <h1>المفكرة</h1>
      <p class="muted">
        نص عادي بلا تنسيق — الملفات المفتوحة تُحفظ في مكانها، والمسودات على هذا الجهاز.
      </p>
    </div>
    <span class="spacer"></span>
    {#if active}
      <span
        class="state"
        class:pending={active.saveState === "saving"}
        class:error={active.saveState === "error"}
      >
        {#if active.saveState === "error"}
          تعذر الحفظ
        {:else if active.saveState === "saving"}
          جارٍ الحفظ…
        {:else if active.path}
          محفوظ
        {:else}
          مسودة محلية
        {/if}
      </span>
      <button
        class="btn small"
        title="حفظ باسم (Ctrl+Shift+S)"
        on:click={() => void notepad.saveActive(true)}
      >
        حفظ باسم
      </button>
    {/if}
    <button
      class="btn small"
      title="مفكرة جديدة (Ctrl+N)"
      on:click={() => notepad.newNotepadTab()}
    >
      + مفكرة جديدة
    </button>
  </header>

  <div class="tabs" role="tablist">
    {#each $notepadTabs as tab (tab.id)}
      <div
        class="tab"
        class:active={tab.id === active?.id}
        role="tab"
        aria-selected={tab.id === active?.id}
      >
        <button
          class="tab-name"
          title={tab.path ?? tab.name}
          on:click={() => notepad.activateNotepadTab(tab.id)}
        >
          <span class="tab-label">{tab.name}</span>
          {#if tab.saveState === "saving" || tab.saveState === "error"}
            <span class="dot" class:error={tab.saveState === "error"}></span>
          {/if}
        </button>
        <button
          class="tab-close"
          title="إغلاق (Ctrl+W)"
          aria-label={`إغلاق ${tab.name}`}
          on:click={() => notepad.closeNotepadTab(tab.id)}
        >
          ×
        </button>
      </div>
    {/each}
    <button
      class="tab-new"
      title="مفكرة جديدة"
      aria-label="مفكرة جديدة"
      on:click={() => notepad.newNotepadTab()}
    >
      +
    </button>
  </div>

  {#if active}
    <div class="pad">
      {#key active.id}
        <textarea
          bind:this={area}
          value={active.text}
          class="sheet"
          dir="auto"
          spellcheck="false"
          placeholder="اكتب هنا…"
          on:input={onInput}
          on:keyup={updatePosition}
          on:click={updatePosition}
          on:select={updatePosition}
        ></textarea>
      {/key}
    </div>

    <footer class="status">
      <span class="file-path" title={active.path ?? ""}>
        {active.path ?? "غير محفوظة كملف — اضغط Ctrl+S للحفظ"}
      </span>
      <span class="sep"></span>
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
  {:else}
    <!-- Clicking anywhere in the empty area opens a new notepad right away. -->
    <div
      class="empty"
      role="button"
      tabindex="0"
      aria-label="فتح مفكرة جديدة"
      title="اضغط في أي مكان لفتح مفكرة جديدة"
      on:click={() => notepad.newNotepadTab()}
      on:keydown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          notepad.newNotepadTab();
        }
      }}
    >
      <p class="muted">لا توجد مفكرات مفتوحة — اضغط في أي مكان لفتح مفكرة جديدة</p>
      <button class="btn" on:click|stopPropagation={() => notepad.newNotepadTab()}>
        فتح مفكرة جديدة
      </button>
    </div>
  {/if}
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

  .tabs {
    display: flex;
    align-items: stretch;
    gap: 4px;
    padding: 6px 14px 0;
    background: var(--bg-elevated);
    border-bottom: 1px solid var(--border);
    overflow-x: auto;
    flex: 0 0 auto;
  }

  .tab {
    display: flex;
    align-items: center;
    gap: 2px;
    max-width: 220px;
    border: 1px solid var(--border);
    border-bottom: none;
    border-radius: 7px 7px 0 0;
    background: transparent;
    color: var(--text-muted);
  }

  .tab.active {
    background: var(--bg);
    color: var(--text);
    border-color: var(--border-strong);
  }

  .tab-name {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    padding: 6px 8px;
    background: transparent;
    border: none;
    color: inherit;
    font-family: inherit;
    font-size: 0.8em;
    cursor: pointer;
  }

  .tab-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
    flex-shrink: 0;
  }

  .dot.error {
    background: var(--danger);
  }

  .tab-close {
    padding: 4px 7px;
    background: transparent;
    border: none;
    border-radius: 5px;
    color: var(--text-faint);
    font-family: inherit;
    font-size: 0.9em;
    line-height: 1;
    cursor: pointer;
  }

  .tab-close:hover {
    color: var(--text);
    background: var(--bg-hover);
  }

  .tab-new {
    align-self: center;
    margin: 0 4px 6px;
    width: 26px;
    height: 26px;
    display: grid;
    place-items: center;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: transparent;
    color: var(--text-muted);
    font-family: inherit;
    font-size: 1em;
    cursor: pointer;
    flex-shrink: 0;
  }

  .tab-new:hover {
    color: var(--accent);
    border-color: var(--accent);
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

  .empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    cursor: pointer;
    outline: none;
  }

  .empty:hover p {
    color: var(--text);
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
    min-width: 0;
  }

  .file-path {
    max-width: 40%;
    overflow: hidden;
    text-overflow: ellipsis;
    direction: ltr;
    text-align: left;
  }

  .sep {
    width: 1px;
    height: 12px;
    background: var(--border-strong);
    opacity: 0.6;
    flex-shrink: 0;
  }
</style>
