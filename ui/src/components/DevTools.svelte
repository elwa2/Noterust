<script lang="ts">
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

  type Tab = "svg" | "jsenc" | "jsmin" | "css";

  const TABS: { id: Tab; label: string; icon: string }[] = [
    { id: "svg", label: "تشفير SVG", icon: "sparkle" },
    { id: "jsenc", label: "تعمية JS", icon: "lock" },
    { id: "jsmin", label: "ضاغط JS", icon: "code" },
    { id: "css", label: "ضاغط CSS", icon: "compose" },
  ];

  let tab: Tab = "svg";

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

<div class="dt">
  <div class="dt-tabs" role="tablist" aria-label="أدوات المطورين">
    {#each TABS as item (item.id)}
      <button
        class="dt-tab"
        class:active={tab === item.id}
        role="tab"
        aria-selected={tab === item.id}
        title={item.label}
        on:click={() => (tab = item.id)}
      >
        <Icon name={item.icon} size={15} />
        <span>{item.label}</span>
      </button>
    {/each}
  </div>

  <div class="dt-body">
    {#if tab === "css"}
      <div class="dt-card">
        <div class="dt-head"><Icon name="compose" size={14} /> ضغط CSS — الصق الكود هنا</div>
        <textarea
          class="dt-area"
          bind:value={cssInput}
          spellcheck="false"
          dir="ltr"
          placeholder={"/* مثال */\nbody {\n  color: #333;\n  font-size: 16px;\n}"}
        ></textarea>

        <div class="dt-opts">
          <label><input type="checkbox" bind:checked={cssOptions.stripComments} /> إزالة كل التعليقات</label>
          <label><input type="checkbox" bind:checked={cssOptions.superCompact} /> ضغط مدمج للغاية</label>
          <label><input type="checkbox" bind:checked={cssOptions.keepIndent} /> الحفاظ على المسافة البادئة</label>
          <label><input type="checkbox" bind:checked={cssOptions.removeLastSemi} /> إزالة الفاصلة الأخيرة</label>
        </div>

        <div class="dt-actions">
          <button class="btn small primary" on:click={runCss}>ضغط CSS</button>
          <button class="btn small ghost" on:click={() => (cssInput = cssOutput = "")}>مسح</button>
          <button class="btn small ghost" on:click={() => copy(cssOutput)}>نسخ النتيجة</button>
        </div>

        <div class="dt-head"><Icon name="code" size={14} /> كود CSS المضغوط</div>
        <textarea class="dt-area out" readonly bind:value={cssOutput} spellcheck="false" dir="ltr" placeholder="النتيجة المضغوطة ستظهر هنا…"></textarea>
      </div>
    {:else if tab === "jsmin"}
      <div class="dt-card">
        <div class="dt-head"><Icon name="code" size={14} /> ضغط JavaScript — الصق الكود هنا</div>
        <textarea
          class="dt-area"
          bind:value={jsInput}
          spellcheck="false"
          dir="ltr"
          placeholder={"// مثال\nfunction greet(name) {\n  console.log('Hello ' + name);\n}\ngreet('Ali');"}
        ></textarea>

        <div class="dt-opts">
          <label><input type="checkbox" bind:checked={jsOptions.keepComments} /> الحفاظ على التعليقات</label>
          <label><input type="checkbox" bind:checked={jsOptions.dropConsole} /> إزالة console.log</label>
          <label><input type="checkbox" bind:checked={jsOptions.dropDebugger} /> إزالة debugger</label>
        </div>

        <div class="dt-actions">
          <button class="btn small primary" on:click={runJsMin}>ضغط JS</button>
          <button class="btn small ghost" on:click={() => (jsInput = jsOutput = "")}>مسح</button>
          <button class="btn small ghost" on:click={() => copy(jsOutput)}>نسخ النتيجة</button>
        </div>

        <div class="dt-head"><Icon name="code" size={14} /> كود JavaScript المضغوط</div>
        <textarea class="dt-area out" readonly bind:value={jsOutput} spellcheck="false" dir="ltr" placeholder="النتيجة المضغوطة ستظهر هنا…"></textarea>
        <p class="dt-note">
          ضغط آمن: يشيل التعليقات والمسافات الزائدة ويحافظ على النصوص كما هي، من غير إعادة تسمية
          المتغيرات (إعادة التسمية محتاجة محلّل JS كامل، وإحنا من غير مكتبات).
        </p>
      </div>
    {:else if tab === "jsenc"}
      <div class="dt-card">
        <div class="dt-head"><Icon name="lock" size={14} /> تعمية / فك تعمية JavaScript</div>
        <div class="dt-modes">
          <button class="dt-mode" class:active={jsEncMode === "encode"} on:click={setEncodeMode}>
            <Icon name="lock" size={14} /> تعمية
          </button>
          <button class="dt-mode" class:active={jsEncMode === "decode"} on:click={setDecodeMode}>
            <Icon name="restore" size={14} /> فك التعمية
          </button>
        </div>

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

        <div class="dt-actions">
          {#if jsEncMode === "encode"}
            <button class="btn small primary" on:click={runEncode}>تعمية الكود</button>
          {:else}
            <button class="btn small primary" on:click={runDecode}>فك تعمية الكود</button>
          {/if}
          <button class="btn small ghost" on:click={() => (jsEncInput = jsEncOutput = "")}>مسح</button>
          <button class="btn small ghost" on:click={() => copy(jsEncOutput)}>نسخ النتيجة</button>
        </div>

        <div class="dt-head">{jsEncMode === "encode" ? "النتيجة المعماة" : "الكود الأصلي المسترجع"}</div>
        <textarea class="dt-area out" readonly bind:value={jsEncOutput} spellcheck="false" dir="ltr" placeholder="النتيجة ستظهر هنا…"></textarea>
      </div>
    {:else}
      <div class="dt-card">
        <div class="dt-head"><Icon name="sparkle" size={14} /> تحويل SVG إلى URL جاهز للاستخدام في CSS</div>

        <div class="dt-modes">
          <button class="dt-mode" class:active={svgOptions.mode === "solid"} on:click={() => setMode("solid")}>لون واحد</button>
          <button class="dt-mode" class:active={svgOptions.mode === "gradient"} on:click={() => setMode("gradient")}>تدرج لوني</button>
          <button class="dt-mode" class:active={svgOptions.mode === "original"} on:click={() => setMode("original")}>شعار متعدد الألوان</button>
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

        {#if svgOptions.mode === "original" && svgOptions.palette.length}
          <div class="dt-palette">
            <div class="dt-head">
              ألوان الشعار · {svgOptions.palette.length}
              <button class="btn small ghost" on:click={resetPalette}>استرجاع الألوان</button>
            </div>
            <div class="dt-pal-list">
              {#each svgOptions.palette as entry, index (entry.from + index)}
                <div class="dt-pal-row">
                  <span class="dt-chip" style:background={entry.from}></span>
                  <code>{entry.from}</code>
                  <span>←</span>
                  <input type="color" value={entry.to} on:input={(event) => updatePaletteColor(event, index)} />
                  <code>{entry.to}</code>
                </div>
              {/each}
            </div>
          </div>
        {/if}

        <div class="dt-grid">
          <div>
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
          </div>
          <div>
            <div class="dt-head">
              معاينة
              <span class="dt-head-actions">
                <button class="dt-swatch" class:active={svgBackground === "white"} style:background="#ffffff" title="أبيض" on:click={() => (svgBackground = "white")}></button>
                <button class="dt-swatch" class:active={svgBackground === "checker"} title="مربعات" on:click={() => (svgBackground = "checker")}></button>
                <button class="dt-swatch" class:active={svgBackground === "black"} style:background="#000000" title="أسود" on:click={() => (svgBackground = "black")}></button>
              </span>
            </div>
            <div class="dt-demo" class:checker={svgBackground === "checker"} class:light={svgBackground === "white"} class:dark={svgBackground === "black"}>
              {#if svgResult.dataUri}
                <div class="dt-demo-img" style:background-image={`url("${svgResult.dataUri}")`}></div>
              {:else}
                <span class="dt-empty">الصق SVG لعرض المعاينة</span>
              {/if}
            </div>
          </div>
        </div>

        <div class="dt-grid">
          <div>
            <div class="dt-head">
              النتيجة (Encoded URL)
              <span class="dt-head-actions"><button class="btn small ghost" on:click={() => copy(svgResult.dataUri)}>نسخ</button></span>
            </div>
            <textarea class="dt-area out" readonly value={svgResult.dataUri} spellcheck="false" dir="ltr"></textarea>
          </div>
          <div>
            <div class="dt-head">
              كود CSS جاهز
              <span class="dt-head-actions"><button class="btn small ghost" on:click={() => copy(svgResult.css)}>نسخ</button></span>
            </div>
            <textarea class="dt-area out" readonly value={svgResult.css} spellcheck="false" dir="ltr"></textarea>
          </div>
        </div>

        <div class="dt-head">
          متغير CSS جاهز (:root)
          <span class="dt-head-actions">
            <span class="dt-dash">--</span>
            <input class="dt-var" type="text" bind:value={svgVariable} spellcheck="false" dir="ltr" />
            <button class="btn small ghost" on:click={() => copy(svgResult.variable)}>نسخ</button>
          </span>
        </div>
        <textarea class="dt-area out" readonly value={svgResult.variable} spellcheck="false" dir="ltr"></textarea>
      </div>
    {/if}
  </div>
</div>

<style>
  .dt {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
    background: var(--bg);
  }

  .dt-tabs {
    display: flex;
    gap: 4px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elevated);
    overflow-x: auto;
  }

  .dt-tab {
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
    white-space: nowrap;
    cursor: pointer;
  }

  .dt-tab:hover {
    background: var(--bg-hover);
    color: var(--text);
  }

  .dt-tab.active {
    background: var(--accent-soft);
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
    color: var(--text);
  }

  .dt-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 14px;
  }

  .dt-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-width: 1100px;
    margin: 0 auto;
  }

  .dt-head {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 4px;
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
    min-height: 130px;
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

  .dt-opts {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 18px;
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
    background: var(--bg-raised);
    color: var(--text-muted);
    font: inherit;
    font-size: 0.8em;
    cursor: pointer;
  }

  .dt-mode.active {
    background: var(--accent-soft);
    border-color: color-mix(in srgb, var(--accent) 50%, transparent);
    color: var(--text);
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

  .dt-palette {
    padding: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-elevated);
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

  .dt-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    align-items: start;
  }

  @media (max-width: 860px) {
    .dt-grid {
      grid-template-columns: 1fr;
    }
  }

  .dt-demo {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 190px;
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
    margin: 2px 0 0;
    color: var(--text-faint);
    font-size: 0.74em;
    line-height: 1.7;
  }
</style>
