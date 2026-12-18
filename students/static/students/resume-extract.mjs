import {contactValueKey} from "./contact-values.mjs";
import {listedSkillsInStream} from "./resume-skill-lists.mjs";
import {findMatches, makeSkillIndex, profileContact} from "./resume-matches.mjs";

import {bioPassages, extractEntries} from "./resume-entries.mjs";

const vendor = new URL("../vendor/pdfjs/6.5.438/", import.meta.url);
const maxBytes = 10 * 1024 * 1024;

const clamp = value => Math.max(0, Math.min(1, value));

function scaledBox(points, viewport) {
  const xs = points.map(([x]) => x / viewport.width);
  const ys = points.map(([,y]) => y / viewport.height);
  const x = clamp(Math.min(...xs)), y = clamp(Math.min(...ys));
  const width = clamp(Math.max(...xs)) - x, height = clamp(Math.max(...ys)) - y;
  return width > 0 && height > 0 ? {x, y, width, height} : null;
}

function runGeometry(item, style, viewport, pdf) {
  const matrix = pdf.Util.transform(viewport.transform, item.transform);
  const size = Math.hypot(matrix[2], matrix[3]);
  let angle = Math.atan2(matrix[1], matrix[0]);
  if (style.vertical) angle += Math.PI / 2;
  return {
    x: matrix[4], y: matrix[5], dx: Math.cos(angle), dy: Math.sin(angle),
    size, length: (style.vertical ? item.height : item.width) * viewport.userUnit,
    ascent: Number.isFinite(style.ascent) ? style.ascent : .82,
    family: style.fontFamily || "sans-serif", text:item.str, rtl:item.dir === "rtl",
  };
}

function gapAfter(prev, next) {
  const x = next.x - prev.x, y = next.y - prev.y;
  // Do not concatenate unrelated rows/columns, or runs at different angles.
  const sameLine = prev.dx * next.dx + prev.dy * next.dy > .96 &&
    Math.abs(x * prev.dy - y * prev.dx) < Math.max(prev.size,next.size) * .4;
  const gap = x * prev.dx + y * prev.dy - prev.length;
  if (!sameLine || gap < -prev.size || gap > prev.size * 2.2) return "\n";
  return gap > prev.size * .13 ? " " : "";
}

function markForRun(run, start, end, viewport, measure) {
  const {dx, dy, x, y, text, size, length, ascent} = run;
  if (length <= 0 || size <= 0) return null;
  measure.font = `${size}px ${run.family}`;
  const full = measure.measureText(text).width;
  function distance(index) {
    if (index <= 0) return 0;
    if (index >= text.length) return length;
    return length * (full ? measure.measureText(text.slice(0,index)).width / full : index / text.length);
  }
  const left = distance(start), right = distance(end);
  const from = run.rtl ? length - right : left;
  const to = run.rtl ? length - left : right;
  const top = ascent * size, bottom = top - size;
  function point(along, up) { return [x + along * dx + up * dy, y + along * dy - up * dx]; }
  return scaledBox([point(from,top),point(from,bottom),point(to,top),point(to,bottom)], viewport);
}

function bounds(boxes) {
  let x = 1, y = 1, right = 0, bottom = 0;
  for (const box of boxes) {
    x = Math.min(x, box.x); y = Math.min(y, box.y);
    right = Math.max(right, box.x + box.width); bottom = Math.max(bottom, box.y + box.height);
  }
  return {x,y,width:right - x,height:bottom - y};
}

function scanText(content, viewport, pdf, index, measure, accept) {
  const lines = [];
  let text = "", runs = [], previous;
  function flush() {
    const matches = findMatches(text, index);
    const lineRuns = runs;
    function markHit(hit, from = 0) {
      while (from < lineRuns.length && lineRuns[from].end <= hit.start) from++;
      for (let i = from; i < lineRuns.length && lineRuns[i].start < hit.end; i++) {
        const run = lineRuns[i];
        const rect = markForRun(run, Math.max(0, hit.start - run.start),
          Math.min(run.text.length, hit.end - run.start), viewport, measure);
        if (rect) accept(hit, rect);
      }
      return from;
    }
    if (text.trim()) {
      const boxes = runs.map(run => markForRun(run, 0, run.text.length, viewport, measure)).filter(Boolean);
      if (boxes.length) {
        // A bullet or superscript may have taller glyph bounds than the words
        // beside it. Use the size of the actual text to identify headings.
        const main = runs.reduce((best, run) => run.text.trim().length > best.text.trim().length ? run : best);
        lines.push({text, box:bounds(boxes), horizontal:Math.abs(main.dy) < .15,
          fontSize:Math.round(main.size * 4) / 4, knownHits:matches, markListedSkill:markHit,
          skills:matches.filter(hit => hit.kind === "skill").map(hit => hit.value), urls:[]});
      }
    }
    let from = 0;
    for (const match of matches) from = markHit(match, from);
    text = ""; runs = []; previous = null;
  }
  for (const item of content.items) {
    if (typeof item.str !== "string") continue;
    if (item.str) {
      const run = runGeometry(item, content.styles[item.fontName] || {}, viewport, pdf);
      const separator = previous ? gapAfter(previous,run) : "";
      if (separator === "\n") flush();
      else if (!/\s$/.test(text) && !/^\s/.test(run.text)) text += separator;
      run.start = text.length;
      text += run.text;
      run.end = text.length;
      runs.push(run);
      previous = run;
    }
    if (item.hasEOL) flush();
  }
  flush();
  return lines;
}

