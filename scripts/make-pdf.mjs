// Builds printable letter sheets from data/letters/*.json:
// Paper sizes per language come from data/languages.json. Page 1 — tracing (app letter outline + ruled rows), page 2 — colouring (app outline art).
// Also writes a preview image for the letter page and a 1200×630 Open Graph card.
//
//   npm run pdf                    all letters + whole alphabet, all languages
//   npm run pdf -- --lang ru --only bukva-a
//   npm run pdf -- --pins coloring     only the Pinterest images for colouring pages
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import QRCode from 'qrcode';
import sharp from 'sharp';

const ROOT = path.resolve(import.meta.dirname, '..');
const { values: args } = parseArgs({ options: { lang: { type: 'string' }, only: { type: 'string' }, pins: { type: 'string' } } });
const SITE = 'abcalphabetkids.com';
const LANGUAGES = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/languages.json'), 'utf8'));
const LANGS = args.lang ? [args.lang] : Object.keys(LANGUAGES).filter((l) => LANGUAGES[l].enabled);
const fill = (tpl, vars) => tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');

const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const outlines = read('data/letter-outlines.json');
const coloring = read('data/coloring.json');
const file = (p) => pathToFileURL(path.join(ROOT, p)).href;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Print images: flattened on white, JPEG — keeps the PDFs small.
const PRINT = path.join(ROOT, 'build-cache/print');
fs.mkdirSync(PRINT, { recursive: true });
async function printImage(l) {
  const name = l.character ?? l.characterImage;
  if (!name) return null;
  const src = fs.existsSync(path.join(ROOT, 'build-cache/characters', name + '.png'))
    ? path.join(ROOT, 'build-cache/characters', name + '.png')
    : path.join(ROOT, 'public/img/characters', name + '.webp');
  const out = path.join(PRINT, name + '.jpg');
  if (!fs.existsSync(out)) {
    await sharp(src).resize(520, 520, { fit: 'inside' }).flatten({ background: '#ffffff' }).jpeg({ quality: 76, mozjpeg: true }).toFile(out);
  }
  return pathToFileURL(out).href;
}

function outlineSvg(letter, { dashed }) {
  const o = outlines[letter];
  if (!o) {
    // No app outline (ß): the Andika glyph, styled like the app outlines.
    return `<svg viewBox="0 0 200 220"><text x="100" y="185" text-anchor="middle" font-size="210" font-family="Andika"
      fill="none" stroke="${dashed ? '#8a909c' : '#1f2330'}" stroke-width="${dashed ? 2.2 : 3}"
      ${dashed ? 'stroke-dasharray="6 5"' : ''} stroke-linecap="round" stroke-linejoin="round">${esc(letter)}</text></svg>`;
  }
  const pad = 6;
  const [x, y, w, h] = o.box;
  return `<svg viewBox="${x - pad} ${y - pad} ${w + pad * 2} ${h + pad * 2}">
    <path d="${o.d}" fill="none" stroke="${dashed ? '#8a909c' : '#1f2330'}" stroke-width="${dashed ? 2.2 : 2.8}"
      ${dashed ? 'stroke-dasharray="6 5"' : ''} stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function coloringSvg(key) {
  const c = coloring[key];
  const [x, y, w, h] = c.box;
  const pad = Math.max(w, h) * 0.01;
  // One decimal is plenty at print size and keeps the alphabet PDF small.
  const shapes = c.paths.map((raw, i) => {
    const d = raw.replace(/(\.\d)\d+/g, '$1');
    if (c.filled.includes(i)) return `<path d="${d}" fill="#1f2330"/>`;
    if (c.mask.includes(i)) return `<path d="${d}" fill="#fff"/>`;
    return `<path d="${d}" fill="#fff" stroke="#1f2330" stroke-width="2.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
  }).join('');
  return `<svg viewBox="${x - pad} ${y - pad} ${w + pad * 2} ${h + pad * 2}" preserveAspectRatio="xMidYMid meet">${shapes}</svg>`;
}

const isLight = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 170;
};

