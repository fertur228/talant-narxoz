// Read the visible text stories of Word 97–2003. The formats are specified by
// Microsoft in [MS-CFB] 2.2–2.6 and [MS-DOC] 2.4.1 (Retrieving Text).
// Only root document streams are opened. Pictures, macros and embedded files
// are never decoded, and hyperlink targets are returned as inert strings.
const maxFileBytes = 10 * 1024 * 1024;
const maxCharacters = 1000000;
const end = 0xfffffffe;
const free = 0xffffffff;
const unicode = new TextDecoder("utf-16le", {ignoreBOM: true});
const ansi = new TextDecoder("windows-1252");
const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const invalid = () => new Error("Не удалось прочитать DOC. Откройте документ в Word и сохраните копию в DOCX.");
function check(condition) {
  if (!condition) throw invalid();
}

// Sector references and sizes in the directory are untrusted. Bound all reads
// by the actual file, and track visited sectors in each allocation-table chain.
function rootStreams(bytes) {
  const header = view(bytes);
  check(bytes.length >= 512 && header.getUint32(0) === 0xd0cf11e0 && header.getUint32(4) === 0xa1b11ae1);
  const version = header.getUint16(26, true);
  const shift = header.getUint16(30, true);
  check(header.getUint16(28, true) === 0xfffe && ((version === 3 && shift === 9) || (version === 4 && shift === 12)));
  check(header.getUint16(32, true) === 6 && header.getUint32(56, true) === 4096);
  const size = 2 ** shift;
  const sectors = bytes.length / size - 1;
  check(Number.isInteger(sectors) && sectors >= 2);
  function sector(id) {
    check(id < sectors);
    return bytes.subarray((id + 1) * size, (id + 2) * size);
  }
  const fat = [];
  const expectedFats = header.getUint32(44, true);
  check(expectedFats > 0 && expectedFats <= sectors);
  function addFats(block, start, limit) {
    for (let at = start; at < limit && fat.length < expectedFats; at += 4) {
      const id = block.getUint32(at, true);
      if (id === free) break;
      fat.push(view(sector(id)));
    }
  }
  addFats(header, 76, 512);
  let nextDifat = header.getUint32(68, true);
  const difats = new Set();
  while (fat.length < expectedFats) {
    check(!difats.has(nextDifat));
    difats.add(nextDifat);
    const block = view(sector(nextDifat));
    addFats(block, 0, size - 4);
    nextDifat = block.getUint32(size - 4, true);
  }
  function nextSector(id) {
    const block = fat[Math.floor(id * 4 / size)];
    check(block);
    return block.getUint32(id * 4 % size, true);
  }
  function readChain(first, chunkSize, chunk, successor, length) {
    if (length === 0) return new Uint8Array();
    check(length === undefined || length <= bytes.length);
    const chunks = [];
    const seen = new Set();
    for (let id = first; id !== end; id = successor(id)) {
      check(!seen.has(id) && chunks.length * chunkSize < (length ?? bytes.length));
      seen.add(id);
      chunks.push(chunk(id));
    }
    const total = chunks.length * chunkSize;
    check(length === undefined || total >= length);
    const result = new Uint8Array(length ?? total);
    for (const [index, part] of chunks.entries()) {
      const offset = index * chunkSize;
      result.set(part.subarray(0, result.length - offset), offset);
    }
    return result;
  }
  const regular = (first, length) => readChain(first, size, sector, nextSector, length);
  const directory = regular(header.getUint32(48, true));
  const entries = view(directory);
  check(directory.length >= 128 && directory[66] === 5);
  function streamSize(offset) {
    if (version === 4) check(entries.getUint32(offset + 124, true) === 0);
    return entries.getUint32(offset + 120, true);
  }
  // Traverse the root's sibling tree only. Substorages can contain unrelated
  // documents with streams of the same names.
  const names = new Map(), seen = new Set();
  const pending = [entries.getUint32(76, true)];
  while (pending.length) {
    const id = pending.pop();
    if (id === free) continue;
    const offset = id * 128;
    check(offset + 128 <= directory.length && !seen.has(id));
    seen.add(id);
    pending.push(entries.getUint32(offset + 68, true), entries.getUint32(offset + 72, true));
    if (directory[offset + 66] !== 2) continue;
    const length = entries.getUint16(offset + 64, true);
    check(length >= 2 && length <= 64 && length % 2 === 0);
    const name = unicode.decode(directory.subarray(offset, offset + length - 2));
    names.set(name.toLowerCase(), offset);
  }
  let miniStream, miniFat;
  return name => {
    const offset = names.get(name.toLowerCase());
    if (offset === undefined) return null;
    const first = entries.getUint32(offset + 116, true), length = streamSize(offset);
    if (length >= 4096) return regular(first, length);
    miniStream ??= regular(entries.getUint32(116, true), streamSize(0));
    miniFat ??= view(regular(header.getUint32(60, true), size * header.getUint32(64, true)));
    return readChain(first, 64, id => {
      check((id + 1) * 64 <= miniStream.length);
      return miniStream.subarray(id * 64, (id + 1) * 64);
    }, id => {
      check((id + 1) * 4 <= miniFat.byteLength);
      return miniFat.getUint32(id * 4, true);
    }, length);
  };
}

