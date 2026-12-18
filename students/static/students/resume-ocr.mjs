// The worker, engine and models are same-origin static assets; the page image only
// crosses a browser Worker boundary. One worker is reused for a single document.
import {findMatches} from "./resume-matches.mjs";

const base = new URL("../vendor/tesseract/6.0.1/", import.meta.url);
const languages = "kaz+rus+eng";

export function createScanReader(signal) {
  let worker = null;
  let pending = null;
  let sequence = 0;
  function close(reason = new DOMException("Распознавание отменено.", "AbortError")) {
    signal?.removeEventListener("abort", abort);
    worker?.terminate();
    worker = null;
    pending?.reject(reason);
  }
  function abort() { close(signal.reason); }
  // Using the pinned worker directly also lets us terminate it while a language
  // is still downloading, before createWorker would yield a worker handle.
  function job(action, payload, timeout) {
    signal?.throwIfAborted();
    const jobId = String(++sequence);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => close(new Error("Истекло время распознавания страницы.")), timeout);
      const end = (callback, value) => {
        clearTimeout(timer);
        pending = null;
        callback(value);
      };
      pending = {id: jobId, resolve: value => end(resolve, value), reject: error => end(reject, error)};
      try { worker.postMessage({workerId: "resume", jobId, action, payload}); }
      catch (error) { close(error); }
    });
  }
  async function initialize() {
    signal?.throwIfAborted();
    worker = new Worker(new URL("worker.min.js", base), {name: "Распознавание резюме"});
    signal?.addEventListener("abort", abort, {once: true});
    worker.onerror = event => { event.preventDefault(); close(new Error("Не удалось запустить распознавание.")); };
    worker.onmessageerror = () => close(new Error("Не удалось прочитать результат распознавания."));
    worker.onmessage = ({data}) => {
      if (!pending || data.jobId !== pending.id) return;
      if (data.status === "resolve") pending.resolve(data.data);
      if (data.status === "reject") close(new Error("Не удалось распознать страницу."));
    };
    await job("load", {options: {lstmOnly: true, corePath: base.href}}, 45000);
    await job("loadLanguage", {langs: languages, options: {
      langPath: base.href, gzip: true, lstmOnly: true, cachePath: "talant-resume-fast-v1",
    }}, 60000);
    await job("initialize", {langs: languages, oem: 1, config: {}}, 30000);
    await job("setParameters", {params: {tessedit_pageseg_mode: "3", user_defined_dpi: "200"}}, 15000);
  }
  async function read(page, viewport, renders) {
    if (!worker) {
      try { await initialize(); }
      catch (error) {
        signal?.throwIfAborted();
        const failure = new Error("Не удалось загрузить распознавание текста.", {cause: error});
        failure.name = "OcrUnavailableError";
        throw failure;
      }
    }
    signal?.throwIfAborted();
    const scale = Math.min(2.7, 2400 / Math.max(viewport.width, viewport.height),
      Math.sqrt(2800000 / (viewport.width * viewport.height)));
    const view = page.getViewport({scale});
    const canvas = document.createElement("canvas");
    const width = canvas.width = Math.max(1, Math.ceil(view.width));
    const height = canvas.height = Math.max(1, Math.ceil(view.height));
    const render = page.render({canvas, viewport: view, background: "white"});
    renders.add(render);
    const timer = setTimeout(() => render.cancel(), 20000);
    try {
      await render.promise;
      const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      if (!png) throw new Error("Не удалось прочитать изображение страницы.");
      const image = new Uint8Array(await png.arrayBuffer());
      signal?.throwIfAborted();
      const data = await job("recognize", {image, options: {}, output: {text: false, blocks: true}}, 45000);
      return (data.blocks || []).flatMap(block => block.paragraphs.flatMap(para =>
        para.lines.filter(line => line.confidence >= 30 && line.words.length)
          .map(line => toLine(line, width, height, viewport))));
    } finally {
      clearTimeout(timer);
      renders.delete(render);
      canvas.width = canvas.height = 0;
    }
  }
  return {read, close};
}

function toLine(line, width, height, viewport) {
  const normalized = box => ({
    x: box.x0 / width, y: box.y0 / height,
    width: (box.x1 - box.x0) / width, height: (box.y1 - box.y0) / height,
  });
  const words = [];
  let text = "";
  for (const word of line.words) {
    const label = word.text.trim();
    if (!label) continue;
    if (text) text += " ";
    const start = text.length;
    text += label;
    words.push({start, end: text.length, box: normalized(word.bbox)});
  }
  const box = normalized(line.bbox);
  return {text, box, words, horizontal: true, fontSize: Math.round(box.height * viewport.height * 2) / 2,
    urls: [], skills: []};
}

export function addScanLines(lines, scanned, index, accept) {
  const native = lines.slice();
  for (const line of scanned) {
    if (!line.text || native.some(existing => {
      const a = existing.box, b = line.box;
      const overlap = Math.max(0, Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x)) *
        Math.max(0, Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
      return overlap > .45 * Math.max(a.width*a.height,b.width*b.height);
    })) continue;
    line.knownHits = findMatches(line.text, index);
    line.skills = line.knownHits.filter(hit => hit.kind === "skill").map(hit => hit.value);
    line.markListedSkill = hit => {
      for (const word of line.words) {
        if (word.end > hit.start && word.start < hit.end) accept(hit, word.box);
      }
    };
    for (const hit of line.knownHits) line.markListedSkill(hit);
    lines.push(line);
  }
}
