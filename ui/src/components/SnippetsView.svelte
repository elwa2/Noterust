<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { api } from "../lib/api";
  import * as store from "../lib/store";
  import { arabicDigits, plural, NOUNS, relativeDay } from "../lib/format";
  import Icon from "./Icon.svelte";
  import BackButton from "./BackButton.svelte";
  import type { Snippet } from "../lib/types";

  type Kind = "code" | "prompt";

  let items: Snippet[] = [];
  let loading = true;
  let kindFilter: "" | Kind = "";
  let query = "";

  let active: Snippet | null = null;
  let isNew = false;
  let form = { title: "", kind: "code" as Kind, language: "", tags: "", content: "" };
  let saving = false;
  let dirty = false;
  let error = "";
  let searchTimer: ReturnType<typeof setTimeout> | null = null;

  /** "grid" is the spreadsheet view, "list" the list + editor view. */
  type Layout = "list" | "grid";
  const LAYOUT_KEY = "noterust.snippets.layout";
  let layout: Layout = "grid";
  const rowTimers = new Map<number, ReturnType<typeof setTimeout>>();

  $: codeCount = items.filter((item) => item.kind === "code").length;
  $: promptCount = items.filter((item) => item.kind === "prompt").length;
  $: summary = plural(items.length, NOUNS.snippet);

  onMount(() => {
    try {
      const saved = localStorage.getItem(LAYOUT_KEY);
      if (saved === "list" || saved === "grid") layout = saved;
    } catch {
      /* layout memory is optional */
    }
    void load();
  });

  onDestroy(() => rowTimers.forEach((timer) => clearTimeout(timer)));

  function setLayout(next: Layout) {
    layout = next;
    try {
      localStorage.setItem(LAYOUT_KEY, next);
    } catch {
      /* ignore */
    }
  }

  async function load() {
    loading = true;
    try {
      items = await api.listSnippets(query.trim() || undefined, kindFilter || undefined);
      if (active && !items.some((item) => item.id === active?.id)) {
        clearSelection();
      }
    } catch (err) {
      store.toast(store.errorMessage(err), "error");
    } finally {
      loading = false;
    }
  }

  function searchSoon() {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void load(), 220);
  }

  function setKindFilter(next: "" | Kind) {
    kindFilter = next;
    void load();
  }

  function preview(item: Snippet): string {
    return item.content.split("\n").find((line) => line.trim())?.trim().slice(0, 90) ?? "";
  }

  function clearSelection() {
    active = null;
    isNew = false;
    dirty = false;
    error = "";
    form = { title: "", kind: "code", language: "", tags: "", content: "" };
  }

  async function select(item: Snippet) {
    if (dirty) await save();
    active = item;
    isNew = false;
    dirty = false;
    error = "";
    form = {
      title: item.title,
      kind: item.kind,
      language: item.language,
      tags: item.tags,
      content: item.content,
    };
  }

  async function startNew() {
    if (dirty) await save();
    clearSelection();
    isNew = true;
  }

  function markDirty() {
    dirty = true;
  }

  async function save() {
    if (!dirty && active) return;
    saving = true;
    error = "";
    try {
      const draft = {
        title: form.title.trim(),
        kind: form.kind,
        language: form.language.trim(),
        tags: form.tags.trim(),
        content: form.content,
      };
      const creating = isNew || !active;
      const saved = creating
        ? await api.createSnippet(draft)
        : await api.updateSnippet(active!.id, draft);
      dirty = false;
      isNew = false;
      active = saved;
      await load();
      store.toast(creating ? "تم حفظ العنصر الجديد" : "تم حفظ التعديلات");
    } catch (err) {
      error = store.errorMessage(err);
    } finally {
      saving = false;
    }
  }

  async function copy(item: Snippet | null = active) {
    if (!item) return;
    try {
      await navigator.clipboard.writeText(item.content);
      store.toast(item.title ? `تم نسخ «${item.title}»` : "تم نسخ المحتوى");
    } catch {
      store.toast("تعذر النسخ من المتصفح", "error");
    }
  }

  /** Double-clicking an item copies it right away, without opening it. */
  function copyQuickly(item: Snippet) {
    void copy(item);
  }

  function onItemKeydown(event: KeyboardEvent, item: Snippet) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      void select(item);
    }
  }

  /** Cell edits are saved shortly after you stop typing. */
  function rowChanged(item: Snippet) {
    const existing = rowTimers.get(item.id);
    if (existing) clearTimeout(existing);
    rowTimers.set(
      item.id,
      setTimeout(() => {
        rowTimers.delete(item.id);
        void persistRow(item);
      }, 650),
    );
  }

  async function persistRow(item: Snippet) {
    // The row may have been deleted while the save was pending.
    if (!items.some((row) => row.id === item.id)) return;
    try {
      const saved = await api.updateSnippet(item.id, {
        title: item.title.trim(),
        kind: item.kind,
        language: item.language.trim(),
        tags: item.tags.trim(),
        content: item.content,
      });
      items = items.map((row) =>
        row.id === saved.id ? { ...row, updatedAt: saved.updatedAt, isPinned: saved.isPinned } : row,
      );
    } catch (err) {
      store.toast(store.errorMessage(err), "error");
    }
  }

  function onCellKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (event.key === "Enter" && target.tagName !== "TEXTAREA") {
      event.preventDefault();
      target.blur();
    }
  }

  async function toggleKind(item: Snippet) {
    item.kind = item.kind === "code" ? "prompt" : "code";
    rowChanged(item);
  }

  /** A blank row you can type into immediately. */
  async function addRow() {
    try {
      const created = await api.createSnippet({
        title: "",
        kind: "code",
        language: "",
        tags: "",
        content: "",
      });
      items = [created, ...items];
      store.toast("صف جديد جاهز — ابدأ الكتابة");
      await tick();
      document.querySelector<HTMLInputElement>(`[data-row-title="${created.id}"]`)?.focus();
    } catch (err) {
      store.toast(store.errorMessage(err), "error");
    }
  }

  async function openInEditor(item: Snippet) {
    setLayout("list");
    await tick();
    await select(item);
  }

  async function togglePin(item: Snippet) {
    try {
      await api.updateSnippet(item.id, { pinned: !item.isPinned });
      await load();
      if (active?.id === item.id) active = { ...active, isPinned: !item.isPinned };
    } catch (err) {
      store.toast(store.errorMessage(err), "error");
    }
  }

  async function remove(item: Snippet) {
    try {
      await api.deleteSnippet(item.id);
      if (active?.id === item.id) clearSelection();
      await load();
      store.toast("تم الحذف");
    } catch (err) {
      store.toast(store.errorMessage(err), "error");
    }
  }

  const kindLabels: Record<Kind, string> = { code: "كود", prompt: "برومبت" };
