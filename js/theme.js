(() => {
  const key = 'openwoo_theme';
  const device = matchMedia('(prefers-color-scheme: dark)');
  let preference = '';

  const apply = () => {
    document.documentElement.dataset.theme = preference || (device.matches ? 'dark' : 'light');
  };

  const restore = () => {
    try {
      const saved = localStorage.getItem(key);
      preference = saved === 'light' || saved === 'dark' ? saved : '';
    } catch {
      // Keep the current preference when browser storage is unavailable.
    }
  };

  restore();
  apply();
  document.addEventListener('DOMContentLoaded', () => {
    const selects = document.querySelectorAll('[data-theme-select]');
    const options = document.querySelectorAll('[data-theme-option]');
    const toggle = document.querySelector('[data-theme-switch]');
    const sync = () => {
      apply();
      selects.forEach((select) => { select.value = preference; });
      options.forEach((option) => { option.checked = option.value === preference; });
      toggle?.setAttribute('aria-checked', document.documentElement.dataset.theme === 'dark');
    };
    const choose = (value) => {
      preference = value;
      try {
        if (preference) localStorage.setItem(key, preference);
        else localStorage.removeItem(key);
      } catch {
        // The choice still works for the current page.
      }
      sync();
    };
    sync();
    if (toggle) {
      toggle.hidden = false;
      toggle.addEventListener('click', () => {
        choose(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
      });
    }
    for (const control of [...selects, ...options]) {
      control.addEventListener('change', (event) => choose(event.currentTarget.value));
    }
    device.addEventListener('change', sync);
    window.addEventListener('storage', (event) => {
      if (event.key !== key && event.key !== null) return;
      restore();
      sync();
    });
  });
})();