// A real gutter has text on both sides at the same vertical positions. A
// centered heading or an indented list by itself does not make a second column.
function columnSplit(lines) {
  if (lines.length < 5 || !lines.every(line => line.horizontal)) return null;
  let best = null, bestScore = 0;
  for (let cut = .21; cut < .8; cut += .025) {
    let left = 0, right = 0, crosses = 0;
    let leftTop = 1, rightTop = 1, leftBottom = 0, rightBottom = 0;
    for (const {box} of lines) {
      if (box.x + box.width <= cut - .012) {
        left++; leftTop = Math.min(leftTop, box.y); leftBottom = Math.max(leftBottom, box.y + box.height);
      } else if (box.x >= cut + .012) {
        right++; rightTop = Math.min(rightTop, box.y); rightBottom = Math.max(rightBottom, box.y + box.height);
      } else crosses++;
    }
    const overlap = Math.min(leftBottom, rightBottom) - Math.max(leftTop, rightTop);
    const score = Math.min(left, right) * overlap / (1 + crosses);
    if (left >= 2 && right >= 2 && overlap > .025 && crosses <= lines.length * .12 && score > bestScore) {
      best = cut; bestScore = score;
    }
  }
  return best;
}

function appendPageLines(streams, lines, pageNumber) {
  const cut = columnSplit(lines);
  const columns = cut === null ? [lines] : [
    lines.filter(({box}) => box.x < cut), lines.filter(({box}) => box.x >= cut)
  ];
  columns.forEach((column, n) => {
    if (!column.length) return;
    if (column.every(line => line.horizontal)) column.sort((a,b) => a.box.y - b.box.y || a.box.x - b.box.x);
    const heights = column.map(line => line.box.height).sort((a,b) => a-b);
    const median = heights[Math.floor(heights.length / 2)];
    const stream = streams[cut !== null && n === (cut < .5 ? 0 : 1) ? 1 : 0];
    for (const [i, line] of column.entries()) {
      const prev = column[i-1]?.box;
      line.gapBefore = line.horizontal && prev && line.box.y - (prev.y + prev.height) > median * .82;
      line.page = pageNumber;
      stream.push(line);
    }
  });
}

export function prepareEntryStreams(streams) {
  const footers = new Map(), sizeWeights = new Map();
  for (const lines of streams) {
    for (const line of lines) {
      if (!line.horizontal) continue;
      if (line.box.y > .92) {
        const text = line.text.trim().replace(/(?:^|[\s|·–—-])\d+(?:\s*(?:\/|of|из)\s*\d+)?$/iu, " #");
        const key = Math.round(line.box.y * 32) + ":" + text;
        if (!footers.has(key)) footers.set(key, new Set());
        footers.get(key).add(line.page);
        line.footerKey = key;
      }
      sizeWeights.set(line.fontSize, (sizeWeights.get(line.fontSize) || 0) + line.text.trim().length);
    }
  }
  // Weight by text length so a short résumé with several heading styles
  // still uses the size of its running text as the reference.
  const bodySize = [...sizeWeights].sort((a,b) => b[1] - a[1])[0]?.[0] || 0;
  let smallestHeading = Infinity;
  for (const size of sizeWeights.keys()) {
    if (size > bodySize * 1.075) smallestHeading = Math.min(smallestHeading, size);
  }
  return streams.map(lines => lines.filter(line => {
    if (line.footerKey && footers.get(line.footerKey).size > 1) return false;
    if (line.horizontal && line.fontSize > bodySize * 1.075) {
      line.heading = true;
      line.strong = true;
      line.sectionHeading = line.fontSize > bodySize * 1.2 &&
        smallestHeading * 1.1 < line.fontSize;
    }
    return true;
  }));
}

