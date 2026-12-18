function mountImageEditors(main, signal) {
  for (const root of main.querySelectorAll("[data-image-editor]")) {
    const form = root.closest("form");
    const picker = root.querySelector('[type="file"]');
    const name = form.elements.namedItem(root.dataset.nameField);
    const clear = root.querySelector("[data-image-clear]");
    const remove = root.querySelector("[data-remove-image]");
    const preview = root.querySelector("[data-preview]");
    const initials = root.querySelector("[data-initials]");
    const label = document.getElementById(picker.id + "_label");
    const error = root.querySelector("[data-image-error]");
    const frame = root.querySelector("[data-avatar-frame]");
    const frameChoice = form.elements.namedItem("avatar_frame");
    let revision = 0;
    let objectUrl = "";
    let checking = false;
    let acceptedFile = null;
    signal?.addEventListener("abort", () => { revision++; if (objectUrl) URL.revokeObjectURL(objectUrl); }, {once:true});

    function setPreview(url) {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = url.startsWith("blob:") ? url : "";
      preview.hidden = !url;
      if (url) preview.src = url;
      else preview.removeAttribute("src");
      initials.hidden = Boolean(url);
      remove.hidden = !url && !checking;
      label.textContent = (url ? "Заменить " : "Добавить ") + root.dataset.subject;
    }

    function displayInitials() {
      const words = name?.value.trim().split(/\s+/).filter(Boolean) || [];
      const parts = frame ? words.slice(0, 2) : [words[0], ...(words.length > 1 ? [words.at(-1)] : [])];
      initials.textContent = parts
        .filter(Boolean).map(word => Array.from(word)[0]).join("").toLocaleUpperCase("ru") || "—";
    }

    function displayFrame() {
      if (!frame || !frameChoice) return;
      frame.dataset.avatarFrame = frameChoice.value || "none";
      frame.querySelector(".student-frame-label").textContent = frameChoice.selectedOptions[0]?.text || "";
    }

    function setError(text) {
      error.textContent = text;
      picker.setCustomValidity(text);
      remove.textContent = text ? "Отменить выбор" : "Удалить";
      remove.setAttribute("aria-label", text ? "Отменить выбор файла" : "Удалить " + root.dataset.subject);
      if (text) {
        picker.setAttribute("aria-invalid", "true");
        remove.hidden = false;
      } else {
        picker.removeAttribute("aria-invalid");
      }
    }

    function notify() {
      root.toggleAttribute("data-checking-image", checking);
      root.setAttribute("aria-busy", String(checking));
      root.dispatchEvent(new CustomEvent("talant:image-change", { bubbles: true }));
    }

    picker.addEventListener("change", async () => {
      const file = picker.files[0];
      if (!file) return;
      const token = ++revision;
      checking = false;
      setError("");
      const validType = ["image/jpeg", "image/png", "image/webp"].includes(file.type);
      if (!validType || file.size > 10 * 1024 * 1024) {
        setError("Выберите JPG, PNG или WebP размером до 10 МБ.");
        notify();
        return;
      }
      checking = true;
      notify();
      const url = URL.createObjectURL(file);
      try {
        const candidate = new Image();
        candidate.src = url;
        await candidate.decode();
        if (token !== revision) { URL.revokeObjectURL(url); return; }
        acceptedFile = file;
        if (clear) clear.checked = false;
        setPreview(url);
      } catch {
        URL.revokeObjectURL(url);
        if (token !== revision) return;
        setError("Не удалось открыть изображение. Выберите другой файл.");
      } finally {
        if (revision === token) {
          checking = false;
          notify();
        }
      }
    });
    remove.addEventListener("click", () => {
      revision++;
      checking = false;
      if (error.textContent) {
        const restored = new DataTransfer();
        if (acceptedFile) restored.items.add(acceptedFile);
        picker.files = restored.files;
        setError("");
        remove.hidden = preview.hidden;
        notify();
        picker.focus();
        return;
      }
      acceptedFile = null;
      picker.value = "";
      if (clear) clear.checked = Boolean(root.dataset.initialUrl);
      setError("");
      setPreview("");
      notify();
      picker.focus();
    });
    form.addEventListener("talant:revert", () => {
      revision++;
      checking = false;
      acceptedFile = null;
      picker.value = "";
      if (clear) clear.checked = false;
      setPreview(root.dataset.initialUrl);
      setError("");
      displayInitials();
      displayFrame();
      notify();
    });
    form.addEventListener("submit", event => {
      if (!checking && !error.textContent) return;
      event.preventDefault();
      picker.focus();
    });
    name?.addEventListener("input", displayInitials);
    if (frameChoice) {
      const status = form.elements.namedItem("search_status");
      frameChoice.addEventListener("change", () => {
        if (frameChoice.value !== "none") {
          status.value = frameChoice.value === "working" ? "none" : frameChoice.value;
        }
        displayFrame();
      });
      for (const radio of status) {
        radio.addEventListener("change", () => {
          if (frameChoice.value === "none") return;
          frameChoice.value = status.value === "none" ? "working" : status.value;
          displayFrame();
        });
      }
    }
    displayFrame();
    displayInitials();
    setPreview(root.dataset.initialUrl);
  }
}
if (window.TalantWorkspace) window.TalantWorkspace.register(mountImageEditors);
else mountImageEditors(document);
