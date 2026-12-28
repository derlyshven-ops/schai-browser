'use strict';

// This tour is part of the trusted, local window. Demo data never leaves it.
(() => {
  const root = document.getElementById('firstVisit');
  const pages = Array.from(root.querySelectorAll('[data-page]'));
  const title = root.querySelector('h1');
  const next = root.querySelector('[data-next]');
  const back = root.querySelector('[data-back]');
  const skip = root.querySelector('[data-skip]');
  const dots = Array.from(root.querySelectorAll('[data-index]'));
  const slides = [
    ['Добро пожаловать в Schai', 'Браузер со встроенным ИИ. Читайте сайты, работайте с файлами и создавайте анимацию прямо в Schai GPT.', 'Посмотреть возможности'],
    ['Спросите о странице', 'Откройте сайт и нажмите «Агент». Скажите, что нужно найти или сделать. Вручную выбирать вкладку не придётся.', 'Дальше'],
    ['Ваши чаты под рукой', 'Войдите в Schai.ru, чтобы продолжить чаты с сайта в браузере. Можно начать без аккаунта и войти позже через значок профиля.', 'Войти в Schai.ru'],
  ];
  let index = 0;
  let onFinish;
  function show(i) {
    index = i;
    const [heading, description, action] = slides[i];
    root.dataset.step = String(i);
    title.textContent = heading;
    root.querySelector('[data-description]').textContent = description;
    next.querySelector('span').textContent = action;
    back.hidden = i === 0;
    skip.hidden = i === slides.length - 1;
    root.querySelector('[data-guest]').hidden = !skip.hidden;
    pages.forEach(page => { page.hidden = Number(page.dataset.page) !== i; });
    dots.forEach((dot, n) => {
      if (i === n) dot.setAttribute('aria-current', 'step');
      else dot.removeAttribute('aria-current');
    });
    root.querySelector('[data-progress]').setAttribute('aria-label', 'Шаг ' + (i + 1) + ' из ' + slides.length);
    root.scrollTop = 0;
    if (root.open) title.focus({ preventScroll: true });
  }
  function finish(action) {
    if (!root.open) return;
    root.close();
    const callback = onFinish;
    onFinish = null;
    callback?.(action);
  }
  root.addEventListener('cancel', e => { e.preventDefault(); finish('skip'); });
  root.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); finish('skip'); }
  });
  next.onclick = () => index < slides.length - 1 ? show(index + 1) : finish('login');
  back.onclick = () => show(Math.max(0, index - 1));
  skip.onclick = root.querySelector('[data-guest]').onclick = () => finish('skip');
  root.querySelector('[data-import]').onclick = () => finish('import');
  dots.forEach((dot, n) => { dot.onclick = () => show(n); });
  const questions = root.querySelectorAll('[data-answer]');
  questions.forEach(button => {
    button.onclick = () => {
      questions.forEach(q => q.setAttribute('aria-pressed', String(q === button)));
      root.querySelector('[data-reply]').textContent = button.dataset.answer;
    };
  });

  window.schaiWelcome = {
    open(callback) {
      if (root.open) return;
      onFinish = callback;
      show(0);
      root.showModal();
      title.focus({ preventScroll: true });
    },
    close() { finish('skip'); },
  };
})();