function unionDuplicates(marks) {
  // A clickable URI annotation can coincide with exactly the same printed URL.
  // Prefer the existing text geometry rather than covering it with a second button.
  return marks.filter((mark, i) => !mark.annotation || !marks.some((text, j) =>
    i !== j && !text.annotation && text.id === mark.id &&
    text.x < mark.x + mark.width && mark.x < text.x + text.width &&
    text.y < mark.y + mark.height && mark.y < text.y + text.height));
}

function friendly(error) {
  if (error?.name === "AbortError") return error;
  if (error?.name === "PasswordException") return new Error("PDF защищён паролем. Выберите копию без пароля.");
  if (error?.name === "InvalidPDFException") return new Error("Не удалось прочитать PDF. Заново экспортируйте резюме и выберите файл.");
  return new Error("Не удалось прочитать PDF. Проверьте файл или экспортируйте резюме заново.", {cause:error});
}

// Only inspect sparse pages. Page-sized raster images in scanned PDFs can
// coexist with a small selectable header or page number.
async function hasScanImage(page, pdf, viewport, lines) {
  let characters = 0;
  for (const line of lines) {
    if (line.box.y < .13 || line.box.y > .87) continue;
    characters += line.text.replace(/\s/g, "").length;
    if (characters >= 100) return false;
  }
  const ops = await page.getOperatorList(), types = pdf.OPS;
  const stack = [];
  let area = 1, coverage = 0;
  for (let i = 0; i < ops.fnArray.length; i++) {
    const op = ops.fnArray[i], args = ops.argsArray[i];
    if (op === types.save || op === types.paintFormXObjectBegin) stack.push(area);
    if (op === types.transform || (op === types.paintFormXObjectBegin && args?.[0])) {
      const [a,b,c,d] = op === types.transform ? args : args[0];
      area *= Math.abs(a*d - b*c);
    }
    if (op === types.restore || op === types.paintFormXObjectEnd) area = stack.pop() ?? 1;
    if (op === types.paintImageXObject || op === types.paintInlineImageXObject || op === types.paintImageMaskXObject) {
      // Some scanners store the sheet in several horizontal bitmap strips.
      const fraction = area * viewport.userUnit ** 2 / (viewport.width * viewport.height);
      if (fraction >= .01) coverage += fraction;
      if (coverage >= .16) return true;
    }
  }
  return false;
}

