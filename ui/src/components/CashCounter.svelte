<script lang="ts">
  import {
    NOTE_VALS,
    breakdownPlans,
    bundleTotal,
    formatCount,
    formatMoney,
    notesTotal,
    packTotal,
    parseCount,
    parseMoney,
    settleExpression,
  } from "../lib/money";
  import type { BreakdownPlan } from "../lib/money";
  import { groupTyped, thousands } from "../lib/format";

  /** Typed bundle counts, in `NOTE_VALS` order — one رابطة = 5 باكوهات. */
  let bundleCounts: string[] = [];
  /** Typed pack counts, in `NOTE_VALS` order — one باكو = 100 ورقة. */
  let packCounts: string[] = [];
  /** Typed loose note counts, in `NOTE_VALS` order. */
  let noteCounts: string[] = [];
  /** Change amount, written directly and added to the total as it is. */
  let change = "";
  /** The amount to break down into banknotes. */
  let amount = "";
  /** Denominations the user actually has right now. */
  let allowed: number[] = [...NOTE_VALS];
  /** Breakdown plans of the last press of «فك الورق». */
  let plans: BreakdownPlan[] = [];
  /** The amount those plans were computed for. */
  let plansFor = "";

  $: rows = NOTE_VALS.map((value, index) => {
    const bundles = parseCount(bundleCounts[index] ?? "");
    const packs = parseCount(packCounts[index] ?? "");
    const notes = parseCount(noteCounts[index] ?? "");
    const bundleValue = bundleTotal(value, bundles);
    const packValue = packTotal(value, packs);
    const noteValue = notesTotal(value, notes);
    return {
      value,
      bundles,
      packs,
      notes,
      bundleValue,
      packValue,
      noteValue,
      subtotal: bundleValue + packValue + noteValue,
    };
  });
  $: changeValue = parseMoney(change);
  $: countedTotal = rows.reduce((sum, row) => sum + row.subtotal, 0) + changeValue;
  $: bundlesTotal = rows.reduce((sum, row) => sum + row.bundleValue, 0);
  $: packsTotal = rows.reduce((sum, row) => sum + row.packValue, 0);
  $: notesTotalSum = rows.reduce((sum, row) => sum + row.noteValue, 0);

  $: target = parseMoney(amount);
  $: showPlans = plans.length > 0 && plansFor === amount;

  /**
   * Enter moves to the cell right below the current one, exactly like a
   * spreadsheet. The row under the last note is the «مبلغ فكة» field, and the
   * one under that is the amount to break down.
   */
  function onEnter(event: KeyboardEvent, column: "bundles" | "packs" | "notes", index: number) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    settleCount(column, index);
    const next = document.getElementById(`cc-${column}-${index + 1}`);
    if (next instanceof HTMLInputElement) {
      next.focus();
      next.select();
      return;
    }
    const fallback =
      column === "notes" ? document.getElementById("cc-change") : document.getElementById("cc-amount");
    if (fallback instanceof HTMLInputElement) {
      fallback.focus();
      fallback.select();
    }
  }

  /** The value of a typed formula with the thousands comma — `49*1000` → `49,000`. */
  function settledText(raw: string): string | null {
    const next = settleExpression(raw);
    if (next === null) return null;
    return groupTyped(next, next.length)?.text ?? next;
  }

  /**
   * Rewrites `49.5*2` as `99` once the cell is confirmed or left, so the cell
   * shows the number the totals were worked out from.
   */
  function settleCount(column: "bundles" | "packs" | "notes", index: number) {
    const list = column === "bundles" ? bundleCounts : column === "packs" ? packCounts : noteCounts;
    const next = settledText(list[index] ?? "");
    if (next === null) return;
    if (column === "bundles") bundleCounts[index] = next;
    else if (column === "packs") packCounts[index] = next;
    else noteCounts[index] = next;
  }

  /** The same for the two amount fields. */
  function settleAmount(raw: string, set: (next: string) => void) {
    const next = settledText(raw);
    if (next !== null) set(next);
  }

  /** Moves the counted total into the breakdown field. */
  function useCountedTotal() {
    amount = String(countedTotal);
  }

  /** Turns a denomination on or off in the «الفئات المتاحة» picker. */
  function toggleAllowed(value: number) {
    allowed = allowed.includes(value)
      ? allowed.filter((entry) => entry !== value)
      : [...allowed, value].sort((a, b) => b - a);
    plans = [];
    plansFor = "";
  }

  /** Computes every distinct way to break the amount with the available notes. */
  function breakNotes() {
    plans = breakdownPlans(target, allowed);
    plansFor = amount;
  }
</script>

