import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const DIST = resolve(ROOT, "dist");
const STUDIO_ICONS = resolve(ROOT, "../studio/src-tauri/icons");

const EXPECTED_RELEASE_URL = "https://github.com/vinameo/OpenClipo/releases/latest";

test("pre-renders English default (/) and Vietnamese (/vi/) static HTML pages", () => {
  const enHtml = readFileSync(resolve(DIST, "index.html"), "utf8");
  const viHtml = readFileSync(resolve(DIST, "vi/index.html"), "utf8");

  assert.match(enHtml, /<html lang="en">/);
  assert.match(viHtml, /<html lang="vi">/);

  // English default SEO & hreflang
  assert.match(enHtml, /<link rel="canonical" href="https:\/\/openclipo\.com\/"\s*\/>/);
  assert.match(enHtml, /<link rel="alternate" hreflang="en" href="https:\/\/openclipo\.com\/"\s*\/>/);
  assert.match(enHtml, /<link rel="alternate" hreflang="vi" href="https:\/\/openclipo\.com\/vi\/"\s*\/>/);
  assert.match(enHtml, /<link rel="alternate" hreflang="x-default" href="https:\/\/openclipo\.com\/"\s*\/>/);

  // Vietnamese SEO & canonical
  assert.match(viHtml, /<link rel="canonical" href="https:\/\/openclipo\.com\/vi\/"\s*\/>/);
  assert.match(viHtml, /Làm phim hoạt hình 2D bằng AI/);
});

test("every download CTA points directly to GitHub Releases and zero login/register routes exist", () => {
  for (const rel of ["index.html", "vi/index.html"]) {
    const html = readFileSync(resolve(DIST, rel), "utf8");
    const ctas = [...html.matchAll(/<a\b[^>]*data-download-cta[^>]*>/g)].map((m) => m[0]);
    assert.ok(ctas.length >= 5, `${rel} should have at least 5 download CTAs, found ${ctas.length}`);
    for (const tag of ctas) {
      assert.ok(
        tag.includes(`href="${EXPECTED_RELEASE_URL}"`),
        `Expected CTA in ${rel} to link to ${EXPECTED_RELEASE_URL}, got: ${tag}`,
      );
    }

    assert.doesNotMatch(html, /\/login\b|\/register\b|\/admin\b|\/user\b/);
  }
});

test("embeds valid SoftwareApplication and FAQPage JSON-LD structured data", () => {
  for (const rel of ["index.html", "vi/index.html"]) {
    const html = readFileSync(resolve(DIST, rel), "utf8");
    const match = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(match, `Missing JSON-LD script in ${rel}`);
    const parsed = JSON.parse(match[1]);
    assert.ok(Array.isArray(parsed) && parsed.length === 2);
    assert.equal(parsed[0]["@type"], "SoftwareApplication");
    assert.equal(parsed[0].downloadUrl, EXPECTED_RELEASE_URL);
    assert.equal(parsed[1]["@type"], "FAQPage");
    assert.ok(parsed[1].mainEntity.length >= 5);
  }
});

test("every local asset referenced in HTML exists in dist/ plus Cloudflare Pages SEO files", () => {
  for (const required of ["assets/styles.css", "assets/main.js", "sitemap.xml", "robots.txt", "_headers", "404.html"]) {
    assert.ok(existsSync(resolve(DIST, required)), `Missing dist/${required}`);
  }

  const enHtml = readFileSync(resolve(DIST, "index.html"), "utf8");
  const assetRefs = [...enHtml.matchAll(/(?:src|href)="(\/[^"#?]+)"/g)]
    .map((m) => m[1])
    .filter((p) => p !== "/" && p !== "/vi/");

  for (const ref of assetRefs) {
    const diskPath = resolve(DIST, ref.slice(1));
    assert.ok(existsSync(diskPath), `Broken local asset reference ${ref} -> ${diskPath}`);
  }

  // Brand logo byte parity with Studio desktop icon
  const siteLogo = readFileSync(resolve(DIST, "images/openclipo-logo.png"));
  const studioLogo = readFileSync(resolve(STUDIO_ICONS, "128x128.png"));
  assert.ok(siteLogo.equals(studioLogo), "Website logo should match studio 128x128.png icon");
});
