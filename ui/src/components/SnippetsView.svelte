<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { api } from "../lib/api";
  import * as store from "../lib/store";
  import { arabicDateTime, displayDigits, plural, NOUNS, relativeDay } from "../lib/format";
  import Icon from "./Icon.svelte";
  import BackButton from "./BackButton.svelte";
  import type { Snippet } from "../lib/types";

  type Kind = "code" | "prompt";
  type Layout = "list" | "grid";
  type SortKey = "pinned" | "title" | "kind" | "language" | "tags" | "updatedAt";

  const LAYOUT_KEY = "noterust.snippets.layout";
  const TAB_KEY = "noterust.snippets.tab";

  /** Everything is loaded once; tabs, search and sorting are instant and local. */
  let items: Snippet[] = [];
  let loading = true;
  let query = "";
  let tab: Kind = "code";
  let layout: Layout = "grid";
  let sortKey: SortKey = "updatedAt";
  let sortDesc = true;

  let active: Snippet | null = null;
  let isNew = false;
  let form = { title: "", kind: "code" as Kind, language: "", tags: "", content: "" };
  let saving = false;
  let dirty = false;
  let error = "";
  /** One click opens after a short delay; a double click cancels it and copies. */
  let openTimer: ReturnType<typeof setTimeout> | null = null;

  const collator = new Intl.Collator("ar", { numeric: true, sensitivity: "base" });
  const kindLabels: Record<Kind, string> = { code: "كود", prompt: "برومبت" };

  $: codeCount = items.filter((item) => item.kind === "code").length;
  $: promptCount = items.filter((item) => item.kind === "prompt").length;
  $: summary = plural(items.length, NOUNS.snippet);
  $: visible = filterAndSort(items, tab, query, sortKey, sortDesc);

  function filterAndSort(
    list: Snippet[],
    kind: Kind,
    text: string,
    key: SortKey,
    desc: boolean,
  ): Snippet[] {
    const needle = text.trim().toLowerCase();
    const rows = list.filter((item) => {
      if (item.kind !== kind) return false;
      if (!needle) return true;
      return (
        item.title.toLowerCase().includes(needle) ||
        item.language.toLowerCase().includes(needle) ||
        item.tags.toLowerCase().includes(needle) ||
        item.content.toLowerCase().includes(needle)
      );
    });
    return rows.sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      let result = 0;
      switch (key) {
        case "title":
          result = collator.compare(a.title, b.title);
          break;
        case "kind":
          result = collator.compare(a.kind, b.kind);
          break;
        case "language":
          result = collator.compare(a.language, b.language);
          break;
        case "tags":
          result = collator.compare(a.tags, b.tags);
          break;
        case "pinned":
          result = Number(a.isPinned) - Number(b.isPinned);
          break;
        case "updatedAt":
          result = a.updatedAt - b.updatedAt;
          break;
      }
      return desc ? -result : result;
    });
  }

  function sortBy(key: SortKey) {
    if (sortKey === key) sortDesc = !sortDesc;
    else {
      sortKey = key;
      sortDesc = key === "updatedAt" || key === "pinned";
    }
  }

  function sortMark(key: SortKey): string {
    if (sortKey !== key) return "↕";
    return sortDesc ? "▼" : "▲";
  }

  onMount(() => {
    try {
      const savedLayout = localStorage.getItem(LAYOUT_KEY);
      if (savedLayout === "list" || savedLayout === "grid") layout = savedLayout;
      const savedTab = localStorage.getItem(TAB_KEY);
      if (savedTab === "code" || savedTab === "prompt") tab = savedTab;
    } catch {
      /* preferences are optional */
    }
    void load();
  });

  onDestroy(() => cancelOpen());

  function cancelOpen() {
    if (openTimer) {
      clearTimeout(openTimer);
      openTimer = null;
    }
  }

  function setLayout(next: Layout) {
    layout = next;
    try {
      localStorage.setItem(LAYOUT_KEY, next);
    } catch {
      /* ignore */
    }
  }

  async function setTab(next: Kind) {
    if (next === tab) return;
    cancelOpen();
    if (dirty) await save();
    tab = next;
    try {
      localStorage.setItem(TAB_KEY, next);
    } catch {
      /* ignore */
    }
    if (active && active.kind !== next) clearSelection();
  }

  async function load() {
    loading = true;
    try {
      items = await api.listSnippets();
      if (active && !items.some((item) => item.id === active?.id)) clearSelection();
    } catch (err) {
      store.toast(store.errorMessage(err), "error");
    } finally {
      loading = false;
    }
  }

  function preview(item: Snippet): string {
    return item.content.split("\n").find((line) => line.trim())?.trim().slice(0, 90) ?? "";
  }

  function clearSelection() {
    active = null;
    isNew = false;
    dirty = false;
    error = "";
    form = { title: "", kind: tab, language: "", tags: "", content: "" };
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
    setLayout("list");
    await tick();
    document.querySelector<HTMLInputElement>(".title-input")?.focus();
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
      if (tab !== saved.kind) {
        tab = saved.kind;
        try {
          localStorage.setItem(TAB_KEY, saved.kind);
        } catch {
          /* ignore */
        }
      }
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
    await copyText(item.content, item.title ? `«${item.title}»` : "المحتوى");
  }

  /** Any column can be copied on its own from its little copy button. */
  async function copyText(value: string, label: string) {
    cancelOpen();
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      store.toast(`تم نسخ ${label}`);
    } catch {
      store.toast("تعذر النسخ من المتصفح", "error");
    }
  }

  function titleClick(item: Snippet) {
    cancelOpen();
    openTimer = setTimeout(() => {
      openTimer = null;
      void openInEditor(item);
    }, 230);
  }

  function titleDoubleClick(item: Snippet) {
    cancelOpen();
    void copy(item);
  }

  function onItemKeydown(event: KeyboardEvent, item: Snippet) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      void select(item);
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
</script>

