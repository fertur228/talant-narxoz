export const avatarFrames = {
  none: { label: "Без ободка", tag: "" },
  job: { label: "Ищу работу", tag: "#OpenToWork" },
  internship: { label: "Ищу стажировку", tag: "#OpenToInternship" },
  working: { label: "Работаю", tag: "#IAmWorking" },
};

let frameSequence = 0;
export function avatarFrame(portrait, value) {
  const frame = Object.hasOwn(avatarFrames, value) ? value : "none";
  const { label, tag } = avatarFrames[frame];
  const id = `avatar-arc-${++frameSequence}`;
  const overlay = tag ? `<svg class="ae-ring" viewBox="0 0 100 100" role="img" aria-label="${label}, ${tag}">
    <title>${label} · ${tag}</title>
    <circle cx="50" cy="50" r="48" fill="none" stroke="currentColor" stroke-width="4"/>
    <path d="M 2,64 A 50,50 0 0,0 98,64 L 84,60 A 35,35 0 0,1 16,60 Z" fill="currentColor"/>
    <path id="${id}" fill="none" d="M 5,50 A 45,45 0 0,0 95,50"/>
    <text fill="white" text-anchor="middle"><textPath href="#${id}" startOffset="50%">${tag}</textPath></text>
  </svg>` : "";
  return `<span class="student-frame edge-avatar-frame" data-avatar-frame="${frame}">${portrait}${overlay}</span>`;
}

const initialCrop = { x: .5, y: .5, zoom: 1, rotation: 0 };
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const cropDefaults = value => ({
  x: Number.isFinite(value?.x) ? value.x : .5,
  y: Number.isFinite(value?.y) ? value.y : .5,
  zoom: Number.isFinite(value?.zoom) ? clamp(value.zoom, 1, 4) : 1,
  rotation: [90, 180, 270].includes(value?.rotation) ? value.rotation : 0,
});
const aperture = .84;
const formats = ["image/jpeg", "image/png", "image/webp"];
export const AVATAR_ACCEPT = formats.join(",");
export function validateAvatarFile(file) {
  if (!formats.includes(file.type)) return "Выберите фото одного из разрешённых форматов (JPEG, PNG или WebP).";
  if (file.size > 10 * 1024 * 1024) return "Размер фото должен быть не больше 10 МБ.";
  return "";
}

// A normalized center in the rotated image survives resizing the viewport and reopening.
function geometry(img, crop) {
  const sideways = crop.rotation % 180 !== 0;
  const width = sideways ? img.naturalHeight : img.naturalWidth;
  const height = sideways ? img.naturalWidth : img.naturalHeight;
  return { width, height, side: Math.min(width, height) / crop.zoom };
}

function fit(img, crop) {
  const { width, height, side } = geometry(img, crop);
  const minX = side / (2 * width), minY = side / (2 * height);
  crop.x = clamp(crop.x, minX, 1 - minX);
  crop.y = clamp(crop.y, minY, 1 - minY);
}

function paint(canvas, img, crop, diameter = canvas.width) {
  const ctx = canvas.getContext("2d");
  const { width, height, side } = geometry(img, crop);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(diameter / side, diameter / side);
  ctx.translate((.5 - crop.x) * width, (.5 - crop.y) * height);
  ctx.rotate(crop.rotation * Math.PI / 180);
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
  ctx.restore();
}

async function exportCrop(img, crop) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  paint(canvas, img, crop);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", .93));
  if (!blob) throw new Error("Не удалось подготовить фото. Попробуйте ещё раз.");
  return new File([blob], blob.type === "image/png" ? "avatar.png" : "avatar.webp", { type: blob.type });
}

const thumbCanvas = '<canvas class="ae-thumb" width="192" height="192" aria-hidden="true"></canvas>';
const rotateIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 9a8 8 0 1 0 .5 5M20 3v6h-6"/></svg>';

