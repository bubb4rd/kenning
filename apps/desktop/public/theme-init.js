(function () {
  var pref = "system";
  try {
    var raw = window.localStorage.getItem("kenning.ui.prefs.v1");
    if (raw) {
      var parsed = JSON.parse(raw);
      if (parsed && (parsed.theme === "light" || parsed.theme === "dark" || parsed.theme === "system")) {
        pref = parsed.theme;
      }
    }
  } catch (e) {
    // Ignore storage read errors.
  }
  var resolved = pref;
  if (pref === "system") {
    try {
      resolved =
        typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light";
    } catch (e) {
      resolved = "light";
    }
  }
  document.documentElement.dataset.theme = resolved;
})();
