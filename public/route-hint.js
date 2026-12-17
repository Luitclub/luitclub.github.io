'use strict';

// Keep the real 404 response. Only suggest known public links, without
// echoing an unknown path, forwarding its query string or redirecting anyone.
(() => {
  const path = location.pathname.match(/^\/([a-z0-9_-]{3,32})(?:\.html?)?\/?$/i);
  if (!path) return;
  const typed = path[1].toLowerCase().replace(/[-_]/g, '');
  const routes = [
    [
      '/',
      'Luit Club',
      [
        'luitclub',
        'litclub',
        'luit',
        'luitrunclub',
        'luitrun',
        'dibrugarh',
        'dibrugarhrunningclub',
        'dibrugarhrunclub',
        'running',
        'routes',
        'chowkidinghee',
        'chowkidingee',
        'chowkidingi',
        'location',
        'faq',
      ],
    ],
    ['/join', 'the Sunday 5K guide', ['join', 'guide', 'sunday5k', 'sunday', 'schedule', '5k', 'directions', 'beginners']],
    ['/register', 'free 5K registration', ['register', 'registration', 'signup', 'apply', 'rsvp']],
    ['/privacy', 'the privacy notice', ['privacy']],
  ];

  function matches(word) {
    if (Math.abs(typed.length - word.length) > 1) return false;
    let i = 0;
    while (i < typed.length && typed[i] === word[i]) i++;
    if (typed.length < word.length) return typed.slice(i) === word.slice(i + 1);
    if (typed.length > word.length) return typed.slice(i + 1) === word.slice(i);
    // Equal lengths allow a substitution or two transposed letters.
    return typed.slice(i + 1) === word.slice(i + 1) ||
      (typed[i] === word[i + 1] && typed[i + 1] === word[i] && typed.slice(i + 2) === word.slice(i + 2));
  }

  const match = routes.find(([, , names]) => names.some(matches));
  if (!match) return;
  const link = document.createElement('a');
  link.href = match[0];
  link.textContent = match[1];
  document.getElementById('route-hint').replaceChildren('Did you mean ', link, '?');
})();
