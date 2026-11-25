// The workbench runs inside Strukt's app window, not in a browser tab, so no browser owns
// ⌘⌥← / ⌘⌥→ (previous and next editor) or ⌘1 to ⌘9 (focus an editor group). VS Code's web
// build drops those keybindings unless the page runs as an installed app, which it reads once,
// from the `display-mode` media query, as its modules load. This answers that query as an
// installed app would. A classic script, so it runs before every module the page loads.
/* global window */
(function () {
  var query = /display-mode:\s*(standalone|window-controls-overlay)/;
  var original = window.matchMedia;
  if (typeof original !== 'function') return;
  window.matchMedia = function (media) {
    var list = original.call(window, media);
    if (!query.test(media)) return list;
    return new Proxy(list, {
      get: function (target, key) {
        if (key === 'matches') return true;
        var value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  };
})();
