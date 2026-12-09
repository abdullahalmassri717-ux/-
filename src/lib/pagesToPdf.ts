/**
 * Turns ready-made page elements (fixed-size boxes in the DOM) into a PDF file,
 * in the browser, with no extra library.
 *
 * Why: on iPhone, window.print() often does nothing (above all when the site is
 * installed on the home screen). A real PDF file can always be shared, printed
 * from the share sheet, saved to Files, or sent on WhatsApp.
 *
 * How: each page is drawn as an image by putting its HTML plus the page's own
 * CSS (and fonts, inlined) inside an SVG <foreignObject>, painting that SVG on a
 * canvas, and saving it as JPEG. The browser itself lays out the Arabic text,
 * so it looks exactly like the screen. The JPEGs are then wrapped in a tiny PDF.
 */

/** Same check the share sheet needs: iPhone, iPad (also iPadOS that says "Mac"), iPod. */
export function isAppleMobile(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

const toDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

/** Arabic + basic Latin is all the papers use; other font subsets are skipped. */
function fontFaceNeeded(rule: string): boolean {
  const m = rule.match(/unicode-range:\s*([^;}]+)/i);
  if (!m) return true;
  const range = m[1].toUpperCase();
  return /U\+0?6[0-9A-F]{2}|U\+0000-00FF|U\+0-FF/.test(range);
}

let cssCache: Promise<string> | null = null;

/** All CSS the page uses, with web fonts turned into data: URLs (an SVG image can't load files). */
function collectCss(): Promise<string> {
  if (cssCache) return cssCache;
  cssCache = (async () => {
    const parts: string[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        parts.push(Array.from(sheet.cssRules, (r) => r.cssText).join('\n'));
      } catch {
        // A stylesheet from another site (Google Fonts): read it ourselves.
        if (!sheet.href) continue;
        try {
          parts.push(await (await fetch(sheet.href)).text());
        } catch {
          /* no fonts: the system Arabic font is used instead */
        }
      }
    }
    let css = parts.join('\n');
    // Keep only the font faces we need, then inline their files.
    css = css.replace(/@font-face\s*{[^}]*}/g, (rule) => (fontFaceNeeded(rule) ? rule : ''));
    const urls = Array.from(new Set(Array.from(css.matchAll(/url\(\s*['"]?(https?:\/\/[^'")\s]+\.(?:woff2?|ttf|otf))['"]?\s*\)/g), (m) => m[1])));
    const inlined = await Promise.all(
      urls.map(async (u) => {
        try {
          return [u, await toDataUrl(await (await fetch(u)).blob())] as const;
        } catch {
          return [u, ''] as const;
        }
      }),
    );
    for (const [u, data] of inlined) if (data) css = css.split(u).join(data);
    return css;
  })();
  cssCache.catch(() => (cssCache = null));
  return cssCache;
}

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('تعذّر رسم الصفحة'));
    img.src = src;
  });

/** An SVG image can't load files, so pictures (like the logo) become data: URLs. */
async function inlineImages(root: HTMLElement): Promise<void> {
  const imgs = Array.from(root.querySelectorAll('img')).filter((i) => i.getAttribute('src') && !i.getAttribute('src')!.startsWith('data:'));
  await Promise.all(
    imgs.map(async (img) => {
      try {
        img.setAttribute('src', await toDataUrl(await (await fetch(img.src || img.getAttribute('src')!)).blob()));
      } catch {
        img.remove();
      }
    }),
  );
}

const nextFrame = () => new Promise((r) => setTimeout(r, 0));

