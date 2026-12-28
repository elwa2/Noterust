<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "../lib/api";
  import { toast } from "../lib/store";
  import {
    RESIZE_DEFAULTS,
    fileNameOf,
    formatBytes,
    imageStem,
    outputType,
    relativeDir,
    targetSize,
    type ImageOutputFormat,
    type RatioBasis,
    type ResizeMode,
    type ResizeOptions,
  } from "../lib/imageTool";
  import Icon from "./Icon.svelte";

  interface WorkItem {
    path: string;
    /** Folder relative to the picked folder; "" for single picked files. */
    relDir: string;
    name: string;
  }

  interface ResultLine {
    name: string;
    saved: string;
    before: number;
    after: number;
    beforeSize: string;
    afterSize: string;
  }

  interface SavedOptions {
    format: ImageOutputFormat;
    quality: number;
    resize: ResizeOptions;
    keepFolders: boolean;
    outDir: string;
  }

  const OPTIONS_KEY = "noterust.imagetool.options";
  const DEFAULTS = {
    format: "webp" as ImageOutputFormat,
    quality: 85,
    keepFolders: true,
    outDir: "",
  };
  const INPUT_MIME: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    bmp: "image/bmp",
    gif: "image/gif",
  };

  let items: WorkItem[] = [];
  let format: ImageOutputFormat = DEFAULTS.format;
  let quality = DEFAULTS.quality;
  let resize: ResizeOptions = { ...RESIZE_DEFAULTS };
  let keepFolders = DEFAULTS.keepFolders;
  let outDir = DEFAULTS.outDir;

  let busy = false;
  let busyLabel = "";
  let doneCount = 0;
  let totalCount = 0;
  let errors: string[] = [];
  let results: ResultLine[] = [];
  let lastTarget = "";
  let ready = false;

  $: progressPercent = busy && totalCount ? Math.min(100, Math.round((doneCount / totalCount) * 100)) : 0;
  $: totalBefore = results.reduce((sum, line) => sum + line.before, 0);
  $: totalAfter = results.reduce((sum, line) => sum + line.after, 0);

  $: if (ready) {
    saveOptions({ format, quality, resize: { ...resize }, keepFolders, outDir });
  }

  onMount(() => {
    try {
      const raw = localStorage.getItem(OPTIONS_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as Partial<SavedOptions>;
        if (saved.format === "webp" || saved.format === "jpeg" || saved.format === "png" || saved.format === "keep") {
          format = saved.format;
        }
        if (typeof saved.quality === "number") quality = Math.min(100, Math.max(10, Math.round(saved.quality)));
        if (typeof saved.keepFolders === "boolean") keepFolders = saved.keepFolders;
        if (typeof saved.outDir === "string") outDir = saved.outDir;
        if (saved.resize && typeof saved.resize === "object") {
          const r = saved.resize;
          const next: ResizeOptions = { ...RESIZE_DEFAULTS };
          if (r.mode === "original" || r.mode === "proportional" || r.mode === "exact") next.mode = r.mode;
          if (r.basis === "width" || r.basis === "height" || r.basis === "longest") next.basis = r.basis;
          if (typeof r.ratioValue === "number" && r.ratioValue > 0) next.ratioValue = r.ratioValue;
          if (typeof r.noUpscale === "boolean") next.noUpscale = r.noUpscale;
          if (typeof r.exactWidth === "number" && r.exactWidth > 0) next.exactWidth = r.exactWidth;
          if (typeof r.exactHeight === "number" && r.exactHeight > 0) next.exactHeight = r.exactHeight;
          resize = next;
        }
      }
    } catch {
      /* storage is optional */
    }
    ready = true;
  });

  function saveOptions(state: SavedOptions) {
    try {
      localStorage.setItem(OPTIONS_KEY, JSON.stringify(state));
    } catch {
      /* storage is optional */
    }
  }

  function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  function resetDefaults() {
    if (busy) return;
    format = DEFAULTS.format;
    quality = DEFAULTS.quality;
    resize = { ...RESIZE_DEFAULTS };
    keepFolders = DEFAULTS.keepFolders;
    outDir = DEFAULTS.outDir;
    errors = [];
    results = [];
    lastTarget = "";
    toast("تمت إعادة الإعدادات الأصلية");
  }

  function addItems(next: WorkItem[]) {
    const known = new Set(items.map((item) => item.path));
    const added: WorkItem[] = [];
    for (const item of next) {
      if (known.has(item.path)) continue;
      known.add(item.path);
      added.push(item);
    }
    if (added.length) items = [...items, ...added];
    return added.length;
  }

  async function addFiles() {
    try {
      const picked = await api.pickImageFiles();
      if (!picked.length) return;
      const count = addItems(picked.map((path) => ({ path, relDir: "", name: fileNameOf(path) })));
      toast(count ? `أُضيفت ${count} صورة` : "الصور مضافة بالفعل");
    } catch (error) {
      toast(message(error), "error");
    }
  }

  async function addFolder() {
    try {
      const dir = await api.pickImageFolder();
      if (!dir) return;
      const entries = await api.listImageFolder(dir);
      if (!entries.length) {
        toast("لم أجد صورًا في هذا المجلد", "error");
        return;
      }
      const count = addItems(
        entries.map((entry) => ({
          path: entry.path,
          relDir: relativeDir(entry.relative),
          name: fileNameOf(entry.relative),
        })),
      );
      toast(count ? `أُضيفت ${count} صورة من المجلد` : "كل صور المجلد مضافة بالفعل");
    } catch (error) {
      toast(message(error), "error");
    }
  }

  function removeItem(index: number) {
    items = items.filter((_, i) => i !== index);
  }

  async function chooseOutDir() {
    try {
      const dir = await api.pickOutputFolder();
      if (dir) outDir = dir;
    } catch (error) {
      toast(message(error), "error");
    }
  }

  async function openOut() {
    if (!outDir) return;
    try {
      await api.pdfOpenFolder(outDir);
    } catch (error) {
      toast(message(error), "error");
    }
  }

  function inputMime(path: string): string {
    return INPUT_MIME[fileNameOf(path).split(".").pop()?.toLowerCase() ?? ""] ?? "image/png";
  }

  async function encodeCanvas(
    bitmap: ImageBitmap,
    width: number,
    height: number,
    mime: string,
    qualityValue: number,
  ): Promise<Uint8Array> {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("تعذر تجهيز الصورة");
    if (mime === "image/jpeg") {
      // JPEG has no transparency; fill white instead of leaving black areas.
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, mime, qualityValue / 100),
    );
    if (!blob) throw new Error("تعذر ترميز الصورة");
    return new Uint8Array(await blob.arrayBuffer());
  }

  function toBase64(bytes: Uint8Array): string {
    let out = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      out += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(out);
  }

  async function start() {
    if (busy) return;
    if (!items.length) {
      toast("أضف صورًا أو مجلدًا أولًا", "error");
      return;
    }
    if (!outDir) {
      toast("اختر مكان الحفظ أولًا", "error");
      return;
    }
    const qualityValue = Math.min(100, Math.max(10, Math.round(Number(quality) || 85)));
    if (resize.mode === "proportional") {
      const value = Math.round(Number(resize.ratioValue));
      if (!Number.isFinite(value) || value < 16 || value > 20000) {
        toast("المقاس المطلوب من 16 إلى 20000 بكسل", "error");
        return;
      }
    }
    if (resize.mode === "exact") {
      const w = Math.round(Number(resize.exactWidth));
      const h = Math.round(Number(resize.exactHeight));
      if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1 || w > 20000 || h > 20000) {
        toast("العرض والارتفاع من 1 إلى 20000 بكسل", "error");
        return;
      }
    }

    const snapshot = [...items];
    busy = true;
    busyLabel = "جارٍ تجهيز الصور…";
    errors = [];
    results = [];
    lastTarget = "";
    doneCount = 0;
    totalCount = snapshot.length;

    let ok = 0;
    for (let index = 0; index < snapshot.length; index += 1) {
      const item = snapshot[index];
      busyLabel = `${item.name} — ${index + 1} من ${snapshot.length}`;
      try {
        const bytes = await api.imageReadFile(item.path);
        const bitmap = await createImageBitmap(
          new Blob([bytes as unknown as BlobPart], { type: inputMime(item.path) }),
        );
        const srcWidth = bitmap.width;
        const srcHeight = bitmap.height;
        let encoded: Uint8Array;
        let outWidth = srcWidth;
        let outHeight = srcHeight;
        const type = outputType(item.path, format);
        try {
          const size = targetSize(bitmap.width, bitmap.height, resize);
          outWidth = size.width;
          outHeight = size.height;
          encoded = await encodeCanvas(bitmap, outWidth, outHeight, type.mime, qualityValue);
        } finally {
          bitmap.close();
        }
        const fileName = `${imageStem(item.path)}.${type.ext}`;
        const relDir = keepFolders ? item.relDir : "";
        const saved = await api.imageSaveData(outDir, relDir, fileName, toBase64(encoded));
        lastTarget = saved;
        results = [
          ...results,
          {
            name: item.name,
            saved,
            before: bytes.length,
            after: encoded.length,
            beforeSize: `${formatBytes(bytes.length)} · ${srcWidth}×${srcHeight}`,
            afterSize: `${formatBytes(encoded.length)} · ${outWidth}×${outHeight}`,
          },
        ];
        ok += 1;
      } catch (error) {
        errors = [...errors, `${item.name}: ${message(error)}`];
      }
      doneCount = index + 1;
    }

    busy = false;
    busyLabel = "";
    if (errors.length) {
      toast(ok ? `تم تحويل ${ok} صورة، وفشل ${errors.length}` : "تعذر تحويل الصور", "error");
    } else if (ok) {
      toast(`تم تحويل ${ok} صورة`);
    }
  }
