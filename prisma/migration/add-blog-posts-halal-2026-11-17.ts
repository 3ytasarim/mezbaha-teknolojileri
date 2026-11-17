/**
 * 17.11.2026 — 3 bağımsız "halal cattle restraint box" blog yazısı × 6 dil (EN ana dil, TR, DE, FR, RU, AR) = 18 sayfa.
 * Varsayılan DRY-RUN (hiçbir şey yazmaz); yazmak için --apply. Uzak (üretim) veritabanına yazmak ayrıca
 * ALLOW_PROD_WRITE=halal-blogs-2026-11-17 ister; S3 yüklemesi yalnızca --apply ve --skip-s3 YOKSA yapılır.
 *   - Kaynak: blog-2026-11-17/source (articles/<yazı>/<dil>.md: front matter = SEO alanları) harici paketten aynen; görseller images/ (ORİJİNAL JPEG).
 *   - Görseller byte-byte yüklenir (yeniden kodlama/kırpma/sıkıştırma yok); SHA-256 images/checksums.json ile doğrulanır ve S3'ten geri okunur.
 *   - Her yazı = tek BlogPost (tek çeviri grubu). Kanonik slug Türkçe; EN slug = paketin slug'ı; diğer dillerde dile özgü slug (AR = EN).
 *   - Dolu bırakılan SEO alanları: title, excerpt (makalenin ilk cümlelerinden), seoTitle, seoDescription, imageAlt, ogImage (= kapak),
 *     canonicalUrl (= sayfanın varsayılan iç yolu "/blog/<slug>"; sayfa bunu yolu olarak okur → üretilen canonical ile birebir aynı), etiketler (TR).
 *   - İdempotent upsert: yazı slug'ı varsa yeniden oluşturulmaz; eksik çeviriler eklenir, MEVCUT çeviriler/yazılar ASLA ezilmez.
 *   - Markdown aynen aktarılır (yeniden çeviri/özet yok). Ticari kural gereği yalnız REPLACE listesindeki küçük düzeltmeler yapılır
 *     ("manufacturer/üretici" → katalog/tedarikçi; "commissioning/devreye alma" isteği çıkarıldı); her biri tam bir kez eşleşir.
 *   - Yayın zamanı = uygulama anı (bugün). Veritabanı bağlantısı DIRECT_URL (pooler değil).
 * Kullanım: npx tsx prisma/migration/add-blog-posts-halal-2026-11-17.ts [--apply] [--skip-s3] [--print-hits]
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
const PROD_TOKEN = "halal-blogs-2026-11-17";
const DIR = path.join(__dirname, "blog-2026-11-17");
const SRC = path.join(DIR, "source/articles");

type Post = { key: string; folder: string; image: string; tr: string; slugs: Record<Exclude<Loc, "tr">, string> };
const POSTS: Post[] = [
  { key: "01", folder: "01-halal-cattle-restraint-box-upright-pneumatic-guide", image: "01-halal-cattle-restraint-box-front.jpeg", tr: "helal-buyukbas-sabitleme-kabini-dik-pnomatik-rehber",
    slugs: { en: "halal-cattle-restraint-box-upright-pneumatic-guide", ar: "halal-cattle-restraint-box-upright-pneumatic-guide", ru: "halyalnyy-boks-fiksacii-krs-vertikalnaya-pnevmosistema", de: "halal-rinderfixierbox-aufrechtes-pneumatiksystem", fr: "box-contention-halal-bovins-fonctionnement-pneumatique" } },
  { key: "02", folder: "02-pneumatic-vs-hydraulic-cattle-restraining-box", image: "02-pneumatic-cattle-restraint-box-angle.jpeg", tr: "pnomatik-hidrolik-buyukbas-sabitleme-kabini-secim-rehberi",
    slugs: { en: "pneumatic-vs-hydraulic-cattle-restraining-box", ar: "pneumatic-vs-hydraulic-cattle-restraining-box", ru: "pnevmaticheskiy-ili-gidravlicheskiy-boks-krs", de: "pneumatische-vs-hydraulische-rinderfixierbox-kaufberatung", fr: "box-contention-bovin-pneumatique-ou-hydraulique" } },
  { key: "03", folder: "03-halal-cattle-slaughter-line-restraint-box-layout-checklist", image: "03-halal-cattle-slaughter-line-side-view.jpeg", tr: "helal-buyukbas-kesim-hatti-sabitleme-kabini-yerlesim-rehberi",
    slugs: { en: "halal-cattle-slaughter-line-restraint-box-layout-checklist", ar: "halal-cattle-slaughter-line-restraint-box-layout-checklist", ru: "planirovka-halyalnoy-linii-krs-cheklist-boksa-fiksacii", de: "halal-rinderschlachtlinie-checkliste-fixierbox", fr: "ligne-abattage-halal-bovin-checklist-box-contention" } },
];
const PRODUCT_BASE_SLUG = "ayakta-kesim-hucresi"; // EN slug: halal-cattle-stunning-box
const PRODUCT_EN_SLUG = "halal-cattle-stunning-box";
const EXISTING_RELATED = "buyukbas-sersemletme-sistemleri"; // cattle-stunning-systems-guide
const DROP_TAGS = /mezbaha projelendirme|kurulumu|kurulum/i; // tesis tasarımı/kurulum hizmeti ima eden etiketler (ticari kural)

/** Ticari kural gereği küçük düzeltmeler (her biri ilgili dosyada TAM BİR KEZ eşleşmek zorunda). */
const REPLACE: Record<string, Partial<Record<Loc, [string, string][]>>> = {
  "01": {
    en: [["described in the manufacturer’s current catalog as", "described in the current Mezbaha Teknolojileri catalog as"], ["request the manufacturer’s adjustment diagram", "request the supplier’s adjustment diagram"], ["The manufacturer identifies this particular upright model as", "The catalog identifies this particular upright model as"], ["test documentation and witnessed commissioning", "and test documentation"]],
    tr: [["Üreticinin belirttiği özel boyun aparatı", "Katalogda belirtilen özel boyun aparatı"], ["üreticinin teknik dokümanından doğrulanmalıdır", "tedarikçinin teknik dokümanından doğrulanmalıdır"], ["üreticinin hava tüketim çizelgesiyle", "tedarikçinin hava tüketim çizelgesiyle"], ["Operatör eğitimi, devreye alma testleri ve kullanım kılavuzunu", "Operatör eğitimini, test dokümantasyonunu ve kullanım kılavuzunu"]],
    ru: [["По данным производителя, конструкция", "По данным каталога, конструкция"], ["Обучение операторов, документацию и ввод в эксплуатацию.", "Обучение операторов и документацию."]],
    de: [["Der Hersteller bezeichnet dieses aufrechte Modell als", "Der Katalog bezeichnet dieses aufrechte Modell als"], ["Schulung, Dokumentation, Abnahmetests und Inbetriebnahme vereinbaren.", "Schulung, Dokumentation und Abnahmetests vereinbaren."]],
    fr: [["D’après le fabricant, l’ensemble", "D’après le catalogue, l’ensemble"], ["Le fabricant précise que", "Le catalogue précise que"], ["Prévoir formation, mise en service et documentation d’exploitation.", "Prévoir formation et documentation d’exploitation."]],
    ar: [["تضمين التدريب والتشغيل التجريبي والوثائق ضمن العرض.", "تضمين التدريب والوثائق ضمن العرض."]],
  },
  "02": {
    en: [["the manufacturer’s separate circular model", "the separate circular model"], ["Require commissioning, operator training, warranties", "Require operator training, warranties"]],
    tr: [["üreticinin ayrı dairesel kabini değildir", "ayrı bir dairesel kabin değildir"]],
    ru: [["отдельным поворотным оборудованием производителя", "отдельным поворотным оборудованием"], ["Согласовать обучение, гарантию, запасные части и ввод в эксплуатацию.", "Согласовать обучение, гарантию и запасные части."]],
    de: [["dem separaten Rundmodell des Herstellers", "einem separaten Rundmodell"]],
    fr: [["avec la gamme circulaire distincte du fabricant", "avec une gamme circulaire distincte"], ["Prévoir formation, garanties, pièces et mise en service.", "Prévoir formation, garanties et pièces."]],
  },
  "03": {
    en: [["the manufacturer publishes **2,700", "the catalog lists **2,700"], ["See the manufacturer’s [upright cattle box]", "See the [upright cattle box]"], ["adjustment ranges, spare parts and commissioning plan", "adjustment ranges and spare parts"]],
    tr: [["bilgileri üreticiden alınmalıdır", "bilgileri tedarikçiden alınmalıdır"]],
    de: [["Der Hersteller gibt **2.700", "Der Katalog gibt **2.700"]],
    fr: [["Le fabricant annonce **2 700", "Le catalogue annonce **2 700"], ["## Documents à demander au fabricant", "## Documents à demander au fournisseur"]],
  },
};