// Same rule as src/lib/text.ts: é counts as e in French, Spanish and Portuguese.
const fold = (lang, ch) => (['fr', 'es', 'pt'].includes(lang) && ch !== 'ñ' ? ch.normalize('NFD').replace(/\p{M}/gu, '') : ch);

const wordMarkup = (l, lang) => {
  const chars = [...(l.word ?? '')];
  const i = chars.findIndex((c) => fold(lang, c.toLocaleLowerCase(lang)) === fold(lang, l.lower));
  if (i < 0) return esc(chars.join(''));
  return `${esc(chars.slice(0, i).join(''))}<b style="color:${isLight(l.color) ? '#1f2330' : l.color}">${esc(chars[i])}</b>${esc(chars.slice(i + 1).join(''))}`;
};

const footerHtml = (T, qrSvg) => `
    <footer class="foot">
      <div class="qr">${qrSvg}</div>
      <div><p class="qr-title">${esc(T.qr)}</p><p class="qr-sub">${esc(T.scan)}</p></div>
      <div class="site"><img src="${file('public/img/icon-print.jpg')}" alt=""><span>${SITE}</span></div>
    </footer>`;

// Page 2 of the sheet; also printed on its own for the coloring pages section.
function coloringPage(l, lang, qrSvg) {
  const T = LANGUAGES[lang].sheet;
  return `
  <section class="page">
    <header class="head"><span>${esc(T.name)}: <i></i></span><span>${esc(T.date)}: <i class="short"></i></span></header>
    <h2 class="color-title">${esc(fill(T.color, { word: l.word }))}</h2>
    <div class="color-wrap">
      <div class="color-letter">${outlineSvg(l.letter, { dashed: false })}</div>
      <div class="color-art">${coloringSvg(l.coloring)}</div>
    </div>
    ${footerHtml(T, qrSvg)}
  </section>`;
}

async function sheetPages(l, lang, qrSvg) {
  const T = LANGUAGES[lang].sheet;
  const img = await printImage(l);
  const hasUpper = l.letter !== l.lower;
  // Rows are filled in the browser, where glyph widths can be measured.
  const rows = [
    hasUpper && { text: l.letter, mode: 'repeat' },
    { text: l.lower, mode: 'repeat' },
    { text: l.word, mode: 'word' },
    { text: hasUpper ? l.letter + l.lower : l.lower, mode: 'half' },
    { text: '', mode: 'empty' },
    // ß has no capital row; keep the page balanced with another blank line.
    !hasUpper && { text: '', mode: 'empty' },
  ].filter(Boolean);
  const footer = footerHtml(T, qrSvg);
  const page1 = `
  <section class="page">
    <header class="head"><span>${esc(T.name)}: <i></i></span><span>${esc(T.date)}: <i class="short"></i></span></header>
    <div class="top">
      <div class="big">${outlineSvg(l.letter, { dashed: true })}</div>
      <div class="char" style="--c:${l.color}">
        ${img ? `<img src="${img}" alt="">` : ''}
        <p class="word">${wordMarkup(l, lang)}</p>
        <p class="pair">${esc(hasUpper ? l.letter + ' ' + l.lower : l.lower)}</p>
      </div>
    </div>
    <div class="rows">
      ${rows.map((r) => `<svg class="row" data-mode="${r.mode}" data-text="${esc(r.text)}" viewBox="0 0 186 24"></svg>`).join('')}
    </div>
    ${footer}
  </section>`;
  const page2 = l.coloring ? coloringPage(l, lang, qrSvg) : '';
  return page1 + page2;
}