/** Draws one element (which must be laid out, not display:none) as a JPEG. */
async function elementToJpeg(el: HTMLElement, css: string, scale: number): Promise<{ bytes: Uint8Array; w: number; h: number }> {
  const w = Math.ceil(el.offsetWidth);
  const h = Math.ceil(el.offsetHeight);
  const wrap = document.createElement('div');
  wrap.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
  wrap.setAttribute('dir', document.documentElement.dir || 'rtl');
  wrap.setAttribute('lang', document.documentElement.lang || 'ar');
  wrap.setAttribute(
    'style',
    `width:${w}px;height:${h}px;background:#fff;line-height:1.5;color:#0f172a;-webkit-text-size-adjust:100%;font-family:'IBM Plex Sans Arabic',system-ui,-apple-system,sans-serif;`,
  );
  const style = document.createElement('style');
  style.textContent = css;
  wrap.appendChild(style);
  // .pdf-clone lets the page CSS hide buttons (print:hidden) in the file too.
  wrap.className = 'pdf-clone';
  const clone = el.cloneNode(true) as HTMLElement;
  await inlineImages(clone);
  wrap.appendChild(clone);
  const xhtml = new XMLSerializer().serializeToString(wrap);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<foreignObject x="0" y="0" width="100%" height="100%">${xhtml}</foreignObject></svg>`;
  const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  // Safari sometimes paints fonts/images inside an SVG image only after a moment.
  if (typeof img.decode === 'function') await img.decode().catch(() => undefined);
  await nextFrame();

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('تعذّر رسم الصفحة');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.82));
  canvas.width = canvas.height = 0; // free memory early (iPhone)
  if (!blob) throw new Error('تعذّر رسم الصفحة');
  return { bytes: new Uint8Array(await blob.arrayBuffer()), w: Math.round(w * scale), h: Math.round(h * scale) };
}

/** Minimal PDF: one JPEG per A4 page, placed inside the given margin (mm). */
export function jpegsToPdf(images: { bytes: Uint8Array; w: number; h: number }[], marginMm: number): Blob {
  const pt = (mm: number) => (mm * 72) / 25.4;
  const pageW = 595.28;
  const pageH = 841.89;
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;
  const push = (c: Uint8Array | string) => {
    const b = typeof c === 'string' ? enc.encode(c) : c;
    chunks.push(b);
    size += b.length;
  };
  const obj = (id: number, body: () => void) => {
    offsets[id] = size;
    push(`${id} 0 obj\n`);
    body();
    push('\nendobj\n');
  };

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const pageIds = images.map((_, i) => 3 + i * 3);
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push(`<< /Type /Pages /Count ${images.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`));
  images.forEach((im, i) => {
    const pageId = pageIds[i];
    const contentId = pageId + 1;
    const imageId = pageId + 2;
    // Fit inside the printable area, keeping the shape, anchored top-right.
    const boxW = pageW - 2 * pt(marginMm);
    const boxH = pageH - 2 * pt(marginMm);
    const s = Math.min(boxW / im.w, boxH / im.h);
    const dw = im.w * s;
    const dh = im.h * s;
    const x = pageW - pt(marginMm) - dw;
    const y = pageH - pt(marginMm) - dh;
    obj(pageId, () =>
      push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] ` +
          `/Resources << /XObject << /Im${i} ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`,
      ),
    );
    const content = `q ${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm /Im${i} Do Q`;
    obj(contentId, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
    obj(imageId, () => {
      push(
        `<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceRGB ` +
          `/BitsPerComponent 8 /Filter /DCTDecode /Length ${im.bytes.length} >>\nstream\n`,
      );
      push(im.bytes);
      push('\nendstream');
    });
  });
  const count = 3 + images.length * 3;
  const xref = size;
  let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let id = 1; id < count; id++) table += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  push(table);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks as BlobPart[], { type: 'application/pdf' });
}

/**
 * Draws every element as one A4 page and returns the PDF.
 * `onProgress(done, total)` lets the screen show how far it got.
 */
export async function pagesToPdf(
  elements: HTMLElement[],
  opts: { marginMm: number; scale?: number; onProgress?: (done: number, total: number) => void },
): Promise<Blob> {
  const css = await collectCss();
  const scale = opts.scale ?? 2;
  const out: { bytes: Uint8Array; w: number; h: number }[] = [];
  // Warm-up draw: Safari may skip fonts on the very first SVG image.
  if (elements[0]) await elementToJpeg(elements[0], css, 0.25).catch(() => undefined);
  for (let i = 0; i < elements.length; i++) {
    out.push(await elementToJpeg(elements[i], css, scale));
    opts.onProgress?.(i + 1, elements.length);
    await nextFrame();
  }
  return jpegsToPdf(out, opts.marginMm);
}

/**
 * Gives the PDF to the user: the share sheet where it exists (iPhone: Print,
 * Save to Files, WhatsApp…), otherwise a normal download.
 * Must be called straight from a tap, because the share sheet needs one.
 */
export async function sharePdf(blob: Blob, fileName: string, useShareSheet: boolean): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = new File([blob], fileName, { type: 'application/pdf' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (useShareSheet && nav.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: fileName });
      return 'shared';
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled';
      // Fall through to a download.
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return 'downloaded';
}
