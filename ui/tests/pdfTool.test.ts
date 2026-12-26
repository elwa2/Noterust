import test from "node:test";
import assert from "node:assert/strict";
import {
  base64ToBytes,
  buildImagePdf,
  bytesToBase64,
  mmToPt,
  pageNames,
  parentDir,
  pdfStem,
} from "../src/lib/pdfTool.ts";

test("page names follow the page count width", () => {
  assert.deepEqual(pageNames(2, "JPEG"), ["001.jpg", "002.jpg"]);
  assert.deepEqual(pageNames(3, "WEBP"), ["001.webp", "002.webp", "003.webp"]);
  const many = pageNames(1200, "PNG");
  assert.equal(many[0], "0001.png");
  assert.equal(many[1199], "1200.png");
});

test("stem and folder come from Windows or Unix paths", () => {
  assert.equal(pdfStem("C:\\Users\\O_o\\Desktop\\pdf_to_zip (1).pyw"), "pdf_to_zip (1)");
  assert.equal(pdfStem("/home/me/Book.Final.pdf"), "Book.Final");
  assert.equal(pdfStem(".pdf"), ".pdf");
  assert.equal(parentDir("C:\\Temp\\noterust-pdf\\render-1\\page-000001.png"), "C:\\Temp\\noterust-pdf\\render-1");
  assert.equal(parentDir("/tmp/render-1/page-000001.png"), "/tmp/render-1");
});

test("base64 helpers round trip binary data", () => {
  const bytes = new Uint8Array(70000);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = i % 256;
  const encoded = bytesToBase64(bytes);
  assert.deepEqual(base64ToBytes(encoded), bytes);
});

test("image PDF keeps one page per image with valid offsets", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const pdf = buildImagePdf(
    [
      { jpeg, width: 400, height: 200 },
      { jpeg, width: 300, height: 500 },
    ],
    { pageSize: "a4", orientation: "auto", margin: mmToPt(10) },
  );
  const text = Buffer.from(pdf).toString("latin1");
  assert.ok(text.startsWith("%PDF-1.4"));
  assert.ok(text.includes("/Count 2"));
  // Auto orientation: the wide image gets a landscape page, the tall one portrait.
  assert.ok(text.includes("/MediaBox [0 0 841.89 595.28]"));
  assert.ok(text.includes("/MediaBox [0 0 595.28 841.89]"));
  assert.ok(text.endsWith("%%EOF\n"));
  const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(text)![1]);
  assert.ok(text.startsWith("xref", startxref));
  const offsets = [...text.slice(startxref).matchAll(/^(\d{10}) 00000 n /gm)].map((m) => Number(m[1]));
  assert.equal(offsets.length, 8);
  offsets.forEach((offset, index) => {
    assert.ok(text.startsWith(`${index + 1} 0 obj`, offset));
  });
});

test("image PDF page can follow the image size and a fixed orientation", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const free = Buffer.from(
    buildImagePdf([{ jpeg, width: 400, height: 200 }], {
      pageSize: "image",
      orientation: "auto",
      margin: 0,
      scale: 0.75,
    }),
  ).toString("latin1");
  assert.ok(free.includes("/MediaBox [0 0 300 150]"));
  const forced = Buffer.from(
    buildImagePdf([{ jpeg, width: 400, height: 200 }], {
      pageSize: "a4",
      orientation: "portrait",
      margin: 0,
    }),
  ).toString("latin1");
  assert.ok(forced.includes("/MediaBox [0 0 595.28 841.89]"));
  assert.throws(() => buildImagePdf([], { pageSize: "a4", orientation: "auto", margin: 0 }));
});