const CSS = `
@font-face { font-family: Andika; font-weight: 400; src: url(${file('node_modules/@fontsource/andika/files/andika-cyrillic-400-normal.woff2')}) format('woff2'); unicode-range: U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116; }
@font-face { font-family: Andika; font-weight: 400; src: url(${file('node_modules/@fontsource/andika/files/andika-latin-400-normal.woff2')}) format('woff2'); unicode-range: U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD; }
@font-face { font-family: Andika; font-weight: 400; src: url(${file('node_modules/@fontsource/andika/files/andika-latin-ext-400-normal.woff2')}) format('woff2'); unicode-range: U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF; }
@font-face { font-family: Nunito; font-weight: 200 1000; src: url(${file('node_modules/@fontsource-variable/nunito/files/nunito-cyrillic-wght-normal.woff2')}) format('woff2'); unicode-range: U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116; }
@font-face { font-family: Nunito; font-weight: 200 1000; src: url(${file('node_modules/@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2')}) format('woff2'); }
@page { margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; }
body { font-family: Nunito, sans-serif; color: #1f2330; }
.page { width: var(--pw); height: var(--ph); padding: 11mm 12mm 9mm; display: flex; flex-direction: column; page-break-after: always; overflow: hidden; }
.head { display: flex; gap: 10mm; font-size: 11pt; font-weight: 700; color: #5d6475; }
.head span { display: flex; align-items: flex-end; gap: 2mm; }
.head span:first-child { flex: 1; }
.head i { display: block; flex: 1; min-width: 30mm; border-bottom: 0.3mm solid #b9bec8; height: 5mm; }
.head i.short { flex: none; width: 30mm; }
.top { display: grid; grid-template-columns: 1fr 1fr; gap: 8mm; height: 86mm; margin: 6mm 0 4mm; }
.big svg { width: 100%; height: 86mm; }
.char { display: flex; flex-direction: column; align-items: center; justify-content: center; border: 0.6mm solid var(--c); border-radius: 6mm; padding: 4mm; }
.char img { max-width: 72%; max-height: 50mm; object-fit: contain; }
.word { margin: 3mm 0 0; font-family: Andika, sans-serif; font-size: 22pt; }
.pair { margin: 0; font-family: Andika, sans-serif; font-size: 16pt; color: #5d6475; letter-spacing: 1mm; }
.rows { flex: 1; display: flex; flex-direction: column; justify-content: space-between; padding: 1mm 0 3mm; }
.row { width: 100%; height: auto; display: block; overflow: visible; }
.trace-text { font-family: Andika, sans-serif; fill: none; stroke: #8a909c; stroke-width: 0.35; stroke-dasharray: 1.5 1; stroke-linecap: round; }
.model { font-family: Andika, sans-serif; fill: #c9ccd3; }
.foot { display: flex; align-items: center; gap: 4mm; border-top: 0.3mm solid #e2ddd2; padding-top: 3mm; }
.qr { width: 19mm; height: 19mm; flex: none; }
.qr svg { width: 100%; height: 100%; display: block; }
.qr-title { margin: 0; font-weight: 800; font-size: 10.5pt; }
.qr-sub { margin: 0; font-size: 9pt; color: #5d6475; }
.site { margin-left: auto; display: flex; align-items: center; gap: 2mm; font-weight: 800; font-size: 10pt; }
.site img { width: 8mm; height: 8mm; border-radius: 2mm; }
.color-title { font-size: 20pt; margin: 6mm 0 4mm; font-weight: 900; }
.color-wrap { flex: 1; position: relative; min-height: 0; }
.color-letter { position: absolute; left: 0; top: 0; width: 42mm; height: 46mm; }
.color-letter svg, .color-art svg { width: 100%; height: 100%; }
.color-art { position: absolute; inset: 14mm 0 4mm 22mm; }
`;

// Fills each ruled row: model glyph, then dashed copies across the line.
const LAYOUT = () => {
  const NS = 'http://www.w3.org/2000/svg';
  const BASE = 19, TOP = 3, MID = 10.2, SIZE = 21.5;
  for (const row of document.querySelectorAll('.row')) {
    const line = (y, dash) => {
      const l = document.createElementNS(NS, 'line');
      Object.entries({ x1: 0, x2: 186, y1: y, y2: y, stroke: dash ? '#c3c7cf' : '#9aa0aa', 'stroke-width': dash ? 0.25 : 0.3 })
        .forEach(([k, v]) => l.setAttribute(k, v));
      if (dash) l.setAttribute('stroke-dasharray', '1.5 1.2');
      row.append(l);
    };
    line(TOP); line(MID, true); line(BASE); line(23.5, true);
    const { mode, text } = row.dataset;
    if (mode === 'empty') continue;
    const make = (str, x, cls) => {
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('x', x); t.setAttribute('y', BASE); t.setAttribute('font-size', SIZE); t.setAttribute('class', cls);
      t.textContent = str; row.append(t); return t;
    };
    const probe = make(text, 0, 'trace-text');
    const w = probe.getComputedTextLength(); probe.remove();
    const gap = mode === 'word' ? 14 : Math.max(5, w * 0.45);
    const count = Math.max(1, Math.floor((186 + gap) / (w + gap)));
    const limit = mode === 'half' ? Math.ceil(count / 2) : count;
    for (let i = 0, x = 1; i < limit; i++, x += w + gap) make(text, x, i === 0 && mode !== 'word' ? 'model' : 'trace-text');
  }
};

