/**
 * 30.11.2026 — 3 bağımsız SEO blog yazısı × 6 dil (EN ana dil/ABD, TR, DE, FR, RU, AR) = 18 sayfa (Mezbaha_SEO_18_Blog.zip).
 * Varsayılan DRY-RUN (hiçbir şey yazmaz); yazmak için --apply. Uzak (üretim) veritabanına yazmak ayrıca
 * ALLOW_PROD_WRITE=seo18-blogs-2026-11-30 ister; S3 yüklemesi yalnızca --apply ve --skip-s3 YOKSA yapılır.
 *   - Kaynak: blog-2026-11-30/articles.json (18 kayıt, harici paketten aynen; bodyHtml olduğu gibi aktarılır) + covers/ (ORİJİNAL JPEG).
 *   - Kapaklar byte-byte yüklenir (yeniden kodlama/kırpma yok); SHA-256 covers/checksums.json ile doğrulanır ve S3'ten geri okunur.
 *   - Her yazı = tek BlogPost (tek çeviri grubu). Kanonik (taban) slug = TR slug; diğer dillerde paketin dile özgü slug'ı. Paketteki canonical/hreflang
 *     adresleri sitenin gerçek yönlendirmesiyle (localizePath) karşılaştırılır; uyuşmazsa durur.
 *   - Dolu bırakılan SEO alanları: title, excerpt (bölüm 1'in ilk cümlelerinden), seoTitle, seoDescription, imageAlt, ogImage (= kapak),
 *     canonicalUrl (= sayfanın varsayılan iç yolu; sayfa yol olarak okur → üretilen canonical ile birebir aynı), etiketler (TR; site etiketi tek dillidir).
 *   - İdempotent upsert: yazı slug'ı varsa yeniden oluşturulmaz; eksik çeviriler eklenir, MEVCUT çeviriler/yazılar ASLA ezilmez.
 *   - Metin yeniden yazılmaz/kısaltılmaz. Ticari kural gereği (firma ekipman tedarik eder; anahtar teslim/tesis tasarımı/inşaat/montaj/devreye alma hizmeti YOK)
 *     yalnız REPLACE listesindeki küçük düzeltmeler yapılır; her biri tam bir kez eşleşir. SEO-stratejisi.md yalnız referanstır, yayınlanmaz.
 *   - Yayın zamanı = uygulama anı. Veritabanı bağlantısı DIRECT_URL (pooler değil).
 * Kullanım: npx tsx prisma/migration/add-blog-posts-seo18-2026-11-30.ts [--apply] [--skip-s3] [--print-hits]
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
import { findClaims, findGatedTerms } from "../../src/lib/seo/commercial-claims";
import { scanText } from "../../src/lib/seo/commercial-claims-i18n";

type Loc = "tr" | "en" | "ru" | "de" | "fr" | "ar";
const LOCALES: Loc[] = ["tr", "en", "ru", "de", "fr", "ar"];
const APPLY = process.argv.includes("--apply");
const SKIP_S3 = process.argv.includes("--skip-s3");
const PRINT_HITS = process.argv.includes("--print-hits");
const PROD_TOKEN = "seo18-blogs-2026-11-30";
const DIR = path.join(__dirname, "blog-2026-11-30");
const SITE = "https://www.mezbahateknolojileri.com";

type Article = {
  topic: number; language: Loc; title: string; metaTitle: string; metaDescription: string; slug: string; canonical: string;
  focusKeyword: string; secondaryKeywords: string[]; tags: string[]; coverImage: string; coverAlt: string;
  sections: [string, string][]; cta: string; hreflang: Record<string, string>; robots: string; ogTitle: string; ogDescription: string; ogType: string; bodyHtml: string;
};
type Field = "title" | "metaTitle" | "coverAlt" | "bodyHtml";

/** Ticari kural düzeltmeleri: [alan, eski, yeni]; her biri ilgili kayıtta TAM BİR KEZ eşleşmek zorundadır. */
const REPLACE: Record<string, [Field, string, string][]> = {
  "2/en": [
    ["title", "Cattle Slaughter Line Design: Planning an Efficient Beef Processing Facility", "Cattle Slaughter Line Planning: Capacity for an Efficient Beef Processing Facility"],
    ["metaTitle", "Cattle Slaughter Line Design for Beef Plants", "Cattle Slaughter Line Planning for Beef Plants"],
    ["bodyHtml", "Separate equipment supply, construction, installation and commissioning responsibilities", "Separate equipment supply from construction and installation responsibilities"],
  ],
  "2/tr": [
    ["title", "Büyükbaş Kesim Hattı Tasarımı: Kapasite ve Tesis Yatırımı", "Büyükbaş Kesim Hattı Planlaması: Kapasite ve Tesis Yatırımı"],
    ["bodyHtml", "İmalat, inşaat, montaj ve devreye alma kapsamlarını teklifte ayırın.", "Ekipman tedariki ile inşaat ve montaj kapsamlarını teklifte ayırın."],
  ],
  "2/de": [
    ["metaTitle", "Rinderschlachtlinie: Kapazität und Anlagenplanung", "Rinderschlachtlinie: Kapazität und Planung"],
    ["bodyHtml", "Trennen Sie Lieferumfang, Bauleistungen, Montage und Inbetriebnahme im Angebot.", "Trennen Sie Lieferumfang, Bauleistungen und Montage im Angebot."],
  ],
  "2/fr": [["bodyHtml", "Distinguez la fourniture, les travaux, le montage et la mise en service.", "Distinguez la fourniture, les travaux et le montage."]],
  "2/ru": [["bodyHtml", "Разделите поставку оборудования, строительные работы, монтаж и ввод в эксплуатацию.", "Разделите поставку оборудования, строительные работы и монтаж."]],
  "2/ar": [
    ["title", "تصميم خط ذبح الأبقار: تخطيط الطاقة الإنتاجية والاستثمار", "خط ذبح الأبقار: تخطيط الطاقة الإنتاجية والاستثمار"],
    ["bodyHtml", "والأعمال الإنشائية والتركيب والتشغيل", "والأعمال الإنشائية والتركيب"],
  ],
  "1/ar": [["coverAlt", "تصميم ثلاثي الأبعاد لخط متكامل", "نموذج ثلاثي الأبعاد لخط متكامل"]],
};
/** Tesis tasarımı/inşaat/kurulum/anahtar teslim/üretici iddiası ima eden TR etiketleri yayınlanmaz (ticari kural). */
const DROP_TAG = /üretici|tasarım|kurulum|projelendirme|turnkey|anahtar teslim/i;
const EXISTING_RELATED = ["buyukbas-hayvan-kesim-hatti-modern-mezbaha-sistemleri", "buyukbas-kesim-hatti-is-akisi-3d"]; // SEO stratejisi: bu yazılardan yeni içeriğe bağlantı
const CATEGORY_SLUGS = ["mezbaha-sistemleri", "buyukbas"]; // /products/slaughterhouse-processing ve büyükbaş ürün grubu
/** Elle incelenmiş eşleşmeler (alıcı tavsiyesi: "montaj sorumluluklarını isteyin", yasal atıf FSIS, "proje ekibi"); --print-hits ile yeniden üretilebilir. */
const ACCEPTED: Record<string, string[]> = {
  "1/tr": ["INSTALL_WORD:montaj"],
  "1/en": ["INSTALL_WORD:installation","CERTIFICATION:FSIS"],
  "1/ru": ["INSTALL_WORD:монтаж","WARRANTY_SERVICE:гаранти"],
  "1/de": ["INSTALL_WORD:Montage"],
  "1/fr": ["INSTALL_WORD:montage"],
  "1/ar": ["INSTALL_WORD:تركيب"],
  "2/tr": ["CONSTRUCTION:inşaat","INSTALL_WORD:montaj","PLANT_DESIGN:proje ekib"],
  "2/en": ["INSTALL_WORD:installation","PLANT_DESIGN:project team","DESIGN_SERVICE:project team"],
  "2/ru": ["INSTALL_WORD:монтаж","PLANT_DESIGN:проектной команд"],
  "2/de": ["PLANT_DESIGN:Anlagenplanung","INSTALL_WORD:Montage","PLANT_DESIGN:Projektteam"],
  "2/fr": ["INSTALL_WORD:montage"],
  "2/ar": ["CERTIFICATION:معتمد","INSTALL_WORD:تركيب","PLANT_DESIGN:فريق المشروع"],
  "3/tr": ["CERTIFICATION:uyumlu"],
  "3/en": [],
  "3/ru": [],
  "3/de": [],
  "3/fr": ["INSTALL_WORD:installation"],
  "3/ar": [],
};