</script>

<section class="view-page">
  <header class="page-head">
    <BackButton />
    <div>
      <h1>الأكواد والبرومبت</h1>
      <p class="muted">احفظ المقاطع الجاهزة والبرومبتات، وانسخها بضغطة واحدة — أو بدبل كليك على العنصر.</p>
    </div>
    <span class="badge">{summary}</span>
  </header>

  <div class="scroll content">
    <div class="toolbar">
      <button class="btn primary" on:click={layout === "grid" ? addRow : startNew}>
        <Icon name="plus" size={14} /> جديد
      </button>

      <div class="layout-toggle">
        <button class="chip" class:on={layout === "grid"} on:click={() => setLayout("grid")} title="عرض جدول">
          <Icon name="board" size={13} /> جدول
        </button>
        <button class="chip" class:on={layout === "list"} on:click={() => setLayout("list")} title="عرض قائمة مع محرر">
          <Icon name="checklist" size={13} /> قائمة
        </button>
      </div>
      <div class="kind-chips">
        <button class="chip" class:on={kindFilter === ""} on:click={() => setKindFilter("")}>
          الكل <span class="count">{arabicDigits(codeCount + promptCount)}</span>
        </button>
        <button class="chip" class:on={kindFilter === "code"} on:click={() => setKindFilter("code")}>
          أكواد <span class="count">{arabicDigits(codeCount)}</span>
        </button>
        <button
          class="chip"
          class:on={kindFilter === "prompt"}
          on:click={() => setKindFilter("prompt")}
        >
          برومبت <span class="count">{arabicDigits(promptCount)}</span>
        </button>
      </div>
      <input
        class="search"
        placeholder="ابحث في العنوان أو المحتوى أو الوسوم…"
        bind:value={query}
        on:input={searchSoon}
      />
    </div>

    {#if layout === "list"}
    <div class="split">
      <aside class="list card">
        {#if loading && items.length === 0}
          <p class="faint pad">جارٍ التحميل…</p>
        {:else if items.length === 0}
          <p class="empty">
            لا يوجد شيء محفوظ بعد.<br />
            اضغط «جديد» لحفظ أول كود أو برومبت.
          </p>
        {:else}
          {#each items as item (item.id)}
            <div
              class="snippet"
              class:active={active?.id === item.id}
              role="button"
              tabindex="0"
              title="ضغطة للفتح · دبل كليك للنسخ"
              on:click={() => select(item)}
              on:dblclick={() => copyQuickly(item)}
              on:keydown={(event) => onItemKeydown(event, item)}
            >
              <div class="snippet-head">
                <span class="kind" class:prompt={item.kind === "prompt"}>
                  <Icon name={item.kind === "prompt" ? "prompt" : "code"} size={12} />
                  {kindLabels[item.kind]}
                </span>
                {#if item.language}<span class="lang">{item.language}</span>{/if}
                <span class="spacer"></span>
                <span class="snippet-actions">
                  <button
                    class="mini"
                    type="button"
                    title="نسخ المحتوى كله"
                    aria-label="نسخ المحتوى"
                    on:click|stopPropagation={() => copy(item)}
                  >
                    <Icon name="copy" size={12} />
                  </button>
                  <button
                    class="mini danger"
                    type="button"
                    title="حذف"
                    aria-label="حذف العنصر"
                    on:click|stopPropagation={() => remove(item)}
                  >
                    <Icon name="trash" size={12} />
                  </button>
                </span>
                {#if item.isPinned}<span class="pin">📌</span>{/if}
              </div>
              <div class="snippet-title">{item.title || "بدون عنوان"}</div>
              <p class="snippet-preview">{preview(item)}</p>
              <div class="snippet-meta">
                <span>{relativeDay(item.updatedAt)}</span>
                {#if item.tags}<span class="tags">{item.tags}</span>{/if}
              </div>
            </div>
          {/each}
        {/if}
      </aside>

      <div class="editor card">
        {#if !active && !isNew}
          <div class="placeholder">
            <Icon name="code" size={30} />
            <p>اختر عنصراً من القائمة أو أضف واحداً جديداً.</p>
          </div>
        {:else}
          <div class="row">
            <input
              class="grow title-input"
              placeholder="العنوان"
              bind:value={form.title}
              on:input={markDirty}
            />
            <select bind:value={form.kind} on:change={markDirty} title="النوع">
              <option value="code">كود</option>
              <option value="prompt">برومبت</option>
            </select>
          </div>
          <div class="row">
            <input
              class="lang-input"
              placeholder="اللغة (ts, python, sql…)"
              bind:value={form.language}
              on:input={markDirty}
            />
            <input
              class="grow"
              placeholder="وسوم مفصولة بفاصلة"
              bind:value={form.tags}
              on:input={markDirty}
            />
          </div>
          <textarea
            class="content-input"
            class:code={form.kind === "code"}
            dir={form.kind === "code" ? "ltr" : "auto"}
            spellcheck="false"
            placeholder={form.kind === "code" ? "// اكتب الكود هنا" : "اكتب البرومبت هنا…"}
            bind:value={form.content}
            on:input={markDirty}
          ></textarea>

          {#if error}<p class="error">{error}</p>{/if}

          <div class="actions">
            <button class="btn primary" on:click={save} disabled={saving}>
              <Icon name="check" size={14} /> حفظ
            </button>
            <button class="btn" on:click={() => copy()} disabled={!active}>
              <Icon name="copy" size={14} /> نسخ
            </button>
            {#if active}
              <button class="btn ghost" on:click={() => togglePin(active!)}>
                <Icon name="pin" size={14} /> {active.isPinned ? "إلغاء التثبيت" : "تثبيت"}
              </button>
              <span class="spacer"></span>
              <button class="btn ghost danger" on:click={() => remove(active!)}>
                <Icon name="trash" size={14} /> حذف
              </button>
            {:else}
              <span class="spacer"></span>
            {/if}
            <span class="faint meta">
              {#if dirty}تغييرات غير محفوظة{:else if active}حُفظ {relativeDay(active.updatedAt)}{/if}
            </span>
          </div>
        {/if}
      </div>
    </div>
    {:else}
      <div class="sheet-wrap card">
        <table class="sheet">
          <thead>
            <tr>
              <th class="col-num"></th>
              <th class="col-kind">النوع</th>
              <th class="col-title">العنوان</th>
              <th class="col-lang">اللغة</th>
              <th class="col-tags">الوسوم</th>
              <th class="col-content">المحتوى</th>
              <th class="col-date">آخر تحديث</th>
              <th class="col-act"></th>
            </tr>
          </thead>
          <tbody>
            {#if items.length === 0}
              <tr>
                <td colspan="8" class="sheet-empty">
                  {loading
                    ? "جارٍ التحميل…"
                    : "لا يوجد شيء محفوظ بعد — اضغط «جديد» واكتب مباشرة في الجدول."}
                </td>
              </tr>
            {/if}
            {#each items as item, index (item.id)}
              <tr class:code={item.kind === "code"} class:prompt={item.kind === "prompt"}>
                <td class="col-num num">{arabicDigits(index + 1)}</td>
                <td class="col-kind">
                  <button
                    class="kind-btn"
                    class:prompt={item.kind === "prompt"}
                    title="اضغط لتبديل النوع"
                    on:click={() => toggleKind(item)}
                  >
                    <Icon name={item.kind === "prompt" ? "prompt" : "code"} size={11} />
                    {kindLabels[item.kind]}
                  </button>
                </td>
                <td class="col-title">
                  <input
                    class="cell strong"
                    data-row-title={item.id}
                    placeholder="بدون عنوان"
                    bind:value={item.title}
                    on:input={() => rowChanged(item)}
                    on:keydown={onCellKeydown}
                  />
                </td>
                <td class="col-lang">
                  <input
                    class="cell mono"
                    dir="ltr"
                    placeholder="ts, sql…"
                    bind:value={item.language}
                    on:input={() => rowChanged(item)}
                    on:keydown={onCellKeydown}
                  />
                </td>
                <td class="col-tags">
                  <input
                    class="cell"
                    placeholder="وسوم"
                    bind:value={item.tags}
                    on:input={() => rowChanged(item)}
                    on:keydown={onCellKeydown}
                  />
                </td>
                <td class="col-content">
                  <textarea
                    class="cell area"
                    class:mono={item.kind === "code"}
                    dir={item.kind === "code" ? "ltr" : "auto"}
                    spellcheck="false"
                    placeholder={item.kind === "code" ? "// الكود هنا" : "البرومبت هنا…"}
                    bind:value={item.content}
                    on:input={() => rowChanged(item)}
                    on:dblclick={() => copy(item)}
                    title="دبل كليك ينسخ المحتوى كله"
                  ></textarea>
                </td>
                <td class="col-date faint">{relativeDay(item.updatedAt)}</td>
                <td class="col-act">
                  <div class="row-actions">
                    <button class="mini" title="نسخ المحتوى" on:click={() => copy(item)}>
                      <Icon name="copy" size={12} />
                    </button>
                    <button class="mini" title="فتح في المحرر" on:click={() => openInEditor(item)}>
                      <Icon name="compose" size={12} />
                    </button>
                    <button class="mini danger" title="حذف" on:click={() => remove(item)}>
                      <Icon name="trash" size={12} />
                    </button>
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>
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

  .badge {
    margin-inline-start: auto;
    font-size: 0.76em;
    color: var(--text-muted);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 3px 11px;
  }

  .content {
    flex: 1;
    min-height: 0;
    padding: 16px 26px 24px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-height: 0;
  }

  .toolbar {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .kind-chips {
    display: flex;
    gap: 6px;
  }

  .chip {
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 5px 12px;
    font-size: 0.8em;
    color: var(--text-muted);
    background: var(--bg-elevated);
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .chip.on {
    border-color: var(--accent);
    color: var(--accent);
    background: var(--accent-soft);
  }

  .chip .count {
    font-size: 0.85em;
    opacity: 0.75;
  }

  .search {
    flex: 1;
    min-width: 200px;
  }

  .layout-toggle {
    display: flex;
    gap: 6px;
  }

  .sheet-wrap {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }

  .sheet {
    width: 100%;
    min-width: 980px;
    border-collapse: separate;
    border-spacing: 0;
    table-layout: fixed;
    font-size: 0.82em;
  }

  .sheet th {
    position: sticky;
    top: 0;
    z-index: 2;
    padding: 8px 10px;
    background: var(--bg-raised);
    border-bottom: 1px solid var(--border-strong);
    color: var(--text-faint);
    font-size: 0.86em;
    font-weight: 600;
    text-align: right;
    white-space: nowrap;
  }

  .sheet td {
    padding: 3px 5px;
    border-bottom: 1px solid var(--border);
    vertical-align: middle;
  }

  .sheet tbody tr:hover td {
    background: var(--bg-hover);
  }

  .sheet tbody tr.code td:first-child {
    border-inline-start: 3px solid var(--accent);
  }

  .sheet tbody tr.prompt td:first-child {
    border-inline-start: 3px solid var(--success);
  }

  .col-num {
    width: 40px;
  }

  .col-kind {
    width: 84px;
  }

  .col-title {
    width: 200px;
  }

  .col-lang {
    width: 96px;
  }

  .col-tags {
    width: 130px;
  }

  .col-content {
    width: auto;
  }

  .col-date {
    width: 86px;
  }

  .col-act {
    width: 104px;
  }

  .num {
    text-align: center;
    color: var(--text-faint);
    font-variant-numeric: tabular-nums;
  }

  .cell {
    width: 100%;
    padding: 5px 7px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 0.97em;
    text-align: right;
    outline: none;
  }

  .cell:hover {
    border-color: var(--border);
  }

  .cell:focus {
    background: var(--bg);
    border-color: var(--accent);
  }

  .cell.strong {
    font-weight: 600;
  }

  .cell.mono {
    font-family: "Cascadia Code", "Consolas", "Courier New", monospace;
    font-size: 0.92em;
    text-align: left;
  }

  .area {
    display: block;
    height: 46px;
    min-height: 46px;
    resize: none;
    overflow: auto;
    line-height: 1.55;
    white-space: pre;
    tab-size: 2;
  }

  .kind-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 9px;
    border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font: inherit;
    font-size: 0.85em;
    cursor: pointer;
  }

  .kind-btn.prompt {
    border-color: color-mix(in srgb, var(--success) 45%, transparent);
    background: color-mix(in srgb, var(--success) 14%, transparent);
    color: var(--success);
  }

  .row-actions {
    display: flex;
    gap: 4px;
    justify-content: flex-end;
  }

  .sheet-empty {
    padding: 26px 14px;
    text-align: center;
    color: var(--text-faint);
  }

  .split {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: 330px 1fr;
    gap: 12px;
  }

  .card {
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }

  .list {
    overflow-y: auto;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .pad {
    padding: 12px;
  }

  .snippet {
    position: relative;
    text-align: right;
    padding: 9px 10px;
    border-radius: var(--radius-sm);
    border: 1px solid transparent;
    display: flex;
    flex-direction: column;
    gap: 4px;
    width: 100%;
    cursor: pointer;
  }

  .snippet:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }

  .snippet-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    opacity: 0;
    transition: opacity 0.12s ease;
  }

  .snippet:hover .snippet-actions,
  .snippet:focus-within .snippet-actions,
  .snippet.active .snippet-actions {
    opacity: 1;
  }

  .mini {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg-raised);
    color: var(--text-muted);
    cursor: pointer;
  }

  .mini:hover {
    color: var(--text);
    background: var(--bg-hover);
    border-color: var(--border-strong);
  }

  .mini.danger:hover {
    color: var(--danger);
    border-color: color-mix(in srgb, var(--danger) 45%, transparent);
  }

  .snippet:hover {
    background: var(--bg-hover);
  }

  .snippet.active {
    background: var(--accent-soft);
    border-color: color-mix(in srgb, var(--accent) 40%, transparent);
  }

  .snippet-head {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 0.7em;
    color: var(--text-faint);
  }

  .kind {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--accent);
  }

  .kind.prompt {
    color: var(--success);
  }

  .lang {
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 0 6px;
  }

  .spacer {
    flex: 1;
  }

  .snippet-title {
    font-size: 0.9em;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .snippet-preview {
    margin: 0;
    font-size: 0.75em;
    color: var(--text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: ltr;
    text-align: right;
  }

  .snippet-meta {
    display: flex;
    gap: 8px;
    font-size: 0.7em;
    color: var(--text-faint);
  }

  .tags {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .editor {
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 0;
  }

  .row {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .grow {
    flex: 1;
    min-width: 120px;
  }

  .title-input {
    font-weight: 600;
  }

  .lang-input {
    width: 180px;
  }

  .content-input {
    flex: 1;
    min-height: 260px;
    resize: none;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 12px;
    font-family: var(--font-family);
    font-size: 0.92em;
    line-height: 1.7;
  }

  .content-input.code {
    font-family: "Cascadia Code", "Consolas", "Courier New", monospace;
    font-size: 0.85em;
    line-height: 1.6;
    tab-size: 2;
  }

  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .actions .danger {
    color: var(--danger);
  }

  .meta {
    font-size: 0.72em;
  }

  .placeholder {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    color: var(--text-faint);
    font-size: 0.85em;
  }

  .empty {
    padding: 30px 14px;
    text-align: center;
    color: var(--text-faint);
    font-size: 0.82em;
    line-height: 1.8;
  }

  .error {
    margin: 0;
    color: var(--danger);
    font-size: 0.8em;
  }
</style>
