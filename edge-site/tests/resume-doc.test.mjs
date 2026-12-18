import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {readLegacyWord} from "../../students/static/students/resume-doc.mjs";

// Synthetic resume exported through LibreOffice Writer's “MS Word 97” filter.
// It contains a Kazakh name, a skill list, a named hyperlink and a two-cell table.
const fixture = readFileSync(new URL("./fixtures/resume-word97.doc", import.meta.url));

test("reads DOC body, hyperlink caption and table cells in reading order", () => {
  const paragraphs = readLegacyWord(fixture);
  assert.deepEqual(paragraphs.map(row => row.text), [
    "Амина Сейітқызы", "Навыки: Python, SQL, дизайн интерфейсов.",
    "Связаться: Мой Telegram", "Проект", "JavaScript",
  ]);
  const [link] = paragraphs[2].links;
  assert.equal(link.url, "https://t.me/amina_resume");
  assert.equal(paragraphs[2].text.slice(link.start, link.end), "Мой Telegram");
});

test("DOC import reports unreadable files and password protection", () => {
  assert.throws(() => readLegacyWord(new Uint8Array()), /DOC/);
  assert.throws(() => readLegacyWord(fixture.subarray(0, 700)), /прочитать/);
  const marked = Buffer.from(fixture);
  const header = marked.indexOf(Buffer.from([0xec, 0xa5, 1, 1]));
  assert.ok(header >= 0);
  marked.writeUInt16LE(marked.readUInt16LE(header + 10) | 0x100, header + 10);
  assert.throws(() => readLegacyWord(marked), /защищён паролем/);
});