export async function openResume(file, dictionary, {signal, onProgress} = {}) {
  signal?.throwIfAborted();
  if (!(file instanceof Blob) || !file.size) throw new Error("Выберите непустой PDF-файл.");
  if (file.size > maxBytes) throw new Error("Размер PDF превышает 10 МБ. Выберите файл меньшего размера.");
  const header = await file.slice(0, 1024).text();
  if (!header.includes("%PDF-")) throw new Error("Это не PDF. Выберите резюме в формате PDF.");
  const [pdf, data] = await Promise.all([
    import(new URL("pdf.min.mjs", vendor).href), file.arrayBuffer(),
  ]);
  signal?.throwIfAborted();
  pdf.GlobalWorkerOptions.workerSrc = new URL("pdf.worker.min.mjs", vendor).href;
  const task = pdf.getDocument({
    data: new Uint8Array(data), isEvalSupported: false, useSystemFonts: true,
    cMapUrl: new URL("cmaps/",vendor).href, cMapPacked: true,
    standardFontDataUrl: new URL("standard_fonts/",vendor).href,
    wasmUrl: new URL("wasm/",vendor).href, iccUrl: new URL("iccs/",vendor).href,
  });
  const renders = new Set();
  let scanner;
  let destroyed = false;
  async function destroy() {
    if (destroyed) return;
    destroyed = true;
    signal?.removeEventListener("abort", abort);
    for (const render of renders) render.cancel();
    scanner?.close();
    await task.destroy();
  }
  const abort = () => { void destroy().catch(() => {}); };
  signal?.addEventListener("abort", abort, {once:true});
  try {
    const documentPDF = await task.promise;
    const index = makeSkillIndex(dictionary);
    const measure = document.createElement("canvas").getContext("2d");
    const items = new Map(), pages = [], streams = [[], []];
    let hasText = false;
    let scannedPages = 0, scannerFailed = false;
    const ocrSkipped = [];
    for (let number = 1; number <= documentPDF.numPages; number++) {
      signal?.throwIfAborted();
      onProgress?.(number, documentPDF.numPages);
      const page = await documentPDF.getPage(number);
      const viewport = page.getViewport({scale:1});
      const [content, annotations] = await Promise.all([page.getTextContent(), page.getAnnotations()]);
      hasText ||= content.items.some(item => item.str?.trim());
      const marks = [];
      function accept(hit, box, annotation = false) {
        const {kind, field, value, label} = hit;
        const key = [kind, field, contactValueKey(field, value)].join("|");
        if (!items.has(key)) items.set(key, {id:"match-" + (items.size + 1), kind, field, value, label, ...(hit.listed && {listed:true})});
        marks.push({id:items.get(key).id, ...box, annotation});
      }
      const lines = scanText(content, viewport, pdf, index, measure, accept);
      if (await hasScanImage(page, pdf, viewport, lines)) {
        if (scannedPages >= 12 || scannerFailed) {
          ocrSkipped.push(number);
        } else {
          scannedPages++;
          onProgress?.(number, documentPDF.numPages, "ocr");
          try {
            const {createScanReader, addScanLines} = await import("./resume-ocr.mjs");
            scanner ??= createScanReader(signal);
            const scanned = await scanner.read(page, viewport, renders);
            addScanLines(lines, scanned, index, accept);
            hasText ||= lines.some(line => line.text.trim());
            if (!scanned.some(line => line.text.trim())) ocrSkipped.push(number);
          } catch (error) {
            signal?.throwIfAborted();
            scanner?.close();
            scannerFailed = error.name === "OcrUnavailableError";
            ocrSkipped.push(number);
          }
        }
      }
      for (const annotation of annotations) {
        if (annotation.subtype !== "Link" || !annotation.url || !annotation.rect) continue;
        const contact = profileContact(annotation.url);
        const [x1,y1,x2,y2] = annotation.rect;
        const box = scaledBox([viewport.convertToViewportPoint(x1,y1), viewport.convertToViewportPoint(x2,y2)], viewport);
        if (!box) continue;
        if (contact) accept(contact,box,true);
        const line = lines.find(({box:r}) => r.x < box.x + box.width && r.x + r.width > box.x &&
          r.y < box.y + box.height && r.y + r.height > box.y);
        if (line) line.urls.push(annotation.url);
      }
      appendPageLines(streams, lines, number);
      pages.push({number, width:viewport.width, height:viewport.height, marks, blocks:[]});
    }
    scanner?.close();
    const entryStreams = prepareEntryStreams(streams);
    for (const stream of entryStreams) {
      listedSkillsInStream(stream, (line, hit) => {
        line.skills.push(hit.value);
        line.markListedSkill?.(hit);
      });
    }
    for (const page of pages) page.marks = unionDuplicates(page.marks);
    const entries = extractEntries(entryStreams);
    for (const stream of entryStreams) {
      const groups = new Map();
      for (const line of stream) {
        if (!line.entryId) continue;
        const key = line.page + ":" + line.entryId;
        if (!groups.has(key)) groups.set(key, {page:line.page, id:line.entryId, boxes:[]});
        groups.get(key).boxes.push(line.box);
      }
      for (const {page, id, boxes} of groups.values()) pages[page - 1].blocks.push({id, ...bounds(boxes)});
    }
    async function renderPage(number, canvas, cssWidth) {
      signal?.throwIfAborted();
      if (destroyed) throw new DOMException("Закрыто", "AbortError");
      const page = await documentPDF.getPage(number);
      if (destroyed) throw new DOMException("Закрыто", "AbortError");
      const base = page.getViewport({scale:1});
      // Limit the backing store independently of PDF page dimensions and pixel density.
      const cssScale = Math.max(1,cssWidth) / base.width;
      const scale = Math.min(cssScale * Math.min(window.devicePixelRatio || 1, 2),
        4096 / Math.max(base.width,base.height), Math.sqrt(2400000 / (base.width * base.height)));
      const view = page.getViewport({scale});
      canvas.width = Math.max(1, Math.ceil(view.width));
      canvas.height = Math.max(1, Math.ceil(view.height));
      const render = page.render({canvas, viewport:view});
      renders.add(render);
      try { await render.promise; } finally { renders.delete(render); }
    }
    // Preserve the reading order within each page's columns for manual selection.
    const allLines = entryStreams.flat().sort((a,b) => a.page - b.page);
    const sourceLines = allLines.slice(0, 2000).map(({text, urls, skills, entryId}) => ({text, urls, skills, entryId}));
    return {items:[...items.values()], entries, pages, passages:bioPassages(entryStreams, entries),
      sourceLines, sourceTruncated:allLines.length > sourceLines.length, ocrSkipped, hasText, renderPage, destroy};
  } catch (error) {
    await destroy().catch(() => {});
    signal?.throwIfAborted();
    throw friendly(error);
  }
}