/** Elle incelenmiş eşleşmeler (olumsuzlama/ret: "sertifika sağlamaz", alıcı tavsiyesi, yasal atıf). Üretilmişlerdir: --print-hits ile yeniden çıkarılabilir. */
const ACCEPTED: Record<string, Partial<Record<Loc, string[]>>> = {
  "01": {
    tr: ["CERTIFICATION:sertifika","WARRANTY_SERVICE:garanti","SUPERLATIVE:Birinci","CERTIFICATION:USDA","INSTALL_WORD:kurulum","CERTIFICATION:onaylı"],
    en: ["INSTALL_WORD:installation","CERTIFICATION:certif","CERTIFICATION:USDA","INSTALL_WORD:installed"],
    ru: ["INSTALL_WORD:монтаж","WARRANTY_SERVICE:гаранти","CERTIFICATION:сертиф","CERTIFICATION:USDA"],
    de: ["INSTALL_WORD:Montage","CERTIFICATION:Zertifi","INSTALL_WORD:Aufbau","CERTIFICATION:USDA"],
    fr: ["INSTALL_WORD:installation","CERTIFICATION:certifi","WARRANTY_SERVICE:garantie","CERTIFICATION:USDA","INSTALL_WORD:installe"],
    ar: ["INSTALL_WORD:تركيب","CERTIFICATION:معتمد","CERTIFICATION:شهادة","CERTIFICATION:USDA","CERTIFICATION:اعتماد"],
  },
  "02": {
    tr: ["INSTALL_WORD:kurulum","WARRANTY_SERVICE:garanti","CERTIFICATION:uyumlu","INSTALL_WORD:Kurulum"],
    en: ["INSTALL_WORD:installed","HALAL_CLAIM:halal-compliant","INSTALL_WORD:installation","CERTIFICATION:certif","WARRANTY_SERVICE:warrant"],
    ru: ["INSTALL_WORD:установк","WARRANTY_SERVICE:гаранти"],
    de: ["WARRANTY_SERVICE:Garantie","INSTALL_WORD:Montage"],
    fr: ["INSTALL_WORD:installation","CERTIFICATION:conforme","HALAL_CLAIM:conforme au halal","WARRANTY_SERVICE:garantie"],
    ar: ["WARRANTY_SERVICE:ضمان","CERTIFICATION:معتمد"],
  },
  "03": {
    tr: ["CONSTRUCTION:inşaat","CERTIFICATION:onaylı","CERTIFICATION:USDA","INSTALL_WORD:Kurulum","CERTIFICATION:belgelen","PLANT_DESIGN:Proje ekib","INSTALL_WORD:kurulum","CERTIFICATION:Onaylı","PLANT_DESIGN:projelendir","WARRANTY_SERVICE:garanti","CERTIFICATION:sertifika"],
    en: ["INSTALL_WORD:installed","CERTIFICATION:certif","INSTALL_WORD:installation","CERTIFICATION:USDA","CERTIFICATION:FSIS","INSTALL_WORD:Installation","PLANT_DESIGN:project team","DESIGN_SERVICE:project team"],
    ru: ["INSTALL_WORD:монтаж","CERTIFICATION:одобрен","CERTIFICATION:соответству","CERTIFICATION:сертиф","HALAL_CLAIM:халяльным сертифиц","PLANT_DESIGN:проектной команд","WARRANTY_SERVICE:Гаранти","CERTIFICATION:USDA"],
    de: ["INSTALL_WORD:montage","PLANT_DESIGN:Anlagenplanung","CERTIFICATION:USDA","INSTALL_WORD:Montage","CERTIFICATION:Zertifi","PLANT_DESIGN:Projektteam","WARRANTY_SERVICE:Garantie"],
    fr: ["CERTIFICATION:certifi","CERTIFICATION:USDA","INSTALL_WORD:montage","PLANT_DESIGN:équipe projet","INSTALL_WORD:Installe"],
    ar: ["INSTALL_WORD:تركيب","CERTIFICATION:اعتماد","CERTIFICATION:معتمد","CERTIFICATION:USDA","PLANT_DESIGN:فريق المشروع","CERTIFICATION:شهادة"],
  },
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

type Front = { title: string; slug: string; meta_title: string; meta_description: string; focus_keyword: string; tags: string[]; featured_image_alt: string; og_title: string; og_description: string };
function parseFront(raw: string): { front: Front; body: string } {
  const m = raw.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) throw new Error("front matter yok");
  const front: Record<string, unknown> = {};
  for (const line of m[1].split("\n")) { const k = line.match(/^(\w+):\s*(.*)$/); if (k) { try { front[k[1]] = JSON.parse(k[2]); } catch { front[k[1]] = k[2]; } } }
  return { front: front as unknown as Front, body: m[2] };
}

