#!/usr/bin/env node
/**
 * Static Site Generator for OpenClipo Landing Page (Cloudflare Pages).
 * Produces pure, zero-framework, SEO-optimized static HTML, CSS, and JS in `website/dist/`:
 *   - dist/index.html      (English, default)
 *   - dist/vi/index.html   (Vietnamese)
 *   - dist/404.html
 *   - dist/sitemap.xml
 *   - dist/robots.txt
 *   - dist/_headers        (Cloudflare Pages security & caching headers)
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const DIST = resolve(ROOT, "dist");

const SITE_URL = "https://openclipo.com";
const GITHUB_REPO_URL = "https://github.com/vinameo/OpenClipo";
const GITHUB_RELEASES_URL = "https://github.com/vinameo/OpenClipo/releases/latest";
const GITHUB_ISSUES_URL = "https://github.com/vinameo/OpenClipo/issues";
const GITHUB_LICENSE_URL = "https://github.com/vinameo/OpenClipo/blob/production/LICENSE";

const en = JSON.parse(readFileSync(resolve(ROOT, "src/i18n/en.json"), "utf8"));
const vi = JSON.parse(readFileSync(resolve(ROOT, "src/i18n/vi.json"), "utf8"));

function esc(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const ICONS = {
  check: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  download: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  github: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"/></svg>',
  globe: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
  menu: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
  workflow: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M9 9h12M9 15h12"/></svg>',
  providers: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4"/><path d="M14 2v4a2 2 0 0 0 2 2h4M2 15h10M5 12l-3 3 3 3"/></svg>',
  localKits: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"/></svg>',
  storyboard: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 4v16M10 4v16M14 4v16M18 4v16"/></svg>',
  timeline: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/></svg>',
  voice: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>',
  redo: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 2v6h-6"/><path d="M21 13a9 9 0 1 1-3-7.7L21 8"/></svg>',
  ownData: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
  bilingual: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
  macos: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 20h4M12 16v4"/></svg>',
  windows: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="2"/><path d="M12 2v20M2 12h20"/></svg>',
  plus: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
};

function buildJsonLd(locale, copy, canonicalUrl) {
  const softwareApp = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "OpenClipo",
    url: canonicalUrl,
    downloadUrl: GITHUB_RELEASES_URL,
    installUrl: GITHUB_RELEASES_URL,
    softwareVersion: "0.1.0",
    applicationCategory: "MultimediaApplication",
    operatingSystem: "macOS, Windows 10, Windows 11",
    license: "https://opensource.org/licenses/MIT",
    isAccessibleForFree: true,
    inLanguage: locale,
    description: copy.meta.description,
    image: `${SITE_URL}/images/og-cover.jpg`,
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
    },
  };

  const faqPage = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: copy.faq.items.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.a,
      },
    })),
  };

  return JSON.stringify([softwareApp, faqPage]);
}

function renderPage(locale, copy) {
  const isEn = locale === "en";
  const homePath = isEn ? "/" : "/vi/";
  const canonicalUrl = `${SITE_URL}${homePath}`;
  const ogLocale = isEn ? "en_US" : "vi_VN";
  const ogLocaleAlt = isEn ? "vi_VN" : "en_US";

  const featureCards = [
    ["workflow", ICONS.workflow, "badge-violet"],
    ["providers", ICONS.providers, "badge-sky"],
    ["local_kits", ICONS.localKits, "badge-orange"],
    ["storyboard", ICONS.storyboard, "badge-pink"],
    ["timeline", ICONS.timeline, "badge-violet"],
    ["voice", ICONS.voice, "badge-sky"],
    ["redo", ICONS.redo, "badge-orange"],
    ["own_data", ICONS.ownData, "badge-pink"],
    ["bilingual", ICONS.bilingual, "badge-violet"],
  ]
    .map(
      ([key, svg, badge]) => `
          <article class="card">
            <div class="icon-badge ${badge}">${svg}</div>
            <h3>${esc(copy.features[key].title)}</h3>
            <p>${esc(copy.features[key].desc)}</p>
          </article>`,
    )
    .join("");

  const stepRows = ["1", "2", "3", "4", "5", "6"]
    .map(
      (num) => `
              <div class="step-row">
                <div class="step-num">${num}</div>
                <div class="step-content">
                  <h3>${esc(copy.steps[num].title)}</h3>
                  <p>${esc(copy.steps[num].desc)}</p>
                </div>
              </div>`,
    )
    .join("");

  const faqItems = copy.faq.items
    .map(
      (item) => `
          <details class="faq-item">
            <summary>
              <span>${esc(item.q)}</span>
              <span class="faq-plus">${ICONS.plus}</span>
            </summary>
            <div class="faq-answer">${esc(item.a)}</div>
          </details>`,
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="${locale}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(copy.meta.title)}</title>
  <meta name="description" content="${esc(copy.meta.description)}" />
  <meta name="keywords" content="${esc(copy.meta.keywords)}" />
  <meta name="robots" content="index, follow, max-image-preview:large" />
  <meta name="theme-color" content="#09090b" />

  <link rel="canonical" href="${canonicalUrl}" />
  <link rel="alternate" hreflang="en" href="${SITE_URL}/" />
  <link rel="alternate" hreflang="vi" href="${SITE_URL}/vi/" />
  <link rel="alternate" hreflang="x-default" href="${SITE_URL}/" />

  <link rel="icon" href="/favicon.ico" sizes="any" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />

  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="OpenClipo" />
  <meta property="og:title" content="${esc(copy.meta.title)}" />
  <meta property="og:description" content="${esc(copy.meta.description)}" />
  <meta property="og:url" content="${canonicalUrl}" />
  <meta property="og:image" content="${SITE_URL}/images/og-cover.jpg" />
  <meta property="og:image:width" content="1280" />
  <meta property="og:image:height" content="720" />
  <meta property="og:locale" content="${ogLocale}" />
  <meta property="og:locale:alternate" content="${ogLocaleAlt}" />

  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(copy.meta.title)}" />
  <meta name="twitter:description" content="${esc(copy.meta.description)}" />
  <meta name="twitter:image" content="${SITE_URL}/images/og-cover.jpg" />

  <link rel="stylesheet" href="/assets/styles.css" />
  <script type="application/ld+json">${buildJsonLd(locale, copy, canonicalUrl)}</script>
</head>
<body>
  <header class="site-header">
    <div class="container header-inner">
      <a href="${homePath}" class="brand-link">
        <img src="/images/openclipo-logo.png" alt="" width="30" height="30" class="brand-logo" />
        <span>OpenClipo</span>
      </a>

      <nav class="desktop-nav" aria-label="${esc(copy.nav.sections_label)}">
        <a href="#features">${esc(copy.nav.features)}</a>
        <a href="#workflow">${esc(copy.nav.workflow)}</a>
        <a href="#open-source">${esc(copy.nav.opensource)}</a>
        <a href="#platforms">${esc(copy.nav.platforms)}</a>
        <a href="#faq">${esc(copy.nav.faq)}</a>
      </nav>

      <div class="header-actions">
        <a href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-outline">
          ${ICONS.github}
          <span>${esc(copy.nav.github)}</span>
        </a>
        <a href="${GITHUB_RELEASES_URL}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-primary" data-download-cta>
          ${ICONS.download}
          <span>${esc(copy.nav.download)}</span>
        </a>
        <div class="lang-switcher" role="navigation" aria-label="${esc(copy.nav.language)}">
          ${ICONS.globe}
          <a href="/" lang="en" data-lang-switch="en" ${isEn ? 'aria-current="page"' : ""}>EN</a>
          <span aria-hidden="true">|</span>
          <a href="/vi/" lang="vi" data-lang-switch="vi" ${!isEn ? 'aria-current="page"' : ""}>VI</a>
        </div>
        <button type="button" class="menu-toggle" aria-expanded="false" aria-label="${esc(copy.nav.menu_toggle)}" data-menu-toggle>
          ${ICONS.menu}
        </button>
      </div>
    </div>
    <div class="mobile-menu" hidden data-mobile-menu>
      <nav aria-label="${esc(copy.nav.sections_label)}">
        <a href="#features">${esc(copy.nav.features)}</a>
        <a href="#workflow">${esc(copy.nav.workflow)}</a>
        <a href="#open-source">${esc(copy.nav.opensource)}</a>
        <a href="#platforms">${esc(copy.nav.platforms)}</a>
        <a href="#faq">${esc(copy.nav.faq)}</a>
        <a href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer">${esc(copy.nav.github)}</a>
      </nav>
    </div>
  </header>

  <main>
    <!-- Hero -->
    <section class="hero">
      <div class="hero-glow" aria-hidden="true">
        <div class="glow-orb-1"></div>
        <div class="glow-orb-2"></div>
      </div>

      <div class="container" style="position: relative; z-index: 1;">
        <div class="hero-badge fade-up">${esc(copy.hero.badge)}</div>

        <h1 class="hero-title fade-up">
          ${esc(copy.hero.title)}<br />
          <span class="text-gradient">${esc(copy.hero.title_highlight)}</span>
        </h1>

        <p class="hero-subtitle fade-up">${esc(copy.hero.subtitle)}</p>

        <div class="hero-ctas fade-up">
          <a href="${GITHUB_RELEASES_URL}" target="_blank" rel="noopener noreferrer" class="btn btn-primary" data-download-cta>
            ${ICONS.download}
            <span>${esc(copy.hero.cta_download)}</span>
          </a>
          <a href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer" class="btn btn-outline">
            ${ICONS.github}
            <span>${esc(copy.hero.cta_github)}</span>
          </a>
        </div>

        <p
          class="os-hint fade-up"
          data-os-hint
          data-hint-macos="${esc(copy.hero.os_hint_macos)}"
          data-hint-windows="${esc(copy.hero.os_hint_windows)}"
        >${esc(copy.hero.os_hint_default)}</p>

        <div class="hero-perks fade-up">
          <span class="perk-item"><span style="color:#a78bfa;display:inline-flex">${ICONS.check}</span> ${esc(copy.hero.perk_no_login)}</span>
          <span class="perk-item"><span style="color:#a78bfa;display:inline-flex">${ICONS.check}</span> ${esc(copy.hero.perk_no_watermark)}</span>
          <span class="perk-item"><span style="color:#a78bfa;display:inline-flex">${ICONS.check}</span> ${esc(copy.hero.perk_bilingual)}</span>
        </div>

        <!-- Studio Mockup -->
        <div class="mockup-wrap fade-up" aria-hidden="true">
          <div class="mockup-shell">
            <div class="mockup-topbar">
              <div class="window-dots"><span></span><span></span><span></span></div>
              <div class="mockup-steps">
                <span class="step-inactive">${esc(copy.steps["1"].title)}</span>
                <span class="step-inactive">${esc(copy.steps["2"].title)}</span>
                <span class="step-active">${esc(copy.steps["3"].title)}</span>
                <span class="step-inactive">${esc(copy.steps["4"].title)}</span>
                <span class="step-inactive">${esc(copy.steps["5"].title)}</span>
                <span class="step-inactive">${esc(copy.steps["6"].title)}</span>
              </div>
            </div>

            <div class="mockup-body">
              <div class="mockup-sidebar">
                <div class="mockup-project-title">${esc(copy.mockup.project)}</div>
                <div class="mockup-label">${esc(copy.mockup.scenes)}</div>
                <div class="mockup-scene-list">
                  <div class="mockup-scene-item active">${esc(copy.mockup.scene_1)}</div>
                  <div class="mockup-scene-item">${esc(copy.mockup.scene_2)}</div>
                  <div class="mockup-scene-item">${esc(copy.mockup.scene_3)}</div>
                  <div class="mockup-scene-item">${esc(copy.mockup.scene_4)}</div>
                </div>
              </div>

              <div class="mockup-center">
                <div class="mockup-stage-frame">
                  <img src="/images/landing/scene-1.jpg" alt="" width="1280" height="720" decoding="async" />
                </div>
                <div class="mockup-thumbs">
                  <div class="mockup-thumb active"><img src="/images/landing/scene-1.jpg" alt="" width="320" height="180" loading="lazy" decoding="async" /></div>
                  <div class="mockup-thumb"><img src="/images/landing/scene-2.jpg" alt="" width="320" height="180" loading="lazy" decoding="async" /></div>
                  <div class="mockup-thumb"><img src="/images/landing/scene-3.jpg" alt="" width="320" height="180" loading="lazy" decoding="async" /></div>
                  <div class="mockup-thumb"><img src="/images/landing/scene-4.jpg" alt="" width="320" height="180" loading="lazy" decoding="async" /></div>
                </div>
              </div>

              <div class="mockup-inspector">
                <div class="mockup-label">${esc(copy.mockup.inspector)}</div>
                <div style="font-size:0.85rem;font-weight:600;color:#e4e4e7;margin-bottom:0.5rem;">${esc(copy.mockup.image_prompt)}</div>
                <div class="mockup-prompt-box">
                  A charming little red brick house on a rolling green hill, sunny morning, fairytale picture book illustration, detailed, 16:9
                </div>
              </div>
            </div>

            <div class="mockup-timeline">
              <div class="timeline-row">
                <div class="timeline-label">${esc(copy.mockup.track_video)}</div>
                <div class="timeline-track"><div class="track-bar track-violet"></div></div>
              </div>
              <div class="timeline-row">
                <div class="timeline-label">${esc(copy.mockup.track_voice)}</div>
                <div class="timeline-track"><div class="track-bar track-sky"></div></div>
              </div>
              <div class="timeline-row">
                <div class="timeline-label">${esc(copy.mockup.track_music)}</div>
                <div class="timeline-track"><div class="track-bar track-pink"></div></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- Provider Strip -->
    <section class="provider-strip">
      <div class="container">
        <p>${esc(copy.providers.title)}</p>
        <div class="provider-list">
          <span>Gemini</span>
          <span>Google Flow</span>
          <span>OpenAI</span>
          <span>Claude</span>
          <span>${esc(copy.providers.voice_kit)}</span>
        </div>
      </div>
    </section>

    <!-- Features -->
    <section id="features" class="section">
      <div class="container">
        <div class="section-header">
          <h2 class="section-title">${esc(copy.features.title)}</h2>
          <p class="section-subtitle">${esc(copy.features.subtitle)}</p>
        </div>
        <div class="grid-3">${featureCards}
        </div>
      </div>
    </section>

    <!-- 6-Step Workflow -->
    <section id="workflow" class="section section-alt">
      <div class="container">
        <div class="section-header">
          <h2 class="section-title">${esc(copy.steps.title)}</h2>
          <p class="section-subtitle">${esc(copy.steps.subtitle)}</p>
        </div>
        <div class="workflow-layout">
          <div class="steps-list">${stepRows}
          </div>
          <div class="workflow-art">
            <img src="/images/landing/characters.jpg" alt="${esc(copy.steps.image_alt)}" width="1280" height="720" loading="lazy" decoding="async" />
          </div>
        </div>
      </div>
    </section>

    <!-- AI Choice -->
    <section id="ai" class="section">
      <div class="container">
        <div class="section-header">
          <h2 class="section-title">${esc(copy.ai.title)}</h2>
          <p class="section-subtitle">${esc(copy.ai.subtitle)}</p>
        </div>
        <div class="grid-2">
          <div class="card">
            <h3>${esc(copy.ai.local_title)}</h3>
            <p>${esc(copy.ai.local_desc)}</p>
          </div>
          <div class="card">
            <h3>${esc(copy.ai.cloud_title)}</h3>
            <p>${esc(copy.ai.cloud_desc)}</p>
          </div>
        </div>
        <div class="table-wrap">
          <table class="ai-table">
            <thead>
              <tr>
                <th>${esc(copy.ai.col_task)}</th>
                <th>${esc(copy.ai.col_local)}</th>
                <th>${esc(copy.ai.col_cloud)}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>${esc(copy.ai.kind_text)}</td>
                <td>Gemini Bridge (:8775)</td>
                <td>OpenAI, Gemini API, Claude</td>
              </tr>
              <tr>
                <td>${esc(copy.ai.kind_image)}</td>
                <td>Gemini Bridge (:8775), Flow Bridge (:8776)</td>
                <td>OpenAI, Gemini API</td>
              </tr>
              <tr>
                <td>${esc(copy.ai.kind_video)}</td>
                <td>Flow Bridge (:8776 — Omni Flash &amp; Veo)</td>
                <td>—</td>
              </tr>
              <tr>
                <td>${esc(copy.ai.kind_voice)}</td>
                <td>Voice Colab (:8777 — OmniVoice)</td>
                <td>—</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- Free & Open Source -->
    <section id="open-source" class="section section-alt">
      <div class="container">
        <div class="free-layout">
          <div class="free-copy">
            <h2 class="section-title">${esc(copy.free.title)}</h2>
            <p class="section-subtitle">${esc(copy.free.subtitle)}</p>
            <ul class="checklist">
              <li><span style="color:#a78bfa;display:inline-flex;margin-top:2px">${ICONS.check}</span> <span>${esc(copy.free.no_login)}</span></li>
              <li><span style="color:#a78bfa;display:inline-flex;margin-top:2px">${ICONS.check}</span> <span>${esc(copy.free.no_setup)}</span></li>
              <li><span style="color:#a78bfa;display:inline-flex;margin-top:2px">${ICONS.check}</span> <span>${esc(copy.free.no_watermark)}</span></li>
              <li><span style="color:#a78bfa;display:inline-flex;margin-top:2px">${ICONS.check}</span> <span>${esc(copy.free.mit_license)}</span></li>
            </ul>
            <p class="free-note">${esc(copy.free.note)}</p>
          </div>
          <div class="price-card">
            <div class="price-value">${esc(copy.free.price)}</div>
            <div class="price-period">${esc(copy.free.price_period)}</div>
            <a href="${GITHUB_RELEASES_URL}" target="_blank" rel="noopener noreferrer" class="btn btn-primary" style="width: 100%;" data-download-cta>
              ${ICONS.download}
              <span>${esc(copy.free.card_cta)}</span>
            </a>
            <div class="price-sub">${esc(copy.free.card_sub)}</div>
          </div>
        </div>
      </div>
    </section>

    <!-- Platforms -->
    <section id="platforms" class="section">
      <div class="container">
        <div class="section-header">
          <h2 class="section-title">${esc(copy.platforms.title)}</h2>
          <p class="section-subtitle">${esc(copy.platforms.subtitle)}</p>
        </div>
        <div class="grid-2" style="max-width: 56rem; margin: 0 auto;">
          <article class="card">
            <div class="icon-badge badge-neutral">${ICONS.macos}</div>
            <h3>${esc(copy.platforms.macos_title)}</h3>
            <p>${esc(copy.platforms.macos_desc)}</p>
            <a href="${GITHUB_RELEASES_URL}" target="_blank" rel="noopener noreferrer" class="platform-link" data-download-cta>
              ${ICONS.download}
              <span>${esc(copy.platforms.download_macos)}</span>
            </a>
          </article>
          <article class="card">
            <div class="icon-badge badge-neutral">${ICONS.windows}</div>
            <h3>${esc(copy.platforms.windows_title)}</h3>
            <p>${esc(copy.platforms.windows_desc)}</p>
            <a href="${GITHUB_RELEASES_URL}" target="_blank" rel="noopener noreferrer" class="platform-link" data-download-cta>
              ${ICONS.download}
              <span>${esc(copy.platforms.download_windows)}</span>
            </a>
          </article>
        </div>
      </div>
    </section>

    <!-- FAQ -->
    <section id="faq" class="section section-alt">
      <div class="container">
        <div class="section-header">
          <h2 class="section-title">${esc(copy.faq.title)}</h2>
        </div>
        <div class="faq-list">${faqItems}
        </div>
      </div>
    </section>

    <!-- Final CTA -->
    <section class="final-cta">
      <div class="final-backdrop" aria-hidden="true">
        <img src="/images/landing/cta-backdrop.jpg" alt="" width="1280" height="720" loading="lazy" decoding="async" />
        <div class="final-overlay"></div>
      </div>
      <div class="container final-inner">
        <h2 class="section-title" style="max-width: 42rem; margin: 0 auto 1rem;">${esc(copy.final.title)}</h2>
        <p class="section-subtitle" style="max-width: 36rem; margin: 0 auto 2.25rem; color: #d4d4d8;">${esc(copy.final.subtitle)}</p>
        <div class="hero-ctas" style="margin-top: 0;">
          <a href="${GITHUB_RELEASES_URL}" target="_blank" rel="noopener noreferrer" class="btn btn-primary" data-download-cta>
            ${ICONS.download}
            <span>${esc(copy.hero.cta_download)}</span>
          </a>
          <a href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer" class="btn btn-outline">
            ${ICONS.github}
            <span>${esc(copy.hero.cta_github)}</span>
          </a>
        </div>
      </div>
    </section>
  </main>

  <footer class="site-footer">
    <div class="container footer-top">
      <div class="footer-brand">
        <a href="${homePath}" class="brand-link">
          <img src="/images/openclipo-logo.png" alt="" width="28" height="28" class="brand-logo" />
          <span>OpenClipo</span>
        </a>
        <p>${esc(copy.footer.description)}</p>
      </div>
      <div class="footer-cols">
        <div class="footer-col">
          <h3>${esc(copy.footer.product)}</h3>
          <a href="#features">${esc(copy.nav.features)}</a>
          <a href="#workflow">${esc(copy.nav.workflow)}</a>
          <a href="#platforms">${esc(copy.nav.platforms)}</a>
          <a href="#faq">${esc(copy.nav.faq)}</a>
        </div>
        <div class="footer-col">
          <h3>${esc(copy.footer.opensource)}</h3>
          <a href="${GITHUB_RELEASES_URL}" target="_blank" rel="noopener noreferrer" data-download-cta>${esc(copy.footer.releases)}</a>
          <a href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer">${esc(copy.footer.source)}</a>
          <a href="${GITHUB_ISSUES_URL}" target="_blank" rel="noopener noreferrer">${esc(copy.footer.issues)}</a>
          <a href="${GITHUB_LICENSE_URL}" target="_blank" rel="noopener noreferrer">${esc(copy.footer.license)}</a>
        </div>
      </div>
    </div>
    <div class="container footer-bottom">
      <span>&copy; ${new Date().getUTCFullYear()} OpenClipo Contributors</span>
      <span>${esc(copy.footer.tagline)}</span>
    </div>
  </footer>

  <script src="/assets/main.js" defer></script>
</body>
</html>
`;
}

function render404() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>404 — OpenClipo</title>
  <meta name="robots" content="noindex" />
  <link rel="icon" href="/favicon.ico" sizes="any" />
  <link rel="stylesheet" href="/assets/styles.css" />
</head>
<body>
  <main style="flex:1;display:flex;align-items:center;justify-content:center;text-align:center;padding:3rem 1.5rem;">
    <div>
      <img src="/images/openclipo-logo.png" alt="OpenClipo" width="48" height="48" style="margin:0 auto 1.25rem;border-radius:0.65rem;" />
      <h1 style="color:#fff;font-size:2rem;margin:0 0 0.75rem;">Page not found</h1>
      <p style="color:#a1a1aa;margin:0 0 1.75rem;">The page you requested does not exist.</p>
      <a href="/" class="btn btn-primary">Back to OpenClipo Home</a>
    </div>
  </main>
</body>
</html>
`;
}

const SITEMAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml">
  <url>
    <loc>${SITE_URL}/</loc>
    <xhtml:link rel="alternate" hreflang="en" href="${SITE_URL}/" />
    <xhtml:link rel="alternate" hreflang="vi" href="${SITE_URL}/vi/" />
    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE_URL}/" />
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${SITE_URL}/vi/</loc>
    <xhtml:link rel="alternate" hreflang="en" href="${SITE_URL}/" />
    <xhtml:link rel="alternate" hreflang="vi" href="${SITE_URL}/vi/" />
    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE_URL}/" />
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>
</urlset>
`;

const ROBOTS_TXT = `User-agent: *
Allow: /

Sitemap: ${SITE_URL}/sitemap.xml
`;

const CLOUDFLARE_HEADERS = `/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/images/*
  Cache-Control: public, max-age=2592000
`;

function build() {
  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(resolve(DIST, "vi"), { recursive: true });
  mkdirSync(resolve(DIST, "assets"), { recursive: true });

  // Copy static public assets (favicon, apple-touch-icon, images)
  cpSync(resolve(ROOT, "public"), DIST, { recursive: true });

  // Copy stylesheet and client script
  cpSync(resolve(ROOT, "src/styles.css"), resolve(DIST, "assets/styles.css"));
  cpSync(resolve(ROOT, "src/client.js"), resolve(DIST, "assets/main.js"));

  // Pre-render English (/) and Vietnamese (/vi/) HTML + 404 + SEO files
  writeFileSync(resolve(DIST, "index.html"), renderPage("en", en), "utf8");
  writeFileSync(resolve(DIST, "vi/index.html"), renderPage("vi", vi), "utf8");
  writeFileSync(resolve(DIST, "404.html"), render404(), "utf8");
  writeFileSync(resolve(DIST, "sitemap.xml"), SITEMAP_XML, "utf8");
  writeFileSync(resolve(DIST, "robots.txt"), ROBOTS_TXT, "utf8");
  writeFileSync(resolve(DIST, "_headers"), CLOUDFLARE_HEADERS, "utf8");

  console.log(`Built static website to ${DIST} (/, /vi/, 404.html, sitemap.xml, robots.txt, _headers)`);
}

build();