<div class="money">
  <section>
    <h3>عدّ الملاحظات</h3>
    <p class="faint">
      اكتب عدد الروابط والباكوهات والأوراق لكل فئة — 1 رابطة = 5 باكوهات = 500 ورقة، و1 باكو = 100 ورقة.
      في أي مربع تكتب رقم أو معادلة زي <bdi dir="ltr">49.5*2</bdi> وهي بتتحسب على طول. اضغط Enter عشان تنزل
      للمربع اللي تحته.
    </p>
    <table class="money-table">
      <thead>
        <tr>
          <th>الفئة</th>
          <th>روابط</th>
          <th>باكوهات</th>
          <th>أوراق</th>
          <th title="الفئة × عدد الروابط × 100 × 5">قيمة الروابط</th>
          <th title="الفئة × عدد الباكوهات × 100">قيمة الباكوهات</th>
          <th>المجموع</th>
        </tr>
      </thead>
      <tbody>
        {#each rows as row, index}
          <tr>
            <td class="value">{row.value}</td>
            <td>
              <input
                id="cc-bundles-{index}"
                class="num"
                type="text"
                inputmode="numeric"
                placeholder="0"
                dir="ltr"
                aria-label="عدد الروابط فئة {row.value}"
                bind:value={bundleCounts[index]}
                on:blur={() => settleCount("bundles", index)}
                on:keydown={(event) => onEnter(event, "bundles", index)}
              />
            </td>
            <td>
              <input
                id="cc-packs-{index}"
                class="num"
                type="text"
                inputmode="numeric"
                placeholder="0"
                dir="ltr"
                aria-label="عدد الباكوهات فئة {row.value}"
                bind:value={packCounts[index]}
                on:blur={() => settleCount("packs", index)}
                on:keydown={(event) => onEnter(event, "packs", index)}
              />
            </td>
            <td>
              <input
                id="cc-notes-{index}"
                class="num"
                type="text"
                inputmode="numeric"
                placeholder="0"
                dir="ltr"
                aria-label="عدد الأوراق فئة {row.value}"
                bind:value={noteCounts[index]}
                on:blur={() => settleCount("notes", index)}
                on:keydown={(event) => onEnter(event, "notes", index)}
              />
            </td>
            <td class="value" dir="ltr">{formatMoney(row.bundleValue)}</td>
            <td class="value" dir="ltr">{formatMoney(row.packValue)}</td>
            <td class="value" dir="ltr">{formatMoney(row.subtotal)}</td>
          </tr>
        {/each}
        <tr class="change">
          <td colspan="3" class="value">مبلغ فكة</td>
          <td>
            <input
              id="cc-change"
              class="num"
              type="text"
              inputmode="decimal"
              placeholder="0"
              dir="ltr"
              aria-label="مبلغ الفكة"
              title="اكتب مبلغ الفكة مباشرة — بيتجمع على الإجمالي زي ما هو"
              bind:value={change}
              use:thousands
              on:blur={() => settleAmount(change, (next) => (change = next))}
              on:keydown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                const next = document.getElementById("cc-amount");
                if (next instanceof HTMLInputElement) {
                  next.focus();
                  next.select();
                }
              }}
            />
          </td>
          <td></td>
          <td></td>
          <td class="value" dir="ltr">{formatMoney(changeValue)}</td>
        </tr>
      </tbody>
      <tfoot>
        <tr>
          <td colspan="4">الإجمالي</td>
          <td class="value" dir="ltr">{formatMoney(bundlesTotal)}</td>
          <td class="value" dir="ltr">{formatMoney(packsTotal)}</td>
          <td class="value total" dir="ltr">{formatMoney(countedTotal)}</td>
        </tr>
      </tfoot>
    </table>
    <p class="faint">
      مجموع الأوراق المفردة: {formatMoney(notesTotalSum)} — والمجموع النهائي {formatMoney(countedTotal)}.
    </p>
  </section>

  <section>
    <h3>فك مبلغ إلى أوراق</h3>
    <div class="row">
      <input
        id="cc-amount"
        class="num amount"
        type="text"
        inputmode="decimal"
        placeholder="0"
        dir="ltr"
        aria-label="المبلغ المراد فكه"
        bind:value={amount}
        use:thousands
        on:blur={() => settleAmount(amount, (next) => (amount = next))}
      />
      <button class="btn" on:click={useCountedTotal} disabled={countedTotal <= 0}>
        استخدم الإجمالي
      </button>
    </div>

    <p class="faint">
      علّم الفئات المتاحة معاك بجد، وبعدين اضغط «فك الورق» — هتلاقي أكتر من طريقة للفك، كل واحدة بأقل ورق
      أو بفئات مختلفة.
    </p>
    <div class="chips" role="group" aria-label="الفئات المتاحة معايا">
      {#each NOTE_VALS as value (value)}
        <button
          type="button"
          class="chip"
          class:on={allowed.includes(value)}
          aria-pressed={allowed.includes(value)}
          title="الفئة {value}"
          on:click={() => toggleAllowed(value)}
        >
          {value}
        </button>
      {/each}
      <button
        type="button"
        class="chip reset"
        disabled={allowed.length === NOTE_VALS.length}
        on:click={() => {
          allowed = [...NOTE_VALS];
          plans = [];
        }}
      >
        كل الفئات
      </button>
    </div>

    <div class="row">
      <button
        class="btn primary"
        on:click={breakNotes}
        disabled={target <= 0 || allowed.length === 0}
      >
        فك الورق
      </button>
      {#if showPlans}
        <span class="faint">
          {plans.length} طريقة متاحة — إجمالي {formatMoney(target)} جنيه.
        </span>
      {/if}
    </div>

    {#if showPlans}
      <div class="plans">
        {#each plans as plan (plan.key)}
          <article class="plan">
            <header>
              <strong>{plan.label}</strong>
              <span class="faint">{plan.hint}</span>
            </header>
            <table class="money-table">
              <thead>
                <tr>
                  <th>الفئة</th>
                  <th>العدد</th>
                  <th>المجموع</th>
                </tr>
              </thead>
              <tbody>
                {#each plan.rows as row (row.value)}
                  <tr>
                    <td class="value">{row.value}</td>
                    <td class="value" dir="ltr">{formatCount(row.count)}</td>
                    <td class="value" dir="ltr">{formatMoney(row.subtotal)}</td>
                  </tr>
                {/each}
              </tbody>
              <tfoot>
                <tr>
                  <td>الإجمالي</td>
                  <td class="value" dir="ltr">{formatCount(plan.count)} ورقة</td>
                  <td class="value total" dir="ltr">{formatMoney(plan.total)}</td>
                </tr>
              </tfoot>
            </table>
            {#if plan.left > 0}
              <p class="faint bad">مش بيتفك بالأوراق: {formatMoney(plan.left)}</p>
            {:else}
              <p class="faint">تم فك المبلغ بالكامل.</p>
            {/if}
          </article>
        {/each}
      </div>
    {:else if target > 0 && allowed.length === 0}
      <p class="faint bad">علّم فئة واحدة على الأقل من الفئات المتاحة.</p>
    {:else if target > 0 && plans.length === 0 && plansFor === amount}
      <p class="faint">المبلغ أصغر من قيمة أصغر فئة متاحة.</p>
    {/if}
  </section>
</div>

<style>
  .money {
    display: flex;
    flex-direction: column;
    gap: 18px;
    min-width: min(760px, 88vw);
  }

  h3 {
    margin: 0 0 4px;
    font-size: 0.95em;
  }

  .faint {
    margin: 0 0 10px;
    color: var(--text-faint);
    font-size: 0.76em;
  }

  .faint.bad {
    color: var(--danger, #e5484d);
  }

  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 10px;
  }

  .num {
    width: 62px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 5px 6px;
    font-size: 0.88em;
    text-align: right;
  }

  .num:focus {
    outline: none;
    border-color: var(--accent);
  }

  .num.amount {
    width: 150px;
    font-size: 1.05em;
    font-weight: 600;
  }

  .money-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.85em;
  }

  /* The counter keeps its content width, so the columns stay close together. */
  section > .money-table {
    width: auto;
  }

  .money-table th {
    text-align: right;
    font-weight: 600;
    color: var(--text-muted);
    font-size: 0.9em;
    padding: 3px 4px;
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
  }

  .money-table td {
    padding: 2px 4px;
    border-bottom: 1px solid var(--border);
  }

  .money-table .value {
    white-space: nowrap;
  }

  .money-table .change td {
    background: var(--bg-elevated);
  }

  .money-table .change .value:first-child {
    color: var(--accent);
    font-weight: 700;
  }

  .money-table tfoot td {
    border-bottom: none;
    padding-top: 8px;
    font-weight: 700;
  }

  .money-table .total {
    color: var(--accent);
    font-weight: 700;
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-bottom: 10px;
  }

  .chip {
    min-width: 46px;
    padding: 5px 10px;
    font: inherit;
    font-size: 0.82em;
    color: var(--text-faint);
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    cursor: pointer;
  }

  .chip.on {
    color: var(--accent);
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    font-weight: 700;
  }

  .chip.reset {
    margin-inline-start: auto;
    border-style: dashed;
  }

  .chip:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .plans {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 12px;
    margin-top: 4px;
  }

  .plan {
    padding: 10px 12px;
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
  }

  .plan header {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin-bottom: 6px;
  }

  .plan header .faint {
    margin: 0;
  }

  .plan .faint {
    margin: 6px 0 0;
  }

  .plan .faint.bad {
    color: var(--danger, #e5484d);
  }
</style>
