<script lang="ts">
  import { onMount } from "svelte";
  import { toast } from "../lib/store";
  import {
    CSS_DEFAULTS,
    JS_DEFAULTS,
    SVG_SAMPLE,
    SVG_SAMPLE_MULTI,
    decodeJs,
    encodeJs,
    extractSvgColors,
    minifyCss,
    minifyJs,
    svgDefaults,
    svgToResult,
    syncPalette,
    type CssOptions,
    type JsOptions,
    type SvgMode,
    type SvgOptions,
    type SvgResult,
  } from "../lib/devtools";
  import Icon from "./Icon.svelte";
  import PdfTool from "./PdfTool.svelte";
  import ImageTool from "./ImageTool.svelte";

  type Tab = "svg" | "jsenc" | "jsmin" | "css" | "pdf" | "images";

  const TAB_KEY = "noterust.devtools.tool";

  const TOOLS: { id: Tab; label: string; hint: string; icon: string }[] = [
    { id: "pdf", label: "أدوات PDF", hint: "PDF ↔ صور · دمج وضغط", icon: "image" },
    { id: "images", label: "ضغط الصور", hint: "تحويل · تصغير · صور متعددة", icon: "image" },
    { id: "svg", label: "تشفير SVG", hint: "شعار → CSS / URL", icon: "sparkle" },
    { id: "jsenc", label: "تعمية JS", hint: "تعمية وفك atob", icon: "lock" },
    { id: "jsmin", label: "ضاغط JS", hint: "تقليل حجم الكود", icon: "code" },
    { id: "css", label: "ضاغط CSS", hint: "تقليل حجم التنسيق", icon: "compose" },
  ];

  let tab: Tab = "svg";
  $: active = TOOLS.find((tool) => tool.id === tab) ?? TOOLS[0];

  // ---- CSS ----
  let cssInput = "";
  let cssOutput = "";
  let cssOptions: CssOptions = { ...CSS_DEFAULTS };

  // ---- JS minify ----
  let jsInput = "";
  let jsOutput = "";
  let jsOptions: JsOptions = { ...JS_DEFAULTS };

  // ---- JS encode ----
  let jsEncMode: "encode" | "decode" = "encode";
  let jsEncInput = "";
  let jsEncOutput = "";

  // ---- SVG ----
  let svgInput = "";
  let svgOptions: SvgOptions = svgDefaults();
  let svgVariable = "logo";
  let svgBackground = "checker";
  const EMPTY_RESULT: SvgResult = { dataUri: "", css: "", variable: "", preview: "" };
  let svgResult: SvgResult = EMPTY_RESULT;

  $: svgResult = svgInput.trim() ? svgToResult(svgInput, svgOptions, svgVariable) : EMPTY_RESULT;
  /** The URI keeps the opposite quote mark, so the CSS wrapper must match the chosen style. */
  $: uriQuote = svgOptions.quotes === "single" ? "'" : '"';

  onMount(() => {
    try {
      const saved = localStorage.getItem(TAB_KEY);
      if (saved && TOOLS.some((tool) => tool.id === saved)) tab = saved as Tab;
    } catch {
      /* storage is optional */
    }
  });

  function setTab(next: Tab) {
    tab = next;
    try {
      localStorage.setItem(TAB_KEY, next);
    } catch {
      /* storage is optional */
    }
  }

  /** Picks up the picture's colours whenever its text changes. */
  function refreshSvg(event?: Event) {
    const area = event?.currentTarget as HTMLTextAreaElement | null | undefined;
    if (area) svgInput = area.value;
    const colors = extractSvgColors(svgInput);
    const before = svgOptions.palette.map((entry) => entry.from).join(",");
    if (colors.join(",") === before) return;
    svgOptions = {
      ...svgOptions,
      palette: syncPalette(svgOptions.palette, colors),
      color: colors[0] || svgOptions.color,
      color2: colors[colors.length - 1] || svgOptions.color2,
      mode: colors.length > 1 && svgOptions.mode === "solid" ? "original" : svgOptions.mode,
    };
  }

  function loadSvg(sample: string) {
    svgInput = sample;
    refreshSvg();
  }

  function setMode(mode: SvgMode) {
    svgOptions = { ...svgOptions, mode };
  }

  function setPalette(index: number, to: string) {
    const palette = svgOptions.palette.map((entry, i) => (i === index ? { ...entry, to } : entry));
    svgOptions = { ...svgOptions, palette };
  }

  function setEncodeMode() {
    jsEncMode = "encode";
    jsEncOutput = "";
  }

  function setDecodeMode() {
    jsEncMode = "decode";
    jsEncOutput = "";
  }

  function updatePaletteColor(event: Event, index: number) {
    const input = event.currentTarget as HTMLInputElement | null;
    if (input) setPalette(index, input.value);
  }

  function resetPalette() {
    svgOptions = { ...svgOptions, palette: svgOptions.palette.map((entry) => ({ ...entry, to: entry.from })) };
  }

  async function copy(text: string, label = "تم النسخ") {
    if (!text.trim()) {
      toast("لا يوجد شيء لنسخه", "error");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast(label);
    } catch {
      toast("تعذر النسخ", "error");
    }
  }

  function runCss() {
    if (!cssInput.trim()) return;
    cssOutput = minifyCss(cssInput, cssOptions);
    toast("تم ضغط CSS");
  }

  function runJsMin() {
    if (!jsInput.trim()) return;
    try {
      jsOutput = minifyJs(jsInput, jsOptions);
      toast("تم ضغط JavaScript");
    } catch {
      toast("تعذر الضغط — تأكد من صحة الكود", "error");
    }
  }

  function runEncode() {
    if (!jsEncInput.trim()) return;
    try {
      jsEncOutput = encodeJs(jsEncInput);
      toast("تمت التعمية");
    } catch {
      toast("تعذر التعمية", "error");
    }
  }

  function runDecode() {
    if (!jsEncInput.trim()) return;
    const decoded = decodeJs(jsEncInput);
    if (decoded === null) {
      toast("لم أجد نمط atob(\"…\") في النص", "error");
      return;
    }
    jsEncOutput = decoded;
    toast("تم فك التعمية");
  }
