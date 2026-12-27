<script lang="ts">
  import { onMount } from "svelte";
  import { getVersion } from "@tauri-apps/api/app";
  import { api } from "../lib/api";
  import * as store from "../lib/store";
  import { keepTabsOnClose, settings } from "../lib/store";
  import {
    arabicDateTime,
    CURRENCIES,
    displayDigits,
    fileSize,
    getDigitStyle,
    NOUNS,
    plural,
    setDigitStyle,
  } from "../lib/format";
  import BackButton from "./BackButton.svelte";
  import {
    SIDEBAR_ITEMS,
    sidebarPrefs,
    setSidebarCollapsed,
    toggleSidebarItem,
  } from "../lib/sidebarPrefs";
  import type { BackupEntry, DataInfo } from "../lib/types";

  let info: DataInfo | null = null;
  let backups: BackupEntry[] = [];
  let dataError = "";
  let backupBusy = false;

  let fontSize = Number($settings["font_size"] ?? "16") || 16;
  let defaultEditor = false;
  let autostart = false;
  let appVersion = "";
  /** «latin» or «arabic» — the numerals of every number in the app. */
  let digitStyle = getDigitStyle();

  const DEV_LINKS = [
    { id: "wa", label: "واتساب", url: "https://wa.me/201002241591" },
    { id: "tg", label: "تليجرام", url: "https://t.me/cssfree1" },
    { id: "x", label: "تويتر (X)", url: "https://x.com/salla1zid" },
    { id: "pp", label: "باي بال", url: "https://paypal.me/elwaaa" },
  ];

  async function openDevLink(url: string) {
    try {
      await api.openExternal(url);
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }

  $: theme = $settings["theme"] ?? "dark";
  $: fontFamily = $settings["font_family"] ?? "Cairo";
  $: wrap = ($settings["word_wrap"] ?? "true") === "true";
  $: retention = $settings["trash_retention_days"] ?? "30";
  $: backupRetention = $settings["backup_retention"] ?? "14";
  $: currency = $settings["default_currency"] ?? "EGP";
  $: notepadExts = $settings["notepad_extensions"] ?? "txt";

  onMount(async () => {
    await Promise.all([loadInfo(), loadShellState()]);
    appVersion = await getVersion().catch(() => "");
  });

  async function loadShellState() {
    try {
      const state = await api.shellState();
      defaultEditor = state.defaultEditor;
      autostart = state.autostart;
    } catch {
      /* registry unreadable: keep the toggles off */
    }
  }

  async function loadInfo() {
    try {
      info = await api.dataInfo();
      backups = await api.listBackups();
    } catch (error) {
      dataError = store.errorMessage(error);
    }
  }

  async function save(key: string, value: string) {
    await store.updateSetting(key, value);
  }

  async function applyFontSize() {
    await save("font_size", String(fontSize));
  }

  /**
   * Numerals are baked into every formatted value, so the window is reloaded to
   * repaint the whole interface with the new style.
   */
  function changeDigits(style: string) {
    if (style === getDigitStyle()) return;
    setDigitStyle(style === "arabic" ? "arabic" : "latin");
    location.reload();
  }

  /** Stores the kept tab count and rewrites the session right away. */
  function setKeepTabs(count: number) {
    keepTabsOnClose.set(count);
    store.saveSession();
  }

  /** Number inputs: clamp into range and write the clamped value back to the field. */
  async function clampSave(event: Event, key: string, min: number, max: number) {
    const input = event.currentTarget as HTMLInputElement;
    const parsed = Number.parseInt(input.value, 10);
    const value = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : min;
    input.value = String(value);
    await save(key, String(value));
  }

  async function backupNow() {
    backupBusy = true;
    try {
      const path = await api.backupNow();
      await loadInfo();
      store.toast(`تم إنشاء نسخة احتياطية: ${path}`);
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    } finally {
      backupBusy = false;
    }
  }

  async function restore(entry: BackupEntry) {
    if (!confirm(`استعادة النسخة «${entry.name}»؟ سيُستبدل محتوى قاعدة البيانات الحالية.`)) return;
    try {
      await api.restoreBackup(entry.path);
      await store.refreshAll();
      store.toast("تمت الاستعادة — أعد تشغيل التطبيق لضمان تحديث كل الواجهة.");
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function exportJson() {
    try {
      const path = await api.exportJson();
      if (path) store.toast(`تم التصدير إلى ${path}`);
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function exportZip() {
    try {
      const path = await api.exportZip();
      if (path) store.toast(path);
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function importJson() {
    try {
      const stats = await api.importJsonFile();
      if (stats) {
        store.toast(
          `تم الاستيراد: ${plural(stats.notes, NOUNS.note)} و${plural(stats.folders, {
            zero: "لا مجلدات",
            one: "مجلد واحد",
            two: "مجلدان",
            few: "{n} مجلدات",
            many: "{n} مجلداً",
            other: "{n} مجلد",
          })}`,
        );
        await store.refreshAll();
      }
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function importFiles() {
    try {
      const stats = await api.importDialog(currentFolderId());
      if (stats) {
        store.toast(`تم استيراد ${displayDigits(stats.notes)} ملف`);
        await store.refreshAll();
      }
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function importFolder() {
    try {
      const stats = await api.importFolderDialog(currentFolderId());
      if (stats) {
        store.toast(`تم استيراد ${displayDigits(stats.notes)} ملف`);
        await store.refreshAll();
      }
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  function currentFolderId(): number | null {
    let folderId: number | null = null;
    const unsubscribe = store.activeFolder.subscribe((value) => (folderId = value));
    unsubscribe();
    return folderId;
  }

  async function toggleDefaultEditor() {
    try {
      const message = await api.setDefaultEditor(defaultEditor);
      store.toast(message);
    } catch (error) {
      defaultEditor = !defaultEditor;
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function openDefaultApps() {
    try {
      await api.openDefaultApps();
    } catch (error) {
      store.toast(store.errorMessage(error), "error");
    }
  }

  async function toggleAutostart() {
    try {
      await api.setAutostart(autostart);
      store.toast(autostart ? "سيبدأ التطبيق مع ويندوز" : "تم إلغاء التشغيل التلقائي");
    } catch (error) {
      autostart = !autostart;
      store.toast(store.errorMessage(error), "error");
    }
  }

  const shortcuts: [string, string][] = [
    ["Ctrl+N", "ملاحظة جديدة"],
    ["Ctrl+O", "فتح ملف"],
    ["Ctrl+S", "حفظ"],
    ["Ctrl+Shift+S", "حفظ باسم"],
    ["Ctrl+W", "إغلاق تبويب"],
    ["Ctrl+Tab", "التبديل بين التبويبات"],
    ["Ctrl+F", "بحث"],
    ["Ctrl+H", "استبدال"],
    ["Ctrl+Shift+F", "بحث في كل الملاحظات"],
    ["Ctrl+P", "لوحة الأوامر"],
    ["Ctrl+G", "الذهاب إلى سطر"],
    ["Ctrl+D", "تكرار السطر"],
    ["F5", "إدراج التاريخ والوقت"],
    ["Ctrl+Shift+N", "مجلد جديد"],
    ["Ctrl+,", "الإعدادات"],
    ["Delete", "حذف إلى السلة"],
  ];
</script>

<section class="view-page">
  <header class="page-head">
    <BackButton />
    <div>
      <h1>الإعدادات</h1>
      <p class="muted">المظهر، النسخ الاحتياطي، البيانات والاختصارات.</p>
    </div>
  </header>

  <div class="scroll content">
    <div class="columns">
      <div class="left">
        <div class="card">
          <h3>المظهر</h3>
          <div class="row-field">
            <label for="theme">الثيم</label>
            <select id="theme" value={theme} on:change={(event) => save("theme", (event.currentTarget as HTMLSelectElement).value)}>
              <option value="dark">داكن</option>
              <option value="light">فاتح</option>
              <option value="system">حسب النظام</option>
            </select>
          </div>

          <div class="row-field">
            <label for="digits">الأرقام</label>
            <select
              id="digits"
              value={digitStyle}
              on:change={(event) => changeDigits((event.currentTarget as HTMLSelectElement).value)}
            >
              <option value="latin">إنجليزي (123)</option>
              <option value="arabic">عربي (٠١٢٣)</option>
            </select>
          </div>

          <div class="row-field">
            <label for="font-family">الخط</label>
            <select
              id="font-family"
              value={fontFamily}
              on:change={(event) => save("font_family", (event.currentTarget as HTMLSelectElement).value)}
            >
              <option value="Cairo">Cairo (مضمّن)</option>
              <option value="IBM Plex Sans Arabic">IBM Plex Sans Arabic (مضمّن)</option>
              <option value="Segoe UI">Segoe UI</option>
              <option value="Noto Naskh Arabic">Noto Naskh Arabic</option>
              <option value="Tahoma">Tahoma</option>
            </select>
          </div>

          <div class="row-field">
            <label for="font-size">حجم الخط: {displayDigits(fontSize)}</label>
            <input
              id="font-size"
              type="range"
              min="12"
              max="24"
              bind:value={fontSize}
              on:change={applyFontSize}
            />
          </div>

          <div class="row-field">
            <label for="currency">عملة المالية</label>
            <select
              id="currency"
              value={currency}
              on:change={(event) => save("default_currency", (event.currentTarget as HTMLSelectElement).value)}
            >
              {#each CURRENCIES as item (item.code)}
                <option value={item.code}>{item.name} ({item.symbol})</option>
              {/each}
            </select>
          </div>

          <div class="row-field">
            <label for="wrap-toggle">التفاف الأسطر</label>
            <input
              id="wrap-toggle"
              type="checkbox"
              checked={wrap}
              on:change={(event) => save("word_wrap", (event.currentTarget as HTMLInputElement).checked ? "true" : "false")}
            />
          </div>
        </div>

        <div class="card">
          <h3>التبويبات</h3>
          <div class="row-field">
            <label for="keep-tabs">التبويبات اللي تفضل مفتوحة بعد إغلاق التطبيق</label>
            <select
              id="keep-tabs"
              value={String($keepTabsOnClose)}
              on:change={(event) =>
                setKeepTabs(Number((event.currentTarget as HTMLSelectElement).value))}
            >
              <option value="1">آخر تبويب واحد</option>
              <option value="2">آخر تبويبين</option>
              <option value="3">آخر ٣ تبويبات</option>
              <option value="5">آخر ٥ تبويبات</option>
              <option value="0">كل التبويبات</option>
            </select>
          </div>
          <p class="faint">
            باقي التبويبات بتتقفل مع التطبيق بدل ما ترجع تفتح لوحدها في المرة الجاية، والتبويب اللي
            انت واقف عليه بيفضل دائمًا من ضمن المفتوحين.
          </p>
        </div>

        <div class="card">
          <h3>الشريط الجانبي</h3>
          <label class="side-toggle">
            <input
              type="checkbox"
              checked={$sidebarPrefs.collapsed}
              on:change={(event) =>
                setSidebarCollapsed((event.currentTarget as HTMLInputElement).checked)}
            />
            <span>طيّ الشريط إلى أيقونات فقط (بدون أسماء)</span>
          </label>
          <p class="muted side-hint">اختر التبويبات التي تظهر في الشريط الجانبي:</p>
          <div class="side-items">
            {#each SIDEBAR_ITEMS as item (item.id)}
              <label class="side-toggle">
                <input
                  type="checkbox"
                  checked={!$sidebarPrefs.hidden.includes(item.id)}
                  on:change={() => toggleSidebarItem(item.id)}
                />
                <span>{item.name}</span>
              </label>
            {/each}
          </div>
        </div>

        <div class="card">
          <h3>الاحتفاظ والنسخ</h3>
          <div class="row-field">
            <label for="trash-days">مدة بقاء الملاحظات في المحذوفة</label>
            <select
              id="trash-days"
              value={retention}
              on:change={(event) =>
                save("trash_retention_days", (event.currentTarget as HTMLSelectElement).value)}
            >
              {#if !["7", "15", "30", "60", "90"].includes(retention)}
                <option value={retention}>{displayDigits(retention)} يوم</option>
              {/if}
              <option value="7">٧ أيام</option>
              <option value="15">١٥ يومًا</option>
              <option value="30">٣٠ يومًا</option>
              <option value="60">٦٠ يومًا</option>
              <option value="90">٩٠ يومًا</option>
            </select>
          </div>
          <div class="row-field">
            <label for="backup-keep">عدد النسخ الاحتياطية المحفوظة</label>
            <input
              id="backup-keep"
              type="number"
              min="1"
              max="90"
              value={backupRetention}
              on:change={(event) => clampSave(event, "backup_retention", 1, 90)}
            />
          </div>
        </div>

        <div class="card">
          <h3>النظام</h3>
          <div class="row-field">
            <label for="notepad-exts">امتدادات الملفات التي تفتح في المفكرة</label>
            <input
              id="notepad-exts"
              type="text"
              dir="ltr"
              placeholder="txt"
              value={notepadExts}
              on:change={(event) =>
                save("notepad_extensions", (event.currentTarget as HTMLInputElement).value)}
            />
          </div>
          <p class="faint">
            اكتب الامتدادات مفصولة بفاصلة، مثل <bdi dir="ltr">txt, log</bdi>. افتح ملف
            <bdi dir="ltr">.txt</bdi> من سطح المكتب فيفتح في المفكرة مباشرة، أما
            <bdi dir="ltr">.md</bdi> وغيره فيفتح في الملاحظات كالمعتاد. اتركه فارغاً ليفتح
            كل شيء في الملاحظات.
          </p>
          <div class="row-field">
            <label for="default-editor">
              تسجيل NoteRust لفتح ملفات txt / log / md / csv
            </label>
            <input
              id="default-editor"
              type="checkbox"
              bind:checked={defaultEditor}
              on:change={toggleDefaultEditor}
            />
          </div>
          <div class="row wrap">
            <button class="btn" on:click={openDefaultApps}>
              فتح إعدادات NoteRust الافتراضية…
            </button>
          </div>
          <p class="faint">
            الزر يفتح ويندوز مباشرة على صفحة NoteRust في «التطبيقات الافتراضية»: اختر
            <bdi dir="ltr">.txt</bdi> ثم NoteRust ثم «تعيين كافتراضي». ويندوز ١٠/١١ يحمي
            هذا الاختيار ولا يسمح لأي تطبيق بتغييره بصمت — هذه الخطوة مرة واحدة فقط.
            وبعدها أي ملف نصي بضغطة مزدوجة يفتح في NoteRust، أو من قائمة الزر الأيمن
            «فتح باستخدام NoteRust».
          </p>
          <div class="row-field">
            <label for="autostart">التشغيل مع بدء ويندوز</label>
            <input id="autostart" type="checkbox" bind:checked={autostart} on:change={toggleAutostart} />
          </div>
          <p class="faint">
            يعرض ويندوز رسالة تأكيد عند تعيين التطبيق كافتراضي، ولا يمكن تجاوزها برمجياً.
          </p>
        </div>

        <div class="card">
          <h3>الاختصارات</h3>
          <ul class="shortcuts">
            {#each shortcuts as [keys, label] (keys)}
              <li><kbd>{keys}</kbd><span>{label}</span></li>
            {/each}
          </ul>
        </div>
      </div>

      <div class="right">
        <div class="card">
          <h3>البيانات</h3>
          {#if dataError}
            <p class="error">{dataError}</p>
          {:else if info}
            <dl class="info">
              <dt>الوضع</dt>
              <dd>{info.portable ? "محمول (بجوار exe)" : "AppData"}</dd>
              <dt>مجلد البيانات</dt>
              <dd class="path" title={info.dataDir}>{info.dataDir}</dd>
              <dt>قاعدة البيانات</dt>
              <dd class="path" title={info.dbPath}>{info.dbPath}</dd>
              <dt>النسخ الاحتياطية</dt>
              <dd class="path" title={info.backupDir}>{info.backupDir}</dd>
            </dl>
          {:else}
            <p class="faint">جارٍ التحميل…</p>
          {/if}
          <div class="row wrap">
            <button class="btn" on:click={() => api.openDataFolder()}>فتح مجلد البيانات</button>
            <button class="btn" on:click={backupNow} disabled={backupBusy}>نسخة احتياطية الآن</button>
          </div>
        </div>

        <div class="card">
          <h3>النسخ الاحتياطية</h3>
          {#if backups.length === 0}
            <p class="faint">لا نسخ بعد. تُنشأ نسخة تلقائياً مرة يومياً.</p>
          {:else}
            <ul class="backups">
              {#each backups as entry (entry.path)}
                <li>
                  <span class="backup-name">{entry.name}</span>
                  <span class="faint">{fileSize(entry.size)} · {arabicDateTime(entry.createdAt)}</span>
                  <button class="btn small" on:click={() => restore(entry)}>استعادة</button>
                </li>
              {/each}
            </ul>
          {/if}
        </div>

        <div class="card">
          <h3>الاستيراد والتصدير</h3>
          <div class="row wrap">
            <button class="btn" on:click={exportJson}>تصدير JSON</button>
            <button class="btn" on:click={exportZip}>تصدير ZIP (Markdown)</button>
            <button class="btn" on:click={importJson}>استيراد JSON</button>
            <button class="btn" on:click={importFiles}>استيراد ملفات</button>
            <button class="btn" on:click={importFolder}>استيراد مجلد</button>
          </div>
        </div>

        <div class="card about">
          <h3>NoteRust</h3>
          <p class="muted">
            تطبيق ملاحظات محلي لويندوز، مبني بـ Rust وTauri مع SQLite. كل بياناتك تبقى على
            جهازك.
          </p>
          <p class="faint">
            الإصدار {appVersion ? displayDigits(appVersion) : "—"} · يتطلب WebView2 (مضمّن في
            ويندوز ١٠ و١١).
          </p>
        </div>

        <div class="card dev">
          <div class="dev-glow" aria-hidden="true"></div>
          <div class="dev-avatar">
            <svg viewBox="0 0 678 613" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="شعار المطور"><g transform="matrix(1,0,0,1,-201.31425,-327.403037)"><g transform="matrix(2.465473,0,0,2.465473,201.315483,327.403284)"><g transform="matrix(1,0,0,1,155.0745,80.5079)"><path d="M0,-80.508L-46.297,-0.316L-46.116,0L100.567,0L100.567,-80.508L0,-80.508Z" style="fill: rgb(108, 40, 211); fill-rule: nonzero;"></path></g><g transform="matrix(1,0,0,1,226.9168,80.5082)"><path d="M0,159.945L-92.79,159.945C-107.665,158.031 -120.777,150.511 -129.955,139.569C-130,139.524 -130.045,139.464 -130.09,139.404L-140.037,122.163L-140.052,122.148L-164.105,80.507L-164.451,79.889L-185.324,43.75L-209.287,2.245L-209.287,0L-117.958,0L-92.7,43.75L-92.444,44.187L-71.48,80.507L-50.607,116.662L-46.915,123.067C-46.915,123.067 -46.915,123.082 -46.9,123.097L-38.717,137.264L-37.903,138.665L-37.903,138.68C-28.68,150.104 -15.267,157.971 0,159.945Z" style="fill: none; fill-rule: nonzero; stroke: rgb(108, 40, 211); stroke-width: 1.62px;"></path></g><g transform="matrix(1,0,0,1,255.6416,240.4535)"><path d="M0,-79.438L0,0L-28.725,0C-43.991,-1.975 -57.404,-9.842 -66.628,-21.265L-66.628,-21.28L-67.441,-22.682L-75.625,-36.848C-75.64,-36.863 -75.64,-36.878 -75.64,-36.878L-79.332,-43.283L-100.205,-79.438L0,-79.438Z" style="fill: none; fill-rule: nonzero; stroke: rgb(108, 40, 211); stroke-width: 1.62px;"></path></g><g transform="matrix(1,0,0,1,272.9785,122.5349)"><path d="M0,12.79C-3.333,14.554 -7.449,16.221 -12.348,17.788C-17.25,19.356 -21.659,20.14 -25.578,20.14C-31.361,20.14 -36.507,18.426 -41.013,14.994C-45.521,11.565 -48.902,7.401 -51.156,2.5C-43.316,-4.358 -34.497,-8.181 -24.696,-8.967L-11.76,-0.44L-8.379,-3.675L-9.408,-6.026C-10.193,-7.496 -11.245,-9.334 -12.568,-11.539C-13.892,-13.744 -15.412,-15.949 -17.125,-18.154C-18.842,-20.358 -20.826,-22.22 -23.079,-23.74C-25.335,-25.258 -27.539,-26.019 -29.694,-26.019C-34.302,-26.019 -39.152,-24.376 -44.247,-21.094C-49.344,-17.81 -52.725,-14.699 -54.39,-11.76C-55.665,-10.289 -56.988,-7.177 -58.359,-2.425C-59.732,2.33 -60.417,5.686 -60.417,7.644C-60.417,9.9 -59.756,12.447 -58.433,15.289C-57.109,18.132 -55.518,20.532 -53.655,22.491L-156.996,22.491C-163.367,22.491 -167.286,21.561 -168.756,19.698C-170.226,17.838 -170.961,13.428 -170.961,6.469L-170.961,-63.798L-173.901,-63.798L-189.482,-51.597L-186.102,21.609C-190.218,22.197 -195.561,22.491 -202.125,22.491L-216.531,22.491L-217.707,23.227L-222.705,40.278L-222.264,41.308L-217.56,41.308C-208.545,41.308 -202.125,43.659 -198.303,48.363C-202.616,50.617 -208.471,52.553 -215.869,54.17C-223.27,55.787 -230.595,56.596 -237.846,56.596C-253.625,56.596 -261.513,49.98 -261.513,36.751C-261.513,31.753 -259.701,25.384 -256.074,17.641L-260.925,15.142L-263.865,20.14C-265.923,23.473 -267.958,28.004 -269.966,33.737C-271.976,39.47 -272.979,44.737 -272.979,49.54C-272.979,56.986 -270.406,63.357 -265.262,68.649C-260.116,73.941 -251.91,76.588 -240.639,76.588C-230.937,76.588 -222.168,75.166 -214.326,72.324C-206.486,69.481 -200.853,66.787 -197.421,64.239C-196.539,63.553 -195.119,60.44 -193.158,54.905C-191.199,49.367 -190.218,45.57 -190.218,43.513C-190.218,42.532 -190.709,41.308 -191.687,39.838L-191.394,39.69C-189.63,38.809 -185.906,33.321 -180.222,23.227C-178.458,29.106 -175.568,33.59 -171.549,36.677C-168.098,39.328 -164.028,40.833 -159.348,41.207L-159.348,41.308L-55.86,41.308C-48.902,41.308 -40.304,40.377 -30.062,38.515C-19.822,36.654 -11.664,34.644 -5.586,32.487L1.764,14.554L0,12.79Z" style="fill: white; fill-rule: nonzero;"></path></g><g transform="matrix(1,0,0,1,54.9365,226.1029)"><path d="M0,4.264L-1.791,-1.833C-2.303,-3.538 -2.813,-5.67 -3.24,-7.376L-3.325,-7.376C-3.752,-5.67 -4.179,-3.496 -4.647,-1.833L-6.353,4.264L0,4.264ZM-7.29,9.123L-9.337,16.499L-16.073,16.499L-7.29,-12.235L1.236,-12.235L10.146,16.499L3.154,16.499L0.937,9.123L-7.29,9.123Z" style="fill: white; fill-rule: nonzero;"></path></g><g transform="matrix(1,0,0,1,0,211.865)"><rect x="68.449" y="0.468" width="6.48" height="30.27" style="fill: white;"></rect></g><g transform="matrix(1,0,0,1,0,212.206)"><path d="M80.173,9.549L86.652,9.549L86.652,30.397L80.173,30.397L80.173,9.549ZM86.866,3.751C86.866,5.541 85.502,6.991 83.37,6.991C81.323,6.991 79.959,5.541 80.002,3.751C79.959,1.875 81.323,0.468 83.412,0.468C85.502,0.468 86.823,1.875 86.866,3.751" style="fill: white; fill-rule: nonzero;"></path></g><g transform="matrix(1,0,0,1,114.6611,226.1029)"><path d="M0,4.264L-1.79,-1.833C-2.302,-3.538 -2.813,-5.67 -3.239,-7.376L-3.325,-7.376C-3.751,-5.67 -4.178,-3.496 -4.646,-1.833L-6.353,4.264L0,4.264ZM-7.29,9.123L-9.336,16.499L-16.072,16.499L-7.29,-12.235L1.236,-12.235L10.147,16.499L3.155,16.499L0.938,9.123L-7.29,9.123Z" style="fill: white; fill-rule: nonzero;"></path></g><g transform="matrix(1,0,0,1,128.1738,242.6027)"><path d="M0,-30.27L6.48,-30.27L6.48,-18.375L6.566,-18.375C7.248,-19.271 8.101,-19.953 9.124,-20.507C10.062,-21.019 11.299,-21.317 12.492,-21.317C16.627,-21.317 19.782,-18.46 19.782,-12.194L19.782,0L13.302,0L13.302,-11.469C13.302,-14.198 12.364,-16.073 9.934,-16.073C8.229,-16.073 7.163,-14.964 6.693,-13.814C6.523,-13.387 6.48,-12.833 6.48,-12.364L6.48,0L0,0L0,-30.27Z" style="fill: white; fill-rule: nonzero;"></path></g><g transform="matrix(1,0,0,1,153.1553,235.483)"><path d="M0,-7.078C0,-9.679 -0.085,-11.895 -0.17,-13.728L5.287,-13.728L5.585,-10.915L5.713,-10.915C6.608,-12.236 8.441,-14.197 12.022,-14.197C14.709,-14.197 16.841,-12.833 17.735,-10.659L17.821,-10.659C18.589,-11.724 19.526,-12.577 20.507,-13.174C21.658,-13.856 22.937,-14.197 24.472,-14.197C28.479,-14.197 31.506,-11.384 31.506,-5.159L31.506,7.119L25.196,7.119L25.196,-4.222C25.196,-7.248 24.216,-8.996 22.127,-8.996C20.635,-8.996 19.569,-7.973 19.143,-6.736C18.972,-6.267 18.887,-5.586 18.887,-5.074L18.887,7.119L12.577,7.119L12.577,-4.562C12.577,-7.205 11.64,-8.996 9.593,-8.996C7.931,-8.996 6.949,-7.717 6.565,-6.651C6.353,-6.14 6.31,-5.543 6.31,-5.031L6.31,7.119L0,7.119L0,-7.078Z" style="fill: white; fill-rule: nonzero;"></path></g><g transform="matrix(1,0,0,1,202.4375,234.5032)"><path d="M0,-4.691C0,-6.268 -0.683,-8.912 -3.667,-8.912C-6.396,-8.912 -7.504,-6.439 -7.674,-4.691L0,-4.691ZM-7.632,-0.257C-7.418,2.429 -4.775,3.707 -1.748,3.707C0.469,3.707 2.26,3.41 4.007,2.855L4.859,7.247C2.729,8.099 0.128,8.526 -2.687,8.526C-9.764,8.526 -13.813,4.433 -13.813,-2.09C-13.813,-7.377 -10.531,-13.217 -3.283,-13.217C3.453,-13.217 6.011,-7.973 6.011,-2.815C6.011,-1.707 5.883,-0.726 5.798,-0.257L-7.632,-0.257Z" style="fill: white; fill-rule: nonzero;"></path></g><g transform="matrix(1,0,0,1,226.0547,224.8238)"><path d="M0,5.756C0,5.415 -0.043,4.945 -0.086,4.605C-0.469,2.857 -1.876,1.407 -3.88,1.407C-6.821,1.407 -8.356,4.051 -8.356,7.333C-8.356,10.872 -6.608,13.089 -3.923,13.089C-2.047,13.089 -0.555,11.81 -0.171,9.977C-0.043,9.508 0,9.038 0,8.485L0,5.756ZM6.48,-12.491L6.48,11.554C6.48,13.899 6.565,16.371 6.65,17.778L0.895,17.778L0.597,14.709L0.512,14.709C-0.811,17.054 -3.326,18.247 -6.012,18.247C-10.957,18.247 -14.922,14.027 -14.922,7.546C-14.965,0.512 -10.573,-3.538 -5.585,-3.538C-3.027,-3.538 -1.023,-2.642 -0.086,-1.193L0,-1.193L0,-12.491L6.48,-12.491Z" style="fill: white; fill-rule: nonzero;"></path></g><g transform="matrix(1,0,0,1,21.8291,110.1443)"><path d="M0,16.496L-0.43,16.496C-1.51,16.496 -2.402,16.265 -3.107,15.802C-3.813,15.339 -4.419,14.535 -4.926,13.389L-6.711,16.033C-6.865,16.122 -7.421,16.221 -8.38,16.331C-9.339,16.441 -10.215,16.496 -11.008,16.496C-13.896,16.496 -15.339,15.295 -15.339,12.892C-15.339,12.1 -15.195,11.24 -14.909,10.314C-14.623,9.389 -14.369,8.738 -14.148,8.363L-12.926,8.694C-13.103,9.466 -13.19,10.05 -13.19,10.446C-13.19,10.821 -13.136,11.119 -13.024,11.339C-12.915,11.559 -12.601,11.768 -12.083,11.967C-11.565,12.165 -10.821,12.265 -9.851,12.265C-8.485,12.265 -7.03,12.221 -5.487,12.133L-9.157,2.876L-6.678,0L-5.818,0L-2.975,9.289C-2.512,10.678 -2.127,11.52 -1.817,11.818C-1.51,12.116 -0.903,12.265 0,12.265L0.529,12.364L0.529,16.396L0,16.496Z" style="fill: white; fill-rule: nonzero;"></path></g><g transform="matrix(1,0,0,1,0,5.978)"><rect x="21.301" y="116.431" width="1.917" height="4.231" style="fill: white;"></rect></g><g transform="matrix(1,0,0,1,0,5.978)"><rect x="22.094" y="116.431" width="1.918" height="4.231" style="fill: white;"></rect></g><g transform="matrix(1,0,0,1,0,5.978)"><rect x="22.888" y="116.431" width="1.917" height="4.231" style="fill: white;"></rect></g><g transform="matrix(1,0,0,1,0,5.978)"><rect x="23.681" y="116.431" width="1.917" height="4.231" style="fill: white;"></rect></g><g transform="matrix(1,0,0,1,0,5.978)"><rect x="24.475" y="116.431" width="1.917" height="4.231" style="fill: white;"></rect></g><g transform="matrix(1,0,0,1,30.2266,118.838)"><path d="M0,2.943L0.132,3.042C1.102,3.593 3.459,3.869 7.206,3.869L6.578,2.48C5.785,0.761 5.189,-0.286 4.793,-0.661C4.463,-1.013 4.088,-1.19 3.669,-1.19C3.029,-1.19 2.352,-0.777 1.636,0.05C0.92,0.877 0.374,1.841 0,2.943M13.389,7.703L12.859,7.802L11.867,7.802C10.92,7.802 10.148,7.599 9.554,7.191C8.959,6.783 8.418,6.149 7.934,5.29L6.082,8.1C5.046,8.078 3.895,7.973 2.628,7.786C1.36,7.599 0.572,7.373 0.264,7.108C0.109,7.02 -0.243,6.403 -0.794,5.256C-1.103,6.138 -1.532,6.783 -2.083,7.191C-2.634,7.599 -3.417,7.802 -4.43,7.802L-4.959,7.703L-4.959,3.671L-4.43,3.571C-3.284,3.571 -2.348,3.384 -1.62,3.008C-1.4,1.136 -0.65,-0.694 0.628,-2.479C1.905,-4.264 3.306,-5.157 4.826,-5.157C5.244,-5.157 5.642,-5.063 6.017,-4.875C6.391,-4.688 6.711,-4.467 6.975,-4.214C7.239,-3.96 7.521,-3.586 7.818,-3.09C8.115,-2.594 8.347,-2.159 8.512,-1.785C8.678,-1.41 8.903,-0.892 9.189,-0.231C9.961,1.577 10.457,2.624 10.678,2.91C11.029,3.351 11.637,3.571 12.496,3.571L12.859,3.571L13.389,3.671L13.389,7.703Z" style="fill: white; fill-rule: nonzero;"></path></g><g transform="matrix(1,0,0,1,0,5.978)"><rect x="42.557" y="116.431" width="1.918" height="4.231" style="fill: white;"></rect></g><g transform="matrix(1,0,0,1,0,5.978)"><rect x="43.351" y="116.431" width="1.917" height="4.231" style="fill: white;"></rect></g><g transform="matrix(1,0,0,1,0,5.978)"><rect x="44.144" y="116.431" width="1.918" height="4.231" style="fill: white;"></rect></g><g transform="matrix(1,0,0,1,0,5.978)"><rect x="44.938" y="116.431" width="1.917" height="4.231" style="fill: white;"></rect></g><g transform="matrix(1,0,0,1,0,5.978)"><rect x="45.73" y="116.431" width="1.918" height="4.231" style="fill: white;"></rect></g><g transform="matrix(1,0,0,1,57.499,115.2023)"><path d="M0,9.19C-1.454,10.028 -2.678,10.612 -3.669,10.942C-4.661,11.273 -6.005,11.438 -7.702,11.438L-10.446,11.438L-10.975,11.338L-10.975,7.306L-10.446,7.207L-5.983,7.207C-3.912,7.207 -1.829,6.843 0.265,6.116C1.212,5.741 1.906,5.509 2.348,5.421C0.893,4.981 -0.44,4.385 -1.652,3.636C-2.005,3.438 -2.672,3.046 -3.652,2.462C-4.634,1.879 -5.3,1.509 -5.652,1.355L-8.528,3.305L-9.289,2.446C-9.069,2.094 -8.776,1.659 -8.413,1.14C-8.05,0.623 -7.437,-0.072 -6.578,-0.942C-5.719,-1.813 -5.024,-2.248 -4.495,-2.248C-4.319,-2.248 -4.132,-2.215 -3.934,-2.149C-3.735,-2.082 -3.482,-1.967 -3.173,-1.802C-2.865,-1.636 -2.578,-1.471 -2.313,-1.306C-2.049,-1.141 -1.658,-0.904 -1.14,-0.595C-0.622,-0.287 -0.177,-0.022 0.198,0.198C1.389,0.904 2.623,1.427 3.901,1.768C5.179,2.111 6.138,2.281 6.777,2.281L9.653,2.281L9.885,3.008L8.563,5.983L5.918,5.951C5.389,6.039 4.811,6.253 4.183,6.595C3.554,6.937 2.799,7.4 1.918,7.983C1.036,8.568 0.397,8.97 0,9.19" style="fill: white; fill-rule: nonzero;"></path></g><g transform="matrix(1,0,0,1,72.6396,96.8553)"><path d="M0,29.785L-1.388,29.785C-1.719,18.92 -1.896,12.98 -1.917,11.967L0.827,9.52L1.687,9.52L1.687,24.165C1.687,24.231 1.427,25.119 0.909,26.826C0.392,28.534 0.088,29.52 0,29.785M2.711,6.909C2.49,7.019 1.818,7.218 0.694,7.504C-0.43,7.79 -1.112,7.933 -1.354,7.933C-1.487,7.933 -1.774,7.774 -2.215,7.454C-2.655,7.135 -3.074,6.809 -3.471,6.479L-4.032,5.983L-3.867,5.256C-2.788,5.256 -2.127,5.234 -1.884,5.189L-1.884,5.156C-2.28,4.936 -2.479,4.463 -2.479,3.735C-2.479,2.876 -2.188,2.038 -1.603,1.223C-1.02,0.407 -0.275,0 0.629,0C1.201,0 1.664,0.269 2.017,0.809C2.369,1.349 2.579,1.895 2.646,2.446L2.744,3.272L2.116,3.437C1.852,2.997 1.422,2.776 0.827,2.776C0.144,2.776 -0.595,3.03 -1.388,3.537C-1.256,3.889 -1.003,4.187 -0.628,4.43C-0.253,4.672 0.177,4.793 0.661,4.793C1.499,4.793 2.469,4.584 3.57,4.165L3.736,4.396L2.711,6.909Z" style="fill: white; fill-rule: nonzero;"></path></g></g></g></svg>
          </div>
          <span class="dev-kicker">تم التطوير بواسطة</span>
          <span class="dev-name">على أحمد</span>
          <div class="dev-links">
            {#each DEV_LINKS as link (link.id)}
              <button
                type="button"
                class="dev-link {link.id}"
                title={link.label}
                aria-label={link.label}
                on:click={() => openDevLink(link.url)}
              >
                {#if link.id === "wa"}
                  <svg viewBox="0 0 24 24" width="19" height="19" fill="currentColor" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"></path></svg>
                {:else if link.id === "tg"}
                  <svg viewBox="0 0 24 24" width="19" height="19" fill="currentColor" aria-hidden="true"><path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 11.944 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"></path></svg>
                {:else if link.id === "x"}
                  <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"></path></svg>
                {:else}
                  <span class="dev-paypal" aria-hidden="true">PayPal</span>
                {/if}
              </button>
            {/each}
          </div>
        </div>
      </div>
    </div>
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

  .content {
    flex: 1;
    min-height: 0;
    padding: 18px 26px 30px;
    overflow-y: auto;
  }

  .columns {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 14px;
    align-items: start;
  }

  .card {
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 14px 16px;
    margin-bottom: 12px;
  }

  h3 {
    margin: 0 0 10px;
    font-size: 0.92em;
  }

  .row-field {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 7px 0;
    border-bottom: 1px solid var(--border);
  }

  .row-field:last-child {
    border-bottom: none;
  }

  .side-hint {
    margin: 10px 0 6px;
    font-size: 0.86em;
  }

  .side-toggle {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 0;
    font-size: 0.9em;
    color: var(--text-muted);
    cursor: pointer;
  }

  .side-toggle:hover {
    color: var(--text);
  }

  .side-items {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 2px 18px;
  }

  .row-field label {
    flex: 1;
    font-size: 0.85em;
    color: var(--text-muted);
  }

  .row-field select,
  .row-field input[type="number"],
  .row-field input[type="text"] {
    width: 190px;
  }

  .row-field input[type="range"] {
    width: 190px;
    padding: 0;
    accent-color: var(--accent);
    background: transparent;
    border: none;
  }

  .row-field input[type="checkbox"] {
    width: 17px;
    height: 17px;
    accent-color: var(--accent);
  }

  .shortcuts {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px 14px;
  }

  .shortcuts li {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.8em;
    color: var(--text-muted);
  }

  .info {
    display: grid;
    grid-template-columns: 110px 1fr;
    gap: 6px 10px;
    margin: 0 0 12px;
    font-size: 0.8em;
  }

  .info dt {
    color: var(--text-faint);
  }

  .info dd {
    margin: 0;
  }

  .path {
    direction: ltr;
    text-align: left;
    /* Break after separators when possible instead of mid-word. */
    word-break: normal;
    overflow-wrap: anywhere;
    user-select: text;
    font-size: 0.9em;
    line-height: 1.5;
    color: var(--text-muted);
  }

  .row {
    display: flex;
    gap: 8px;
  }

  .row.wrap {
    flex-wrap: wrap;
  }

  .btn.small {
    font-size: 0.76em;
    padding: 3px 9px;
  }

  .backups {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 240px;
    overflow-y: auto;
  }

  .backups li {
    display: flex;
    align-items: center;
    gap: 9px;
    font-size: 0.8em;
  }

  .backup-name {
    flex: 1;
    direction: ltr;
    text-align: left;
    font-size: 0.92em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .about p {
    margin: 0 0 6px;
    font-size: 0.82em;
    line-height: 1.7;
  }

  .card.dev {
    position: relative;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 3px;
    padding: 22px 16px 20px;
  }

  .dev-glow {
    position: absolute;
    inset-inline: 0;
    top: -80px;
    height: 170px;
    background: radial-gradient(closest-side, color-mix(in srgb, var(--accent) 24%, transparent), transparent 72%);
    pointer-events: none;
  }

  .dev-avatar {
    position: relative;
    width: 96px;
    height: 96px;
    margin-bottom: 10px;
    padding: 3px;
    border-radius: 50%;
    background: linear-gradient(135deg, var(--accent), #7c5cff);
    box-shadow: 0 10px 26px color-mix(in srgb, #7c5cff 32%, transparent);
  }

  .dev-avatar svg {
    display: block;
    width: 100%;
    height: 100%;
    border-radius: 50%;
    background: radial-gradient(circle at 30% 25%, #3b1f73, #170d2b 74%);
  }

  .dev-kicker {
    position: relative;
    color: var(--accent);
    font-size: 0.68em;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  .dev-name {
    position: relative;
    color: var(--text);
    font-size: 1.22em;
    font-weight: 700;
    line-height: 1.6;
  }

  .dev-links {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 10px;
    margin-top: 12px;
  }

  .dev-link {
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 50%;
    background: var(--bg-raised);
    color: var(--text-muted);
    cursor: pointer;
    transition:
      transform 0.18s ease,
      background-color 0.18s ease,
      border-color 0.18s ease,
      color 0.18s ease,
      box-shadow 0.18s ease;
  }

  .dev-link:hover {
    transform: translateY(-2px);
    border-color: transparent;
    color: #fff;
  }

  .dev-link:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .dev-link.wa:hover {
    background: #25d366;
    box-shadow: 0 6px 16px rgba(37, 211, 102, 0.35);
  }

  .dev-link.tg:hover {
    background: #229ed9;
    box-shadow: 0 6px 16px rgba(34, 158, 217, 0.35);
  }

  .dev-link.x:hover {
    background: #111;
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.4);
  }

  .dev-link.pp:hover {
    background: #0070ba;
    box-shadow: 0 6px 16px rgba(0, 112, 186, 0.35);
  }

  .dev-paypal {
    font-size: 0.56em;
    font-weight: 800;
    font-style: italic;
    letter-spacing: -0.02em;
  }

  .faint {
    font-size: 0.76em;
    line-height: 1.7;
  }

  .error {
    margin: 0;
    color: var(--danger);
    font-size: 0.8em;
  }
</style>
