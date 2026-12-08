/** Theme persistence and toggle labels. Dark is the default. */

import { $$, safeStorageGet, safeStorageSet } from "./utils.js";

const STORAGE_KEY = "resulint.theme";

function currentTheme() {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function applyTheme(theme) {
  const next = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  document.querySelector('meta[name="theme-color"]')?.setAttribute(
    "content",
    next === "light" ? "#f3f4ee" : "#0b0d0c",
  );

  $$("[data-theme-label]").forEach((node) => {
    node.textContent = `theme: ${next}`;
  });
  $$("[data-theme-status]").forEach((node) => {
    node.textContent = `theme: ${next}`;
  });
  $$("[data-theme-toggle]").forEach((button) => {
    button.setAttribute(
      "aria-label",
      next === "light" ? "Switch to dark theme" : "Switch to light theme",
    );
  });
}

function initTheme() {
  const stored = safeStorageGet(STORAGE_KEY);
  applyTheme(stored === "light" || stored === "dark" ? stored : "dark");

  $$("[data-theme-toggle]").forEach((button) => {
    button.addEventListener("click", () => {
      const next = currentTheme() === "light" ? "dark" : "light";
      applyTheme(next);
      safeStorageSet(STORAGE_KEY, next);
    });
  });

  globalThis.addEventListener?.("storage", (event) => {
    if (event.key === STORAGE_KEY && (event.newValue === "light" || event.newValue === "dark")) {
      applyTheme(event.newValue);
    }
  });
}

initTheme();
