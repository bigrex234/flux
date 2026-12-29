/* Shared appearance preference. All controls remain keyboard-accessible. */
(() => {
  let stored;
  try { stored = localStorage.getItem("flux-theme"); } catch {}
  let theme = stored === "light" || stored === "dark" ? stored : "dark";
  const apply = () => {
    document.documentElement.dataset.theme = theme;
    document.querySelectorAll(".theme-toggle").forEach(button => {
      button.textContent = theme === "dark" ? "☀" : "☾";
      button.setAttribute("aria-label", `Switch to ${theme === "dark" ? "light" : "dark"} theme`);
    });
  };
  apply();
  document.querySelectorAll(".theme-toggle").forEach(button => button.addEventListener("click", () => {
    theme = theme === "dark" ? "light" : "dark";
    try { localStorage.setItem("flux-theme", theme); } catch {}
    apply();
  }));
})();
