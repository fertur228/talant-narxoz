import {contactValueKey} from "./contact-values.mjs";
import {listedSkillsInStream} from "./resume-skill-lists.mjs";
import {findMatches, makeSkillIndex, profileContact} from "./resume-matches.mjs";

import {bioPassages, extractEntries} from "./resume-entries.mjs";

const maxFile = 10 * 1024 * 1024;
const maxXml = 12 * 1024 * 1024;
const wordNamespaces = new Set([
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "http://purl.oclc.org/ooxml/wordprocessingml/main",
]);
const officeRels = [
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  "http://purl.oclc.org/ooxml/officeDocument/relationships",
];
const wordType = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
const oleSignature = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const badDocx = () => new Error("Не удалось прочитать документ Word. Откройте его в Word и сохраните копию в формате DOCX.");
const tooLarge = () => new Error("В документе слишком много текста для просмотра. Сохраните страницы резюме в отдельный файл.");

function xml(bytes) {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" :
    bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  const text = new TextDecoder(utf16).decode(bytes);
  if (/<!DOCTYPE/i.test(text)) throw badDocx();
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (!doc.documentElement || doc.getElementsByTagNameNS("*", "parsererror").length) throw badDocx();
  return doc;
}

// Inflate only the text parts of the package. Bound actual output as it arrives,
// including archives which omit entry sizes when first writing the local headers.
async function readParts(bytes, names, signal) {
  const {Unzip, UnzipInflate} = await import("../vendor/fflate/0.8.3/fflate.mjs");
  const parts = new Map();
  let expanded = 0, entries = 0;
  const stream = new Unzip(entry => {
    if (++entries > 8192) throw badDocx();
    if (!names.has(entry.name)) return;
    if (entry.originalSize > maxXml - expanded) throw tooLarge();
    const chunks = [];
    let size = 0;
    entry.ondata = (error, chunk, final) => {
      if (error) throw error;
      expanded += chunk.length;
      if (expanded > maxXml) throw tooLarge();
      chunks.push(chunk);
      size += chunk.length;
      if (!final) return;
      if (parts.has(entry.name)) throw badDocx();
      const content = new Uint8Array(size);
      let offset = 0;
      for (const piece of chunks) {
        content.set(piece, offset);
        offset += piece.length;
      }
      parts.set(entry.name, content);
    };
    entry.start();
  });
  stream.register(UnzipInflate);
  try {
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      signal?.throwIfAborted();
      const end = Math.min(bytes.length, offset + 8192);
      stream.push(bytes.subarray(offset, end), end === bytes.length);
      if (offset && offset % (512 * 1024) === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
  } catch (error) {
    if (error?.name === "AbortError" || /[А-Яа-яЁё]/.test(error?.message)) throw error;
    throw badDocx();
  }
  return parts;
}

function relPath(part) {
  const slash = part.lastIndexOf("/") + 1;
  return part.slice(0, slash) + "_rels/" + part.slice(slash) + ".rels";
}

function relationships(parts, part) {
  const relationships = new Map();
  const bytes = parts.get(relPath(part));
  if (!bytes) return relationships;
  for (const rel of xml(bytes).getElementsByTagNameNS("*", "Relationship")) {
    const id = rel.getAttribute("Id"), type = rel.getAttribute("Type"), target = rel.getAttribute("Target");
    if (id && type && target) relationships.set(id, {type, target, external:rel.getAttribute("TargetMode") === "External"});
  }
  return relationships;
}

const relId = el => officeRels.map(ns => el.getAttributeNS(ns, "id")).find(Boolean);
const isWord = el => wordNamespaces.has(el.namespaceURI);
function isOmitted(el) {
  if (isWord(el)) {
    if (el.localName === "del" || el.localName === "moveFrom") return true;
    if (el.localName === "r") {
      const props = el.firstElementChild;
      const vanish = props?.localName === "rPr" && props.getElementsByTagNameNS(el.namespaceURI, "vanish")[0];
      if (vanish && !["0", "false", "off"].includes(vanish.getAttributeNS(el.namespaceURI, "val"))) return true;
    }
  }
  // Word can include the same text box twice, once in each compatibility branch.
  return el.localName === "Fallback" && el.previousElementSibling?.localName === "Choice" &&
    Boolean(el.previousElementSibling.getElementsByTagNameNS("*", "t").length);
}

function fieldLink(instruction) {
  const field = /^\s*HYPERLINK\s+(?:"([^"]+)"|([^\s\\]+))/i.exec(instruction || "");
  return field && (field[1] || field[2]);
}