const UI: Record<Loc, { related: string; category: string; cta: string }> = {
  tr: { related: "İlgili sayfalar", category: "Ürün grubu", cta: "Teklif talep edin" },
  en: { related: "Related pages", category: "Product group", cta: "Request a quote" },
  ru: { related: "Связанные страницы", category: "Группа изделий", cta: "Запросить предложение" },
  de: { related: "Weiterführende Seiten", category: "Produktgruppe", cta: "Angebot anfordern" },
  fr: { related: "Pages associées", category: "Gamme", cta: "Demander un devis" },
  ar: { related: "صفحات ذات صلة", category: "مجموعة المنتجات", cta: "اطلب عرض سعر" },
};

const TR_MAP: Record<string, string> = { ç: "c", Ç: "c", ğ: "g", Ğ: "g", ı: "i", I: "i", İ: "i", ö: "o", Ö: "o", ş: "s", Ş: "s", ü: "u", Ü: "u" };
const slugify = (s: string) => s.split("").map((c) => TR_MAP[c] ?? c).join("").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/-{2,}/g, "-");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const balanced = (h: string, tag: string) => (h.match(new RegExp(`<${tag}[ >]`, "g")) ?? []).length === (h.match(new RegExp(`</${tag}>`, "g")) ?? []).length;
const sha256 = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const getS3 = () => new S3Client({ endpoint: process.env.STORAGE_ENDPOINT, region: process.env.STORAGE_REGION || "us-east-1", credentials: { accessKeyId: process.env.STORAGE_ACCESS_KEY!, secretAccessKey: process.env.STORAGE_SECRET_KEY! }, forcePathStyle: true });

