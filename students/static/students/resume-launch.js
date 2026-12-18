// Load the reader for the chosen document only after the student selects a file.
(() => {
  const dialogURL = typeof __TN_RESUME_DIALOG__ === "undefined" ? "/static/students/resume-import.js" : __TN_RESUME_DIALOG__;

  function bind(trigger, {getProfile, loadDictionary, save, saveEntry, ownerKey, refresh, hasDraft, hasAboutDraft}) {
    if (!trigger) return;
    const notice = (message, options) => window.TalantNotifications.notify(message, options);
    const caption = trigger.textContent;
    trigger.addEventListener("click", async () => {
      if (trigger.disabled) return;
      if (hasDraft()) {
        notice("Сохраните или отмените открытые правки профиля перед импортом.", {type: "info"});
        return;
      }
      trigger.disabled = true;
      trigger.setAttribute("aria-busy", "true");
      trigger.textContent = "Открываем…";
      try {
        const [profile] = await Promise.all([getProfile(), import(dialogURL)]);
        if (!trigger.isConnected) return;
        const updatePortfolio = async result => {
          try { await refresh(result); }
          catch {
            if (trigger.isConnected) notice("Данные сохранены. Обновите страницу, чтобы увидеть изменения.", {type: "warning"});
          }
        };
        window.TalantResumeImport.open({
          trigger, profile: {...profile, ownerKey}, loadDictionary, save, saveEntry, hasAboutDraft, onEntrySaved: updatePortfolio,
          async onSaved(result) {
            if (!trigger.isConnected) return;
            const skills = result.added_skills.length, contacts = result.added_contacts.length;
            notice(skills || contacts
              ? `Добавлено в профиль · навыки: ${skills}, контакты: ${contacts}.`
              : "Выбранные данные уже есть в профиле.");
            await updatePortfolio(result);
          }
        });
      } catch {
        if (trigger.isConnected) notice("Не удалось открыть импорт резюме. Проверьте подключение и попробуйте ещё раз.", {type: "error"});
      } finally {
        trigger.textContent = caption;
        trigger.disabled = false;
        trigger.removeAttribute("aria-busy");
      }
    });
  }
  window.TalantResumeLaunch = {bind};
})();
