<script lang="ts">
  import { onMount } from "svelte";
  import { listen, type UnlistenFn } from "@tauri-apps/api/event";
  import { api, type PdfZipItemPayload } from "../lib/api";
  import { toast } from "../lib/store";
  import {
    buildImagePdf,
    bytesToBase64,
    encodePageWithSize,
    mmToPt,
    pageNames,
    parentDir,
    pdfFileName,
    pdfStem,
    type EncodedPage,
    type PdfFormat,
    type PdfImagePage,
  } from "../lib/pdfTool";
  import Icon from "./Icon.svelte";

  type Mode = "folder" | "zip" | "flat" | "pdf";
  type Section = "pdf2img" | "img2pdf";
  type ImagePageSize = "a4" | "image";
  type ImageOrientation = "auto" | "portrait" | "landscape";

  interface ProgressEvent {
    name: string;
    page: number;
    pages: number;
  }

  interface SavedOptions {
    format: PdfFormat;
    dpi: number;
    quality: number;
    maxKb: number;
    mode: Mode;
    oneZip: boolean;
    section: Section;
    imgPageSize: ImagePageSize;
    imgOrientation: ImageOrientation;
    imgMargin: number;
    imgQuality: number;
    outDir: string;
  }

  const OPTIONS_KEY = "noterust.pdftool.options";
  const DEFAULTS = {
    format: "JPEG" as PdfFormat,
    dpi: 150,
    quality: 85,
    maxKb: 0,
    mode: "folder" as Mode,
    oneZip: false,
    section: "pdf2img" as Section,
    imgPageSize: "a4" as ImagePageSize,
    imgOrientation: "auto" as ImageOrientation,
    imgMargin: 0,
    imgQuality: 85,
    outDir: "",
  };
  const PDF_CHUNK = 2 * 1024 * 1024;
  const IMAGE_MIME: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    bmp: "image/bmp",
    gif: "image/gif",
  };

  let section: Section = "pdf2img";

  // ---- PDF → images -------------------------------------------------------
  let files: string[] = [];
  let format: PdfFormat = "JPEG";
  let dpi = 150;
  let quality = 85;
  let maxKb = 0;
  let mode: Mode = "folder";
  let oneZip = false;
  let outDir = "";

  // ---- images → PDF -------------------------------------------------------
  let imageFiles: string[] = [];
  let imgPageSize: ImagePageSize = "a4";
  let imgOrientation: ImageOrientation = "auto";
  let imgMargin = 0;
  let imgQuality = 85;

  // ---- shared run state ---------------------------------------------------
  let busy = false;
  let busyLabel = "";
  let fileCount = 0;
  let fileIndex = 0;
  let pageInFile = 0;
  let pagesInFile = 0;
  let lastTarget = "";
  let errors: string[] = [];
  let ready = false;

  $: progressPercent =
    busy && fileCount
      ? Math.min(100, Math.round(((fileIndex + (pagesInFile ? pageInFile / pagesInFile : 0)) / fileCount) * 100))
      : 0;

  $: if (ready) {
    saveOptions({
      format,
      dpi,
      quality,
      maxKb,
      mode,
      oneZip,
      section,
      imgPageSize,
      imgOrientation,
      imgMargin,
      imgQuality,
      outDir,
    });
  }

  onMount(() => {
    try {
      const raw = localStorage.getItem(OPTIONS_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as Partial<SavedOptions>;
        if (saved.format === "JPEG" || saved.format === "WEBP" || saved.format === "PNG") format = saved.format;
        if (typeof saved.dpi === "number") dpi = saved.dpi;
        if (typeof saved.quality === "number") quality = saved.quality;
        if (typeof saved.maxKb === "number") maxKb = saved.maxKb;
        if (saved.mode === "folder" || saved.mode === "zip" || saved.mode === "flat" || saved.mode === "pdf") {
          mode = saved.mode;
        }
        if (typeof saved.oneZip === "boolean") oneZip = saved.oneZip;
        if (saved.section === "pdf2img" || saved.section === "img2pdf") section = saved.section;
        if (saved.imgPageSize === "a4" || saved.imgPageSize === "image") imgPageSize = saved.imgPageSize;
        if (
          saved.imgOrientation === "auto" ||
          saved.imgOrientation === "portrait" ||
          saved.imgOrientation === "landscape"
        ) {
          imgOrientation = saved.imgOrientation;
        }
        if (typeof saved.imgMargin === "number") imgMargin = saved.imgMargin;
        if (typeof saved.imgQuality === "number") imgQuality = saved.imgQuality;
        if (typeof saved.outDir === "string") outDir = saved.outDir;
      }
    } catch {
      /* storage is optional */
    }
    ready = true;

    let dispose: UnlistenFn | null = null;
    listen<ProgressEvent>("pdf-progress", (event) => {
      if (!busy) return;
      pageInFile = event.payload.page;
      pagesInFile = event.payload.pages;
      busyLabel = `${pdfFileName(event.payload.name)} — عرض الصفحة ${event.payload.page} من ${event.payload.pages}`;
    })
      .then((fn) => {
        dispose = fn;
      })
      .catch(() => {
        /* not running inside Tauri */
      });
    return () => {
      dispose?.();
    };
  });

  function saveOptions(state: SavedOptions) {
    try {
      localStorage.setItem(OPTIONS_KEY, JSON.stringify(state));
    } catch {
      /* storage is optional */
    }
  }

  /** Puts every PDF option and the saved output folder back to the defaults. */
  function resetDefaults() {
    if (busy) return;
    format = DEFAULTS.format;
    dpi = DEFAULTS.dpi;
    quality = DEFAULTS.quality;
    maxKb = DEFAULTS.maxKb;
    mode = DEFAULTS.mode;
    oneZip = DEFAULTS.oneZip;
    section = DEFAULTS.section;
    imgPageSize = DEFAULTS.imgPageSize;
    imgOrientation = DEFAULTS.imgOrientation;
    imgMargin = DEFAULTS.imgMargin;
    imgQuality = DEFAULTS.imgQuality;
    outDir = DEFAULTS.outDir;
    errors = [];
    lastTarget = "";
    toast("تمت إعادة الإعدادات الأصلية");
  }

  function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  function imageMime(path: string): string {
    const ext = (path.split(".").pop() ?? "").toLowerCase();
    return IMAGE_MIME[ext] ?? "image/png";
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

  /** Streams generated PDF bytes into a job folder, then saves them to the output folder. */
  async function savePdfBytes(dir: string, stem: string, pdf: Uint8Array): Promise<string> {
    const storeDir = await api.pdfNewStore();
    try {
      const fileName = "output.pdf";
      for (let offset = 0; offset < pdf.length; offset += PDF_CHUNK) {
        await api.pdfWriteChunk(
          storeDir,
          fileName,
          bytesToBase64(pdf.subarray(offset, offset + PDF_CHUNK)),
          offset > 0,
        );
      }
      return await api.pdfSaveFile(dir, stem, storeDir, fileName);
    } finally {
      await api.pdfCleanup([storeDir]);
    }
  }

  // ------------------------------------------------------------ PDF → images

  async function addFiles() {
    try {
      const picked = await api.pickPdfFiles();
      for (const path of picked) {
        if (!files.includes(path)) files = [...files, path];
      }
    } catch (error) {
      toast(message(error), "error");
    }
  }

  function removeFile(index: number) {
    files = files.filter((_, i) => i !== index);
  }

  function clearFiles() {
    files = [];
  }

  async function start() {
    if (busy) return;
    if (!files.length) {
      toast("أضف ملف PDF أولًا", "error");
      return;
    }
    if (!outDir) {
      toast("اختر مكان الحفظ أولًا", "error");
      return;
    }
    const dpiValue = Math.round(Number(dpi));
    if (!Number.isFinite(dpiValue) || dpiValue < 30 || dpiValue > 600) {
      toast("الدقة من 30 إلى 600", "error");
      return;
    }
    const kbValue = Math.round(Number(maxKb || 0));
    if (!Number.isFinite(kbValue) || kbValue < 0) {
      toast("أقصى حجم يجب أن يكون صفرًا أو أكثر", "error");
      return;
    }
    const maxBytes = kbValue * 1024;
    const modeValue = mode;
    const oneZipValue = modeValue === "zip" && oneZip;
    const flattenValue = modeValue === "pdf";

    busy = true;
    errors = [];
    lastTarget = "";
    busyLabel = "جارٍ تجهيز التحويل…";
    fileIndex = 0;
    fileCount = files.length;
    pageInFile = 0;
    pagesInFile = 0;

    let ok = 0;
    const zipItems: PdfZipItemPayload[] = [];
    const flattenPages: PdfImagePage[] = [];

    for (let index = 0; index < files.length; index += 1) {
      const path = files[index];
      const label = pdfFileName(path);
      const stem = pdfStem(path);
      fileIndex = index;
      let renderPages: string[] = [];
      let storeDir = "";
      try {
        busyLabel = `${label} — عرض الصفحات…`;
        renderPages = await api.pdfRender(path, dpiValue);
        if (!flattenValue) storeDir = await api.pdfNewStore();
        const total = renderPages.length;
        const names = pageNames(total, format);
        for (let p = 0; p < total; p += 1) {
          busyLabel = `${label} — ترميز الصفحة ${p + 1} من ${total}`;
          const bytes = await api.pdfReadPage(renderPages[p]);
          const bitmap = await createImageBitmap(
            new Blob([bytes as unknown as BlobPart], { type: "image/png" }),
          );
          let encoded: EncodedPage;
          try {
            // Flattening always encodes JPEG because PDF pages embed JPEG streams.
            const encodeFormat: PdfFormat = flattenValue ? "JPEG" : format;
            encoded = await encodePageWithSize(
              bitmap,
              encodeFormat,
              encodeFormat === "PNG" ? 100 : Number(quality),
              maxBytes,
            );
          } finally {
            bitmap.close();
          }
          if (flattenValue) {
            flattenPages.push({ jpeg: encoded.bytes, width: encoded.width, height: encoded.height });
          } else {
            await api.pdfStorePage(storeDir, names[p], bytesToBase64(encoded.bytes));
          }
          pageInFile = p + 1;
          pagesInFile = total;
        }
        if (flattenValue) {
          ok += 1;
        } else if (oneZipValue) {
          // The store folder stays until the combined archive is written.
          zipItems.push({ stem, dir: storeDir });
          storeDir = "";
          ok += 1;
        } else {
          lastTarget = await api.pdfSave(outDir, modeValue, stem, storeDir);
          ok += 1;
        }
      } catch (error) {
        errors = [...errors, `${label}: ${message(error)}`];
      } finally {
        const dirs = Array.from(new Set(renderPages.map(parentDir)));
        if (storeDir) dirs.push(storeDir);
        if (dirs.length) await api.pdfCleanup(dirs);
      }
    }

    if (flattenValue && flattenPages.length) {
      try {
        busyLabel = "إنشاء ملف PDF…";
        const pdf = buildImagePdf(flattenPages, {
          pageSize: "image",
          orientation: "auto",
          margin: 0,
          // Rendered pixels are at the chosen DPI, so 72 / dpi keeps the real page size.
          scale: 72 / dpiValue,
        });
        const stem = files.length === 1 ? pdfStem(files[0]) : "pdf-images";
        lastTarget = await savePdfBytes(outDir, stem, pdf);
      } catch (error) {
        errors = [...errors, `PDF: ${message(error)}`];
      }
    } else if (oneZipValue && zipItems.length) {
      try {
        busyLabel = "إنشاء أرشيف ZIP…";
        lastTarget = await api.pdfSaveZipAll(outDir, zipItems);
      } catch (error) {
        errors = [...errors, `ZIP: ${message(error)}`];
      } finally {
        await api.pdfCleanup(zipItems.map((item) => item.dir));
      }
    }

    busy = false;
    busyLabel = "";
    if (errors.length) {
      toast(ok ? `تم تحويل ${ok} ملف، وفشل ${errors.length}` : "تعذر التحويل", "error");
    } else {
      toast(flattenValue ? `تم إنشاء PDF من ${flattenPages.length} صفحة` : `تم تحويل ${ok} ملف`);
    }
  }

  // ------------------------------------------------------------ images → PDF

  async function addImages() {
    try {
      const picked = await api.pickImageFiles();
      for (const path of picked) {
        if (!imageFiles.includes(path)) imageFiles = [...imageFiles, path];
      }
    } catch (error) {
      toast(message(error), "error");
    }
  }

  function removeImage(index: number) {
    imageFiles = imageFiles.filter((_, i) => i !== index);
  }

  function moveImage(index: number, delta: number) {
    const next = [...imageFiles];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    imageFiles = next;
  }

  function sortImages() {
    imageFiles = [...imageFiles].sort((a, b) =>
      pdfFileName(a).localeCompare(pdfFileName(b), "ar", { numeric: true }),
    );
  }

  async function startImages() {
    if (busy) return;
    if (!imageFiles.length) {
      toast("أضف صورًا أولًا", "error");
      return;
    }
    if (!outDir) {
      toast("اختر مكان الحفظ أولًا", "error");
      return;
    }
    const marginValue = Math.round(Number(imgMargin || 0));
    if (!Number.isFinite(marginValue) || marginValue < 0 || marginValue > 60) {
      toast("الهامش من 0 إلى 60 مم", "error");
      return;
    }
    const qualityValue = Number(imgQuality);

    busy = true;
    errors = [];
    lastTarget = "";
    busyLabel = "جارٍ تجهيز الصور…";
    fileIndex = 0;
    fileCount = imageFiles.length;
    pageInFile = 0;
    pagesInFile = 0;

    const pages: PdfImagePage[] = [];

    for (let index = 0; index < imageFiles.length; index += 1) {
      const path = imageFiles[index];
      const label = pdfFileName(path);
      fileIndex = index;
      busyLabel = `${label} — ترميز الصورة ${index + 1} من ${imageFiles.length}`;
      try {
        const bytes = await api.pdfReadPage(path);
        const bitmap = await createImageBitmap(
          new Blob([bytes as unknown as BlobPart], { type: imageMime(path) }),
        );
        let encoded: EncodedPage;
        try {
          encoded = await encodePageWithSize(bitmap, "JPEG", qualityValue, 0);
        } finally {
          bitmap.close();
        }
        pages.push({ jpeg: encoded.bytes, width: encoded.width, height: encoded.height });
      } catch (error) {
        errors = [...errors, `${label}: ${message(error)}`];
      }
      pageInFile = index + 1;
      pagesInFile = imageFiles.length;
    }

    if (pages.length) {
      try {
        busyLabel = "إنشاء ملف PDF…";
        const pdf = buildImagePdf(pages, {
          pageSize: imgPageSize,
          orientation: imgOrientation,
          margin: mmToPt(marginValue),
          scale: 0.75,
        });
        const stem = pdfStem(imageFiles[0] ?? "") || "images";
        lastTarget = await savePdfBytes(outDir, stem, pdf);
      } catch (error) {
        errors = [...errors, message(error)];
      }
    }

    busy = false;
    busyLabel = "";
    if (errors.length) {
      toast(pages.length ? `تم إنشاء PDF من ${pages.length} صورة، وفشل ${errors.length}` : "تعذر إنشاء PDF", "error");
    } else if (pages.length) {
      toast(`تم إنشاء PDF من ${pages.length} صورة`);
    }
  }
</script>

<div class="pf">
  <div class="pf-tabs" role="tablist" aria-label="اتجاه التحويل">
    <button
      class="pf-tab"
      class:active={section === "pdf2img"}
      role="tab"
      aria-selected={section === "pdf2img"}
      disabled={busy}
      on:click={() => (section = "pdf2img")}
    >
      <Icon name="image" size={14} /> PDF إلى صور
    </button>
    <button
      class="pf-tab"
      class:active={section === "img2pdf"}
      role="tab"
      aria-selected={section === "img2pdf"}
      disabled={busy}
      on:click={() => (section = "img2pdf")}
    >
      <Icon name="exportIcon" size={14} /> صور إلى PDF
    </button>
  </div>

  {#if section === "pdf2img"}
    <section class="pf-section">
      <div class="dt-head"><Icon name="image" size={14} /> ملفات PDF</div>
      <div class="pf-files">
        {#if !files.length}
          <span class="dt-empty">لم تضف أي ملف PDF بعد</span>
        {:else}
          {#each files as path, index (path)}
            <div class="pf-file">
              <span class="pf-file-name" title={path}>{pdfFileName(path)}</span>
              <button
                class="pf-remove"
                title="إزالة"
                aria-label={`إزالة ${pdfFileName(path)}`}
                disabled={busy}
                on:click={() => removeFile(index)}>✕</button
              >
            </div>
          {/each}
        {/if}
      </div>
      <div class="dt-actions">
        <button class="btn small primary" disabled={busy} on:click={addFiles}>
          <Icon name="plus" size={13} /> إضافة ملفات PDF
        </button>
        {#if files.length}
          <button class="btn small ghost" disabled={busy} on:click={clearFiles}>مسح الكل</button>
        {/if}
      </div>
    </section>

    <section class="pf-section">
      <div class="dt-head"><Icon name="settings" size={14} /> إعدادات الصور</div>
      <div class="dt-row">
        <label class="dt-field">
          الصيغة
          <select bind:value={format} disabled={busy || mode === "pdf"}>
            <option value="JPEG">JPEG</option>
            <option value="WEBP">WEBP</option>
            <option value="PNG">PNG</option>
          </select>
        </label>
        <label class="dt-field">
          الدقة (DPI)
          <input class="pf-num" type="number" min="30" max="600" step="10" bind:value={dpi} disabled={busy} />
        </label>
        <label class="dt-field">
          الجودة {quality}%
          <input
            type="range"
            min="35"
            max="100"
            step="1"
            bind:value={quality}
            disabled={busy || (format === "PNG" && mode !== "pdf")}
          />
        </label>
        <label class="dt-field">
          أقصى حجم للصفحة KB (0 = بدون حد)
          <input class="pf-num wide" type="number" min="0" step="50" bind:value={maxKb} disabled={busy} />
        </label>
      </div>
    </section>

    <section class="pf-section">
      <div class="dt-head"><Icon name="folder" size={14} /> شكل الملفات الناتجة</div>
      <div class="pf-modes">
        <label><input type="radio" bind:group={mode} value="folder" disabled={busy} /> مجلد باسم كل PDF</label>
        <label><input type="radio" bind:group={mode} value="zip" disabled={busy} /> ملف ZIP باسم كل PDF</label>
        <label><input type="radio" bind:group={mode} value="flat" disabled={busy} /> صور مباشرة في المكان المختار (الاسم_001)</label>
        <label>
          <input type="radio" bind:group={mode} value="pdf" disabled={busy} /> ملف PDF واحد (دمج/ضغط الصفحات كصور JPEG)
        </label>
        <label class:off={mode !== "zip"}>
          <input type="checkbox" bind:checked={oneZip} disabled={busy || mode !== "zip"} />
          تجميع الكل في ملف ZIP واحد
        </label>
      </div>
    </section>

    <section class="pf-section">
      <div class="pf-out">
        <button class="btn small" disabled={busy} on:click={chooseOutDir}>
          <Icon name="folder" size={13} /> اختر مكان الحفظ
        </button>
        <span class="pf-path" title={outDir}>{outDir || "لم تختر مكان الحفظ بعد"}</span>
      </div>
      <div class="dt-actions">
        <button class="btn primary pf-go" disabled={busy || !files.length} on:click={start}>
          {busy ? "جارٍ التحويل…" : mode === "pdf" ? "إنشاء PDF" : "ابدأ التحويل"}
        </button>
        <button class="btn small" disabled={busy || !outDir} on:click={openOut}>
          <Icon name="folder" size={13} /> فتح مكان الحفظ
        </button>
        <button
          class="btn small ghost"
          disabled={busy}
          on:click={resetDefaults}
          title="إرجاع كل إعدادات PDF وحفظ مكان الحفظ إلى الوضع الأصلي"
        >
          إرجاع الإعدادات الأصلية
        </button>
      </div>
    </section>
  {:else}
    <section class="pf-section">
      <div class="dt-head"><Icon name="image" size={14} /> الصور (كل صورة صفحة في الترتيب)</div>
      <div class="pf-files">
        {#if !imageFiles.length}
          <span class="dt-empty">لم تضف أي صور بعد</span>
        {:else}
          {#each imageFiles as path, index (path)}
            <div class="pf-file">
              <span class="pf-index">{index + 1}</span>
              <span class="pf-file-name" title={path}>{pdfFileName(path)}</span>
              <button
                class="pf-remove"
                title="تحريك لأعلى"
                aria-label={`تحريك ${pdfFileName(path)} لأعلى`}
                disabled={busy || index === 0}
                on:click={() => moveImage(index, -1)}>↑</button
              >
              <button
                class="pf-remove"
                title="تحريك لأسفل"
                aria-label={`تحريك ${pdfFileName(path)} لأسفل`}
                disabled={busy || index === imageFiles.length - 1}
                on:click={() => moveImage(index, 1)}>↓</button
              >
              <button
                class="pf-remove"
                title="إزالة"
                aria-label={`إزالة ${pdfFileName(path)}`}
                disabled={busy}
                on:click={() => removeImage(index)}>✕</button
              >
            </div>
          {/each}
        {/if}
      </div>
      <div class="dt-actions">
        <button class="btn small primary" disabled={busy} on:click={addImages}>
          <Icon name="plus" size={13} /> إضافة صور
        </button>
        {#if imageFiles.length > 1}
          <button class="btn small" disabled={busy} on:click={sortImages}>ترتيب بالاسم</button>
        {/if}
        {#if imageFiles.length}
          <button class="btn small ghost" disabled={busy} on:click={() => (imageFiles = [])}>مسح الكل</button>
        {/if}
      </div>
    </section>

    <section class="pf-section">
      <div class="dt-head"><Icon name="settings" size={14} /> إعدادات الصفحات</div>
      <div class="dt-row">
        <label class="dt-field">
          حجم الصفحة
          <select bind:value={imgPageSize} disabled={busy}>
            <option value="a4">A4</option>
            <option value="image">بحسب الصورة</option>
          </select>
        </label>
        <label class="dt-field">
          الاتجاه
          <select bind:value={imgOrientation} disabled={busy || imgPageSize !== "a4"}>
            <option value="auto">تلقائي</option>
            <option value="portrait">طولي</option>
            <option value="landscape">عرضي</option>
          </select>
        </label>
        <label class="dt-field">
          الهامش مم
          <input class="pf-num" type="number" min="0" max="60" step="5" bind:value={imgMargin} disabled={busy} />
        </label>
        <label class="dt-field">
          الجودة {imgQuality}%
          <input type="range" min="35" max="100" step="1" bind:value={imgQuality} disabled={busy} />
        </label>
      </div>
    </section>

    <section class="pf-section">
      <div class="pf-out">
        <button class="btn small" disabled={busy} on:click={chooseOutDir}>
          <Icon name="folder" size={13} /> اختر مكان الحفظ
        </button>
        <span class="pf-path" title={outDir}>{outDir || "لم تختر مكان الحفظ بعد"}</span>
      </div>
      <div class="dt-actions">
        <button class="btn primary pf-go" disabled={busy || !imageFiles.length} on:click={startImages}>
          {busy ? "جارٍ الإنشاء…" : "إنشاء PDF"}
        </button>
        <button class="btn small" disabled={busy || !outDir} on:click={openOut}>
          <Icon name="folder" size={13} /> فتح مكان الحفظ
        </button>
        <button
          class="btn small ghost"
          disabled={busy}
          on:click={resetDefaults}
          title="إرجاع كل إعدادات PDF وحفظ مكان الحفظ إلى الوضع الأصلي"
        >
          إرجاع الإعدادات الأصلية
        </button>
      </div>
    </section>
  {/if}

  {#if busy || errors.length || (!busy && lastTarget)}
    <section class="pf-section">
      {#if busy}
        <div class="pf-progress">
          <div class="pf-bar"><span style:width={`${progressPercent}%`}></span></div>
          <span class="pf-status">{busyLabel}</span>
        </div>
      {/if}

      {#if errors.length}
        <div class="pf-errors">
          <strong><Icon name="alert" size={13} /> ملفات لم تتحول</strong>
          <ul>
            {#each errors as error, index (index)}
              <li>{error}</li>
            {/each}
          </ul>
        </div>
      {/if}
      {#if !busy && lastTarget}
        <span class="pf-saved" title={lastTarget}>آخر نتيجة: {lastTarget}</span>
      {/if}
    </section>
  {/if}

  <p class="dt-note">
    «PDF إلى صور»: كل صفحة تُعرض عبر محرك PDF المدمج في ويندوز ثم تُرمَّز على جهازك؛ ويمكن
    بدل الصور إنشاء ملف PDF واحد بتسطيح الصفحات كصور JPEG (يُستخدم للدمج أو تقليل الحجم).
    «صور إلى PDF»: صور PNG/JPG/WEBP/BMP/GIF تُرمَّز وتُجمع في ملف PDF واحد بترتيبك.
    كل الإعدادات ومكان الحفظ يُحفظان تلقائيًا ويبقيان بعد إعادة فتح التطبيق حتى تضغط
    «إرجاع الإعدادات الأصلية». الصور والملفات والأرشيف لا تُكتب فوق أي ملف موجود، بل يأخذ الاسم رقمًا مثل (2).
  </p>
</div>

<style>
  /* These helpers live in DevTools.svelte, whose scoped styles do not reach
     this component, so the ones used here are repeated. */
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

  .pf {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .pf-tabs {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }

  .pf-tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 16px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg);
    color: var(--text-muted);
    font: inherit;
    font-size: 0.82em;
    cursor: pointer;
  }

  .pf-tab:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--text);
  }

  .pf-tab.active {
    border-color: color-mix(in srgb, var(--accent) 50%, transparent);
    background: var(--accent-soft);
    color: var(--text);
    font-weight: 600;
  }

  .pf-tab:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .pf-section {
    display: flex;
    flex-direction: column;
    gap: 9px;
    padding: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg);
  }

  .pf-files {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 190px;
    overflow: auto;
  }

  .pf-file {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
    font-size: 0.8em;
  }

  .pf-index {
    flex: 0 0 auto;
    min-width: 20px;
    color: var(--text-faint);
    font-size: 0.9em;
    text-align: center;
    direction: ltr;
  }

  .pf-file-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pf-remove {
    border: 0;
    background: transparent;
    color: var(--text-faint);
    font: inherit;
    cursor: pointer;
    padding: 0 4px;
  }

  .pf-remove:hover:not(:disabled) {
    color: var(--accent);
  }

  .pf-remove:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }

  .pf-num {
    width: 78px;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
    color: var(--text);
    font: inherit;
    font-size: 0.95em;
  }

  .pf-num.wide {
    width: 96px;
  }

  .pf-modes {
    display: flex;
    flex-direction: column;
    gap: 6px;
    color: var(--text-muted);
    font-size: 0.8em;
  }

  .pf-modes label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
  }

  .pf-modes label.off {
    opacity: 0.55;
    cursor: default;
  }

  .pf-out {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .pf-path {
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

  .pf-go {
    min-width: 140px;
  }

  .pf-progress {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .pf-bar {
    height: 8px;
    border-radius: 99px;
    background: var(--bg-raised);
    overflow: hidden;
  }

  .pf-bar span {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--accent);
    transition: width 0.2s ease;
  }

  .pf-status,
  .pf-saved {
    color: var(--text-muted);
    font-size: 0.78em;
  }

  .pf-saved {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: ltr;
    text-align: end;
  }

  .pf-errors {
    padding: 8px 10px;
    border: 1px solid color-mix(in srgb, var(--danger) 45%, transparent);
    border-radius: var(--radius-sm);
    background: color-mix(in srgb, var(--danger) 10%, transparent);
    color: var(--danger);
    font-size: 0.78em;
  }

  .pf-errors ul {
    margin: 6px 0 0;
    padding-inline-start: 18px;
  }
</style>