// The FIB describes the text story lengths and points to the piece table in
// 0Table or 1Table. Do not scan the binary file for strings: obsolete edits,
// reviewer comments and metadata can remain in the surrounding bytes.
function readStories(word, stream) {
  const fib = view(word);
  check(word.length >= 34 && fib.getUint16(0, true) === 0xa5ec);
  if (fib.getUint16(2, true) < 0x00c1) {
    throw new Error("Этот DOC создан в старой версии Word. Сохраните его в формате DOCX и выберите снова.");
  }
  const flags = fib.getUint16(10, true);
  if (flags & 0x8100) throw new Error("DOC защищён паролем. Выберите копию без пароля.");
  const table = stream(flags & 0x0200 ? "1Table" : "0Table");
  check(table);
  const longCount = 34 + fib.getUint16(32, true) * 2;
  check(longCount + 2 <= word.length);
  const count = fib.getUint16(longCount, true);
  const pairs = longCount + 2 + count * 4;
  check(count >= 11 && pairs + 2 + 34 * 8 <= word.length && fib.getUint16(pairs, true) >= 34);
  const clxOffset = fib.getUint32(pairs + 2 + 33 * 8, true);
  const clxLength = fib.getUint32(pairs + 6 + 33 * 8, true);
  check(clxOffset + clxLength <= table.length);
  const clx = view(table.subarray(clxOffset, clxOffset + clxLength));
  let pos = 0;
  while (pos + 3 <= clxLength && clx.getUint8(pos) === 1) pos += 3 + clx.getUint16(pos + 1, true);
  check(pos + 5 <= clxLength && clx.getUint8(pos) === 2);
  const length = clx.getUint32(pos + 1, true);
  const pieces = (length - 4) / 12;
  pos += 5;
  check(Number.isInteger(pieces) && pieces >= 0 && pos + length <= clxLength);
  const chars = clx.getUint32(pos + 4 * pieces, true);
  if (chars > maxCharacters) throw new Error("В DOC слишком много текста. Выберите сокращённое резюме.");
  check(clx.getUint32(pos, true) === 0);
  const pcd = pos + 4 * (pieces + 1);
  const decoded = [];
  for (let i = 0; i < pieces; i++) {
    const next = clx.getUint32(pos + 4 * (i + 1), true);
    const n = next - clx.getUint32(pos + 4 * i, true);
    check(next <= chars && n >= 0);
    if (!n) continue;
    const fc = clx.getUint32(pcd + i * 8 + 2, true);
    const compressed = Boolean(fc & 0x40000000);
    const start = (fc & 0x3fffffff) / (compressed ? 2 : 1);
    const stop = start + n * (compressed ? 1 : 2);
    check(Number.isInteger(start) && stop <= word.length);
    decoded.push((compressed ? ansi : unicode).decode(word.subarray(start, stop)));
  }
  const text = decoded.join("");
  const stories = [];
  let cp = 0;
  for (let i = 0; i < 8; i++) {
    const size = fib.getUint32(longCount + 2 + (3 + i) * 4, true);
    check(cp + size <= text.length);
    // Main document, headers/footers, main text boxes, header text boxes.
    if (size && [0, 2, 6, 7].includes(i)) stories.push(text.slice(cp, cp + size));
    cp += size;
  }
  return stories;
}

function paragraphs(text) {
  const result = [];
  let line = {text: "", links: []};
  const stack = [];
  let hidden = 0;
  function finishLine() {
    if (line.text.trim()) result.push(line);
    line = {text: "", links: []};
  }
  for (const [chunk] of text.matchAll(/[\x13-\x15]|[^\x13-\x15]+/g)) {
    if (chunk === "\x13") {
      check(stack.length < 64);
      stack.push({instruction: "", reading: true});
      hidden++;
    } else if (chunk === "\x14") {
      const field = stack.at(-1);
      if (!field?.reading) continue;
      field.reading = false;
      hidden--;
      const target = /^\s*HYPERLINK\s+(?:"([^"]+)"|([^\s\\]+))/i.exec(field.instruction);
      field.url = target?.[1] || target?.[2];
    } else if (chunk === "\x15") {
      if (stack.pop()?.reading) hidden--;
    } else if (hidden) {
      const field = stack.at(-1);
      if (field?.reading) field.instruction += chunk.slice(0, 2048 - field.instruction.length);
    } else {
      const field = stack.findLast(item => item.url);
      const lines = chunk.split(/[\r\n\x07\x0b\x0c]/);
      for (const [index, part] of lines.entries()) {
        if (index) finishLine();
        const visible = part.replace(/[\x00-\x08\x0e-\x1e]/g, "").replaceAll("\x1f", "\u00ad");
        if (visible && field) line.links.push({start: line.text.length, end: line.text.length + visible.length, url: field.url});
        line.text += visible;
      }
    }
  }
  finishLine();
  return result;
}

export function readLegacyWord(buffer, {signal} = {}) {
  signal?.throwIfAborted();
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength > maxFileBytes) throw new Error("Файл больше 10 МБ. Выберите DOC меньшего размера.");
  const stream = rootStreams(bytes);
  const word = stream("WordDocument");
  if (!word) {
    if (stream("EncryptionInfo")) throw new Error("Документ Word защищён паролем. Выберите копию без пароля.");
    throw invalid();
  }
  return readStories(word, stream).flatMap(paragraphs);
}
