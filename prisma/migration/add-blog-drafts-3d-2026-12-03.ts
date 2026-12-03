/**
 * 03.12.2026 — 3 blog yazısı × 6 dil = 18 TASLAK (Mezbaha_Teknolojileri_3_Blog_6_Dil_SEO.zip). Varsayılan DRY-RUN; yazmak için --apply.
 * Uzak (üretim) veritabanına yazmak ayrıca ALLOW_PROD_WRITE=draft3-blogs-2026-12-03 ister; S3 yüklemesi yalnızca --apply ve --skip-s3 YOKSA yapılır.
 *   - Kaynak: blog-2026-12-03/articles.json (18 kayıt, aynen; contentMarkdown → H2 + paragraf HTML) + covers/ (ORİJİNAL WebP, byte-byte, SHA-256 doğrulanır).
 *   - Yazılar status=DRAFT, publishedAt=null olarak eklenir: sitemap'e/herkese açık sayfalara/etiket sayfalarına girmez (sorgular PUBLISHED filtreler).
 *   - Gövdeye görsel eklenmez; kapak = BlogPost.coverImage + her çeviride ogImage. Metin değiştirilmez (ticari kural bulguları yalnız RAPORLANIR, engellemez).
 *   - Dolu SEO alanları: title, excerpt (ilk paragrafın ilk cümleleri), seoTitle, seoDescription, imageAlt, ogImage, canonicalUrl (iç yol), etiketler (TR; site etiketi tek dillidir).
 *     focusKeyword/keywords için sitede alan yok → rapora yazılır, DB'ye yazılmaz.
 *   - Paketteki canonical/hreflang adresleri gerçek yönlendirmeyle (localizePath) karşılaştırılır. Etiketler slug'a göre bulunur/oluşturulur (mükerrer yok).
 *   - İdempotent upsert: yazı slug'ı varsa yeniden oluşturulmaz; eksik çeviriler eklenir, MEVCUT kayıtlar ASLA ezilmez.
 * Kullanım: npx tsx prisma/migration/add-blog-drafts-3d-2026-12-03.ts [--apply] [--skip-s3]
 */
import "dotenv/config";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { localizePath } from "../../src/lib/i18n/routes";
import { findClaims } from "../../src/lib/seo/commercial-claims";
import { scanText } from "../../src/lib/seo/commercial-claims-i18n";

type Loc = "tr" | "en" | "ru" | "de" | "fr" | "ar";
const LOCALES: Loc[] = ["tr", "en", "ru", "de", "fr", "ar"];
const APPLY = process.argv.includes("--apply");
const SKIP_S3 = process.argv.includes("--skip-s3");
const PROD_TOKEN = "draft3-blogs-2026-12-03";
const DIR = path.join(__dirname, "blog-2026-12-03");
const SITE = "https://www.mezbahateknolojileri.com";

type Article = {
  articleGroup: string; language: Loc; title: string; seoTitle: string; metaDescription: string; slug: string; canonicalUrl: string;
  hreflang: Record<string, string>; focusKeyword: string; keywords: string[]; tags: string[]; coverImage: string; coverAlt: string; contentMarkdown: string; status: string;
};

const TR_MAP: Record<string, string> = { ç: "c", Ç: "c", ğ: "g", Ğ: "g", ı: "i", I: "i", İ: "i", ö: "o", Ö: "o", ş: "s", Ş: "s", ü: "u", Ü: "u" };
const slugify = (s: string) => s.split("").map((c) => TR_MAP[c] ?? c).join("").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/-{2,}/g, "-");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const balanced = (h: string, tag: string) => (h.match(new RegExp(`<${tag}[ >]`, "g")) ?? []).length === (h.match(new RegExp(`</${tag}>`, "g")) ?? []).length;
const sha256 = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const getS3 = () => new S3Client({ endpoint: process.env.STORAGE_ENDPOINT, region: process.env.STORAGE_REGION || "us-east-1", credentials: { accessKeyId: process.env.STORAGE_ACCESS_KEY!, secretAccessKey: process.env.STORAGE_SECRET_KEY! }, forcePathStyle: true });

