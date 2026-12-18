// The example keeps its saved snapshot in the current page.
(() => {
  const form = document.getElementById('profile-form');
  const byId = id => document.getElementById('profile-' + id);
  const name = byId('name');
  const bio = byId('bio');
  const picker = byId('photo');
  const save = byId('save');
  const revert = byId('revert');
  const state = byId('state');
  const image = byId('image');
  const initials = byId('initials');
  let photoUrl = '';
  let uploadVersion = 0;
  let loadingPhoto = false;

  function snapshot() {
    return {
      name: name.value,
      course: form.elements.course.value,
      faculty: byId('faculty').value,
      bio: bio.value,
      photoUrl
    };
  }
  let saved = snapshot();

  function validationMessage(field, message) {
    byId(field + '-error').textContent = message;
    if (message) byId(field).setAttribute('aria-invalid', 'true');
    else byId(field).removeAttribute('aria-invalid');
  }

  function update(message) {
    const current = snapshot();
    const dirty = Object.keys(saved).some(key => saved[key] !== current[key]);
    save.disabled = !dirty || loadingPhoto;
    revert.disabled = !dirty && !loadingPhoto && !byId('photo-error').textContent;
    const next = message || (loadingPhoto ? 'Проверяем фото…' : dirty ? 'Есть изменения' : 'Изменений нет');
    if (state.textContent !== next) state.textContent = next;
    byId('char-count').textContent = bio.value.length + ' / 300';
    const words = name.value.trim().split(/\s+/).filter(Boolean);
    const ends = words.length > 1 ? [words[0], words[words.length - 1]] : words;
    initials.textContent = ends.map(word => Array.from(word)[0]).join('').toLocaleUpperCase('ru') || '—';
    initials.hidden = Boolean(photoUrl);
    image.hidden = !photoUrl;
    if (photoUrl && image.getAttribute('src') !== photoUrl) image.src = photoUrl;
    if (!photoUrl) image.removeAttribute('src');
    byId('remove').hidden = !photoUrl;
    byId('photo-label').textContent = photoUrl ? 'Заменить фото' : 'Добавить фото';
  }

  function replacePhoto(next) {
    if (photoUrl && photoUrl !== saved.photoUrl && photoUrl !== next) URL.revokeObjectURL(photoUrl);
    photoUrl = next;
  }

  form.addEventListener('input', event => {
    if (event.target === picker) return;
    if (event.target === name && name.value.trim()) validationMessage('name', '');
    update();
  });

  picker.addEventListener('change', async () => {
    const file = picker.files[0];
    if (!file) return;
    picker.value = '';
    const version = ++uploadVersion;
    loadingPhoto = false;
    validationMessage('photo', '');
    if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
      validationMessage('photo', 'Выберите JPG, PNG или WebP размером до 10 МБ.');
      update();
      return;
    }
    loadingPhoto = true;
    update();
    const url = URL.createObjectURL(file);
    const candidate = new Image();
    candidate.src = url;
    try {
      await candidate.decode();
      if (version !== uploadVersion) {
        URL.revokeObjectURL(url);
        return;
      }
      replacePhoto(url);
    } catch {
      URL.revokeObjectURL(url);
      if (version !== uploadVersion) return;
      validationMessage('photo', 'Не удалось открыть изображение. Выберите другой файл.');
    }
    loadingPhoto = false;
    update();
  });

  byId('remove').addEventListener('click', () => {
    uploadVersion++;
    loadingPhoto = false;
    replacePhoto('');
    validationMessage('photo', '');
    update();
    picker.focus();
  });

  revert.addEventListener('click', () => {
    uploadVersion++;
    loadingPhoto = false;
    name.value = saved.name;
    byId('faculty').value = saved.faculty;
    form.elements.course.value = saved.course;
    bio.value = saved.bio;
    replacePhoto(saved.photoUrl);
    validationMessage('name', '');
    validationMessage('photo', '');
    update('Изменения отменены');
    name.focus({ preventScroll: true });
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (loadingPhoto) return;
    if (!name.value.trim()) {
      validationMessage('name', 'Введите имя и фамилию.');
      name.focus();
      return;
    }
    if (byId('photo-error').textContent) {
      picker.focus();
      return;
    }
    name.value = name.value.trim();
    if (saved.photoUrl && saved.photoUrl !== photoUrl) URL.revokeObjectURL(saved.photoUrl);
    saved = snapshot();
    update('Сохранено до закрытия страницы');
  });
  update();
})();
