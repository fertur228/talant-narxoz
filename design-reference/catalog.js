(() => {
  const catalog = document.getElementById('catalog');
  const form = catalog.querySelector('#catalog-search');
  const fields = form.elements;
  const disclosure = form.querySelector('[aria-controls="catalog-filters"]');
  const panel = catalog.querySelector('#catalog-filters');
  const badge = form.querySelector('.catalog-badge');
  const active = catalog.querySelector('.catalog-active');
  const list = catalog.querySelector('#catalog-results');
  const count = catalog.querySelector('#catalog-count');
  const empty = catalog.querySelector('.catalog-empty');

  // В автономном образце выдача строится на демонстрационных профилях.
  const students = [
    {name: 'Алина Нурбекова', year: 3, field: 'Цифровой дизайн', skills: ['Figma', 'UX-исследования'], status: 'Ищу стажировку', projects: true},
    {name: 'Данияр Омаров', year: 4, field: 'Аналитика данных', skills: ['Python', 'SQL'], status: 'Ищу работу', projects: true},
    {name: 'Аружан Сәрсен', year: 2, field: 'Маркетинг', skills: ['SMM', 'Контент-стратегия'], status: 'Ищу стажировку', projects: false},
    {name: 'Тимур Касымов', year: 3, field: 'Информационные системы', skills: ['Python', 'JavaScript'], status: 'Пока не ищу', projects: true},
    {name: 'Айша Төлеген', year: 1, field: 'Финансы', skills: ['Excel', 'Визуализация данных'], status: 'Пока не ищу', projects: false},
    {name: 'Ерасыл Алиев', year: 4, field: 'Менеджмент', skills: ['Управление проектами', 'Аналитика'], status: 'Ищу работу', projects: true}
  ];
  const colors = [['#f0dfdb','#834c43'], ['#e0e9e7','#3c615c'], ['#e7e3ef','#625677'],
    ['#e6e5dd','#5b5d45'], ['#f5e9d7','#765a34'], ['#dfe6ec','#496071']];

  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function renderStudent(student) {
    const item = element('li', 'row');
    const initials = student.name.split(' ').map(part => part[0]).join('');
    const avatar = element('span', 'avatar', initials);
    const [background, foreground] = colors[students.indexOf(student)];
    avatar.style.setProperty('--avatar-bg', background);
    avatar.style.setProperty('--avatar-fg', foreground);
    avatar.setAttribute('aria-hidden', 'true');
    const person = element('div', 'student-person');
    person.append(element('strong', 'student-name', student.name),
      element('span', 'student-meta', student.year + ' курс · ' + student.field));
    const availability = element('span', 'student-status', student.status);
    availability.classList.toggle('inactive', student.status === 'Пока не ищу');
    item.append(avatar, person, element('span', 'student-skills', student.skills.join(' · ')), availability);
    return item;
  }

  function reset() {
    form.reset();
    render();
    fields.studentName.focus();
  }

  function activeChip(key, label) {
    const button = element('button', 'chip', label + ' ×');
    button.type = 'button';
    button.setAttribute('aria-label', 'Снять условие «' + label + '»');
    button.addEventListener('click', () => {
      if (key === 'projects') fields.projects.checked = false;
      else fields[key].value = '';
      render();
      (active.querySelector('button') || fields.studentName).focus();
    });
    return button;
  }

  function render() {
    const name = fields.studentName.value.trim();
    const skill = fields.skill.value.trim();
    const year = fields.course.value;
    const status = fields.status.value;
    const projects = fields.projects.checked;
    const chips = [];
    if (name) chips.push(activeChip('studentName', 'Имя: ' + name));
    if (skill) chips.push(activeChip('skill', 'Навык: ' + skill));
    if (year) chips.push(activeChip('course', year + ' курс'));
    if (status) chips.push(activeChip('status', status));
    if (projects) chips.push(activeChip('projects', 'Проекты университета'));

    active.hidden = !chips.length;
    if (chips.length) {
      const clear = element('button', '', 'Сбросить всё');
      clear.type = 'button';
      clear.addEventListener('click', reset);
      chips.push(clear);
    }
    active.replaceChildren(...chips);
    const filterCount = [year, status, projects].filter(Boolean).length;
    badge.textContent = String(filterCount);
    badge.hidden = !filterCount;

    const matches = students.filter(person =>
      person.name.toLocaleLowerCase().includes(name.toLocaleLowerCase()) &&
      person.skills.some(item => item.toLocaleLowerCase().includes(skill.toLocaleLowerCase())) &&
      (!year || String(person.year) === year) && (!status || person.status === status) &&
      (!projects || person.projects));
    list.replaceChildren(...matches.map(renderStudent));
    const forms = new Intl.PluralRules('ru').select(matches.length);
    count.textContent = matches.length + ' ' + ({one: 'студент', few: 'студента', many: 'студентов'}[forms] || 'студентов');
    empty.hidden = matches.length > 0;
  }

  disclosure.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    disclosure.setAttribute('aria-expanded', String(!panel.hidden));
  });
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      panel.hidden = true;
      disclosure.setAttribute('aria-expanded', 'false');
      disclosure.focus();
    }
  });
  form.addEventListener('input', render);
  form.addEventListener('submit', event => { event.preventDefault(); render(); });
  empty.querySelector('button').addEventListener('click', reset);
  render();
})();