/** Markdown → HTML: yalnız H2 ve paragraflar (pakette başka biçim yok; başka bir şey çıkarsa durur). */
function mdToHtml(md: string): string {
  const out: string[] = [];
  for (const raw of md.replace(/\r\n/g, "\n").split("\n")) {
    const l = raw.trim();
    if (!l) continue;
    if (l.startsWith("## ")) { out.push(`<h2>${esc(l.slice(3).trim())}</h2>`); continue; }
    if (/^(#|!\[|[-*>|]|\d+\.\s)/.test(l) || /\*\*|\]\(/.test(l)) throw new Error(`beklenmeyen markdown: ${l.slice(0, 60)}`);
    out.push(`<p>${esc(l)}</p>`);
  }
  return out.join("\n");
}
/** Özet: ilk paragrafın ilk cümle(ler)i (≤200 karakter, en az 70). Yeni metin üretilmez. */
function excerptOf(md: string): string {
  const first = md.split("\n").map((s) => s.trim()).find((l) => l && !l.startsWith("#")) ?? "";
  let out = "";
  for (const s of first.split(/(?<=[.!?؟。])\s+/)) { if (out && (out + " " + s).length > 200 && out.length >= 70) break; out = out ? out + " " + s : s; }
  return out;
}

async function main() {
  const url = process.env.DIRECT_URL;
  if (!url) throw new Error("DIRECT_URL tanımlı değil");
  const host = new URL(url).hostname;
  if (/-pooler\./.test(host)) throw new Error("DIRECT_URL pooler görünüyor");
  const isLocal = /^(localhost|127\.0\.0\.1|\[?::1\]?)$/.test(host);
  console.log(`Hedef veritabanı: ${isLocal ? "YEREL (test)" : "UZAK (üretim olabilir)"} | S3: ${APPLY && !SKIP_S3 ? "yazılacak" : "yazılmayacak"} | mod: ${APPLY ? "APPLY (TASLAK olarak)" : "DRY-RUN"}`);
  if (APPLY && !isLocal && process.env.ALLOW_PROD_WRITE !== PROD_TOKEN) throw new Error(`Uzak veritabanına yazmak için onay gerekir: ALLOW_PROD_WRITE=${PROD_TOKEN}`);

  const all = JSON.parse(fs.readFileSync(path.join(DIR, "articles.json"), "utf8")) as Article[];
  if (all.length !== 18) throw new Error(`18 kayıt bekleniyordu, ${all.length} bulundu`);
  const groups = [...new Set(all.map((a) => a.articleGroup))].sort();
  if (groups.length !== 3) throw new Error(`3 grup bekleniyordu: ${groups.join(",")}`);
  const sums = JSON.parse(fs.readFileSync(path.join(DIR, "covers/checksums.json"), "utf8")) as Record<string, { sha256: string }>;

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const category = await prisma.blogCategory.findUnique({ where: { slug: "mezbaha-sistemleri" } });
    if (!category) throw new Error("mezbaha-sistemleri kategorisi yok");
    let problems = 0;
    const warn = (m: string) => { problems++; console.log("  UYARI:", m); };
    const flags: string[] = [];

    const images: Record<string, { data: Buffer; key: string; urlPath: string; sha: string; w: number; h: number }> = {};
    for (const g of groups) {
      const en = all.find((a) => a.articleGroup === g && a.language === "en")!;
      if (all.filter((a) => a.articleGroup === g).some((a) => a.coverImage !== en.coverImage)) warn(`${g}: dillerde farklı kapak dosyası`);
      const f = path.basename(en.coverImage);
      const data = fs.readFileSync(path.join(DIR, "covers", f));
      const sha = sha256(data), m = await sharp(data).metadata();
      const ok = sums[f]?.sha256 === sha;
      console.log(`  kapak ${g}: ${f} ${m.width}x${m.height} ${m.format} ${(data.length / 1024).toFixed(0)} KB sha256=${sha.slice(0, 16)}… checksum ${ok ? "EŞLEŞTİ" : "UYUŞMUYOR"}`);
      if (!ok) warn(`kapak ${g}: SHA-256 uyuşmuyor`);
      if (m.format !== "webp") warn(`kapak ${g}: webp değil`);
      const key = `${en.slug}-${sha.slice(0, 8)}.webp`;
      images[g] = { data, key, urlPath: `/uploads/${key}`, sha, w: m.width ?? 0, h: m.height ?? 0 };
    }

    type Row = { g: string; trSlug: string; exists: boolean; missing: Loc[]; set: Article[]; tags: string[] };
    const plan: Row[] = [];
    const tagSlugsSeen = new Map<string, string>();
    for (const g of groups) {
      const set = LOCALES.map((l) => { const a = all.find((x) => x.articleGroup === g && x.language === l); if (!a) throw new Error(`eksik kayıt ${g}/${l}`); return a; });
      const tr = set.find((x) => x.language === "tr")!, en = set.find((x) => x.language === "en")!;
      const existing = await prisma.blogPost.findUnique({ where: { slug: tr.slug }, include: { translations: true } });
      console.log(`\n=== Grup ${g}: ${tr.slug} ${existing ? `(ZATEN VAR — ${existing.translations.length} çeviri; mevcut içerik ezilmez)` : "(yeni, TASLAK)"}`);
      for (const a of set) {
        const loc = a.language;
        if (a.status !== "draft") warn(`${g}/${loc}: durum draft değil: ${a.status}`);
        const exp = SITE + localizePath(loc, `/blog/${a.slug}`);
        if (a.canonicalUrl !== exp) warn(`${g}/${loc}: canonical uyuşmuyor ${a.canonicalUrl} ≠ ${exp}`);
        for (const b of set) { const want = SITE + localizePath(b.language, `/blog/${b.slug}`); if (a.hreflang[b.language] !== want) warn(`${g}/${loc}: hreflang ${b.language} uyuşmuyor`); }
        if (a.hreflang["x-default"] !== SITE + localizePath("en", `/blog/${en.slug}`)) warn(`${g}/${loc}: x-default EN değil`);
        let html = ""; try { html = mdToHtml(a.contentMarkdown); } catch (e) { warn(`${g}/${loc}: ${(e as Error).message}`); }
        const excerpt = excerptOf(a.contentMarkdown);
        const words = html.replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
        console.log(`  ${loc}: h1(${a.title.length}) seoTitle(${a.seoTitle.length}) seoDesc(${a.metaDescription.length}) excerpt(${excerpt.length}) alt(${a.coverAlt.length}) kelime(${words}) slug=${a.slug} | focus="${a.focusKeyword}" kw(${a.keywords.length}) tags(${a.tags.length})`);
        for (const [k, v] of Object.entries({ title: a.title, seoTitle: a.seoTitle, metaDescription: a.metaDescription, coverAlt: a.coverAlt, excerpt, focusKeyword: a.focusKeyword })) if (!v || v.length < 5) warn(`${g}/${loc}: ${k} boş/çok kısa`);
        if (!a.keywords.length || !a.tags.length) warn(`${g}/${loc}: keywords/tags boş`);
        if (a.seoTitle.length > 60) flags.push(`${g}/${loc}: seoTitle ${a.seoTitle.length} karakter (site +23 ekler → SERP'te kesilir)`);
        if (a.metaDescription.length > 160 || a.metaDescription.length < 90) warn(`${g}/${loc}: metaDescription ${a.metaDescription.length} aralık dışı`);
        for (const tg of ["p", "h2"]) if (!balanced(html, tg)) warn(`${g}/${loc}: <${tg}> dengesiz`);
        if ((html.match(/<h2>/g) ?? []).length !== (a.contentMarkdown.match(/^## /gm) ?? []).length) warn(`${g}/${loc}: H2 sayısı uyuşmuyor`);
        if (/<img|<h1|<script/i.test(html)) warn(`${g}/${loc}: gövdede img/h1/script var`);
        if (loc !== "tr") {
          const clash = await prisma.blogPostTranslation.findFirst({ where: { locale: loc, slug: a.slug } });
          if (clash && !existing) warn(`${g}/${loc}: slug zaten kullanılıyor: ${a.slug}`);
          if (clash && existing && clash.blogPostId !== existing.id) warn(`${g}/${loc}: slug başka yazıda: ${a.slug}`);
        }
        // Ticari kural bulguları: TASLAK olduğu için engellemez, raporlanır
        const text = [a.title, a.seoTitle, a.metaDescription, a.coverAlt, a.tags.join(" "), a.keywords.join(" "), a.contentMarkdown].join("\n");
        const definite = scanText(text, loc).filter((h) => h.severity === "DEFINITE");
        const en2 = loc === "en" ? findClaims(text).filter((h) => ["TURNKEY", "COMMISSIONING", "INSTALLATION_SERVICE", "MANUFACTURER_CLAIM"].includes(h.rule)) : [];
        if (definite.length || en2.length) flags.push(`${g}/${loc}: ticari kural bulgusu → ${[...new Set([...definite.map((h) => `${h.rule}«${h.match}»`), ...en2.map((h) => `${h.rule}«${h.match}»`)])].join(", ")}`);
      }
      const tags: string[] = [];
      for (const name of tr.tags) {
        const slug = slugify(name);
        if (tagSlugsSeen.has(slug) && tagSlugsSeen.get(slug) !== name) warn(`etiket slug çakışması: ${name} ↔ ${tagSlugsSeen.get(slug)}`);
        tagSlugsSeen.set(slug, name);
        tags.push(name);
      }
      const existingTags = await prisma.blogTag.findMany({ where: { slug: { in: tags.map(slugify) } }, select: { slug: true } });
      console.log(`  etiketler TR (${tags.length}): ${tags.join(", ")} | zaten var (yeniden kullanılacak): ${existingTags.length}`);
      plan.push({ g, trSlug: tr.slug, exists: !!existing, missing: existing ? LOCALES.filter((l) => !existing.translations.some((x) => x.locale === l)) : LOCALES, set, tags });
    }
    for (const loc of LOCALES) { const s = groups.map((g) => all.find((a) => a.articleGroup === g && a.language === loc)!.slug); if (new Set(s).size !== 3) warn(`${loc}: yazı slug'ları çakışıyor`); }

    console.log(`\nTicari kural bulguları (TASLAK; yayın öncesi karar gerekir) — ${flags.length} kalem:`);
    for (const f of flags) console.log("  ⚑", f);
    if (problems) console.log(`\n${problems} uyarı var.`);
    if (!APPLY) { console.log("\nKuru çalıştırma (DB/S3'e yazılmadı). Uygulamak için: --apply"); process.exitCode = problems ? 1 : 0; return; }
    if (problems) throw new Error("Uyarılar giderilmeden uygulanmaz.");

    if (!SKIP_S3) {
      const s3 = getS3();
      for (const im of Object.values(images)) {
        await s3.send(new PutObjectCommand({ Bucket: process.env.STORAGE_BUCKET, Key: `uploads/${im.key}`, Body: im.data, ContentType: "image/webp", CacheControl: "public, max-age=31536000, immutable" }));
        const back = Buffer.from(await (await s3.send(new GetObjectCommand({ Bucket: process.env.STORAGE_BUCKET, Key: `uploads/${im.key}` }))).Body!.transformToByteArray());
        const ok = sha256(back) === im.sha;
        console.log(`S3: uploads/${im.key} ${ok ? "yüklendi, geri okuma SHA-256 EŞLEŞTİ" : "GERİ OKUMA UYUŞMUYOR"}`);
        if (!ok) throw new Error(`S3 geri okuma uyuşmuyor: ${im.key}`);
      }
    }

    for (const row of plan) {
      const im = images[row.g];
      const tra = row.set.find((x) => x.language === "tr")!;
      await prisma.$transaction(async (tx) => {
        if (!(await tx.media.findUnique({ where: { storageKey: im.key } }))) {
          await tx.media.create({ data: { filename: im.key, originalName: path.basename(tra.coverImage), mimeType: "image/webp", url: im.urlPath, storageKey: im.key, alt: tra.coverAlt, width: im.w, height: im.h, fileSize: im.data.length } });
        }
        const tagIds: string[] = [];
        for (const name of row.tags) { const slug = slugify(name); const tg = (await tx.blogTag.findUnique({ where: { slug } })) ?? (await tx.blogTag.create({ data: { slug, name } })); tagIds.push(tg.id); }
        const tdata = (a: Article) => ({ locale: a.language, slug: a.language === "tr" ? null : a.slug, title: a.title, excerpt: excerptOf(a.contentMarkdown), content: mdToHtml(a.contentMarkdown), seoTitle: a.seoTitle, seoDescription: a.metaDescription, imageAlt: a.coverAlt, ogImage: im.urlPath, canonicalUrl: `/blog/${a.slug}` });
        if (!row.exists) {
          await tx.blogPost.create({
            data: {
              slug: row.trSlug, categoryId: category.id, coverImage: im.urlPath, coverImageAlt: tra.coverAlt, authorType: "company", status: "DRAFT", featured: false,
              publishedAt: null, tags: { connect: tagIds.map((id) => ({ id })) },
              translations: { create: row.set.map(tdata) },
            },
          });
          console.log(`DB: TASLAK oluşturuldu ${row.trSlug} (6 dil, ${row.tags.length} etiket)`);
        } else if (row.missing.length) {
          const post = await tx.blogPost.findUniqueOrThrow({ where: { slug: row.trSlug } });
          for (const loc of row.missing) await tx.blogPostTranslation.create({ data: { blogPostId: post.id, ...tdata(row.set.find((x) => x.language === loc)!) } });
          console.log(`DB: ${row.trSlug} için eksik çeviriler eklendi: ${row.missing.join(",")}`);
        } else console.log(`DB: ${row.trSlug} zaten tam; dokunulmadı`);
      }, { maxWait: 10000, timeout: 60000 });
    }

    const check = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    try {
      for (const row of plan) {
        const x = await check.blogPost.findUnique({ where: { slug: row.trSlug }, include: { translations: true, tags: true } });
        console.log(`doğrulama ${row.trSlug}: ${x?.status}, yayın ${x?.publishedAt ?? "—"}, çeviri ${x?.translations.length}, etiket ${x?.tags.length}, kapak ${x?.coverImage}`);
      }
      console.log(`toplam yazı: ${await check.blogPost.count()} | yayında: ${await check.blogPost.count({ where: { status: "PUBLISHED" } })} | taslak: ${await check.blogPost.count({ where: { status: "DRAFT" } })}`);
    } finally { await check.$disconnect(); }
  } finally { await prisma.$disconnect(); }
}

main().catch((e) => { console.error(String(e instanceof Error ? e.message : e).replace(/[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi, "[redacted-url]").slice(0, 700)); process.exitCode = 1; });
