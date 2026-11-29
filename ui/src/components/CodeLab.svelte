<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { toast } from "../lib/store";
  import {
    LANGUAGES,
    countLines,
    detectLanguage,
    highlightCode,
    languageLabel,
    type LanguageId,
  } from "../lib/code";
  import Icon from "./Icon.svelte";
  import DevTools from "./DevTools.svelte";

  const STORAGE_KEY = "noterust.code.draft";

  const SAMPLE = `/** الصق أي كود هنا: اللغة بتتعرّف لوحدها والتلوين بيشتغل فورًا. */
const greeting = (name) => {
  return \`أهلاً \${name}\`;
};

console.log(greeting("NoteRust"));`;

  /** Draft text, kept on this machine between runs. */
  let code = SAMPLE;
  /** "auto" follows the detector, any other value pins one language. */
  let lang: LanguageId | "auto" = "auto";
  let input: HTMLTextAreaElement | null = null;
  let highlightEl: HTMLPreElement | null = null;
  let gutterEl: HTMLDivElement | null = null;
  let highlighted = "";
  let savedAt: number | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let paintTimer: ReturnType<typeof setTimeout> | undefined;
  let ready = false;
  /** "editor" is the code editor, "tools" the developer tools panel. */
  let tab: "editor" | "tools" = "editor";

  $: detected = detectLanguage(code);
  $: active = (lang === "auto" ? detected : lang) as LanguageId;
  $: numbers = Array.from({ length: countLines(code) }, (_, index) => index + 1);
  $: if (ready) schedulePaint(code, active);
  $: if (ready) scheduleSave(code);

  onMount(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) code = saved;
    } catch {
      /* storage is optional */
    }
    ready = true;
    highlighted = highlightCode(code, active);
  });

  onDestroy(() => {
    clearTimeout(saveTimer);
    clearTimeout(paintTimer);
  });

  /** Colours follow the text shortly after the last keystroke. */
  function schedulePaint(text: string, language: LanguageId) {
    clearTimeout(paintTimer);
    paintTimer = setTimeout(() => {
      highlighted = highlightCode(text, language);
      syncScroll();
    }, 40);
  }

  function scheduleSave(text: string) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, text);
        savedAt = Date.now();
      } catch {
        /* storage full — the code stays in memory */
      }
    }, 500);
  }

  /** Keeps the highlighted copy and the numbers on the same lines. */
  function syncScroll() {
    if (!input) return;
    if (highlightEl) {
      highlightEl.scrollTop = input.scrollTop;
      highlightEl.scrollLeft = input.scrollLeft;
    }
    if (gutterEl) gutterEl.scrollTop = input.scrollTop;
  }

  async function onKeydown(event: KeyboardEvent) {
    const element = input;
    if (!element) return;
    if (event.key === "Tab") {
      event.preventDefault();
      const start = element.selectionStart ?? 0;
      const end = element.selectionEnd ?? start;
      code = `${code.slice(0, start)}  ${code.slice(end)}`;
      await tick();
      element.setSelectionRange(start + 2, start + 2);
      return;
    }
    if (event.key === "Enter") {
      // New lines keep the indentation of the line above them.
      const start = element.selectionStart ?? 0;
      const lineStart = code.lastIndexOf("\n", start - 1) + 1;
      const indent = /^[ \t]*/.exec(code.slice(lineStart, start))?.[0] ?? "";
      const extra = /[{[(]\s*$/.test(code.slice(lineStart, start)) ? "  " : "";
      if (!indent && !extra) return;
      event.preventDefault();
      const insert = `\n${indent}${extra}`;
      const end = element.selectionEnd ?? start;
      code = `${code.slice(0, start)}${insert}${code.slice(end)}`;
      const caret = start + insert.length;
      await tick();
      element.setSelectionRange(caret, caret);
    }
  }

  async function copyAll() {
    try {
      await navigator.clipboard.writeText(code);
      toast("تم نسخ الكود");
    } catch {
      toast("تعذر النسخ", "error");
    }
  }

  function clearCode() {
    code = "";
    void tick().then(() => input?.focus());
  }

  function loadSample() {
    code = SAMPLE;
    void tick().then(() => input?.focus());
  }
</script>

<div class="code-lab">
  <div class="cl-tabs" role="tablist" aria-label="معمل الكود">
    <button class="cl-tab" class:active={tab === "editor"} role="tab" aria-selected={tab === "editor"} on:click={() => (tab = "editor")}>
      <Icon name="compose" size={15} />
      <span>محرر الكود</span>
    </button>
    <button class="cl-tab" class:active={tab === "tools"} role="tab" aria-selected={tab === "tools"} on:click={() => (tab = "tools")}>
      <Icon name="sparkle" size={15} />
      <span>أدوات المطورين</span>
    </button>
  </div>

  {#if tab === "editor"}
  <header class="cl-head">
    <div class="cl-title">
      <Icon name="terminal" size={16} />
      <strong>معمل الكود</strong>
      <span class="lang-badge">
        {languageLabel(active)}{lang === "auto" ? " · تلقائي" : ""}
      </span>
    </div>
    <span class="spacer"></span>
    <select class="cl-select" bind:value={lang} title="لغة الكود">
      <option value="auto">تلقائي</option>
      {#each LANGUAGES as item (item.id)}
        <option value={item.id}>{item.label}</option>
      {/each}
    </select>
    <button class="btn small" on:click={loadSample} title="كود تجريبي">مثال</button>
    <button class="btn small" on:click={copyAll} title="نسخ كل الكود">نسخ</button>
    <button class="btn small ghost" on:click={clearCode} title="مسح الكود">مسح</button>
    <span class="cl-saved">{savedAt ? "محفوظ تلقائيًا" : ""}</span>
  </header>

  <div class="cl-body">
    <div class="cl-gutter" bind:this={gutterEl} aria-hidden="true">
      {#each numbers as number (number)}
        <span>{number}</span>
      {/each}
    </div>
    <div class="cl-editor">
      <pre class="cl-highlight" bind:this={highlightEl} aria-hidden="true"><code>{@html highlighted}</code></pre>
      <textarea
        class="cl-input"
        bind:this={input}
        bind:value={code}
        spellcheck="false"
        autocomplete="off"
        autocapitalize="off"
        autocorrect="off"
        dir="ltr"
        wrap="off"
        aria-label="محرر الكود"
        placeholder="الصق الكود هنا…"
        on:scroll={syncScroll}
        on:keydown={onKeydown}
      ></textarea>
    </div>
  </div>
  {:else}
    <DevTools />
  {/if}
</div>

<style>
  .code-lab {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    background: var(--bg);
  }

  .cl-tabs {
    display: flex;
    gap: 4px;
    padding: 6px 12px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elevated);
  }

  .cl-tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-muted);
    font: inherit;
    font-size: 0.82em;
    cursor: pointer;
  }

  .cl-tab:hover {
    background: var(--bg-hover);
    color: var(--text);
  }

  .cl-tab.active {
    background: var(--accent-soft);
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
    color: var(--text);
  }

  .cl-head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elevated);
    flex-wrap: wrap;
  }

  .cl-title {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--text);
  }

  .lang-badge {
    padding: 1px 8px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 0.72em;
    white-space: nowrap;
  }

  .cl-select {
    font-size: 0.8em;
    padding: 4px 8px;
  }

  .cl-saved {
    color: var(--text-faint);
    font-size: 0.72em;
  }

  .cl-body {
    display: flex;
    flex: 1;
    min-height: 0;
  }

  .cl-gutter {
    flex: 0 0 auto;
    min-width: 48px;
    overflow: hidden;
    padding: 10px 8px 10px 0;
    border-inline-end: 1px solid var(--border);
    background: var(--bg-elevated);
    color: var(--text-faint);
    text-align: right;
    user-select: none;
    font-family: var(--font-mono, ui-monospace, "Cascadia Code", Consolas, monospace);
    font-size: 13px;
    line-height: 1.6;
    font-variant-numeric: tabular-nums;
  }

  .cl-gutter span {
    display: block;
  }

  .cl-editor {
    position: relative;
    flex: 1;
    min-width: 0;
  }

  .cl-highlight,
  .cl-input {
    position: absolute;
    inset: 0;
    margin: 0;
    padding: 10px 12px;
    border: 0;
    font-family: var(--font-mono, ui-monospace, "Cascadia Code", Consolas, monospace);
    font-size: 13px;
    line-height: 1.6;
    tab-size: 2;
    white-space: pre;
    word-wrap: normal;
    letter-spacing: 0;
    background: transparent;
    text-align: left;
  }

  .cl-highlight {
    overflow: hidden;
    pointer-events: none;
    color: var(--text);
  }

  .cl-highlight code {
    font: inherit;
  }

  .cl-input {
    z-index: 1;
    resize: none;
    outline: none;
    overflow: auto;
    color: transparent;
    -webkit-text-fill-color: transparent;
    caret-color: var(--text);
  }

  .cl-input::placeholder {
    color: var(--text-faint);
    -webkit-text-fill-color: var(--text-faint);
  }

  .cl-input::selection {
    background: color-mix(in srgb, var(--accent) 40%, transparent);
  }

  /* ---- Syntax colours ---- */
  .cl-highlight :global(.tok-com) {
    color: #6f6b64;
    font-style: italic;
  }

  .cl-highlight :global(.tok-kw) {
    color: #c792ea;
  }

  .cl-highlight :global(.tok-str) {
    color: #9ece6a;
  }

  .cl-highlight :global(.tok-num) {
    color: #ff9e64;
  }

  .cl-highlight :global(.tok-fn) {
    color: #7aa2f7;
  }

  .cl-highlight :global(.tok-const) {
    color: #e0af68;
  }

  .cl-highlight :global(.tok-attr) {
    color: #f7768e;
  }

  .cl-highlight :global(.tok-tag) {
    color: #f7768e;
  }

  .cl-highlight :global(.tok-prop) {
    color: #7dcfff;
  }

  .cl-highlight :global(.tok-meta) {
    color: #bb9af7;
  }

  :global(:root[data-theme="light"]) .cl-highlight :global(.tok-com) {
    color: #7c766c;
  }

  :global(:root[data-theme="light"]) .cl-highlight :global(.tok-kw) {
    color: #8b3fb0;
  }

  :global(:root[data-theme="light"]) .cl-highlight :global(.tok-str) {
    color: #2f7d32;
  }

  :global(:root[data-theme="light"]) .cl-highlight :global(.tok-num) {
    color: #b45309;
  }

  :global(:root[data-theme="light"]) .cl-highlight :global(.tok-fn) {
    color: #1d4ed8;
  }

  :global(:root[data-theme="light"]) .cl-highlight :global(.tok-const) {
    color: #a16207;
  }

  :global(:root[data-theme="light"]) .cl-highlight :global(.tok-attr),
  :global(:root[data-theme="light"]) .cl-highlight :global(.tok-tag) {
    color: #b91c1c;
  }

  :global(:root[data-theme="light"]) .cl-highlight :global(.tok-prop) {
    color: #0e7490;
  }

  :global(:root[data-theme="light"]) .cl-highlight :global(.tok-meta) {
    color: #6d28d9;
  }
</style>