</script>

<div class="it">
  <section class="it-section">
    <div class="dt-head"><Icon name="image" size={14} /> الصور ({items.length})</div>
    <div class="it-files">
      {#if !items.length}
        <span class="dt-empty">لم تضف أي صور بعد — اختر صورًا أو مجلدًا كاملًا بفروعه</span>
      {:else}
        {#each items as item, index (item.path)}
          <div class="it-file">
            <span class="it-index">{index + 1}</span>
            <span class="it-file-name" title={item.path}>
              {item.name}
              {#if item.relDir}<small class="it-sub">{item.relDir}</small>{/if}
            </span>
            <button
              class="it-remove"
              title="إزالة"
              aria-label={`إزالة ${item.name}`}
              disabled={busy}
              on:click={() => removeItem(index)}>✕</button
            >
          </div>
        {/each}
      {/if}
    </div>
    <div class="dt-actions">
      <button class="btn small primary" disabled={busy} on:click={addFiles}>
        <Icon name="plus" size={13} /> إضافة صور
      </button>
      <button class="btn small" disabled={busy} on:click={addFolder}>
        <Icon name="folder" size={13} /> إضافة مجلد كامل (مع الفروع)
      </button>
      {#if items.length}
        <button class="btn small ghost" disabled={busy} on:click={() => (items = [])}>مسح الكل</button>
      {/if}
    </div>
  </section>

  <section class="it-section">
    <div class="dt-head"><Icon name="settings" size={14} /> الصيغة والجودة</div>
    <div class="dt-row">
      <label class="dt-field">
        الصيغة
        <select bind:value={format} disabled={busy}>
          <option value="webp">WEBP</option>
          <option value="jpeg">JPEG</option>
          <option value="png">PNG</option>
          <option value="keep">كما هي</option>
        </select>
      </label>
      <label class="dt-field">
        الجودة {quality}%
        <input
          type="range"
          min="10"
          max="100"
          step="1"
          bind:value={quality}
          disabled={busy || format === "png" || (format === "keep" && items.every((item) => /\.png$/i.test(item.path)))}
        />
      </label>
      <span class="it-hint">WEBP يعطي أصغر حجم عادةً، وJPEG مناسب للصور بدون شفافية، وPNG يحفظ الشفافية.</span>
    </div>
  </section>

  <section class="it-section">
    <div class="dt-head"><Icon name="compose" size={14} /> الأبعاد (الطول والعرض)</div>
    <div class="it-modes">
      <label>
        <input type="radio" bind:group={resize.mode} value="original" disabled={busy} />
        بدون تغيير الأبعاد
      </label>
      <label>
        <input type="radio" bind:group={resize.mode} value="proportional" disabled={busy} />
        نسبة وتناسب (الطرف الآخر يتبع تلقائيًا)
      </label>
      <label>
        <input type="radio" bind:group={resize.mode} value="exact" disabled={busy} />
        مقاس ثابت (العرض لوحده والارتفاع لوحده)
      </label>
    </div>

    {#if resize.mode === "proportional"}
      <div class="dt-row">
        <label class="dt-field">
          اضبط
          <select bind:value={resize.basis} disabled={busy}>
            <option value="width">العرض</option>
            <option value="height">الارتفاع</option>
            <option value="longest">أطول ضلع</option>
          </select>
        </label>
        <label class="dt-field">
          إلى (بكسل)
          <input class="it-num" type="number" min="16" max="20000" step="10" bind:value={resize.ratioValue} disabled={busy} />
        </label>
        <label>
          <input type="checkbox" bind:checked={resize.noUpscale} disabled={busy} />
          عدم تكبير الصور الأصغر من المطلوب
        </label>
      </div>
      <p class="it-hint">
        مثال: اختر «أطول ضلع» واكتب 1920 — الصورة 4167×5279 تصبح 1515×1920 بنفس النسبة.
      </p>
    {:else if resize.mode === "exact"}
      <div class="dt-row">
        <label class="dt-field">
          العرض (بكسل)
          <input class="it-num" type="number" min="1" max="20000" step="10" bind:value={resize.exactWidth} disabled={busy} />
        </label>
        <label class="dt-field">
          الارتفاع (بكسل)
          <input class="it-num" type="number" min="1" max="20000" step="10" bind:value={resize.exactHeight} disabled={busy} />
        </label>
      </div>
      <p class="it-hint">
        كل الصور تأخذ نفس المقاس بالضبط. لو الصورة نسبة أبعادها مختلفة فقد تظهر ممطوطة.
      </p>
    {:else}
      <p class="it-hint">تُحفظ الأبعاد الأصلية، ويتغيّر الحجم عن طريق الصيغة والجودة فقط.</p>
    {/if}
  </section>

  <section class="it-section">
    <div class="dt-head"><Icon name="folder" size={14} /> مكان الحفظ</div>
    <div class="dt-row">
      <label>
        <input type="checkbox" bind:checked={keepFolders} disabled={busy} />
        الحفاظ على مجلدات الفروع (نفس ترتيب المجلد المختار)
      </label>
    </div>
    <div class="it-out">
      <button class="btn small" disabled={busy} on:click={chooseOutDir}>
        <Icon name="folder" size={13} /> اختر مكان الحفظ
      </button>
      <span class="it-path" title={outDir}>{outDir || "لم تختر مكان الحفظ بعد"}</span>
    </div>
    <div class="dt-actions">
      <button class="btn primary it-go" disabled={busy || !items.length} on:click={start}>
        {busy ? "جارٍ التحويل…" : "ابدأ التحويل"}
      </button>
      <button class="btn small" disabled={busy || !outDir} on:click={openOut}>
        <Icon name="folder" size={13} /> فتح مكان الحفظ
      </button>
      <button
        class="btn small ghost"
        disabled={busy}
        on:click={resetDefaults}
        title="إرجاع كل الإعدادات وحفظ مكان الحفظ إلى الوضع الأصلي"
      >
        إرجاع الإعدادات الأصلية
      </button>
    </div>
  </section>

  {#if busy || errors.length || results.length}
    <section class="it-section">
      {#if busy}
        <div class="it-progress">
          <div class="it-bar"><span style:width={`${progressPercent}%`}></span></div>
          <span class="it-status">{busyLabel}</span>
        </div>
      {/if}

      {#if results.length}
        <div class="it-summary">
          تم تحويل {results.length} صورة · قبل {formatBytes(totalBefore)} · بعد {formatBytes(totalAfter)}
        </div>
        <div class="it-results">
          {#each results as line (line.saved)}
            <div class="it-result" title={line.saved}>
              <span class="it-result-name">{line.name}</span>
              <span class="it-result-size" dir="ltr">{line.beforeSize} ← {line.afterSize}</span>
            </div>
          {/each}
        </div>
      {/if}

      {#if errors.length}
        <div class="it-errors">
          <strong><Icon name="alert" size={13} /> صور لم تتحول</strong>
          <ul>
            {#each errors as error, index (index)}
              <li>{error}</li>
            {/each}
          </ul>
        </div>
      {/if}
      {#if !busy && lastTarget}
        <span class="it-saved">آخر نتيجة: {lastTarget}</span>
      {/if}
    </section>
  {/if}

  <p class="dt-note">
    اختر عدة صور أو مجلدًا كاملًا (مع المجلدات الفرعية). تُقرأ الصور وتُصغَّر وتُحوَّل على جهازك فقط.
    «نسبة وتناسب» يحافظ على شكل الصورة: تحدّد العرض أو الارتفاع أو أطول ضلع والباقي يُحسب تلقائيًا.
    «مقاس ثابت» يعطي كل الصور نفس العرض والارتفاع. لا تُكتب فوق أي ملف موجود، بل يأخذ الاسم رقمًا مثل (2).
  </p>
</div>

<style>
  /* Shared helpers live in DevTools.svelte; scoped styles do not reach here,
     so the ones used are repeated. */
  .dt-head {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 22px;
    color: var(--text-muted);
    font-size: 0.78em;
  }

  .dt-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .dt-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 16px;
    color: var(--text-muted);
    font-size: 0.8em;
  }

  .dt-row label,
  .it-modes label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
  }

  .dt-field {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .dt-field input[type="range"] {
    width: 96px;
  }

  .dt-empty {
    color: var(--text-faint);
    font-size: 0.8em;
  }

  .dt-note {
    margin: 0;
    color: var(--text-faint);
    font-size: 0.74em;
    line-height: 1.7;
  }

  .it {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .it-section {
    display: flex;
    flex-direction: column;
    gap: 9px;
    padding: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg);
  }

  .it-files {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 190px;
    overflow: auto;
  }

  .it-file {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
    font-size: 0.8em;
  }

  .it-index {
    flex: 0 0 auto;
    min-width: 20px;
    color: var(--text-faint);
    font-size: 0.9em;
    text-align: center;
    direction: ltr;
  }

  .it-file-name {
    display: flex;
    flex: 1;
    min-width: 0;
    align-items: baseline;
    gap: 8px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .it-sub {
    color: var(--text-faint);
    font-size: 0.85em;
    direction: ltr;
  }

  .it-remove {
    border: 0;
    background: transparent;
    color: var(--text-faint);
    font: inherit;
    cursor: pointer;
    padding: 0 4px;
  }

  .it-remove:hover:not(:disabled) {
    color: var(--accent);
  }

  .it-remove:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }

  .it-modes {
    display: flex;
    flex-direction: column;
    gap: 6px;
    color: var(--text-muted);
    font-size: 0.8em;
  }

  .it-num {
    width: 86px;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
    color: var(--text);
    font: inherit;
    font-size: 0.95em;
  }

  .it-hint {
    margin: 0;
    color: var(--text-faint);
    font-size: 0.74em;
    line-height: 1.6;
  }

  .it-out {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .it-path {
    flex: 1;
    min-width: 160px;
    overflow: hidden;
    color: var(--text-muted);
    font-size: 0.78em;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: ltr;
    text-align: end;
  }

  .it-go {
    min-width: 140px;
  }

  .it-progress {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .it-bar {
    height: 8px;
    border-radius: 99px;
    background: var(--bg-raised);
    overflow: hidden;
  }

  .it-bar span {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--accent);
    transition: width 0.2s ease;
  }

  .it-status,
  .it-saved,
  .it-summary {
    color: var(--text-muted);
    font-size: 0.78em;
  }

  .it-saved {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: ltr;
    text-align: end;
  }

  .it-results {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 180px;
    overflow: auto;
  }

  .it-result {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 5px 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
    font-size: 0.76em;
  }

  .it-result-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .it-result-size {
    flex: 0 0 auto;
    color: var(--text-muted);
  }

  .it-errors {
    padding: 8px 10px;
    border: 1px solid color-mix(in srgb, var(--danger) 45%, transparent);
    border-radius: var(--radius-sm);
    background: color-mix(in srgb, var(--danger) 10%, transparent);
    color: var(--danger);
    font-size: 0.78em;
  }

  .it-errors ul {
    margin: 6px 0 0;
    padding-inline-start: 18px;
  }
</style>
