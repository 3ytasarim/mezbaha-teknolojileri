# Mezbaha Teknolojileri — 3 Halal Cattle Box SEO Blogs

**Delivery:** 3 distinct English-first blog articles, each paired with one user-supplied photo and **complete content in English, Turkish, Russian, German, French and Arabic**. Total: **18 Markdown files** + 3 machine-readable article records + 3 images + SEO/research/import documentation.

## Image-to-article mapping

| Image | Article folder | Content intent |
|---|---|---|
| `assets/01-halal-cattle-restraint-box-front.jpeg` | `articles/01-*` | Upright pneumatic cattle box, neck assembly and operation |
| `assets/02-pneumatic-cattle-restraint-box-angle.jpeg` | `articles/02-*` | Pneumatic vs hydraulic engineering comparison |
| `assets/03-halal-cattle-slaughter-line-side-view.jpeg` | `articles/03-*` | Facility layout, controls and RFQ documentation |

## How to use

1. Open `research/USA_COMPETITORS_KEYWORDS.md` for U.S. competitor and keyword logic.
2. Review each article’s `en.md` and the five translations `tr.md`, `ru.md`, `de.md`, `fr.md`, `ar.md`.
3. Use `research/SEO_METADATA_18_LOCALES.csv` to verify tags, titles, descriptions, canonical paths and alt text.
4. Read `claude_code/CLAUDE_CODE_IMPLEMENTATION_PROMPT.md`, then give the project and this folder to Claude Code.
5. `claude_code/blog_import_payload.json` is a **CMS-agnostic hand-off**, not a command to import blindly. Keep all articles **draft** until reviewed.

## Critical notes

- Main English site: `https://www.mezbahateknolojileri.com` and product page: `https://www.mezbahateknolojileri.com/product/halal-cattle-stunning-box`.
- English path presumed `/blog/<slug>` and translated paths presumed `/<locale>/blog/<slug>`. Claude Code must validate the app’s actual router and canonical implementation before publishing.
- All photos are unchanged original user uploads; no invented hardware is added.
- Never describe the pictured upright pneumatic product as hydraulic, rotary, an integrated stunner, or automatically approved by a religious or U.S. regulatory authority.
- Article URLs and translated alternate links are **proposed**. Do not index drafts, and do not output hreflang to unpublished pages.
- Market research is **qualitative**, not a measured search-volume/keyword-difficulty study.
- Publication date is left unset deliberately; set it to the real publication date.
- Compliance and religious references are informative, not legal, veterinary or halal-certification advice.