export function editAvatar({ source = null, crop, frame = "none", initials = "·", opener = document.activeElement, generate = false }) {
  const dialog = document.createElement("dialog");
  dialog.className = "avatar-editor-dialog";
  dialog.setAttribute("aria-labelledby", "ae-title");
  const startingCrop = cropDefaults(crop);
  let draftCrop = { ...startingCrop };
  let draftFrame = Object.hasOwn(avatarFrames, frame) ? frame : "none";
  let image = null, draftSource = source, loadVersion = 0, nextPaint = 0;
  let loading = false, saving = false, removed = false, result = null;
  const choices = Object.entries(avatarFrames).map(([key, { label, tag }]) => `
    <label class="ae-choice"><input type="radio" name="frame" value="${key}" aria-label="${label}${tag ? ", " + tag : ""}" ${key === draftFrame ? "checked" : ""}>
    ${avatarFrame(thumbCanvas, key)}<span class="ae-choice-label">${label}</span></label>`).join("");
  dialog.innerHTML = `<div class="ae-scroll">
    <h2 id="ae-title">Редактировать фото</h2>
    <p class="ae-hint" id="ae-move-hint">Перетащите фото или используйте стрелки на клавиатуре.</p>
    <div class="ae-workspace">
      <div class="ae-stage-wrap"><canvas data-crop-stage tabindex="0" role="group" aria-label="Положение фото" aria-describedby="ae-move-hint"></canvas>
      <div class="ae-stage-message" role="status"></div></div>
      <div class="ae-controls">
        <figure class="ae-preview"><div data-crop-preview>${avatarFrame(thumbCanvas, draftFrame)}</div><figcaption>Ваш аватар</figcaption></figure>
        <div class="ae-transform"><label for="ae-zoom">Масштаб <output for="ae-zoom"></output></label>
          <input id="ae-zoom" type="range" min="1" max="4" step="0.01">
          <button class="ae-secondary" type="button" data-rotate>${rotateIcon} Повернуть на 90°</button></div>
      </div>
    </div>
    <div class="ae-actions"><button class="ae-link" type="button" data-replace>Заменить фото</button>
      <input type="file" hidden accept="${AVATAR_ACCEPT}" aria-label="Выбрать фотографию">
      <button class="ae-link" type="button" data-remove>Удалить фото</button></div>
    <p class="ae-error" role="alert" hidden></p>
    <fieldset class="ae-frames"><legend>Ободок аватара</legend><div class="ae-choices">${choices}</div>
    <p class="ae-hint">Ободок задаёт статус поиска. Без ободка можно выбрать любой статус.</p></fieldset>
    </div>
    <footer class="ae-footer"><span>После применения сохраните профиль.</span><div>
    <button type="button" class="ae-secondary" data-cancel>Отмена</button>
    <button type="button" class="tn-btn" data-apply>Применить</button></div></footer>`;
  document.body.append(dialog);
  const get = selector => dialog.querySelector(selector);
  const stage = get("[data-crop-stage]");
  const range = get("#ae-zoom"), rotate = get("[data-rotate]"), input = get("input[type=file]");
  const apply = get("[data-apply]"), remove = get("[data-remove]"), replace = get("[data-replace]");
  const error = get(".ae-error"), message = get(".ae-stage-message");

  function showError(text) {
    error.textContent = text;
    error.hidden = !text;
  }
  function draw() {
    nextPaint = 0;
    const stageSize = Math.round(stage.clientWidth * Math.min(window.devicePixelRatio || 1, 2));
    if (stage.width !== stageSize || stage.height !== stageSize) stage.width = stage.height = stageSize;
    if (image) paint(stage, image, draftCrop, stageSize * aperture);
    else stage.getContext("2d").clearRect(0, 0, stageSize, stageSize);
    const thumbs = dialog.querySelectorAll(".ae-thumb");
    const first = thumbs[0];
    if (image) paint(first, image, draftCrop);
    else {
      const ctx = first.getContext("2d");
      ctx.fillStyle = "#f1e8e4";
      ctx.fillRect(0, 0, first.width, first.height);
      ctx.fillStyle = "#991e1e";
      ctx.font = "650 68px Inter, sans-serif";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(initials || "·", first.width / 2, first.height / 2);
    }
    for (const thumb of [...thumbs].slice(1)) {
      const ctx = thumb.getContext("2d");
      ctx.clearRect(0, 0, thumb.width, thumb.height);
      ctx.drawImage(first, 0, 0);
    }
  }
  function redraw() {
    if (!nextPaint) nextPaint = requestAnimationFrame(draw);
  }
  function sync() {
    stage.parentElement.classList.toggle("ae-has-image", Boolean(image));
    message.hidden = Boolean(image) && !loading;
    message.textContent = loading ? "Открываем фото…" : removed ? "Фото будет удалено" : image ? "" : "Выберите фотографию";
    range.value = String(draftCrop.zoom);
    const percent = `${Math.round(draftCrop.zoom * 100)} %`;
    get("output").textContent = percent;
    range.setAttribute("aria-valuetext", percent);
    range.disabled = rotate.disabled = !image || loading || saving;
    replace.disabled = saving;
    remove.hidden = !draftSource;
    remove.disabled = saving;
    replace.textContent = draftSource ? "Заменить фото" : "Выбрать фото";
    apply.disabled = loading || saving || Boolean(draftSource && !image);
    get(".ae-frames").disabled = saving;
    redraw();
  }

  async function openSource(candidate, nextCrop) {
    const version = ++loadVersion;
    const objectURL = candidate instanceof Blob ? URL.createObjectURL(candidate) : null;
    const decoded = new Image();
    loading = true; showError(""); sync();
    try {
      decoded.src = objectURL || candidate;
      await decoded.decode();
      if (!dialog.open || loadVersion !== version) return;
      image = decoded; draftSource = candidate; removed = false;
      draftCrop = { ...nextCrop }; fit(image, draftCrop);
    } catch {
      if (dialog.open && loadVersion === version) showError("Не удалось открыть фото. Выберите снимок в формате JPEG, PNG или WebP.");
    } finally {
      if (objectURL) URL.revokeObjectURL(objectURL);
      if (dialog.open && loadVersion === version) { loading = false; sync(); }
    }
  }
  replace.onclick = () => input.click();
  input.onchange = () => {
    const file = input.files[0]; input.value = "";
    if (!file) return;
    const problem = validateAvatarFile(file);
    if (problem) return showError(problem);
    openSource(file, initialCrop);
  };
  remove.onclick = () => {
    loadVersion++; loading = false; removed = true;
    image = null; draftSource = null; draftCrop = { ...initialCrop };
    showError(""); sync(); replace.focus();
  };
  function move(dx, dy) {
    if (!image || loading || saving) return;
    const { width, height, side } = geometry(image, draftCrop);
    const ratio = side / (stage.clientWidth * aperture);
    draftCrop.x -= dx * ratio / width;
    draftCrop.y -= dy * ratio / height;
    fit(image, draftCrop); redraw();
  }
  let drag = null;
  stage.onpointerdown = e => {
    if (!image || !e.isPrimary || e.button !== 0 || loading || saving) return;
    stage.focus({ preventScroll: true });
    stage.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  stage.onpointermove = e => {
    if (!drag || drag.id !== e.pointerId) return;
    move(e.clientX - drag.x, e.clientY - drag.y);
    drag.x = e.clientX; drag.y = e.clientY;
  };
  stage.onlostpointercapture = () => { drag = null; };
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  stage.onkeydown = e => {
    if (!Object.hasOwn(arrows, e.key)) return;
    e.preventDefault();
    const [x, y] = arrows[e.key], step = e.shiftKey ? 16 : 4;
    move(x * step, y * step);
  };
  range.oninput = () => { draftCrop.zoom = Number(range.value); fit(image, draftCrop); sync(); };
  rotate.onclick = () => {
    draftCrop = { x: 1 - draftCrop.y, y: draftCrop.x, zoom: draftCrop.zoom, rotation: (draftCrop.rotation + 90) % 360 };
    fit(image, draftCrop); redraw();
  };
  get(".ae-frames").onchange = e => {
    draftFrame = e.target.value;
    get("[data-crop-preview]").innerHTML = avatarFrame(thumbCanvas, draftFrame);
    redraw();
  };
  get("[data-cancel]").onclick = () => dialog.close();
  apply.onclick = async () => {
    if (apply.disabled) return;
    saving = true; sync();
    try {
      const changed = Object.keys(startingCrop).some(key => draftCrop[key] !== startingCrop[key]);
      const file = image && (generate || draftSource !== source || changed) ? await exportCrop(image, draftCrop) : null;
      if (!dialog.open) return;
      result = { removed, source: draftSource, crop: { ...draftCrop }, frame: draftFrame, file };
      dialog.close();
    } catch {
      saving = false; sync(); showError("Не удалось подготовить кадр. Попробуйте ещё раз или замените фото.");
    }
  };
  // The SPA can replace the underlying form while this native dialog is open.
  const owner = opener?.closest("form") || opener;
  const observer = new MutationObserver(() => { if (owner && !owner.isConnected && dialog.open) dialog.close(); });
  const resized = new ResizeObserver(redraw);
  const completion = new Promise(resolve => {
    dialog.addEventListener("close", () => {
      observer.disconnect(); resized.disconnect(); cancelAnimationFrame(nextPaint); loadVersion++;
      dialog.remove(); image = null;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      resolve(result);
    }, { once: true });
  });
  dialog.showModal();
  stage.focus({ preventScroll: true });
  observer.observe(document.body, { childList: true, subtree: true });
  resized.observe(stage);
  if (source) openSource(source, startingCrop);
  else sync();
  return completion;
}
