(function () {
  var t = null;
  // 1) ?theme=light|dark wins — the sub2api panel iframe URL carries the panel's
  //    current theme (CustomPageView), so an iframe reload follows the panel skin.
  try {
    var m = /[?&]theme=(light|dark)(?:&|$)/i.exec(window.location.search);
    if (m) t = m[1].toLowerCase();
  } catch (e) {}
  // 2) Visitor's own toggle on this page.
  if (!t) { try { t = localStorage.getItem('fullblood_theme'); } catch (e) {} }
  // 3) When embedded, follow the host document's theme.
  if (!t) {
    try {
      var pd = window.parent && window.parent.document;
      if (pd && pd !== document) t = pd.documentElement.classList.contains('dark') ? 'dark' : 'light';
    } catch (e) {}
  }
  // 4) System preference; dark is the default.
  if (!t) t = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
})();
