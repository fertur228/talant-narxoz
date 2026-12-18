import { MAX_BYTES, validate } from "./validate.ts";
import { PDFDocument } from "npm:pdf-lib@1.17.1";
function check(condition: unknown) {
  if (!condition) throw new Error("Ошибка проверки");
}
async function rejects(f: () => Promise<unknown>) {
  try {
    await f();
  } catch {
    return;
  }
  throw new Error("Ожидался отказ");
}
Deno.test("valid PDF only for portfolio; renamed, truncated, oversized files rejected", async () => {
  const document = await PDFDocument.create();
  document.addPage();
  const bytes = await document.save();
  check(
    await validate(bytes, "сертификат.PDF", "portfolio") === "application/pdf",
  );
  await rejects(() => validate(bytes, "сертификат.pdf", "avatar"));
  await rejects(() => validate(bytes, "сертификат.pdf", "avatar_original"));
  await rejects(() => validate(bytes, "фото.png", "portfolio"));
  await rejects(() => validate(bytes.slice(0, 40), "часть.pdf", "portfolio"));
  await rejects(() =>
    validate(new Uint8Array(MAX_BYTES + 1), "large.pdf", "portfolio")
  );
});
Deno.test("PNG signature, dimensions and matching extension", async () => {
  const png = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGEkAAAAASUVORK5CYII=",
    ),
    (v) => v.charCodeAt(0),
  );
  check(await validate(png, "логотип.png", "logo") === "image/png");
  check(await validate(png, "портрет.png", "avatar_original") === "image/png");
  await rejects(() => validate(png, "file.webp", "logo"));
  await rejects(() => validate(png.slice(0, 32), "file.png", "avatar"));
});
