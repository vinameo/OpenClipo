/**
 * OpenClipo Static Landing Page — Progressive Enhancement Script
 * Pure vanilla JS (zero dependencies): mobile nav drawer, OS hint label, language preference memory.
 */
(function () {
  "use strict";

  // Mobile navigation menu toggle
  const toggleBtn = document.querySelector("[data-menu-toggle]");
  const mobileMenu = document.querySelector("[data-mobile-menu]");
  if (toggleBtn && mobileMenu) {
    toggleBtn.addEventListener("click", function () {
      const expanded = toggleBtn.getAttribute("aria-expanded") === "true";
      toggleBtn.setAttribute("aria-expanded", String(!expanded));
      mobileMenu.hidden = expanded;
    });
    mobileMenu.querySelectorAll("a").forEach(function (link) {
      link.addEventListener("click", function () {
        toggleBtn.setAttribute("aria-expanded", "false");
        mobileMenu.hidden = true;
      });
    });
  }

  // Persist explicit user language switch in localStorage
  document.querySelectorAll("[data-lang-switch]").forEach(function (el) {
    el.addEventListener("click", function () {
      try {
        const targetLang = el.getAttribute("data-lang-switch");
        if (targetLang) {
          localStorage.setItem("openclipo.site.lang", targetLang);
        }
      } catch (_err) {
        // Ignore storage restrictions in private browsing
      }
    });
  });

  // Subtle OS hint beneath Hero CTA (all download links still go directly to GitHub Releases)
  const osHint = document.querySelector("[data-os-hint]");
  if (osHint) {
    const ua = (navigator.userAgent || "").toLowerCase();
    const platform = (navigator.platform || "").toLowerCase();
    if (ua.includes("mac") || platform.includes("mac")) {
      const macText = osHint.getAttribute("data-hint-macos");
      if (macText) osHint.textContent = macText;
    } else if (ua.includes("win") || platform.includes("win")) {
      const winText = osHint.getAttribute("data-hint-windows");
      if (winText) osHint.textContent = winText;
    }
  }
})();
