/* PDF → images helpers.
   Rust renders each page to PNG; this file turns the page into the chosen
   format with the same quality/size search as the original Python tool and
   prepares the base64 payloads the save commands expect. */

export type PdfFormat = "JPEG" | "WEBP" | "PNG";

export const PDF_EXT: Record<PdfFormat, string> = {
  JPEG: "jpg",
  WEBP: "webp",
  PNG: "png",
};

export const PDF_MIME: Record<PdfFormat, string> = {
  JPEG: "image/jpeg",
  WEBP: "image/webp",
  PNG: "image/png",
};

/** Page file names: 001.jpg … 010.jpg (the width follows the page count). */
export function pageNames(count: number, format: PdfFormat): string[] {
  const width = Math.max(3, String(count).length);
  const ext = PDF_EXT[format];
  return Array.from({ length: count }, (_, index) => `${String(index + 1).padStart(width, "0")}.${ext}`);
}

/** File name without its folder and last extension. */
export function pdfStem(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return stem.trim() || "pdf";
}

/** File name with its extension, for messages. */
export function pdfFileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** Folder that contains a rendered page file. */
export function parentDir(path: string): string {
  return path.replace(/[\\/][^\\/]+$/, "");
}

export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(out);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function drawResized(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("تعذر تجهيز الصورة");
  // White background so transparent PDF areas stay white in JPEG.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function encodeCanvas(
  canvas: HTMLCanvasElement,
  format: PdfFormat,
  quality: number,
): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, PDF_MIME[format], quality / 100),
  );
  if (!blob) throw new Error("تعذر ترميز الصورة");
  return new Uint8Array(await blob.arrayBuffer());
}

/** Encoded image bytes plus the final pixel size after any downscaling. */
export interface EncodedPage {
  bytes: Uint8Array;
  width: number;
  height: number;
}