</script>

<div class="devtools">
  <aside class="dt-rail" aria-label="أدوات المطورين">
    <div class="dt-rail-head">الأدوات</div>
    <nav class="dt-rail-nav">
      {#each TOOLS as tool (tool.id)}
        <button
          class="dt-tool"
          class:active={tab === tool.id}
          aria-current={tab === tool.id ? "page" : undefined}
          title={tool.label}
          on:click={() => setTab(tool.id)}
        >
          <span class="dt-tool-icon"><Icon name={tool.icon} size={16} /></span>
          <span class="dt-tool-copy">
            <strong>{tool.label}</strong>
            <small>{tool.hint}</small>
          </span>
        </button>
      {/each}
    </nav>
    <div class="dt-rail-foot"><Icon name="check" size={12} /> تعمل محليًا بالكامل</div>
  </aside>

  <main class="dt-main">
    <header class="dt-topbar">
      <span class="dt-top-icon"><Icon name={active.icon} size={17} /></span>
      <div>
        <h2>{active.label}</h2>
        <p>{active.hint}</p>
      </div>
    </header>

    <div class="dt-scroll">
      <div class="dt-card">
        {#if tab === "css"}
          <div class="io-grid">
            <section class="io-pane">
              <div class="dt-head"><Icon name="compose" size={14} /> كود CSS المدخل</div>
              <textarea
                class="dt-area"
                bind:value={cssInput}
                spellcheck="false"
                dir="ltr"
                placeholder={"/* مثال */\nbody {\n  color: #333;\n  font-size: 16px;\n}"}
              ></textarea>
            </section>
            <section class="io-pane">
              <div class="dt-head">
                <Icon name="code" size={14} /> كود CSS المضغوط
                <span class="dt-head-actions">
                  <button class="btn small ghost" on:click={() => copy(cssOutput)}>نسخ</button>
                </span>
              </div>
              <textarea class="dt-area out" readonly bind:value={cssOutput} spellcheck="false" dir="ltr" placeholder="النتيجة المضغوطة ستظهر هنا…"></textarea>
            </section>
          </div>

          <div class="dt-controlbar">
            <div class="dt-opts">
              <label><input type="checkbox" bind:checked={cssOptions.stripComments} /> إزالة كل التعليقات</label>
              <label><input type="checkbox" bind:checked={cssOptions.superCompact} /> ضغط مدمج للغاية</label>
              <label><input type="checkbox" bind:checked={cssOptions.keepIndent} /> الحفاظ على المسافة البادئة</label>
              <label><input type="checkbox" bind:checked={cssOptions.removeLastSemi} /> إزالة الفاصلة الأخيرة</label>
            </div>
            <div class="dt-actions">
              <button class="btn small primary" on:click={runCss}>ضغط CSS</button>
              <button class="btn small ghost" on:click={() => (cssInput = cssOutput = "")}>مسح</button>
            </div>
          </div>
        {:else if tab === "jsmin"}
          <div class="io-grid">
            <section class="io-pane">
              <div class="dt-head"><Icon name="code" size={14} /> كود JavaScript المدخل</div>
              <textarea
                class="dt-area"
                bind:value={jsInput}
                spellcheck="false"
                dir="ltr"
                placeholder={"// مثال\nfunction greet(name) {\n  console.log('Hello ' + name);\n}\ngreet('Ali');"}
              ></textarea>
            </section>
            <section class="io-pane">
              <div class="dt-head">
                <Icon name="code" size={14} /> كود JavaScript المضغوط
                <span class="dt-head-actions">
                  <button class="btn small ghost" on:click={() => copy(jsOutput)}>نسخ</button>
                </span>
              </div>
              <textarea class="dt-area out" readonly bind:value={jsOutput} spellcheck="false" dir="ltr" placeholder="النتيجة المضغوطة ستظهر هنا…"></textarea>
            </section>
          </div>

          <div class="dt-controlbar">
            <div class="dt-opts">
              <label><input type="checkbox" bind:checked={jsOptions.keepComments} /> الحفاظ على التعليقات</label>
              <label><input type="checkbox" bind:checked={jsOptions.dropConsole} /> إزالة console.log</label>
              <label><input type="checkbox" bind:checked={jsOptions.dropDebugger} /> إزالة debugger</label>
            </div>
            <div class="dt-actions">
              <button class="btn small primary" on:click={runJsMin}>ضغط JS</button>
              <button class="btn small ghost" on:click={() => (jsInput = jsOutput = "")}>مسح</button>
            </div>
          </div>

          <p class="dt-note">
            ضغط آمن: يشيل التعليقات والمسافات الزائدة ويحافظ على النصوص كما هي، من غير إعادة تسمية
            المتغيرات (إعادة التسمية محتاجة محلّل JS كامل، وإحنا من غير مكتبات).
          </p>
        {:else if tab === "jsenc"}
          <div class="dt-modes">
            <button class="dt-mode" class:active={jsEncMode === "encode"} aria-pressed={jsEncMode === "encode"} on:click={setEncodeMode}>
              <Icon name="lock" size={14} /> تعمية
            </button>
            <button class="dt-mode" class:active={jsEncMode === "decode"} aria-pressed={jsEncMode === "decode"} on:click={setDecodeMode}>
              <Icon name="restore" size={14} /> فك التعمية
            </button>
          </div>

          <div class="io-grid">
            <section class="io-pane">
              <div class="dt-head">
                {jsEncMode === "encode" ? "أدخل كود JavaScript للتعمية" : "أدخل الكود المعمّى لفك تعميته"}
              </div>
              <textarea
                class="dt-area"
                bind:value={jsEncInput}
                spellcheck="false"
                dir="ltr"
                placeholder={jsEncMode === "encode"
                  ? "// اكتب كودك هنا…\nfunction hello() {\n  console.log('Hello, World!');\n}"
                  : 'eval(decodeURIComponent(escape(atob("…"))));'}
              ></textarea>
            </section>
            <section class="io-pane">
              <div class="dt-head">
                {jsEncMode === "encode" ? "النتيجة المعماة" : "الكود الأصلي المسترجع"}
                <span class="dt-head-actions">
                  <button class="btn small ghost" on:click={() => copy(jsEncOutput)}>نسخ</button>
                </span>
              </div>
              <textarea class="dt-area out" readonly bind:value={jsEncOutput} spellcheck="false" dir="ltr" placeholder="النتيجة ستظهر هنا…"></textarea>
            </section>
          </div>

          <div class="dt-actions">
            {#if jsEncMode === "encode"}
              <button class="btn small primary" on:click={runEncode}>تعمية الكود</button>
            {:else}
              <button class="btn small primary" on:click={runDecode}>فك تعمية الكود</button>
            {/if}
            <button class="btn small ghost" on:click={() => (jsEncInput = jsEncOutput = "")}>مسح</button>
          </div>
        {:else if tab === "pdf"}
          <PdfTool />
        {:else if tab === "images"}
          <ImageTool />
        {:else}
          <section class="dt-settings">
            <div class="dt-modes">
              <button class="dt-mode" class:active={svgOptions.mode === "solid"} aria-pressed={svgOptions.mode === "solid"} on:click={() => setMode("solid")}>لون واحد</button>
              <button class="dt-mode" class:active={svgOptions.mode === "gradient"} aria-pressed={svgOptions.mode === "gradient"} on:click={() => setMode("gradient")}>تدرج لوني</button>
              <button class="dt-mode" class:active={svgOptions.mode === "original"} aria-pressed={svgOptions.mode === "original"} on:click={() => setMode("original")}>شعار متعدد الألوان</button>
            </div>

            <div class="dt-row">
              {#if svgOptions.mode !== "original"}
                <label class="dt-field">
                  اللون
                  <input type="color" bind:value={svgOptions.color} />
                </label>
              {/if}
              {#if svgOptions.mode === "gradient"}
                <label class="dt-field">
                  إلى
                  <input type="color" bind:value={svgOptions.color3} />
                </label>
                <label class="dt-field">
                  ثم
                  <input type="color" bind:value={svgOptions.color2} />
                </label>
                <label class="dt-field">
                  النوع
                  <select bind:value={svgOptions.gradientType}>
                    <option value="linear">خطي</option>
                    <option value="radial">دائري</option>
                  </select>
                </label>
                {#if svgOptions.gradientType === "linear"}
                  <label class="dt-field">
                    الزاوية {svgOptions.angle}°
                    <input type="range" min="0" max="360" step="1" bind:value={svgOptions.angle} />
                  </label>
                {/if}
                <label class="dt-field">
                  الحجم {svgOptions.gradientSize}%
                  <input type="range" min="10" max="200" step="5" bind:value={svgOptions.gradientSize} />
                </label>
              {/if}
              <label class="dt-field">
                الشفافية {svgOptions.opacity}
                <input type="range" min="0" max="1" step="0.05" bind:value={svgOptions.opacity} />
              </label>
              <span class="dt-sep"></span>
              <span class="dt-field">علامات التنصيص</span>
              <label><input type="radio" bind:group={svgOptions.quotes} value="single" /> 'Single'</label>
              <label><input type="radio" bind:group={svgOptions.quotes} value="double" /> "Double"</label>
            </div>
          </section>

          {#if svgOptions.mode === "original" && svgOptions.palette.length}
            <section class="dt-palette">
              <div class="dt-head">
                ألوان الشعار · {svgOptions.palette.length}
                <span class="dt-head-actions">
                  <button class="btn small ghost" on:click={resetPalette}>استرجاع الألوان</button>
                </span>
              </div>
              <div class="dt-pal-list">
                {#each svgOptions.palette as entry, index (entry.from + index)}
                  <div class="dt-pal-row">
                    <span class="dt-chip" style:background={entry.from}></span>
                    <code>{entry.from}</code>
                    <span>←</span>
                    <input
                      type="color"
                      value={entry.to}
                      aria-label={`تغيير اللون ${entry.from}`}
                      on:input={(event) => updatePaletteColor(event, index)}
                    />
                    <code>{entry.to}</code>
                  </div>
                {/each}
              </div>
            </section>
          {/if}

          <div class="io-grid">
            <section class="io-pane">
              <div class="dt-head">
                أدخل كود SVG
                <span class="dt-head-actions">
                  <button class="btn small ghost" on:click={() => loadSvg(SVG_SAMPLE)}>مثال</button>
                  <button class="btn small ghost" on:click={() => loadSvg(SVG_SAMPLE_MULTI)}>مثال متعدد الألوان</button>
                </span>
              </div>
              <textarea
                class="dt-area tall"
                bind:value={svgInput}
                spellcheck="false"
                dir="ltr"
                placeholder="<svg width='100' height='100' …></svg>"
                on:input={refreshSvg}
              ></textarea>
            </section>
            <section class="io-pane">
              <div class="dt-head">
                معاينة
                <span class="dt-head-actions">
                  <button class="dt-swatch" class:active={svgBackground === "white"} style:background="#ffffff" title="أبيض" aria-label="خلفية بيضاء" aria-pressed={svgBackground === "white"} on:click={() => (svgBackground = "white")}></button>
                  <button class="dt-swatch" class:active={svgBackground === "checker"} title="مربعات" aria-label="خلفية مربعات" aria-pressed={svgBackground === "checker"} on:click={() => (svgBackground = "checker")}></button>
                  <button class="dt-swatch" class:active={svgBackground === "black"} style:background="#000000" title="أسود" aria-label="خلفية سوداء" aria-pressed={svgBackground === "black"} on:click={() => (svgBackground = "black")}></button>
                </span>
              </div>
              <div class="dt-demo" class:checker={svgBackground === "checker"} class:light={svgBackground === "white"} class:dark={svgBackground === "black"}>
                {#if svgResult.dataUri}
                  <div class="dt-demo-img" style:background-image={`url(${uriQuote}${svgResult.dataUri}${uriQuote})`}></div>
                {:else}
                  <span class="dt-empty">الصق SVG لعرض المعاينة</span>
                {/if}
              </div>
            </section>
          </div>

          <div class="io-grid">
            <section class="io-pane">
              <div class="dt-head">
                النتيجة (Encoded URL)
                <span class="dt-head-actions"><button class="btn small ghost" on:click={() => copy(svgResult.dataUri)}>نسخ</button></span>
              </div>
              <textarea class="dt-area out" readonly value={svgResult.dataUri} spellcheck="false" dir="ltr"></textarea>
            </section>
            <section class="io-pane">
              <div class="dt-head">
                كود CSS جاهز
                <span class="dt-head-actions"><button class="btn small ghost" on:click={() => copy(svgResult.css)}>نسخ</button></span>
              </div>
              <textarea class="dt-area out" readonly value={svgResult.css} spellcheck="false" dir="ltr"></textarea>
            </section>
          </div>

          <section class="io-pane">
            <div class="dt-head">
              متغير CSS جاهز (:root)
              <span class="dt-head-actions">
                <span class="dt-dash">--</span>
                <input class="dt-var" type="text" bind:value={svgVariable} spellcheck="false" dir="ltr" />
                <button class="btn small ghost" on:click={() => copy(svgResult.variable)}>نسخ</button>
              </span>
            </div>
            <textarea class="dt-area out compact" readonly value={svgResult.variable} spellcheck="false" dir="ltr"></textarea>
          </section>
        {/if}
      </div>
    </div>
  </main>
</div>

<style>
  .devtools {
    display: flex;
    flex: 1;
    flex-direction: row;
    min-height: 0;
    background: var(--bg);
  }

  .dt-rail {
    flex: 0 0 204px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 10px;
    border-inline-end: 1px solid var(--border);
    background: var(--bg-elevated);
    overflow: auto;
  }

  .dt-rail-head {
    padding: 2px 8px 8px;
    color: var(--text-faint);
    font-size: 0.68em;
    letter-spacing: 0.04em;
  }

  .dt-rail-nav {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .dt-tool {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    padding: 9px 10px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-muted);
    font: inherit;
    text-align: start;
    cursor: pointer;
  }

  .dt-tool:hover {
    background: var(--bg-hover);
    color: var(--text);
  }

  .dt-tool.active {
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
    background: var(--accent-soft);
    color: var(--text);
  }

  .dt-tool-icon {
    display: inline-flex;
    flex: 0 0 auto;
    align-items: center;
    justify-content: center;
    width: 27px;
    height: 27px;
    border-radius: var(--radius-sm);
    background: var(--bg);
    color: var(--accent);
  }

  .dt-tool-copy {
    display: flex;
    min-width: 0;
    flex-direction: column;
    line-height: 1.3;
  }

  .dt-tool-copy strong {
    font-size: 0.8em;
    font-weight: 600;
    white-space: nowrap;
  }

  .dt-tool-copy small {
    overflow: hidden;
    color: var(--text-faint);
    font-size: 0.66em;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dt-rail-foot {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    margin-top: auto;
    padding: 8px;
    border-top: 1px solid var(--border);
    color: var(--text-faint);
    font-size: 0.66em;
  }

  .dt-main {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }

  .dt-topbar {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 16px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elevated);
  }

  .dt-top-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border-radius: var(--radius-sm);
    background: var(--accent-soft);
    color: var(--accent);
  }

  .dt-topbar h2 {
    margin: 0;
    font-size: 0.92em;
    line-height: 1.2;
  }

  .dt-topbar p {
    margin: 2px 0 0;
    color: var(--text-faint);
    font-size: 0.7em;
  }

  .dt-scroll {
    flex: 1;
    min-height: 0;
    padding: 14px;
    overflow: auto;
  }

  .dt-card {
    display: flex;
    flex-direction: column;
    gap: 12px;
    max-width: 1180px;
    margin: 0 auto;
    padding: 14px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg-elevated);
  }

  .io-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    align-items: stretch;
  }

  .io-pane {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    padding: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg);
  }

  .dt-head {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 22px;
    color: var(--text-muted);
    font-size: 0.78em;
  }

  .dt-head-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-inline-start: auto;
  }

  .dt-area {
    width: 100%;
    min-height: 150px;
    flex: 1;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
    color: var(--text);
    font-family: var(--font-mono, ui-monospace, "Cascadia Code", Consolas, monospace);
    font-size: 12.5px;
    line-height: 1.6;
    resize: vertical;
    outline: none;
  }

  .dt-area:focus {
    border-color: var(--accent);
  }

  .dt-area.out {
    background: var(--bg-elevated);
    color: var(--text-muted);
  }

  .dt-area.tall {
    min-height: 190px;
  }

  .dt-area.compact {
    min-height: 76px;
    flex: 0 0 auto;
  }

  .dt-controlbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 9px 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg);
    flex-wrap: wrap;
  }

  .dt-opts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 16px;
    color: var(--text-muted);
    font-size: 0.8em;
  }

  .dt-opts label,
  .dt-row label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
  }

  .dt-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .dt-modes {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }

  .dt-mode {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 14px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg);
    color: var(--text-muted);
    font: inherit;
    font-size: 0.8em;
    cursor: pointer;
  }

  .dt-mode:hover {
    background: var(--bg-hover);
    color: var(--text);
  }

  .dt-mode.active {
    background: var(--accent-soft);
    border-color: color-mix(in srgb, var(--accent) 50%, transparent);
    color: var(--text);
  }

  .dt-settings,
  .dt-palette {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg);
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

  .dt-sep {
    width: 1px;
    height: 18px;
    background: var(--border);
  }

  .dt-pal-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .dt-pal-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.78em;
    color: var(--text-muted);
  }

  .dt-pal-row code {
    font-family: var(--font-mono, ui-monospace, monospace);
  }

  .dt-chip {
    width: 16px;
    height: 16px;
    border-radius: 4px;
    border: 1px solid var(--border-strong);
  }

  .dt-demo {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 190px;
    flex: 1;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    overflow: hidden;
  }

  .dt-demo.light {
    background: #fff;
  }

  .dt-demo.dark {
    background: #000;
  }

  .dt-demo.checker {
    background-color: #fff;
    background-image: linear-gradient(45deg, #ddd 25%, transparent 25%), linear-gradient(-45deg, #ddd 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #ddd 75%), linear-gradient(-45deg, transparent 75%, #ddd 75%);
    background-size: 16px 16px;
    background-position: 0 0, 0 8px, 8px -8px, -8px 0;
  }

  .dt-demo-img {
    width: 100%;
    height: 160px;
    background-repeat: no-repeat;
    background-position: center;
    background-size: contain;
  }

  .dt-empty {
    color: var(--text-faint);
    font-size: 0.8em;
  }

  .dt-swatch {
    width: 16px;
    height: 16px;
    padding: 0;
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    cursor: pointer;
  }

  .dt-swatch.active {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .dt-dash {
    color: var(--text-faint);
    font-family: var(--font-mono, monospace);
  }

  .dt-var {
    width: 130px;
    padding: 3px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
    color: var(--text);
    font-family: var(--font-mono, monospace);
    font-size: 12px;
  }

  .dt-note {
    margin: 0;
    color: var(--text-faint);
    font-size: 0.74em;
    line-height: 1.7;
  }

  @media (max-width: 900px) {
    .devtools {
      flex-direction: column;
    }

    .dt-rail {
      flex: 0 0 auto;
      padding: 8px;
      border-inline-end: 0;
      border-bottom: 1px solid var(--border);
      overflow: visible;
    }

    .dt-rail-head,
    .dt-rail-foot {
      display: none;
    }

    .dt-rail-nav {
      flex-direction: row;
      gap: 6px;
      overflow-x: auto;
    }

    .dt-tool {
      flex: 0 0 auto;
      width: auto;
      min-width: 150px;
    }

    .dt-tool-copy small {
      display: none;
    }
  }

  @media (max-width: 760px) {
    .io-grid {
      grid-template-columns: 1fr;
    }

    .dt-card {
      padding: 10px;
    }
  }
</style>