<section class="view-page">
  <header class="page-head">
    <BackButton />
    <div>
      <h1>الأكواد والبرومبت</h1>
      <p class="muted">اضغط على الاسم للفتح، أو مرتين لنسخ المحتوى فوراً — وله كل عمود زر نسخ خاص به.</p>
    </div>
    <span class="badge">{summary}</span>
  </header>

  <div class="scroll content">
    <div class="toolbar">
      <button class="btn primary" on:click={startNew}>
        <Icon name="plus" size={14} /> جديد
      </button>

      <div class="tabs" role="tablist" aria-label="نوع العناصر">
        <button
          class="tab"
          class:on={tab === "code"}
          role="tab"
          aria-selected={tab === "code"}
          on:click={() => void setTab("code")}
        >
          الأكواد <span class="count">{displayDigits(codeCount)}</span>
        </button>
        <button
          class="tab"
          class:on={tab === "prompt"}
          role="tab"
          aria-selected={tab === "prompt"}
          on:click={() => void setTab("prompt")}
        >
          البرومبتات <span class="count">{displayDigits(promptCount)}</span>
        </button>
      </div>

      <div class="layout-toggle">
        <button class="chip" class:on={layout === "grid"} on:click={() => setLayout("grid")} title="عرض جدول">
          <Icon name="board" size={13} /> جدول
        </button>
        <button class="chip" class:on={layout === "list"} on:click={() => setLayout("list")} title="عرض قائمة مع محرر">
          <Icon name="checklist" size={13} /> قائمة
        </button>
      </div>

      <input
        class="search"
        placeholder="ابحث فوراً في الاسم أو الكود أو الوسوم…"
        bind:value={query}
      />
    </div>

    {#if layout === "list"}
    <div class="split">
      <aside class="list card">
        {#if loading && items.length === 0}
          <p class="faint pad">جارٍ التحميل…</p>
        {:else if visible.length === 0}
          <p class="empty">
            {query ? "لا توجد نتائج مطابقة." : "لا يوجد شيء محفوظ في هذا التبويب بعد."}<br />
            اضغط «جديد» لحفظ أول عنصر.
          </p>
        {:else}
          {#each visible as item (item.id)}
            <div
              class="snippet"
              class:active={active?.id === item.id}
              role="button"
              tabindex="0"
              title="ضغطة للفتح · دبل كليك للنسخ"
              on:click={() => select(item)}
              on:dblclick={() => void copy(item)}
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
              <th class="col-kind">
                <button class="sort" on:click={() => sortBy("kind")}>النوع {sortMark("kind")}</button>
              </th>
              <th class="col-title">
                <button class="sort" on:click={() => sortBy("title")}>الاسم {sortMark("title")}</button>
              </th>
              <th class="col-lang">
                <button class="sort" on:click={() => sortBy("language")}>اللغة {sortMark("language")}</button>
              </th>
              <th class="col-tags">
                <button class="sort" on:click={() => sortBy("tags")}>الوسوم {sortMark("tags")}</button>
              </th>
              <th class="col-date">
                <button class="sort" on:click={() => sortBy("updatedAt")}>آخر تحديث {sortMark("updatedAt")}</button>
              </th>
              <th class="col-act"></th>
            </tr>
          </thead>
          <tbody>
            {#if visible.length === 0}
              <tr>
                <td colspan="7" class="sheet-empty">
                  {loading
                    ? "جارٍ التحميل…"
                    : query
                      ? "لا توجد نتائج مطابقة."
                      : "لا يوجد شيء محفوظ في هذا التبويب بعد — اضغط «جديد»."}
                </td>
              </tr>
            {/if}
            {#each visible as item, index (item.id)}
              <tr class:code={item.kind === "code"} class:prompt={item.kind === "prompt"}>
                <td class="col-num num">{displayDigits(index + 1)}</td>
                <td class="col-kind">
                  <span class="kind-label" class:prompt={item.kind === "prompt"}>
                    <Icon name={item.kind === "prompt" ? "prompt" : "code"} size={11} />
                    {kindLabels[item.kind]}
                  </span>
                  <button
                    class="cell-copy"
                    title="نسخ النوع"
                    aria-label="نسخ النوع"
                    on:click={() => copyText(kindLabels[item.kind], "النوع")}
                  ><Icon name="copy" size={10} /></button>
                </td>
                <td class="col-title">
                  <button
                    class="name-cell"
                    data-row-title={item.id}
                    title="ضغطة للفتح · دبل كليك لنسخ المحتوى"
                    on:click={() => titleClick(item)}
                    on:dblclick={() => titleDoubleClick(item)}
                  >
                    <span class="name-text">{item.title || "بدون عنوان"}</span>
                  </button>
                  <button
                    class="cell-copy"
                    title="نسخ الاسم"
                    aria-label="نسخ الاسم"
                    on:click|stopPropagation={() => copyText(item.title, "الاسم")}
                  ><Icon name="copy" size={10} /></button>
                </td>
                <td class="col-lang">
                  <span class="cell-text mono" dir="ltr">{item.language || "—"}</span>
                  <button
                    class="cell-copy"
                    title="نسخ اللغة"
                    aria-label="نسخ اللغة"
                    on:click={() => copyText(item.language, "اللغة")}
                  ><Icon name="copy" size={10} /></button>
                </td>
                <td class="col-tags">
                  <span class="cell-text">{item.tags || "—"}</span>
                  <button
                    class="cell-copy"
                    title="نسخ الوسوم"
                    aria-label="نسخ الوسوم"
                    on:click={() => copyText(item.tags, "الوسوم")}
                  ><Icon name="copy" size={10} /></button>
                </td>
                <td class="col-date faint">
                  <span class="cell-text">{relativeDay(item.updatedAt)}</span>
                  <button
                    class="cell-copy"
                    title="نسخ التاريخ"
                    aria-label="نسخ التاريخ"
                    on:click={() => copyText(arabicDateTime(item.updatedAt), "التاريخ")}
                  ><Icon name="copy" size={10} /></button>
                </td>
                <td class="col-act">
                  <div class="row-actions">
                    <button class="mini" title="نسخ المحتوى" aria-label="نسخ المحتوى" on:click={() => copy(item)}>
                      <Icon name="copy" size={12} />
                    </button>
                    <button class="mini" title="فتح في المحرر" aria-label="فتح في المحرر" on:click={() => openInEditor(item)}>
                      <Icon name="compose" size={12} />
                    </button>
                    <button
                      class="mini"
                      class:pinned={item.isPinned}
                      title={item.isPinned ? "إلغاء التثبيت" : "تثبيت"}
                      aria-label="تثبيت"
                      on:click={() => togglePin(item)}
                    >
                      <Icon name="pin" size={12} />
                    </button>
                    <button class="mini danger" title="حذف" aria-label="حذف" on:click={() => remove(item)}>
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
  }

  .toolbar {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .tabs {
    display: flex;
    gap: 4px;
    padding: 3px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg-elevated);
  }

  .tab {
    border: 0;
    border-radius: 7px;
    padding: 5px 13px;
    font: inherit;
    font-size: 0.82em;
    color: var(--text-muted);
    background: transparent;
    cursor: pointer;
  }

  .tab.on {
    color: var(--accent);
    background: var(--accent-soft);
    font-weight: 600;
  }

  .tab .count {
    font-size: 0.85em;
    opacity: 0.75;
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
    min-width: 860px;
    border-collapse: separate;
    border-spacing: 0;
    table-layout: fixed;
    font-size: 0.82em;
  }

  .sheet th {
    position: sticky;
    top: 0;
    z-index: 2;
    padding: 6px 8px;
    background: var(--bg-raised);
    border-bottom: 1px solid var(--border-strong);
    color: var(--text-faint);
    font-size: 0.86em;
    font-weight: 600;
    text-align: right;
    white-space: nowrap;
  }

  .sort {
    border: 0;
    padding: 0;
    font: inherit;
    color: inherit;
    background: transparent;
    cursor: pointer;
  }

  .sort:hover {
    color: var(--accent);
  }

  .sheet td {
    padding: 4px 6px;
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
    width: 88px;
  }

  .col-title {
    width: 260px;
  }

  .col-lang {
    width: 100px;
  }

  .col-tags {
    width: 150px;
  }

  .col-date {
    width: 100px;
  }

  .col-act {
    width: 132px;
  }

  .num {
    text-align: center;
    color: var(--text-faint);
    font-variant-numeric: tabular-nums;
  }

  .cell-text {
    display: inline-block;
    max-width: calc(100% - 20px);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    vertical-align: middle;
  }

  .mono {
    font-family: "Cascadia Code", "Consolas", "Courier New", monospace;
    font-size: 0.92em;
  }

  .kind-label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 0.85em;
  }

  .kind-label.prompt {
    background: color-mix(in srgb, var(--success) 14%, transparent);
    color: var(--success);
  }

  .name-cell {
    display: inline-block;
    max-width: calc(100% - 20px);
    border: 0;
    padding: 0;
    font: inherit;
    font-weight: 600;
    color: var(--text);
    background: transparent;
    cursor: pointer;
    vertical-align: middle;
  }

  .name-cell:hover .name-text {
    color: var(--accent);
    text-decoration: underline;
  }

  .name-text {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .cell-copy {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    margin-inline-start: 2px;
    padding: 0;
    border: 0;
    border-radius: 4px;
    color: var(--text-faint);
    background: transparent;
    cursor: pointer;
    opacity: 0;
    vertical-align: middle;
  }

  td:hover .cell-copy,
  .cell-copy:focus-visible {
    opacity: 1;
  }

  .cell-copy:hover {
    color: var(--accent);
    background: var(--bg-hover);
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

  .mini.pinned {
    color: var(--accent);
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
