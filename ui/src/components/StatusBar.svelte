<script lang="ts">
  import { onDestroy } from "svelte";
  import { displayDigits } from "../lib/format";
  import type { Note } from "../lib/types";

  export let content = "";
  export let note: Note | null = null;
  export let wrap = true;
  export let selectedText = "";

  let words = 0;
  let chars = 0;
  let lines = 1;
  let selectedWords = 0;
  let selectedChars = 0;
  let readingMinutes = 0;
  let measureTimer: ReturnType<typeof setTimeout> | undefined;

  /** Notes longer than this are measured a beat after typing stops. */
  const LIVE_LIMIT = 20_000;

  /** Whitespace that separates words, so the count matches a `split(/\s+/)`. */
  function isSpace(code: number): boolean {
    return (
      code === 32 ||
      code === 9 ||
      code === 10 ||
      code === 11 ||
      code === 12 ||
      code === 13 ||
      code === 0x00a0 ||
      code === 0x1680 ||
      (code >= 0x2000 && code <= 0x200a) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0x202f ||
      code === 0x205f ||
      code === 0x3000
    );
  }

  /** Counts words, characters and lines in one pass over the text. */
  function count(text: string): { words: number; chars: number; lines: number } {
    let wordCount = 0;
    let lineCount = 1;
    let inWord = false;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code === 10) lineCount += 1;
      if (isSpace(code)) {
        inWord = false;
      } else if (!inWord) {
        inWord = true;
        wordCount += 1;
      }
    }
    return { words: wordCount, chars: text.length, lines: lineCount };
  }

  function measure(text: string, selection: string) {
    const all = count(text);
    words = all.words;
    chars = all.chars;
    lines = all.lines;
    readingMinutes = all.words === 0 ? 0 : Math.max(1, Math.ceil(all.words / 200));
    if (selection) {
      const picked = count(selection);
      selectedWords = picked.words;
      selectedChars = picked.chars;
    } else {
      selectedWords = 0;
      selectedChars = 0;
    }
  }

  /** Small notes are measured at once; big ones after a short pause. */
  function scheduleMeasure(text: string, selection: string) {
    if (text.length <= LIVE_LIMIT && selection.length <= LIVE_LIMIT) {
      clearTimeout(measureTimer);
      measure(text, selection);
      return;
    }
    clearTimeout(measureTimer);
    measureTimer = setTimeout(() => measure(text, selection), 250);
  }

  $: scheduleMeasure(content, selectedText);

  onDestroy(() => clearTimeout(measureTimer));
</script>

<footer class="status">
  <span title="عدد الكلمات">{displayDigits(words)} كلمة</span>
  <span title="عدد الأحرف">{displayDigits(chars)} حرف</span>
  <span title="عدد الأسطر">{displayDigits(lines)} سطر</span>
  <span title="وقت القراءة المتوقع">
    {#if readingMinutes > 0}≈ {displayDigits(readingMinutes)} دقيقة قراءة{:else}وقت القراءة —{/if}
  </span>
  {#if selectedChars > 0}
    <span class="chip selection" title="عدد الكلمات والحروف في النص المحدد">
      المحدد: {displayDigits(selectedWords)} كلمة · {displayDigits(selectedChars)} حرف
    </span>
  {/if}
  <span class="spacer"></span>
  {#if note?.sourcePath}
    <span class="chip" title={note.sourcePath}>📄 {note.encoding ?? "UTF-8"}</span>
    <span class="chip">{note.lineEnding ?? "LF"}</span>
  {:else}
    <span class="chip">Markdown</span>
  {/if}
  <span class="chip">{wrap ? "التفاف الأسطر" : "بدون التفاف"}</span>
  <span class="chip">{note?.direction === "ltr" ? "LTR" : note?.direction === "rtl" ? "RTL" : "تلقائي"}</span>
</footer>

<style>
  .status {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 6px 16px;
    border-top: 1px solid var(--border);
    background: var(--bg-elevated);
    color: var(--text-faint);
    font-size: 0.72em;
    flex-wrap: wrap;
  }

  .chip {
    background: var(--bg-raised);
    border-radius: 5px;
    padding: 1px 7px;
    white-space: nowrap;
  }

  .chip.selection {
    color: var(--accent);
    background: var(--accent-soft);
  }
</style>