/** Özet: bölüm 1 metninin ilk cümle(ler)i (≤200 karakter, en az 70). Yeni metin üretilmez. */
function excerptOf(text: string): string {
  const sentences = text.split(/(?<=[.!?؟。])\s+/);
  let out = "";
  for (const s of sentences) { if (out && (out + " " + s).length > 200 && out.length >= 70) break; out = out ? out + " " + s : s; }
  return out;
}

async function main() {
  const url = process.env.DIRECT_URL;
  if (!url) throw new Error("DIRECT_URL tanımlı değil");
  const host = new URL(url).hostname;
  if (/-pooler\./.test(host)) throw new Error("DIRECT_URL pooler görünüyor");
  const isLocal = /^(localhost|127\.0\.0\.1|\[?::1\]?)$/.test(host);
  console.log(`Hedef veritabanı: ${isLocal ? "YEREL (test)" : "UZAK (üretim olabilir)"} | S3: ${APPLY && !SKIP_S3 ? "yazılacak" : "yazılmayacak"} | mod: ${APPLY ? "APPLY" : "DRY-RUN"}`);
  if (APPLY && !isLocal && process.env.ALLOW_PROD_WRITE !== PROD_TOKEN) throw new Error(`Uzak veritabanına yazmak için onay gerekir: ALLOW_PROD_WRITE=${PROD_TOKEN}`);

  const all = JSON.parse(fs.readFileSync(path.join(DIR, "articles.json"), "utf8")) as Article[];
  if (all.length !== 18) throw new Error(`18 kayıt bekleniyordu, ${all.length} bulundu`);
  const sums = JSON.parse(fs.readFileSync(path.join(DIR, "covers/checksums.json"), "utf8")) as Record<string, { sha256: string }>;

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const category = await prisma.blogCategory.findUnique({ where: { slug: "mezbaha-sistemleri" } });
    if (!category) throw new Error("mezbaha-sistemleri kategorisi yok");
    const pcats = await Promise.all(CATEGORY_SLUGS.map((s) => prisma.productCategory.findUnique({ where: { slug: s }, include: { translations: true } })));
    if (pcats.some((c) => !c)) throw new Error("ürün kategorisi bulunamadı");
    const rels = await Promise.all(EXISTING_RELATED.map((s) => prisma.blogPost.findUnique({ where: { slug: s }, include: { translations: true } })));
    if (rels.some((r) => !r)) throw new Error("mevcut ilgili blog bulunamadı");

    let problems = 0;
    const warn = (m: string) => { problems++; console.log("  UYARI:", m); };

    // Düzeltmeler uygulanır
    const arts = all.map((a) => {
      const x = { ...a };
      for (const [field, from, to] of REPLACE[`${a.topic}/${a.language}`] ?? []) {
        const n = (x[field] as string).split(from).length - 1;
        if (n !== 1) throw new Error(`${a.topic}/${a.language}: düzeltme ${field} içinde ${n} kez eşleşti (1 olmalı): ${from}`);
        x[field] = (x[field] as string).replace(from, to);
      }
      return x;
    });
    const byTopic = (t: number) => LOCALES.map((l) => { const a = arts.find((x) => x.topic === t && x.language === l); if (!a) throw new Error(`eksik kayıt ${t}/${l}`); return a; });

    const images: Record<number, { data: Buffer; key: string; urlPath: string; sha: string; w: number; h: number }> = {};
    for (const t of [1, 2, 3]) {
      const a = arts.find((x) => x.topic === t && x.language === "en")!;
      if (arts.filter((x) => x.topic === t).some((x) => x.coverImage !== a.coverImage)) warn(`${t}: dillerde farklı kapak dosyası`);
      const f = path.basename(a.coverImage);
      const data = fs.readFileSync(path.join(DIR, "covers", f));
      const sha = sha256(data), m = await sharp(data).metadata();
      const ok = sums[f]?.sha256 === sha;
      console.log(`  kapak ${t}: ${f} ${m.width}x${m.height} ${m.format} ${(data.length / 1024).toFixed(0)} KB sha256=${sha.slice(0, 16)}… checksum ${ok ? "EŞLEŞTİ" : "UYUŞMUYOR"}`);
      if (!ok) warn(`kapak ${t}: SHA-256 uyuşmuyor`);
      if (m.format !== "jpeg") warn(`kapak ${t}: jpeg değil`);
      const key = `${a.slug}-${sha.slice(0, 8)}.jpg`;
      images[t] = { data, key, urlPath: `/uploads/${key}`, sha, w: m.width ?? 0, h: m.height ?? 0 };
    }

    type Row = { topic: number; trSlug: string; exists: boolean; missing: Loc[]; items: Record<Loc, { a: Article; content: string; excerpt: string }>; tags: string[] };
    const plan: Row[] = [];
    const hitsOut: Record<string, string[]> = {};
    for (const t of [1, 2, 3]) {
      const set = byTopic(t);
      const tr = set.find((x) => x.language === "tr")!;
      const existing = await prisma.blogPost.findUnique({ where: { slug: tr.slug }, include: { translations: true } });
      console.log(`\n=== Yazı ${t}: ${tr.slug} ${existing ? `(ZATEN VAR — ${existing.translations.length} çeviri; mevcut içerik ezilmez)` : ""}`);
      const items = {} as Row["items"];
      for (const loc of LOCALES) {
        const a = set.find((x) => x.language === loc)!;
        const lp = (p: string) => localizePath(loc, p);
        // Paketteki canonical/hreflang adresleri gerçek yönlendirmeyle karşılaştırılır
        const expectedCanon = SITE + lp(`/blog/${a.slug}`);
        if (a.canonical !== expectedCanon) warn(`${t}/${loc}: canonical uyuşmuyor ${a.canonical} ≠ ${expectedCanon}`);
        for (const l2 of LOCALES) { const b = set.find((x) => x.language === l2)!; const want = SITE + localizePath(l2, `/blog/${b.slug}`); const got = a.hreflang[l2]; if (got !== want) warn(`${t}/${loc}: hreflang ${l2} uyuşmuyor ${got} ≠ ${want}`); }
        if (a.hreflang["x-default"] !== SITE + localizePath("en", `/blog/${set.find((x) => x.language === "en")!.slug}`)) warn(`${t}/${loc}: x-default EN değil`);
        if (a.robots !== "index,follow") warn(`${t}/${loc}: robots index,follow değil`);

        const related: string[] = [];
        for (const sb of [1, 2, 3].filter((x) => x !== t)) { const o = byTopic(sb).find((x) => x.language === loc)!; related.push(`<li><a href="${lp(`/blog/${o.slug}`)}">${esc(o.title)}</a></li>`); }
        for (const r of rels as NonNullable<(typeof rels)[number]>[]) { const rt = r.translations.find((x) => x.locale === loc); if (!rt) { warn(`${t}/${loc}: ilgili blog çevirisi yok ${r.slug}`); continue; } related.push(`<li><a href="${lp(`/blog/${loc === "tr" ? r.slug : (rt.slug ?? r.slug)}`)}">${esc(rt.title)}</a></li>`); }
        for (const pc of pcats as NonNullable<(typeof pcats)[number]>[]) { const ct = pc.translations.find((x) => x.locale === loc); if (!ct) { warn(`${t}/${loc}: kategori çevirisi yok ${pc.slug}`); continue; } related.push(`<li><a href="${lp(`/urunler/${ct.slug ?? pc.slug}`)}">${UI[loc].category}: ${esc(ct.name)}</a></li>`); }
        const content = `${a.bodyHtml}\n<h2>${UI[loc].related}</h2>\n<ul>\n${related.join("\n")}\n</ul>\n<p><a href="${lp("/teklif-al")}">${UI[loc].cta}</a></p>`;
        const excerpt = excerptOf(a.sections[0][1]);
        items[loc] = { a, content, excerpt };

        const words = a.bodyHtml.replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
        console.log(`  ${loc}: h1(${a.title.length}) seoTitle(${a.metaTitle.length}) seoDesc(${a.metaDescription.length}) excerpt(${excerpt.length}) alt(${a.coverAlt.length}) kelime(${words}) slug=${a.slug}`);
        if (a.metaTitle.length > 60) warn(`${t}/${loc}: seoTitle ${a.metaTitle.length} > 60`);
        if (a.metaDescription.length > 170 || a.metaDescription.length < 90) warn(`${t}/${loc}: metaDescription ${a.metaDescription.length} aralık dışı`);
        for (const [k, v] of Object.entries({ title: a.title, metaTitle: a.metaTitle, metaDescription: a.metaDescription, coverAlt: a.coverAlt, excerpt, focusKeyword: a.focusKeyword })) if (!v || v.length < 5) warn(`${t}/${loc}: ${k} boş/çok kısa`);
        if (!a.secondaryKeywords.length || !a.tags.length) warn(`${t}/${loc}: anahtar kelime/etiket boş`);
        if (a.ogTitle !== a.metaTitle && !REPLACE[`${t}/${loc}`]) warn(`${t}/${loc}: ogTitle ≠ metaTitle`);
        for (const tag of ["p", "h2", "ul", "li", "a"]) if (!balanced(content, tag)) warn(`${t}/${loc}: <${tag}> dengesiz`);
        if (/<h1|<img|<script/i.test(content)) warn(`${t}/${loc}: gövdede H1/img/script var`);
        if ((a.bodyHtml.match(/<h2>/g) ?? []).length !== a.sections.length) warn(`${t}/${loc}: H2 sayısı sections ile uyuşmuyor`);
        if (!a.bodyHtml.includes(a.cta)) warn(`${t}/${loc}: CTA gövdede yok`);

        const acc = ACCEPTED[`${t}/${loc}`] ?? [];
        const text = [a.title, excerpt, a.metaTitle, a.metaDescription, a.coverAlt, a.ogTitle, a.ogDescription, a.bodyHtml.replace(/<[^>]+>/g, " ")].join("\n");
        const hits = scanText(text, loc).map((h) => `${h.rule}:${h.match}`);
        if (loc === "en") hits.push(...findClaims(text).map((h) => `${h.rule}:${h.match}`), ...findGatedTerms(text).map((h) => `${h.id}:${h.match}`));
        hitsOut[`${t}/${loc}`] = [...new Set(hits)];
        for (const h of new Set(hits)) if (!acc.includes(h)) warn(`${t}/${loc}: ticari iddia eşleşmesi ${h}`);
        if (loc === "en" && /\b(turnkey|leader|best|commission\w*|manufactur\w*|NSF|FDA|guaranteed)\b/i.test(text)) warn(`${t}/en: yasak/riskli sözcük`);
        if (/anahtar teslim|turnkey|под ключ|schlüsselfertig|clé en main|تسليم المفتاح/i.test(text)) warn(`${t}/${loc}: anahtar teslim ifadesi`);
        if (loc !== "tr") {
          const clash = await prisma.blogPostTranslation.findFirst({ where: { locale: loc, slug: a.slug } });
          if (clash && !existing) warn(`${t}/${loc}: slug zaten kullanılıyor: ${a.slug}`);
          if (clash && existing && clash.blogPostId !== existing.id) warn(`${t}/${loc}: slug başka yazıda: ${a.slug}`);
        }
      }
      const tags = tr.tags.filter((x) => !DROP_TAG.test(x));
      console.log(`  etiketler TR (${tags.length}/${tr.tags.length}): ${tags.join(", ")}${tags.length !== tr.tags.length ? `  [atılan: ${tr.tags.filter((x) => DROP_TAG.test(x)).join(", ")}]` : ""}`);
      plan.push({ topic: t, trSlug: tr.slug, exists: !!existing, missing: existing ? LOCALES.filter((l) => !existing.translations.some((x) => x.locale === l)) : LOCALES, items, tags });
    }
    for (const loc of LOCALES) { const s = [1, 2, 3].map((t) => byTopic(t).find((x) => x.language === loc)!.slug); if (new Set(s).size !== 3) warn(`${loc}: yazı slug'ları çakışıyor`); }
    if (PRINT_HITS) { console.log("\nACCEPTED_JSON=" + JSON.stringify(hitsOut)); return; }

    if (problems) console.log(`\n${problems} uyarı var.`);
    if (!APPLY) { console.log("\nKuru çalıştırma (DB/S3'e yazılmadı). Uygulamak için: --apply"); process.exitCode = problems ? 1 : 0; return; }
    if (problems) throw new Error("Uyarılar giderilmeden uygulanmaz.");

    if (!SKIP_S3) {
      const s3 = getS3();
      for (const im of Object.values(images)) {
        await s3.send(new PutObjectCommand({ Bucket: process.env.STORAGE_BUCKET, Key: `uploads/${im.key}`, Body: im.data, ContentType: "image/jpeg", CacheControl: "public, max-age=31536000, immutable" }));
        const back = Buffer.from(await (await s3.send(new GetObjectCommand({ Bucket: process.env.STORAGE_BUCKET, Key: `uploads/${im.key}` }))).Body!.transformToByteArray());
        const ok = sha256(back) === im.sha;
        console.log(`S3: uploads/${im.key} ${ok ? "yüklendi, geri okuma SHA-256 EŞLEŞTİ" : "GERİ OKUMA UYUŞMUYOR"}`);
        if (!ok) throw new Error(`S3 geri okuma uyuşmuyor: ${im.key}`);
      }
    }

    for (const row of plan) {
      const im = images[row.topic];
      const tra = row.items.tr.a;
      await prisma.$transaction(async (tx) => {
        if (!(await tx.media.findUnique({ where: { storageKey: im.key } }))) {
          await tx.media.create({ data: { filename: im.key, originalName: path.basename(tra.coverImage), mimeType: "image/jpeg", url: im.urlPath, storageKey: im.key, alt: tra.coverAlt, width: im.w, height: im.h, fileSize: im.data.length } });
        }
        const tagIds: string[] = [];
        for (const name of row.tags) { const slug = slugify(name); const tg = (await tx.blogTag.findUnique({ where: { slug } })) ?? (await tx.blogTag.create({ data: { slug, name } })); tagIds.push(tg.id); }
        const tdata = (loc: Loc) => { const { a, content, excerpt } = row.items[loc]; return { locale: loc, slug: loc === "tr" ? null : a.slug, title: a.title, excerpt, content, seoTitle: a.metaTitle, seoDescription: a.metaDescription, imageAlt: a.coverAlt, ogImage: im.urlPath, canonicalUrl: `/blog/${a.slug}` }; };
        if (!row.exists) {
          const now = new Date();
          await tx.blogPost.create({
            data: {
              slug: row.trSlug, categoryId: category.id, coverImage: im.urlPath, coverImageAlt: tra.coverAlt, authorType: "company", status: "PUBLISHED", featured: false,
              publishedAt: now, createdAt: now, tags: { connect: tagIds.map((id) => ({ id })) },
              translations: { create: LOCALES.map(tdata) },
            },
          });
          console.log(`DB: oluşturuldu ${row.trSlug} (6 dil, ${row.tags.length} etiket)`);
        } else if (row.missing.length) {
          const post = await tx.blogPost.findUniqueOrThrow({ where: { slug: row.trSlug } });
          for (const loc of row.missing) await tx.blogPostTranslation.create({ data: { blogPostId: post.id, ...tdata(loc) } });
          console.log(`DB: ${row.trSlug} için eksik çeviriler eklendi: ${row.missing.join(",")}`);
        } else console.log(`DB: ${row.trSlug} zaten tam; dokunulmadı`);
      }, { maxWait: 10000, timeout: 60000 });
      await new Promise((r) => setTimeout(r, 1200)); // yayın zamanları birbirinden ayrışsın (gerçek, sıralı zaman damgaları)
    }

    const check = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    try {
      for (const row of plan) {
        const x = await check.blogPost.findUnique({ where: { slug: row.trSlug }, include: { translations: true, tags: true } });
        console.log(`doğrulama ${row.trSlug}: ${x?.status}, yayın ${x?.publishedAt?.toISOString()}, çeviri ${x?.translations.length}, etiket ${x?.tags.length}, kapak ${x?.coverImage}`);
      }
      console.log(`toplam yazı: ${await check.blogPost.count()}`);
    } finally { await check.$disconnect(); }
  } finally { await prisma.$disconnect(); }
}

main().catch((e) => { console.error(String(e instanceof Error ? e.message : e).replace(/[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi, "[redacted-url]").slice(0, 700)); process.exitCode = 1; });
