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
  import { repairMojibake } from "../lib/mojibake";
  import Icon from "./Icon.svelte";
  import DevTools from "./DevTools.svelte";

  const STORAGE_KEY = "noterust.code.draft";
  const TAB_KEY = "noterust.code.tab";
  const WRAP_KEY = "noterust.code.wrap";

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
  /** Both panels stay mounted so the editor and the tools keep their state. */
  let tab: "editor" | "tools" = "editor";
  /** Long lines wrap instead of scrolling sideways. */
  let wrap = false;

  $: detected = detectLanguage(code);
  $: active = (lang === "auto" ? detected : lang) as LanguageId;
  $: numbers = Array.from({ length: countLines(code) }, (_, index) => index + 1);
  $: if (ready) schedulePaint(code, active);
  $: if (ready) scheduleSave(code);

  onMount(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) code = repairMojibake(saved);
      const savedTab = localStorage.getItem(TAB_KEY);
      if (savedTab === "editor" || savedTab === "tools") tab = savedTab;
      wrap = localStorage.getItem(WRAP_KEY) === "true";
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

  /** Wrapping is a reading choice, so it is remembered between runs. */
  function toggleWrap() {
    wrap = !wrap;
    try {
      localStorage.setItem(WRAP_KEY, wrap ? "true" : "false");
    } catch {
      /* storage is optional */
    }
    syncScroll();
  }

  function setTab(next: "editor" | "tools") {
    tab = next;
    try {
      localStorage.setItem(TAB_KEY, next);
    } catch {
      /* storage is optional */
    }
  }

  /** Arrow keys follow the visual RTL order of the segmented tabs. */
  function onTabKeydown(event: KeyboardEvent) {
    const order: ("editor" | "tools")[] = ["editor", "tools"];
    const current = order.indexOf(tab);
    let next: "editor" | "tools" | null = null;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = order[(current + 1) % order.length];
    else if (event.key === "ArrowRight" || event.key === "ArrowUp") next = order[(current - 1 + order.length) % order.length];
    else if (event.key === "Home") next = order[0];
    else if (event.key === "End") next = order[order.length - 1];
    if (!next) return;
    event.preventDefault();
    setTab(next);
    document.getElementById(`cl-tab-${next}`)?.focus();
  }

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

  /** Repairs Arabic that arrived with a broken encoding, keeping the caret. */
  function onInput(event: Event) {
    const element = event.currentTarget as HTMLTextAreaElement;
    const raw = element.value;
    const fixed = repairMojibake(raw);
    if (fixed === raw) return;
    const caret = Math.max(0, Math.min(fixed.length, (element.selectionStart ?? raw.length) + fixed.length - raw.length));
    code = fixed;
    element.value = fixed;
    void tick().then(() => element.setSelectionRange(caret, caret));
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
  <header class="cl-head">
    <div class="cl-brand">
      <span class="cl-brand-icon"><Icon name="terminal" size={17} /></span>
      <span class="cl-brand-copy">
        <strong>معمل الكود</strong>
        <small>مساحة عمل محلية وسريعة</small>
      </span>
    </div>

    <div class="cl-switch" role="tablist" aria-label="أقسام معمل الكود" on:keydown={onTabKeydown}>
      <button
        id="cl-tab-editor"
        class="cl-segment"
        class:active={tab === "editor"}
        role="tab"
        aria-selected={tab === "editor"}
        aria-controls="cl-panel-editor"
        tabindex={tab === "editor" ? 0 : -1}
        on:click={() => setTab("editor")}
      >
        <Icon name="compose" size={15} />
        <span>محرر الكود</span>
      </button>
      <button
        id="cl-tab-tools"
        class="cl-segment"
        class:active={tab === "tools"}
        role="tab"
        aria-selected={tab === "tools"}
        aria-controls="cl-panel-tools"
        tabindex={tab === "tools" ? 0 : -1}
        on:click={() => setTab("tools")}
      >
        <Icon name="sparkle" size={15} />
        <span>أدوات المطورين</span>
      </button>
    </div>

    <span class="cl-spacer"></span>
    <span class="cl-privacy"><Icon name="check" size={13} /> كل شيء على جهازك</span>
  </header>

  <section
    id="cl-panel-editor"
    class="cl-panel"
    class:visible={tab === "editor"}
    role="tabpanel"
    aria-labelledby="cl-tab-editor"
    aria-hidden={tab !== "editor"}
  >
    <div class="cl-subhead">
      <span class="cl-badge">
        {languageLabel(active)}{lang === "auto" ? " · تلقائي" : ""}
      </span>
      <span class="cl-spacer"></span>
      <select class="cl-select" bind:value={lang} aria-label="لغة الكود" title="لغة الكود">
        <option value="auto">تلقائي</option>
        {#each LANGUAGES as item (item.id)}
          <option value={item.id}>{item.label}</option>
        {/each}
      </select>
      <button
        class="btn small ghost cl-wrap"
        class:on={wrap}
        aria-pressed={wrap}
        on:click={toggleWrap}
        title="التفاف الأسطر الطويلة بدل التمرير الأفقي"
      >التفاف</button>
      <button class="btn small" on:click={loadSample} title="كود تجريبي">مثال</button>
      <button class="btn small" on:click={copyAll} title="نسخ كل الكود">نسخ</button>
      <button class="btn small ghost" on:click={clearCode} title="مسح الكود">مسح</button>
      <span class="cl-saved">{savedAt ? "محفوظ تلقائيًا" : "يُحفظ تلقائيًا"}</span>
    </div>

    <div class="cl-body" class:wrap>
      <div class="cl-gutter" bind:this={gutterEl} aria-hidden="true">
        {#each numbers as number (number)}
          <span>{number}</span>
        {/each}
      </div>
      <div class="cl-editor">
        <pre class="cl-highlight" bind:this={highlightEl} dir="ltr" aria-hidden="true"><code>{@html highlighted}</code></pre>
        <textarea
          class="cl-input"
          bind:this={input}
          bind:value={code}
          spellcheck="false"
          autocomplete="off"
          autocapitalize="off"
          autocorrect="off"
          dir="ltr"
          wrap={wrap ? "soft" : "off"}
          aria-label="محرر الكود"
          placeholder="الصق الكود هنا…"
          on:scroll={syncScroll}
          on:input={onInput}
          on:keydown={onKeydown}
        ></textarea>
      </div>
    </div>
  </section>

  <section
    id="cl-panel-tools"
    class="cl-panel"
    class:visible={tab === "tools"}
    role="tabpanel"
    aria-labelledby="cl-tab-tools"
    aria-hidden={tab !== "tools"}
  >
    <DevTools />
  </section>
</div>

<style>
  /* The app grid gives every main view the last three columns; without this
     the lab would be placed in a zero-width column and overflow as a sliver. */
  .code-lab {
    grid-column: 3 / -1;
    grid-row: 1;
    display: flex;
    flex-direction: column;
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    background: var(--bg);
  }

  .cl-head {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 9px 14px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elevated);
    flex-wrap: wrap;
  }

  .cl-brand {
    display: inline-flex;
    align-items: center;
    gap: 9px;
  }

  .cl-brand-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border-radius: var(--radius-sm);
    background: var(--accent-soft);
    color: var(--accent);
  }

  .cl-brand-copy {
    display: flex;
    flex-direction: column;
    line-height: 1.2;
  }

  .cl-brand-copy strong {
    font-size: 0.9em;
  }

  .cl-brand-copy small {
    color: var(--text-faint);
    font-size: 0.68em;
  }

  .cl-switch {
    display: inline-flex;
    gap: 3px;
    padding: 3px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--bg);
  }

  .cl-segment {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 13px;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--text-muted);
    font: inherit;
    font-size: 0.8em;
    white-space: nowrap;
    cursor: pointer;
  }

  .cl-segment:hover {
    background: var(--bg-hover);
    color: var(--text);
  }

  .cl-segment.active {
    background: var(--accent);
    color: var(--accent-text);
  }

  .cl-spacer {
    flex: 1;
  }

  .cl-privacy {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-faint);
    font-size: 0.72em;
    white-space: nowrap;
  }

  .cl-panel {
    display: none;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }

  .cl-panel.visible {
    display: flex;
  }

  .cl-subhead {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elevated);
    flex-wrap: wrap;
  }

  .cl-badge {
    padding: 2px 9px;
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
    white-space: nowrap;
  }

  .cl-body {
    display: flex;
    flex: 1;
    min-height: 0;
    /* Code reads left to right, so the line numbers sit on the left edge even
       though the page itself is RTL. */
    direction: ltr;
  }

  .cl-wrap.on {
    color: var(--accent);
    border-color: var(--accent);
  }

  /*
    Wrapped lines make the writer taller than the number column, so the numbers
    are hidden instead of sliding out of step with the code.
  */
  .cl-body.wrap .cl-gutter {
    display: none;
  }

  /*
    The coloured copy sits under the transparent textarea, so both must break
    the line at exactly the same place: same rule on both.
  */
  .cl-body.wrap .cl-highlight,
  .cl-body.wrap .cl-input {
    white-space: pre-wrap;
    word-break: break-all;
    overflow-wrap: anywhere;
    overflow-x: hidden;
  }

  .cl-gutter {
    flex: 0 0 auto;
    min-width: 48px;
    overflow: hidden;
    padding-block: 10px;
    padding-inline: 0 8px;
    border-inline-end: 1px solid var(--border);
    background: var(--bg-elevated);
    color: var(--text-faint);
    text-align: end;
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
    /* Same reserved width whether or not a scrollbar is painted, so the coloured
       copy under the textarea always starts and breaks at the same place. */
    scrollbar-gutter: stable;
    background: transparent;
    text-align: left;
  }

  .cl-highlight {
    overflow: hidden;
    direction: ltr;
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

  @media (max-width: 720px) {
    .cl-privacy {
      display: none;
    }

    .cl-head {
      gap: 10px;
    }
  }
</style>
