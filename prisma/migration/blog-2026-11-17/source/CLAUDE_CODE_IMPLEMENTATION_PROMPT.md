# Claude Code Task — Mezbaha Teknolojileri / 3 New Multilingual SEO Blog Posts

The attached SEO package contains the complete articles and original photos. **Implement into the existing project, but do not generate/rewrite article copy, do not alter unrelated production data, and do not deploy automatically.**

## 1. Audit the project first

- Find existing blog CMS/schema, article creation or seed scripts, locales (EN/TR/RU/DE/FR/AR), image storage/upload, slug resolver, canonical/hreflang, RSS/sitemap, metadata/OG, admin UI and any currently scheduled drafts.
- Read `../research/USA_COMPETITORS_KEYWORDS.md`, `../research/SEO_METADATA_18_LOCALES.csv`, and the 18 Markdown files. Inspect the real DB field names and migration history before changing data.
- Confirm existing site paths (EN `/blog/:slug`; translations may be `/:locale/blog/:slug`). If the route differs, adjust the metadata and internal links for the actual route; preserve unique canonical per language.
- Confirm that all six locales exist. Do not silently drop any translation or turn each translation into a standalone unlinked article.

## 2. Import 3 article groups, with 6 language variants each

- Use `blog_import_payload.json` as CMS-agnostic source, mapping to *actual* data model. Prefer the existing admin/create-article workflow over direct SQL. Never overwrite an unrelated post.
- Stable grouping: `halal-cattle-restraint-01`, `-02`, `-03`. Same logical slug may be shared between locales if router supports it; ensure unique URL per locale. Idempotent upsert by stable identity **only with safe conflict checks**.
- Source language EN. Add TR, RU, DE, FR and AR from the exact localized text. Arabic must render `lang="ar" dir="rtl"` in article content while the rest of the site behaves normally.
- Keep each post **draft** (or preview mode). Do not invent publishedAt or claim live publication before human review.
- Map each cover image **exactly once**: article 01 -> asset 01, 02 -> asset 02, 03 -> asset 03. Preserve originals; upload via existing media pipeline, use descriptive filename and localized alt. Set sensible size/responsive `srcset` if existing platform supports it, without visually changing photos.
- Preserve headings, tables, bullet points, FAQs, referenced links, and citations. Remove accidental Markdown artifacts if CMS stores rich HTML, but do not alter meaning.

## 3. Required SEO fields, 18 pages

- Unique localized H1/title, primary focus keyword, secondary tags, meta title, meta description, canonical URL, OpenGraph title/description, cover/OG image and localized alt text: all supplied.
- Only output self-canonical for published language URLs. Add all `hreflang` alternates once the 6 live pages exist; add `x-default` only if the project already has a deliberate default strategy.
- Include BlogPosting/Article structured data for actually rendered information, with real author/organization, actual publish date and valid image URL. Do not make up prices, ratings, FAQ rich-result eligibility, approvals or product specs.
- Add contextual product-link CTA for each post to `https://www.mezbahateknolojileri.com/product/halal-cattle-stunning-box` and related-article links among the three posts when live. Distinguish blog titles to avoid cannibalizing existing `cattle-stunning-systems-guide`.
- Put published pages in sitemap.xml by locale; keep drafts out of sitemap and index using noindex only if preview routes are externally accessible.

## 4. Safety and QA

- Maintain technical truth: the pictured product is the **upright full-pneumatic AISI 304** restraint box (2700 × 1000 × 2100 mm; neck apparatus; under-lift; rear pushing arm). Do not claim this product rotates, stuns by itself, has certified halal/CE status, guaranteed capacity, or no electrical hazards.
- US law permits stipulated methods and a ritual-slaughter route; legal and certifier approval is plant-specific. Keep the nuance in all locales.
- Validate sanitized Markdown/HTML (prevent XSS), internal links, image dimensions, OpenGraph output, canonical path, hreflang reciprocity, and SEO title/description length.
- Run type checks, build and app-specific tests. Add a minimal article slug/locale smoke test and ensure none of the existing blog posts changed. Report changes, commit hash only if explicitly told to commit, and preview URLs.
- **Do not run DB migrations or write to production without first presenting a dry-run summary and receiving explicit approval. Do not deploy, restart PM2 or adjust Nginx during this content task.**

## 5. Deliverable response

Return a table: article ID, English H1, cover image, five translation statuses, canonical target, import status, build/test result, blockers and exactly which production changes need approval. User will choose when to publish.
