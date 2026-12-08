// Run before the stylesheets so a saved Light choice doesn't flash Dark.
(() => {
  const key = 'keep-appearance';
  const head = document.head;
  const scheme = head.querySelector('meta[name="color-scheme"]');
  const browserColor = head.querySelector('meta[name="theme-color"]');
  const apply = (theme) => {
    const dark = theme === 'dark';
    document.documentElement.dataset.bsTheme = theme;
    scheme.content = theme;
    browserColor.content = dark ? '#212529' : '#ffffff';

    // Dark Reader's Dynamic mode opt-out, only for Keep's native dark theme.
    const lock = head.querySelector('meta[name="darkreader-lock"]');
    if (dark && !lock) {
      const meta = document.createElement('meta');
      meta.name = 'darkreader-lock';
      head.append(meta);
    } else if (!dark && lock) {
      lock.remove();
    }
  };

  let theme = 'dark';
  try {
    if (localStorage.getItem(key) === 'light') theme = 'light';
  } catch {
    // Storage may be disabled; native dark still works.
  }
  apply(theme);
  window.setKeepTheme = (choice) => {
    apply(choice);
    try {
      localStorage.setItem(key, choice);
      return true;
    } catch {
      return false;
    }
  };
})();
