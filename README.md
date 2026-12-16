# Vantage Construct — demo website

Fictional construction & engineering company website built as a portfolio demonstration by MJR Lion's.

- `public/index.html` — the complete site: public pages, 3D hero, quotation wizard, client portal (`#/portal`) and admin panel (`#/admin`).
- `src/worker.js` — API for client **Site Updates**: private project codes, daily reports, video links and photos (stored in Cloudflare KV `SITE`). Admin calls need the `ADMIN_KEY` secret set on the Worker.
- `wrangler.jsonc` — Cloudflare Workers config (static assets + API). Every push to `main` deploys automatically.

All company names, projects, figures and testimonials are fictional sample content. Demo data is stored in each visitor's browser.
