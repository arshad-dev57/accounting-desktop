(function () {
  try {
    var mode = new URLSearchParams(window.location.search).get('posMode');
    if (mode === 'restaurant') {
      document.documentElement.classList.add('pos-mode-restaurant');
    }
    if (mode === 'optical') {
      document.documentElement.classList.add('pos-mode-optical');
    }
  } catch (e) {
    /* ignore */
  }
})();
