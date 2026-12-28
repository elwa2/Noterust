/* Image resize / convert helpers.
   Sizing math is pure so it can be tested without a DOM.
   Encoding happens on a canvas in ImageTool.svelte. */

export type ImageOutputFormat = "webp" | "jpeg" | "png" | "keep";
export type ResizeMode = "original" | "proportional" | "exact";
/** Which dimension drives proportional resizing. */
export type RatioBasis = "width" | "height" | "longest";

export interface ResizeOptions {
  mode: ResizeMode;
  /** Proportional mode: the target value in pixels. */
  basis: RatioBasis;
  ratioValue: number;
  /** Proportional mode: do not enlarge images smaller than the target. */
  noUpscale: boolean;
  /** Exact mode: independent width and height. */
  exactWidth: number;
  exactHeight: number;
}

export const RESIZE_DEFAULTS: ResizeOptions = {
  mode: "proportional",
  basis: "longest",
  ratioValue: 1920,
  noUpscale: true,
  exactWidth: 1200,
  exactHeight: 1200,
};

export interface Size {
  width: number;
  height: number;
}

function atLeastOne(value: number): number {
  return Math.max(1, Math.round(value));
}

/**
 * Final pixel size for one image.
 * - `proportional` keeps the aspect ratio and scales from width, height or the
 *   longest side, so the other side follows the same ratio.
 * - `exact` uses the given width and height independently.
 */
export function targetSize(width: number, height: number, options: ResizeOptions): Size {
  const sourceWidth = Math.max(1, Math.round(width || 1));
  const sourceHeight = Math.max(1, Math.round(height || 1));
  if (options.mode === "original") {
    return { width: sourceWidth, height: sourceHeight };
  }
  if (options.mode === "exact") {
    return {
      width: atLeastOne(Number(options.exactWidth) || sourceWidth),
      height: atLeastOne(Number(options.exactHeight) || sourceHeight),
    };
  }
  const value = Number(options.ratioValue);
  if (!Number.isFinite(value) || value <= 0) {
    return { width: sourceWidth, height: sourceHeight };
  }
  const reference =
    options.basis === "width"
      ? sourceWidth
      : options.basis === "height"
        ? sourceHeight
        : Math.max(sourceWidth, sourceHeight);
  let scale = value / reference;
  if (options.noUpscale) scale = Math.min(1, scale);
  return {
    width: atLeastOne(sourceWidth * scale),
    height: atLeastOne(sourceHeight * scale),
  };
}

export const OUTPUT_MIME: Record<Exclude<ImageOutputFormat, "keep">, string> = {
  webp: "image/webp",
  jpeg: "image/jpeg",
  png: "image/png",
};

const OUTPUT_EXT: Record<Exclude<ImageOutputFormat, "keep">, string> = {
  webp: "webp",
  jpeg: "jpg",
  png: "png",
};

export function extensionOf(path: string): string {
  const name = fileNameOf(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** File name without folder and with the last extension removed. */
export function imageStem(path: string): string {
  const name = fileNameOf(path);
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return stem.trim() || "image";
}

/** File name with its extension. */
export function fileNameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** Folder part of a `/` separated relative path ("" when at the root). */
export function relativeDir(relative: string): string {
  const index = relative.lastIndexOf("/");
  return index > 0 ? relative.slice(0, index) : "";
}

/** Extension and MIME chosen for the output, given the source path. */
export function outputType(sourcePath: string, format: ImageOutputFormat): { ext: string; mime: string } {
  if (format !== "keep") {
    return { ext: OUTPUT_EXT[format], mime: OUTPUT_MIME[format] };
  }
  const ext = extensionOf(sourcePath);
  if (ext === "jpg" || ext === "jpeg") return { ext: "jpg", mime: "image/jpeg" };
  if (ext === "webp") return { ext: "webp", mime: "image/webp" };
  // PNG, BMP and GIF are re-encoded as PNG (canvas cannot write GIF/BMP).
  return { ext: "png", mime: "image/png" };
}

/** Human readable byte size. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
