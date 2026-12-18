import { PDFDocument } from "npm:pdf-lib@1.17.1";
import { imageSize } from "npm:image-size@2.0.2";

export const MAX_BYTES = 10 * 1024 * 1024;
const imageTypes: Record<string, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};
const text = new TextDecoder("latin1");

export async function validate(
  bytes: Uint8Array,
  name: string,
  kind: string,
): Promise<string> {
  if (!bytes.length || bytes.length > MAX_BYTES) {
    throw new Error("Выберите непустой файл до 10 МБ.");
  }
  const ext = name.split(".").pop()?.toLowerCase();
  if (ext === "pdf" && kind === "portfolio") {
    if (
      text.decode(bytes.subarray(0, 5)) !== "%PDF-" ||
      !text.decode(bytes.subarray(-1024)).includes("%%EOF")
    ) {
      throw new Error("Не удалось прочитать PDF. Проверьте файл.");
    }
    try {
      const pdf = await PDFDocument.load(bytes, {
        ignoreEncryption: true,
        updateMetadata: false,
        throwOnInvalidObject: true,
      });
      if (!pdf.isEncrypted && !pdf.getPageCount()) throw new Error();
    } catch {
      throw new Error("Не удалось прочитать PDF. Проверьте файл.");
    }
    return "application/pdf";
  }
  try {
    const { width, height, type } = imageSize(bytes);
    if (
      !type || !imageTypes[type] || type !== (ext === "jpeg" ? "jpg" : ext) ||
      !width || !height || width * height > 50000000
    ) {
      throw new Error();
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (type === "jpg" && (bytes.at(-2) !== 255 || bytes.at(-1) !== 217)) {
      throw new Error();
    }
    if (type === "png" && text.decode(bytes.subarray(-8, -4)) !== "IEND") {
      throw new Error();
    }
    if (type === "webp" && view.getUint32(4, true) + 8 !== bytes.length) {
      throw new Error();
    }
    return imageTypes[type];
  } catch {
    throw new Error(
      kind === "portfolio"
        ? "Выберите исправный файл JPEG, PNG, WebP или PDF."
        : "Выберите изображение JPEG, PNG или WebP.",
    );
  }
}
