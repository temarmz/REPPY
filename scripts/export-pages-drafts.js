// One-off, local-only export from the former GitHub Pages origin, including
// the GitHub 404 document. It never writes to storage or reads auth entries.
(() => {
  if (location.origin !== 'https://temarmz.github.io' || !location.pathname.startsWith('/REPPY/')) {
    throw new Error('Открой прежний адрес REPPY в том браузере, где остались черновики.');
  }
  const records = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!/^(reppy-ui:(workout-draft|draft):|reppy-notes-drafts-v1:)/.test(key)) continue;
    records.push({ key, raw: localStorage.getItem(key) });
  }
  if (!records.length) return 'В этом хранилище черновиков REPPY нет.';
  if (!confirm('Черновиков REPPY в этом браузере — ' + records.length +
    '. Файл может содержать личные записи нескольких аккаунтов. Сохранить только на этом устройстве?')) return;
  const blob = new Blob([JSON.stringify({ format: 'reppy-pages-v1', records }, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'reppy-pages-drafts.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
})();
