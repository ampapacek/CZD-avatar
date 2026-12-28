// The admin page: the theme toggle and the tabs. The server gives the page only to admins.
import { initAdminStats } from "./admin-stats.js";
import { initAdminUsers, loadAdminUsers } from "./admin-users.js";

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

// The tab is in the address (`#users`), so a reload and the back button keep it.
function showTab() {
  const users = window.location.hash === "#users";
  for (const link of document.querySelectorAll("[data-admin-tab]")) {
    if ((link.dataset.adminTab === "users") === users) {
      link.setAttribute("aria-current", "page");
    } else {
      link.removeAttribute("aria-current");
    }
  }
  document.querySelector("#statsPanel").hidden = users;
  document.querySelector("#usersPanel").hidden = !users;
  if (users) {
    loadAdminUsers();
  }
}

showThemeAction();
initAdminStats();
initAdminUsers();
window.addEventListener("hashchange", showTab);
showTab();
