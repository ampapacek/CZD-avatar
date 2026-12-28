// The admin page: the theme toggle and the statistics. The server gives the page only to admins.
import { initAdminStats } from "./admin-stats.js";

const themeToggle = document.querySelector("#themeToggle");

function showThemeAction() {
  const isDark = document.body.dataset.theme === "dark";
  themeToggle.title = isDark ? "Přepnout na světlý motiv" : "Přepnout na tmavý motiv";
  themeToggle.setAttribute("aria-label", themeToggle.title);
  document.querySelector("#themeToggleLabel").textContent = isDark ? "Světlý" : "Tmavý";
}

themeToggle.addEventListener("click", () => {
  const theme = document.body.dataset.theme === "dark" ? "light" : "dark";
  document.body.dataset.theme = theme;
  try {
    localStorage.setItem("theme", theme);
  } catch {
    /* localStorage unavailable: the theme changes for this page only. */
  }
  showThemeAction();
});

showThemeAction();
initAdminStats();