function readParagraph(p, rels) {
  const ns = p.namespaceURI;
  const props = p.getElementsByTagNameNS(ns, "pPr")[0];
  const style = props?.getElementsByTagNameNS(ns, "pStyle")[0]?.getAttributeNS(ns, "val") || "";
  const paragraph = {text:"", links:[], heading:/^(heading|title|заголовок)/i.test(style)};
  const walker = p.ownerDocument.createTreeWalker(p, NodeFilter.SHOW_ELEMENT, {
    acceptNode(el) {
      if ((isWord(el) && el.localName === "p") || isOmitted(el)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  let instruction = "", fieldTarget = "", allBold = true;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!isWord(node)) continue;
    if (node.localName === "fldChar") {
      const kind = node.getAttributeNS(ns, "fldCharType");
      fieldTarget = kind === "separate" ? fieldLink(instruction) : "";
      instruction = "";
      continue;
    }
    if (node.localName === "instrText") { instruction += node.textContent; continue; }
    let value;
    switch (node.localName) {
      case "t": value = node.textContent; break;
      case "tab": value = "\t"; break;
      case "br": case "cr": value = "\n"; break;
      case "noBreakHyphen": value = "‑"; break;
      default: continue;
    }
    if (!value) continue;
    if (allBold && value.trim()) {
      let run = node.parentElement;
      while (run && run !== p && run.localName !== "r") run = run.parentElement;
      const bold = run?.firstElementChild?.localName === "rPr" &&
        run.firstElementChild.getElementsByTagNameNS(ns, "b")[0];
      if (!bold || ["0", "false", "off"].includes(bold.getAttributeNS(ns, "val"))) allBold = false;
    }
    let url = fieldTarget;
    for (let parent = node.parentElement; parent && parent !== p; parent = parent.parentElement) {
      if (parent.namespaceURI !== ns) continue;
      if (parent.localName === "hyperlink") {
        const rel = rels.get(relId(parent));
        if (rel?.external && rel.type.endsWith("/hyperlink")) url = rel.target;
        break;
      }
      if (parent.localName === "fldSimple") { url = fieldLink(parent.getAttributeNS(ns, "instr")); break; }
    }
    const start = paragraph.text.length;
    paragraph.text += value;
    if (url) {
      const last = paragraph.links[paragraph.links.length - 1];
      if (last?.url === url && last.end === start) last.end += value.length;
      else paragraph.links.push({start, end:paragraph.text.length, url});
    }
  }
  paragraph.strong = allBold && Boolean(paragraph.text.trim());
  return paragraph;
}

function paragraphs(doc, rels) {
  const ns = doc.documentElement.namespaceURI;
  const walker = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_ELEMENT, {
    acceptNode(el) {
      if (isOmitted(el)) return NodeFilter.FILTER_REJECT;
      return el.namespaceURI === ns && el.localName === "p" ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    }
  });
  const result = [];
  for (let p = walker.nextNode(); p; p = walker.nextNode()) {
    const paragraph = readParagraph(p, rels);
    result.push(paragraph);
  }
  return result;
}

async function readDocx(bytes, signal) {
  const typesPath = "[Content_Types].xml";
  const types = (await readParts(bytes, new Set([typesPath]), signal)).get(typesPath);
  if (!types) throw badDocx();
  const wanted = new Set(), headerFooter = new Set();
  let main;
  for (const part of xml(types).getElementsByTagNameNS("*", "Override")) {
    const type = part.getAttribute("ContentType");
    const path = (part.getAttribute("PartName") || "").replace(/^\//, "");
    if (type === wordType + "document.main+xml") main = path;
    else if (type === wordType + "header+xml" || type === wordType + "footer+xml") headerFooter.add(path);
    else continue;
    wanted.add(path);
    wanted.add(relPath(path));
  }
  if (!main) throw badDocx();
  const parts = await readParts(bytes, wanted, signal);
  if (!parts.has(main)) throw badDocx();
  const doc = xml(parts.get(main));
  const ns = doc.documentElement.namespaceURI;
  if (!wordNamespaces.has(ns) || doc.documentElement.localName !== "document") throw badDocx();
  const rels = relationships(parts, main);
  function referenced(kind) {
    const result = [], seen = new Set();
    for (const reference of doc.getElementsByTagNameNS(ns, kind + "Reference")) {
      const rel = rels.get(relId(reference));
      if (!rel || rel.external || !rel.type.endsWith("/" + kind)) continue;
      const base = "https://docx.invalid/";
      const target = new URL(rel.target, base + main);
      const path = target.pathname.slice(1);
      if (target.origin !== "https://docx.invalid" || seen.has(path) || !headerFooter.has(path) || !parts.has(path)) continue;
      seen.add(path);
      result.push(...paragraphs(xml(parts.get(path)), relationships(parts, path)));
    }
    return result;
  }
  return [...referenced("header"), ...paragraphs(doc, rels), ...referenced("footer")];
}

// A Shift+Enter line break often separates entries in an otherwise single
// Word paragraph. Slice links into the same coordinate system as the new line.
function* wordLines(blocks) {
  let afterBlank = false;
  for (const block of blocks) {
    let offset = 0;
    for (const text of block.text.split(/\r\n|\n|\r/u)) {
      const end = offset + text.length;
      const links = (block.links || []).filter(link => link.start < end && link.end > offset)
        .map(link => ({url:link.url,start:Math.max(link.start - offset,0),end:Math.min(link.end,end) - offset}));
      if (!text.trim()) afterBlank = true;
      else {
        yield {...block, text, links, breakBefore:afterBlank};
        afterBlank = false;
      }
      offset = end + (block.text.slice(end,end+2) === "\r\n" ? 2 : 1);
    }
  }
}

export function wordPreview(blocks, dictionary, {signal, onProgress} = {}) {
  const index = makeSkillIndex(dictionary);
  const unique = new Map(), pages = [], lines = [];
  let current = [], characters = 0;
  function flush() {
    pages.push({number:pages.length + 1, width:1, height:1, marks:[], paragraphs:current});
    current = [];
    characters = 0;
  }
  function markHit(line, hit) {
    const {kind, field, label, value} = hit;
    const key = JSON.stringify([kind, field, contactValueKey(field, value)]);
    if (!unique.has(key)) unique.set(key, {id:"match-" + (unique.size + 1), kind, field, label, value, ...(hit.listed && {listed:true})});
    line.marks.push({start:hit.start, end:hit.end, id:unique.get(key).id});
  }
  for (const block of wordLines(blocks)) {
    signal?.throwIfAborted();
    const {text} = block;
    if (!text.trim()) continue;
    if (current.length && (characters + text.length > 3500 || current.length >= 36)) flush();
    const links = [];
    for (const link of block.links || []) {
      const contact = profileContact(link.url);
      if (contact && link.start >= 0 && link.end <= text.length && link.start < link.end) {
        links.push({...contact, start:link.start, end:link.end});
      }
    }
    // A hyperlink's visible caption can itself contain a matching word or URL.
    // Keep the actual destination and one interactive mark for that span.
    const hits = [...links, ...findMatches(text, index)].sort((a, b) => a.start - b.start || b.end - a.end);
    const line = {text, marks:[], heading:Boolean(block.heading), strong:block.strong, breakBefore:block.breakBefore,
      urls:block.links.map(link => link.url), knownHits:hits, skills:hits.filter(hit => hit.kind === "skill").map(hit => hit.value)};
    for (const hit of hits) {
      if (line.marks.length && hit.start < line.marks.at(-1).end) continue;
      markHit(line, hit);
    }
    current.push(line);
    lines.push(line);
    characters += text.length;
  }
  if (current.length || !pages.length) flush();
  onProgress?.(pages.length, pages.length);
  listedSkillsInStream(lines, (line, hit) => {
    line.skills.push(hit.value);
    markHit(line, hit);
  });
  for (const line of lines) {
    line.marks.sort((a, b) => a.start - b.start);
    delete line.knownHits;
  }
  const entries = extractEntries([lines]);
  const sourceLines = lines.slice(0, 2000).map(({text, urls, skills, entryId}) => ({text, urls, skills, entryId}));
  // Keep the preview lightweight; the range picker also needs links and skills.
  for (const line of lines) {
    delete line.urls; delete line.skills; delete line.strong; delete line.breakBefore;
  }
  return {format:"word", pages, entries, passages:bioPassages([lines], entries), sourceLines, sourceTruncated:lines.length > sourceLines.length,
    items:[...unique.values()], hasText:pages[0].paragraphs.length > 0, destroy() {}};
}

export async function openWordResume(file, dictionary, options = {}) {
  const {signal} = options;
  signal?.throwIfAborted();
  if (!(file instanceof Blob) || !file.size) throw new Error("Выберите непустой документ Word.");
  if (file.size > maxFile) throw new Error("Размер документа превышает 10 МБ. Выберите файл меньшего размера.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal?.throwIfAborted();
  let blocks;
  if (oleSignature.every((byte, index) => bytes[index] === byte)) {
    const {readLegacyWord} = await import("./resume-doc.mjs");
    blocks = await readLegacyWord(bytes, {signal});
  } else if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    blocks = await readDocx(bytes, signal);
  } else {
    throw badDocx();
  }
  signal?.throwIfAborted();
  return wordPreview(blocks, dictionary, options);
}