type Resolver = (loc: Loc, href: string) => string;
const inline = (s: string, loc: Loc, resolve: Resolver) =>
  esc(s)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, t: string, u: string) => { const r = resolve(loc, u.replace(/&amp;/g, "&")); return /^https?:/.test(r) ? `<a href="${esc(r)}" target="_blank" rel="noopener noreferrer">${t}</a>` : `<a href="${r}">${t}</a>`; })
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>");

function mdToHtml(body: string, loc: Loc, resolve: Resolver): string {
  const lines = body.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i].trim();
    if (!l || l.startsWith("# ")) { i++; continue; }
    if (/^!\[/.test(l)) throw new Error("md içinde görsel var (beklenmiyordu)");
    if (l.startsWith("## ")) { out.push(`<h2>${inline(l.slice(3).trim(), loc, resolve)}</h2>`); i++; continue; }
    if (l.startsWith("### ")) { out.push(`<h3>${inline(l.slice(4).trim(), loc, resolve)}</h3>`); i++; continue; }
    if (l.startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) { rows.push(lines[i].trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim())); i++; }
      const [head, sep, ...rest] = rows;
      if (!sep || !sep.every((c) => /^:?-{3,}:?$/.test(c))) throw new Error("tablo ayracı yok");
      out.push(`<div style="overflow-x:auto"><table><thead><tr>${head.map((c) => `<th>${inline(c, loc, resolve)}</th>`).join("")}</tr></thead><tbody>${rest.map((r) => `<tr>${r.map((c) => `<td>${inline(c, loc, resolve)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      continue;
    }
    if (/^- /.test(l) || /^\d+\.\s/.test(l)) {
      const ordered = /^\d+\.\s/.test(l);
      const items: string[] = [];
      while (i < lines.length && (ordered ? /^\d+\.\s/.test(lines[i].trim()) : /^- /.test(lines[i].trim()))) { items.push(lines[i].trim().replace(ordered ? /^\d+\.\s+/ : /^- /, "")); i++; }
      out.push(`<${ordered ? "ol" : "ul"}>${items.map((t) => `<li>${inline(t, loc, resolve)}</li>`).join("")}</${ordered ? "ol" : "ul"}>`);
      continue;
    }
    out.push(`<p>${inline(l, loc, resolve)}</p>`); i++;
  }
  return out.join("\n");
}

/** Özet: makalenin ilk paragrafındaki ilk cümle(ler) (≤200 karakter, en az 70). Yeni metin üretilmez. */
function excerptOf(body: string): string {
  const first = body.split("\n").map((s) => s.trim()).find((l) => l && !l.startsWith("#") && !l.startsWith("|") && !/^[-\d]/.test(l)) ?? "";
  const plain = first.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*([^*]+)\*/g, "$1");
  const sentences = plain.split(/(?<=[.!?؟。])\s+/);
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

  const sums = JSON.parse(fs.readFileSync(path.join(DIR, "images/checksums.json"), "utf8")) as Record<string, { sha256: string }>;
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const category = await prisma.blogCategory.findUnique({ where: { slug: "mezbaha-sistemleri" } });
    if (!category) throw new Error("mezbaha-sistemleri kategorisi yok");
    const product = await prisma.product.findUnique({ where: { slug: PRODUCT_BASE_SLUG }, include: { translations: true } });
    if (!product) throw new Error(`ürün yok: ${PRODUCT_BASE_SLUG}`);
    const pcat = await prisma.productCategory.findUnique({ where: { slug: "buyukbas" }, include: { translations: true } });
    if (!pcat) throw new Error("buyukbas ürün kategorisi yok");
    const existingRel = await prisma.blogPost.findUnique({ where: { slug: EXISTING_RELATED }, include: { translations: true } });
    if (!existingRel) throw new Error(`ilgili blog yok: ${EXISTING_RELATED}`);

    let problems = 0;
    const warn = (m: string) => { problems++; console.log("  UYARI:", m); };
    const enProd = product.translations.find((x) => x.locale === "en");
    if (enProd?.slug !== PRODUCT_EN_SLUG) warn(`EN ürün slug'ı beklenenden farklı: ${enProd?.slug}`);

    const resolve: Resolver = (loc, href) => {
      const m = href.match(/^https:\/\/www\.mezbahateknolojileri\.com\/product\/(.+)$/);
      if (m) {
        if (m[1] !== PRODUCT_EN_SLUG) throw new Error(`beklenmeyen ürün bağlantısı ${href}`);
        const t = product.translations.find((x) => x.locale === loc);
        if (!t) throw new Error(`${loc}: ürün çevirisi yok`);
        return localizePath(loc, `/urun/${t.slug ?? product.slug}`);
      }
      if (/^https:\/\/(uscode\.house\.gov|www\.woah\.org|www\.dshs\.texas\.gov)\//.test(href)) return href; // yasal/teknik dış atıflar
      throw new Error(`çözülemeyen bağlantı ${href}`);
    };

    const images: Record<string, { data: Buffer; key: string; urlPath: string; sha: string; w: number; h: number }> = {};
    for (const p of POSTS) {
      const data = fs.readFileSync(path.join(DIR, "images", p.image));
      const sha = sha256(data), m = await sharp(data).metadata();
      const ok = sums[p.image]?.sha256 === sha;
      console.log(`  görsel ${p.key}: ${p.image} ${m.width}x${m.height} ${m.format} ${(data.length / 1024).toFixed(0)} KB sha256=${sha.slice(0, 16)}… checksum ${ok ? "EŞLEŞTİ" : "UYUŞMUYOR"}`);
      if (!ok) warn(`görsel ${p.key}: SHA-256 uyuşmuyor`);
      if (m.format !== "jpeg") warn(`görsel ${p.key}: jpeg değil`);
      const key = `${p.image.replace(/\.jpeg$/, "")}-${sha.slice(0, 8)}.jpeg`;
      images[p.key] = { data, key, urlPath: `/uploads/${key}`, sha, w: m.width ?? 0, h: m.height ?? 0 };
    }

    type Row = { p: Post; exists: boolean; missing: Loc[]; contents: Record<Loc, string>; fronts: Record<Loc, Front>; excerpts: Record<Loc, string>; tags: string[] };
    const plan: Row[] = [];
    const hitsOut: Record<string, Record<string, string[]>> = {};
    for (const p of POSTS) {
      const existing = await prisma.blogPost.findUnique({ where: { slug: p.tr }, include: { translations: true } });
      console.log(`\n=== Yazı ${p.key}: ${p.tr} ${existing ? `(ZATEN VAR — ${existing.translations.length} çeviri; mevcut içerik ezilmez)` : ""}`);
      const contents = {} as Record<Loc, string>, fronts = {} as Record<Loc, Front>, excerpts = {} as Record<Loc, string>;
      const sibs = POSTS.filter((x) => x.key !== p.key);
      for (const loc of LOCALES) {
        let raw = fs.readFileSync(path.join(SRC, p.folder, `${loc}.md`), "utf8");
        for (const [from, to] of REPLACE[p.key]?.[loc] ?? []) {
          const n = raw.split(from).length - 1;
          if (n !== 1) throw new Error(`${p.key}/${loc}: düzeltme ${n} kez eşleşti (1 olmalı): ${from}`);
          raw = raw.replace(from, to);
        }
        const { front, body } = parseFront(raw);
        fronts[loc] = front;
        const bodyHtml = mdToHtml(body, loc, resolve);
        const slug = loc === "tr" ? null : p.slugs[loc];
        const lp = (x: string) => localizePath(loc, x);
        const items: string[] = [];
        for (const sb of sibs) { const f = parseFront(fs.readFileSync(path.join(SRC, sb.folder, `${loc}.md`), "utf8")).front; items.push(`<li><a href="${lp(`/blog/${loc === "tr" ? sb.tr : sb.slugs[loc]}`)}">${esc(f.title)}</a></li>`); }
        const rt = existingRel.translations.find((x) => x.locale === loc);
        if (!rt) warn(`${p.key}/${loc}: ilgili blog çevirisi yok`); else items.push(`<li><a href="${lp(`/blog/${loc === "tr" ? existingRel.slug : (rt.slug ?? existingRel.slug)}`)}">${esc(rt.title)}</a></li>`);
        const ct = pcat.translations.find((x) => x.locale === loc);
        if (!ct) warn(`${p.key}/${loc}: kategori çevirisi yok`); else items.push(`<li><a href="${lp(`/urunler/${ct.slug ?? pcat.slug}`)}">${UI[loc].category}: ${esc(ct.name)}</a></li>`);
        contents[loc] = `${bodyHtml}\n<h2>${UI[loc].related}</h2>\n<ul>\n${items.join("\n")}\n</ul>\n<p><a href="${lp("/teklif-al")}">${UI[loc].cta}</a></p>`;
        excerpts[loc] = excerptOf(body);

        const words = bodyHtml.replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
        console.log(`  ${loc}: h1(${front.title.length}) seoTitle(${front.meta_title.length}) seoDesc(${front.meta_description.length}) excerpt(${excerpts[loc].length}) alt(${front.featured_image_alt.length}) kelime(${words}) slug=${slug ?? "(kanonik)"}`);
        console.log(`      excerpt: ${excerpts[loc].slice(0, 120)}${excerpts[loc].length > 120 ? "…" : ""}`);
        if (front.meta_title.length > 60) warn(`${p.key}/${loc}: seoTitle ${front.meta_title.length} > 60`);
        if (front.meta_description.length > 170 || front.meta_description.length < 90) warn(`${p.key}/${loc}: metaDescription ${front.meta_description.length} aralık dışı`);
        for (const [k, v] of Object.entries({ title: front.title, meta_title: front.meta_title, meta_description: front.meta_description, featured_image_alt: front.featured_image_alt, excerpt: excerpts[loc] })) if (!v || v.length < 10) warn(`${p.key}/${loc}: ${k} boş/çok kısa`);
        for (const tag of ["p", "h2", "h3", "ul", "ol", "li", "strong", "em", "a", "table", "tr", "td", "th"]) if (!balanced(contents[loc], tag)) warn(`${p.key}/${loc}: <${tag}> dengesiz`);
        if (/<h1|<img/i.test(contents[loc])) warn(`${p.key}/${loc}: gövdede H1/img var`);
        if (/\]\(|\*\*|^\||\n\|/.test(bodyHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "))) warn(`${p.key}/${loc}: işlenmemiş markdown kalıntısı`);
        const h2s = (body.match(/^## /gm) ?? []).length;
        if ((bodyHtml.match(/<h2>/g) ?? []).length !== h2s) warn(`${p.key}/${loc}: H2 sayısı md ile uyuşmuyor`);

        // Ticari iddia korumaları: kabul listesi (elle incelendi) dışındaki her eşleşme engeller.
        const acc = ACCEPTED[p.key]?.[loc] ?? [];
        const all = [front.title, excerpts[loc], front.meta_title, front.meta_description, front.featured_image_alt, front.og_title, front.og_description, bodyHtml].join("\n");
        const hits = scanText(all, loc).map((h) => `${h.rule}:${h.match}`);
        if (loc === "en") hits.push(...findClaims(all).map((h) => `${h.rule}:${h.match}`), ...findGatedTerms(all).map((h) => `${h.id}:${h.match}`));
        (hitsOut[p.key] ??= {})[loc] = [...new Set(hits)];
        for (const h of new Set(hits)) if (!acc.includes(h)) warn(`${p.key}/${loc}: ticari iddia eşleşmesi ${h}`);
        if (loc === "en" && /\b(turnkey|leader|best|commission\w*|manufactur\w*|NSF|FDA)\b/i.test(all)) warn(`${p.key}/en: yasak/riskli sözcük`);
        if (/anahtar teslim|turnkey|под ключ|schlüsselfertig|clé en main|تسليم المفتاح/i.test(all)) warn(`${p.key}/${loc}: anahtar teslim ifadesi`);
        if (/(\b|^)(100%\s*halal|halal[- ]certified|helal sertifikalı|сертифицирован.{0,20}халяль)/i.test(all)) warn(`${p.key}/${loc}: halal sertifika/uyum iddiası`);
        if (loc !== "tr" && slug) {
          const clash = await prisma.blogPostTranslation.findFirst({ where: { locale: loc, slug } });
          if (clash && !existing) warn(`${p.key}/${loc}: slug zaten kullanılıyor: ${slug}`);
          if (clash && existing && clash.blogPostId !== existing.id) warn(`${p.key}/${loc}: slug başka yazıda: ${slug}`);
        }
      }
      const tags = fronts.tr.tags.filter((t) => !DROP_TAGS.test(t));
      console.log(`  etiketler (${tags.length}): ${tags.join(", ")}`);
      plan.push({ p, exists: !!existing, missing: existing ? LOCALES.filter((l) => !existing.translations.some((t) => t.locale === l)) : LOCALES, contents, fronts, excerpts, tags });
    }
    for (const loc of LOCALES) { const s = POSTS.map((q) => (loc === "tr" ? q.tr : q.slugs[loc])); if (new Set(s).size !== 3) warn(`${loc}: yazı slug'ları çakışıyor`); }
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

    for (const { p, exists, missing, contents, fronts, excerpts, tags } of plan) {
      const im = images[p.key];
      await prisma.$transaction(async (tx) => {
        if (!(await tx.media.findUnique({ where: { storageKey: im.key } }))) {
          await tx.media.create({ data: { filename: im.key, originalName: p.image, mimeType: "image/jpeg", url: im.urlPath, storageKey: im.key, alt: fronts.tr.featured_image_alt, width: im.w, height: im.h, fileSize: im.data.length } });
        }
        const tagIds: string[] = [];
        for (const name of tags) { const slug = slugify(name); const t = (await tx.blogTag.findUnique({ where: { slug } })) ?? (await tx.blogTag.create({ data: { slug, name } })); tagIds.push(t.id); }
        const tdata = (loc: Loc) => { const f = fronts[loc]; const slug = loc === "tr" ? null : p.slugs[loc]; return { locale: loc, slug, title: f.title, excerpt: excerpts[loc], content: contents[loc], seoTitle: f.meta_title, seoDescription: f.meta_description, imageAlt: f.featured_image_alt, ogImage: im.urlPath, canonicalUrl: `/blog/${slug ?? p.tr}` }; };
        if (!exists) {
          const now = new Date();
          await tx.blogPost.create({
            data: {
              slug: p.tr, categoryId: category.id, coverImage: im.urlPath, coverImageAlt: fronts.tr.featured_image_alt, authorType: "company", status: "PUBLISHED", featured: false,
              publishedAt: now, createdAt: now, tags: { connect: tagIds.map((id) => ({ id })) }, relatedProducts: { connect: [{ id: product.id }] },
              translations: { create: LOCALES.map(tdata) },
            },
          });
          console.log(`DB: oluşturuldu ${p.tr} (6 dil, ${tags.length} etiket)`);
        } else if (missing.length) {
          const post = await tx.blogPost.findUniqueOrThrow({ where: { slug: p.tr } });
          for (const loc of missing) await tx.blogPostTranslation.create({ data: { blogPostId: post.id, ...tdata(loc) } });
          console.log(`DB: ${p.tr} için eksik çeviriler eklendi: ${missing.join(",")}`);
        } else console.log(`DB: ${p.tr} zaten tam; dokunulmadı`);
      }, { maxWait: 10000, timeout: 60000 });
      await new Promise((r) => setTimeout(r, 1200)); // üç yazının yayın zamanı birbirinden ayrışsın (gerçek, sıralı zaman damgaları)
    }

    const check = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    try {
      for (const p of POSTS) {
        const x = await check.blogPost.findUnique({ where: { slug: p.tr }, include: { translations: true, tags: true, relatedProducts: true } });
        console.log(`doğrulama ${p.tr}: ${x?.status}, yayın ${x?.publishedAt?.toISOString()}, çeviri ${x?.translations.length}, etiket ${x?.tags.length}, ürün ${x?.relatedProducts.length}, kapak ${x?.coverImage}`);
      }
      console.log(`toplam yazı: ${await check.blogPost.count()}`);
    } finally { await check.$disconnect(); }
  } finally { await prisma.$disconnect(); }
}

main().catch((e) => { console.error(String(e instanceof Error ? e.message : e).replace(/[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi, "[redacted-url]").slice(0, 700)); process.exitCode = 1; });