/** Encodes one rendered page, lowering quality first then size until it fits. */
export async function encodePageWithSize(
  bitmap: ImageBitmap,
  format: PdfFormat,
  quality: number,
  maxBytes: number,
): Promise<EncodedPage> {
  let canvas = drawResized(bitmap, bitmap.width, bitmap.height);
  let data = await encodeCanvas(canvas, format, quality);
  let done = false;
  while (!done && maxBytes > 0 && data.length > maxBytes) {
    if (format !== "PNG") {
      // Binary search the highest quality that still fits.
      let lo = 35;
      let hi = quality - 1;
      let best: Uint8Array | null = null;
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        const trial = await encodeCanvas(canvas, format, mid);
        if (trial.length <= maxBytes) {
          best = trial;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (best) {
        data = best;
        done = true;
        break;
      }
    }
    if (Math.min(canvas.width, canvas.height) <= 100) break;
    const factor = Math.max(0.5, Math.min(0.9, Math.sqrt(maxBytes / data.length)));
    const nextWidth = Math.max(1, Math.round(canvas.width * factor));
    const nextHeight = Math.max(1, Math.round(canvas.height * factor));
    canvas = drawResized(canvas, nextWidth, nextHeight);
    data = await encodeCanvas(canvas, format, Math.min(quality, 70));
  }
  return { bytes: data, width: canvas.width, height: canvas.height };
}

export async function encodePage(
  bitmap: ImageBitmap,
  format: PdfFormat,
  quality: number,
  maxBytes: number,
): Promise<Uint8Array> {
  return (await encodePageWithSize(bitmap, format, quality, maxBytes)).bytes;
}

// ---------------------------------------------------------------------------
// Images → one PDF (built in-house: JPEG pages with DCTDecode, no library)
// ---------------------------------------------------------------------------

export interface PdfImagePage {
  /** JPEG bytes. */
  jpeg: Uint8Array;
  width: number;
  height: number;
}

export interface ImagePdfOptions {
  pageSize: "a4" | "image";
  orientation: "auto" | "portrait" | "landscape";
  /** White border in points (around an image page or inside an A4 page). */
  margin: number;
  /** Points per image pixel when the page follows the image size. */
  scale?: number;
}

const A4_WIDTH_PT = 595.28;
const A4_HEIGHT_PT = 841.89;

/** Millimetres to PDF points. */
export function mmToPt(mm: number): number {
  return (mm * 72) / 25.4;
}

function formatNumber(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function imagePlacement(page: PdfImagePage, options: ImagePdfOptions, margin: number, scale: number) {
  const naturalWidth = Math.max(1, page.width) * scale;
  const naturalHeight = Math.max(1, page.height) * scale;
  if (options.pageSize === "image") {
    return {
      pageWidth: naturalWidth + margin * 2,
      pageHeight: naturalHeight + margin * 2,
      x: margin,
      y: margin,
      width: naturalWidth,
      height: naturalHeight,
    };
  }
  let pageWidth = A4_WIDTH_PT;
  let pageHeight = A4_HEIGHT_PT;
  const landscape =
    options.orientation === "landscape" ||
    (options.orientation === "auto" && page.width > page.height);
  if (landscape) [pageWidth, pageHeight] = [pageHeight, pageWidth];
  const boxWidth = Math.max(1, pageWidth - margin * 2);
  const boxHeight = Math.max(1, pageHeight - margin * 2);
  const fit = Math.min(boxWidth / naturalWidth, boxHeight / naturalHeight);
  const width = naturalWidth * fit;
  const height = naturalHeight * fit;
  return {
    pageWidth,
    pageHeight,
    x: (pageWidth - width) / 2,
    y: (pageHeight - height) / 2,
    width,
    height,
  };
}

/**
 * Builds a multi-page PDF where every page holds one JPEG image.
 * Pages are 1:1 with the images; no compression library is needed because
 * JPEG data is stored as-is with the DCTDecode filter.
 */
export function buildImagePdf(pages: PdfImagePage[], options: ImagePdfOptions): Uint8Array {
  if (!pages.length) throw new Error("لا توجد صور");
  const scale = options.scale && options.scale > 0 ? options.scale : 0.75;
  const margin = Math.max(0, options.margin);
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let length = 0;
  const push = (part: Uint8Array | string) => {
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const offsets: number[] = [];
  const startObject = (id: number) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
  };

  const pageCount = pages.length;
  const kids = pages.map((_, index) => `${3 + index * 3} 0 R`).join(" ");

  push("%PDF-1.4\n");
  // Binary marker so tools treat the file as binary.
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  startObject(1);
  push("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  startObject(2);
  push(`<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>\nendobj\n`);

  for (let index = 0; index < pageCount; index += 1) {
    const page = pages[index];
    const placed = imagePlacement(page, options, margin, scale);
    const content = `q ${formatNumber(placed.width)} 0 0 ${formatNumber(placed.height)} ${formatNumber(
      placed.x,
    )} ${formatNumber(placed.y)} cm /Im0 Do Q\n`;
    const contentBytes = encoder.encode(content);
    const pageId = 3 + index * 3;
    const contentId = pageId + 1;
    const imageId = pageId + 2;

    startObject(pageId);
    push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${formatNumber(placed.pageWidth)} ${formatNumber(
        placed.pageHeight,
      )}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );
    startObject(contentId);
    push(`<< /Length ${contentBytes.length} >>\nstream\n`);
    push(contentBytes);
    push("endstream\nendobj\n");
    startObject(imageId);
    push(
      `<< /Type /XObject /Subtype /Image /Width ${Math.max(1, Math.round(page.width))} /Height ${Math.max(
        1,
        Math.round(page.height),
      )} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${
        page.jpeg.length
      } >>\nstream\n`,
    );
    push(page.jpeg);
    push("\nendstream\nendobj\n");
  }

  const objectCount = 2 + pageCount * 3;
  const xrefOffset = length;
  let xref = `xref\n0 ${objectCount + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= objectCount; id += 1) {
    xref += `${String(offsets[id] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  push(xref);
  push(
    `trailer\n<< /Size ${objectCount + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );

  const out = new Uint8Array(length);
  let cursor = 0;
  for (const part of chunks) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}
