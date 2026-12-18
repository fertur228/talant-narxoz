// The workspace mounts the same form on both a full page load and in-place navigation.
(() => {
  function mount(main, signal) {
    const form = main.querySelector("[data-vacancy-editor]");
    if (!form) return;
    const picker = form.querySelector("[data-employer-picker]");
    const initial = picker?.dataset.id ? {
      id: picker.dataset.id, name: picker.dataset.name, description: picker.dataset.description,
      website: picker.dataset.website, contact: picker.dataset.contact, logo_url: picker.dataset.logo,
    } : null;
    let selectedEmployer = initial;
    let about;
    const aboutField = form.elements.company_about;
    const description = () => (picker ? selectedEmployer?.description : form.dataset.description) || "";

    function reportError(message) {
      if (signal?.aborted) return;
      const feedback = document.createElement("p");
      feedback.className = "request-error";
      feedback.setAttribute("role", "alert");
      feedback.textContent = message;
      form.querySelector(".jobs-form-actions").before(feedback);
    }

    function currentEmployer() {
      const data = form.dataset;
      return {
        employer: form.elements.new_employer?.value || data.employer || "",
        employer_description: description(),
        company_about: about?.value() ?? aboutField.value,
        employer_website: (picker ? selectedEmployer?.website : data.website) || "",
        logo_url: (picker ? selectedEmployer?.logo_url : data.logo) || "",
        skills: Array.from(form.elements.skills.selectedOptions, option => option.textContent),
      };
    }

    import("./employer-about.mjs").then(({mountEmployerAbout}) => {
      if (signal?.aborted) return;
      about = mountEmployerAbout(aboutField, {description: description(), override: aboutField.value});
      form.addEventListener("talant:revert", () => about.refresh());
    }).catch(() => {
      aboutField.placeholder = description();
    });

    if (picker) {
      async function search(query) {
        const url = new URL(picker.dataset.search, location.href);
        url.searchParams.set("q", query);
        const response = await fetch(url, {signal, cache: "no-store", credentials: "same-origin"});
        if (!response.ok) throw new Error("Не удалось загрузить список компаний.");
        return response.json();
      }
      import("./employer-picker.mjs").then(({mountEmployerPicker}) => {
        if (signal?.aborted) return;
        mountEmployerPicker(picker, {initial, search, onChange: row => {
          selectedEmployer = row;
          aboutField.placeholder = description();
          about?.setDescription(description());
        }});
      }).catch(() => reportError("Подсказки компаний недоступны. Введите название вручную."));
    }

    import("./vacancy-detail.mjs").then(({bindVacancyPreview}) => {
      if (signal?.aborted) return;
      bindVacancyPreview(form, currentEmployer);
      form.querySelector("[data-vacancy-preview]").hidden = false;
    }).catch(() => reportError("Не удалось загрузить предпросмотр. Вы можете сохранить черновик и открыть его из списка вакансий."));

    if (form.querySelector("[data-vacancy-paste]")) {
      import("./vacancy-paste.mjs").then(({mountVacancyPaste}) => {
        if (!signal?.aborted) mountVacancyPaste(form);
      }).catch(() => reportError("Не удалось загрузить разбор сообщения. Поля вакансии можно заполнить вручную."));
    }
  }
  if (window.TalantWorkspace) window.TalantWorkspace.register(mount);
  else mount(document);
})();
