# OpenClipo Static Landing Page (`website/`)

Pure static **HTML + CSS + JS** landing page for [openclipo.com](https://openclipo.com), pre-rendered in English (`/`) and Vietnamese (`/vi/`) with zero external runtime dependencies.

## Local Build & Test

```bash
cd website
node scripts/build.mjs          # Generates dist/ (index.html, vi/index.html, assets/, sitemap.xml, robots.txt, _headers)
node --test tests/landing.test.mjs
node scripts/serve.mjs          # Local preview at http://127.0.0.1:4321
```

## Deploy on Cloudflare Pages

Connect `vinameo/OpenClipo` to **Cloudflare Pages** with:

- **Framework preset:** `None`
- **Root directory:** `website`
- **Build command:** `node scripts/build.mjs`
- **Build output directory:** `dist`