const SIZES = { a4: ['210mm', '297mm', 'A4'], letter: ['215.9mm', '279.4mm', 'Letter'] };

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();

async function render(html, size, out) {
  const [pw, ph, format] = SIZES[size];
  const tmp = path.join(ROOT, 'build-cache/sheet.html');
  fs.writeFileSync(tmp, `<!doctype html><html><head><meta charset="utf-8"><style>:root{--pw:${pw};--ph:${ph}}${CSS}</style></head><body>${html}</body></html>`);
  await page.goto(pathToFileURL(tmp).href);
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(LAYOUT);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await page.pdf({ path: out, format, printBackground: true, preferCSSPageSize: false });
}

async function preview(out, scale = 1) {
  // Screenshot of the first A4 page for the letter page and OG card.
  await page.setViewportSize({ width: 794, height: 1123 });
  const buf = await page.locator('.page').first().screenshot();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await sharp(buf).resize(Math.round(595 * scale)).webp({ quality: 80 }).toFile(out);
  return buf;
}

async function ogCard(l, lang, sheetPng, out) {
  const T = LANGUAGES[lang].sheet;
  const img = await printImage(l);
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}
    body { width: 1200px; height: 630px; background: #fbf8f3; display: grid; grid-template-columns: 1fr 430px; align-items: center; padding: 0 60px; gap: 40px; overflow: hidden; }
    h1 { font-size: 96px; margin: 0; font-weight: 900; line-height: 1; }
    .sub { font-size: 36px; font-weight: 700; color: #5d6475; margin: 18px 0 36px; }
    .chip { display: inline-flex; align-items: center; gap: 18px; background: ${l.color}; border-radius: 28px; padding: 14px 28px 14px 14px; }
    .chip img { width: 120px; height: 120px; object-fit: contain; background: #fff; border-radius: 20px; }
    .chip span { font-size: 44px; font-weight: 900; color: #fff; }
    .brand { margin-top: 40px; font-size: 28px; font-weight: 800; color: #1f2330; }
    .sheet { width: 430px; transform: rotate(3deg); box-shadow: 0 0 0 1px #e2ddd2; background: #fff; }
  </style></head><body>
    <div><h1>${esc(fill(T.ogTitle, { letter: l.letter }))}</h1><p class="sub">${esc(T.ogSub)}</p>
      <div class="chip">${img ? `<img src="${img}">` : ''}<span>${esc(l.word ?? '')}</span></div>
      <p class="brand">ABC Alphabet · ${SITE}</p></div>
    <img class="sheet" src="data:image/png;base64,${sheetPng.toString('base64')}">
  </body></html>`;
  const tmp = path.join(ROOT, 'build-cache/og.html');
  fs.writeFileSync(tmp, html);
  await page.setViewportSize({ width: 1200, height: 630 });
  await page.goto(pathToFileURL(tmp).href);
  await page.evaluate(() => document.fonts.ready);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await page.screenshot({ path: out, type: 'png' });
}

// Vertical 1000×1500 Pinterest image: headline, the sheet itself, the letter's character.
async function pinCard(l, lang, sheetPng, out, P = LANGUAGES[lang].pin) {
  const name = l.character ?? l.characterImage;
  const tintBg = '#' + [1, 3, 5].map((i) => Math.round(255 + (parseInt(l.color.slice(i, i + 2), 16) - 255) * 0.16).toString(16).padStart(2, '0')).join('');
  const ink = isLight(l.color) ? '#1f2330' : l.color;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}
    body { width: 1000px; height: 1500px; background: #fbf8f3; position: relative; overflow: hidden; }
    .p-head { padding: 70px 70px 0; }
    h1 { margin: 0; font-size: 150px; line-height: .95; font-weight: 900; color: ${ink}; letter-spacing: -2px; }
    h2 { margin: 6px 0 0; font-size: 112px; line-height: 1; font-weight: 900; color: #1f2330; letter-spacing: -1px; }
    .p-sub { margin: 26px 0 0; font-size: 44px; font-weight: 700; color: #5d6475; }
    .p-sheet { position: absolute; right: 60px; top: 520px; width: 600px; transform: rotate(3deg); background: #fff;
      box-shadow: 0 0 0 2px #e2ddd2, 0 18px 40px rgba(31,35,48,.12); }
    .p-char { position: absolute; left: 50px; top: 760px; width: 400px; height: 400px; border-radius: 50%; background: ${tintBg};
      display: grid; place-items: center; border: 10px solid #fbf8f3; }
    .p-char img { width: 300px; height: 300px; object-fit: contain; }
    .p-word { position: absolute; left: 50px; top: 1180px; width: 400px; text-align: center; font-family: Andika, sans-serif; font-size: 56px; color: #1f2330; }
    .p-foot { position: absolute; left: 0; right: 0; bottom: 0; height: 120px; background: ${l.color}; display: flex; align-items: center; justify-content: center; gap: 22px; }
    .p-foot img { width: 64px; height: 64px; border-radius: 14px; }
    .p-foot span { font-size: 46px; font-weight: 900; color: ${isLight(l.color) ? '#1f2330' : '#fff'}; }
  </style></head><body>
    <div class="p-head"><h1>${esc(fill(P.headline, { letter: l.letter }))}</h1><h2>${esc(P.headline2)}</h2><p class="p-sub">${esc(P.sub)}</p></div>
    <img class="p-sheet" src="data:image/png;base64,${sheetPng.toString('base64')}">
    ${name ? `<div class="p-char"><img src="${file(`public/img/characters/${name}.webp`)}"></div>` : ''}
    <div class="p-word">${wordMarkup(l, lang)}</div>
    <div class="p-foot"><img src="${file('public/img/icon-print.jpg')}"><span>${SITE}</span></div>
  </body></html>`;
  const tmp = path.join(ROOT, 'build-cache/pin.html');
  fs.writeFileSync(tmp, html);
  await page.setViewportSize({ width: 1000, height: 1500 });
  await page.goto(pathToFileURL(tmp).href);
  await page.evaluate(() => document.fonts.ready);
  // Long headlines ("Buchstabe A", "Fiches alphabet") shrink to stay on one line.
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('.p-head h1, .p-head h2')) {
      el.style.whiteSpace = 'nowrap';
      let size = parseFloat(getComputedStyle(el).fontSize);
      while (el.scrollWidth > 860 && size > 40) el.style.fontSize = `${(size -= 4)}px`;
    }
  });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await sharp(await page.screenshot({ type: 'png' })).jpeg({ quality: 86, mozjpeg: true }).toFile(out);
}

for (const lang of LANGS) {
  const letters = read(`data/letters/${lang}.json`);
  const qrSvg = await QRCode.toString(`https://${SITE}/${lang}/${LANGUAGES[lang].sections.app}/?c=pdf`, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#1f2330', light: '#ffffff' } });
  const selected = args.only ? letters.filter((l) => l.slug === args.only) : letters;
  if (args.pins === 'coloring') {
    // Pinterest images for the colouring pages only; PDFs and previews are left as they are.
    const P = LANGUAGES[lang].pinColoring;
    if (!P || !LANGUAGES[lang].sections.coloring) continue;
    for (const l of selected.filter((x) => x.coloring)) {
      const tmp = path.join(ROOT, 'build-cache/sheet.html');
      fs.writeFileSync(tmp, `<!doctype html><html><head><meta charset="utf-8"><style>:root{--pw:210mm;--ph:297mm}${CSS}</style></head><body>${coloringPage(l, lang, qrSvg)}</body></html>`);
      await page.setViewportSize({ width: 794, height: 1123 });
      await page.goto(pathToFileURL(tmp).href);
      await page.evaluate(() => document.fonts.ready);
      const shot = await page.locator('.page').first().screenshot();
      await pinCard(l, lang, shot, path.join(ROOT, `public/pins/${lang}/coloring-${l.slug}.jpg`), P);
      console.log(`${lang} ${l.letter} coloring pin`);
    }
    continue;
  }
  const all = [];
  for (const l of selected) {
    const html = await sheetPages(l, lang, qrSvg);
    all.push(html);
    if (LANGUAGES[lang].paper.includes('letter')) await render(html, 'letter', path.join(ROOT, `public/pdf/${lang}/${l.slug}-letter.pdf`));
    await render(html, 'a4', path.join(ROOT, `public/pdf/${lang}/${l.slug}.pdf`));
    const shot = await preview(path.join(ROOT, `public/img/sheets/${lang}/${l.slug}.webp`));
    await ogCard(l, lang, shot, path.join(ROOT, `public/og/${lang}/${l.slug}.png`));
    if (LANGUAGES[lang].pin) await pinCard(l, lang, shot, path.join(ROOT, `public/pins/${lang}/${l.slug}.jpg`));
    if (LANGUAGES[lang].sections.coloring && l.coloring) {
      const coloringHtml = coloringPage(l, lang, qrSvg);
      if (LANGUAGES[lang].paper.includes('letter')) await render(coloringHtml, 'letter', path.join(ROOT, `public/pdf/${lang}/coloring-${l.slug}-letter.pdf`));
      await render(coloringHtml, 'a4', path.join(ROOT, `public/pdf/${lang}/coloring-${l.slug}.pdf`));
      const coloringShot = await preview(path.join(ROOT, `public/img/coloring/${lang}/${l.slug}.webp`));
      const PC = LANGUAGES[lang].pinColoring;
      if (PC) await pinCard(l, lang, coloringShot, path.join(ROOT, `public/pins/${lang}/coloring-${l.slug}.jpg`), PC);
    }
    const kb = Math.round(fs.statSync(path.join(ROOT, `public/pdf/${lang}/${l.slug}.pdf`)).size / 1024);
    console.log(`${lang} ${l.letter} → ${kb} KB`);
  }
  if (!args.only) {
    await render(all.join(''), 'a4', path.join(ROOT, `public/pdf/${lang}/alphabet.pdf`));
    if (LANGUAGES[lang].paper.includes('letter')) await render(all.join(''), 'letter', path.join(ROOT, `public/pdf/${lang}/alphabet-letter.pdf`));
    console.log(`${lang} alphabet → ${Math.round(fs.statSync(path.join(ROOT, `public/pdf/${lang}/alphabet.pdf`)).size / 1024)} KB`);
  }
}
// Site-wide OG card: the app's letter tiles, no text to translate.
if (!args.pins) {
  const tiles = [...read('data/letters/ru.json').slice(0, 4), ...read('data/letters/de.json').slice(0, 4)];
  const cells = await Promise.all(tiles.map(async (l) => {
    const name = l.character ?? l.characterImage;
    const img = name && file(`public/img/characters/${name}.webp`);
    return `<div style="background:${l.color}"><b>${esc(l.letter)}</b>${img ? `<img src="${img}">` : ''}</div>`;
  }));
  fs.writeFileSync(path.join(ROOT, 'build-cache/og.html'), `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}
    body { width: 1200px; height: 630px; background: #fbf8f3; display: grid; grid-template-columns: repeat(4, 1fr); gap: 24px; padding: 40px 60px; }
    div { position: relative; border-radius: 28px; display: grid; place-items: center; overflow: hidden; }
    b { position: absolute; top: 10px; left: 20px; font-size: 64px; font-weight: 900; color: #fff; }
    img { width: 70%; height: 70%; object-fit: contain; margin-top: 30px; }
  </style></head><body>${cells.join('')}</body></html>`);
  await page.setViewportSize({ width: 1200, height: 630 });
  await page.goto(pathToFileURL(path.join(ROOT, 'build-cache/og.html')).href);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(ROOT, 'public/og/default.png') });
}

await browser.close();
