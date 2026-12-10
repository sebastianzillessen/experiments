// Draws a product list (a basket, an order) as pictures: per row a small
// product image, quantity, name, note and price. Telegram text can't show
// images inside a line, so the list itself becomes the picture.

import sharp from "sharp";

const WIDTH = 900;
const PAD = 24;
const ROW = 84;
const THUMB_W = 88;
const THUMB_H = 66;
const TITLE_H = 72;
const TOTAL_H = 68;
const CATEGORY_H = 52;
// Telegram scales photos down to 1280 px: more rows per picture get unreadable.
const ROWS_PER_PAGE = 12;
// Only migros-mcp's image host: a URL from Claude must not make the bot fetch
// anything else, least of all services inside the Docker network.
const IMAGE_HOST = "https://image.migros.ch/";
const FONT = "DejaVu Sans, Helvetica, Arial, sans-serif";

sharp.cache(false);
sharp.concurrency(1);

const escapeXml = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const clip = (text, length) => {
  const value = String(text ?? "");
  return value.length > length ? `${value.slice(0, length - 1)}…` : value;
};

/** Rows in display order: a category header before its products, in first-seen order. */
export function listRows(products) {
  const groups = new Map();
  for (const product of products) {
    const key = product.category ? String(product.category) : "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(product);
  }
  return [...groups].flatMap(([category, items]) => [
    ...(category ? [{ category }] : []),
    ...items.map((product) => ({ product })),
  ]);
}

/** Splits rows into pages; a category header never ends a page. */
export function pages(rows) {
  const result = [];
  let page = [];
  for (const row of rows) {
    if (page.length >= ROWS_PER_PAGE || (row.category && page.length >= ROWS_PER_PAGE - 1)) {
      result.push(page);
      page = [];
    }
    page.push(row);
  }
  if (page.length) result.push(page);
  return result;
}

async function thumbnail(url) {
  if (typeof url !== "string" || !url.startsWith(IMAGE_HOST)) return null;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return null;
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > 2_000_000) return null;
    return await sharp(data).resize(THUMB_W, THUMB_H, { fit: "contain", background: "#ffffff" }).png().toBuffer();
  } catch {
    return null;
  }
}

function pageSvg(rows, { title, total, page, pageCount }) {
  const parts = [];
  let y = PAD;
  if (title && page === 0) {
    const suffix = pageCount > 1 ? ` (${page + 1}/${pageCount})` : "";
    parts.push(`<text x="${PAD}" y="${y + 40}" font-size="28" font-weight="bold" fill="#1a1a1a">${escapeXml(clip(title, 44 - suffix.length) + suffix)}</text>`);
    y += TITLE_H;
  } else if (pageCount > 1) {
    parts.push(`<text x="${PAD}" y="${y + 28}" font-size="22" fill="#888">${page + 1}/${pageCount}</text>`);
    y += 44;
  }
  const thumbs = [];
  for (const row of rows) {
    if (row.category) {
      parts.push(`<text x="${PAD}" y="${y + 34}" font-size="22" font-weight="bold" fill="#ff6600">${escapeXml(clip(row.category, 50))}</text>`);
      y += CATEGORY_H;
      continue;
    }
    const { product } = row;
    const textX = PAD + THUMB_W + 18;
    const quantity = Number.isFinite(product.quantity) && product.quantity > 0 ? `${product.quantity}×` : "";
    parts.push(`<rect x="${PAD}" y="${y + (ROW - THUMB_H) / 2}" width="${THUMB_W}" height="${THUMB_H}" rx="8" fill="#f2f2f2"/>`);
    thumbs.push({ url: product.image, top: Math.round(y + (ROW - THUMB_H) / 2), left: PAD });
    const nameY = product.detail ? y + 36 : y + 50;
    parts.push(`<text x="${textX}" y="${nameY}" font-size="24" fill="#1a1a1a"><tspan font-weight="bold">${escapeXml(quantity)}</tspan><tspan dx="${quantity ? 8 : 0}">${escapeXml(clip(product.name, 42 - Math.max(0, String(product.price ?? "").length - 10)))}</tspan></text>`);
    if (product.detail) parts.push(`<text x="${textX}" y="${y + 64}" font-size="19" fill="#777">${escapeXml(clip(product.detail, 58))}</text>`);
    if (product.price) parts.push(`<text x="${WIDTH - PAD}" y="${y + 50}" font-size="24" text-anchor="end" fill="#1a1a1a">${escapeXml(clip(product.price, 22))}</text>`);
    parts.push(`<line x1="${textX}" y1="${y + ROW}" x2="${WIDTH - PAD}" y2="${y + ROW}" stroke="#e6e6e6" stroke-width="1"/>`);
    y += ROW;
  }
  if (total && page === pageCount - 1) {
    parts.push(`<text x="${WIDTH - PAD}" y="${y + 48}" font-size="28" font-weight="bold" text-anchor="end" fill="#1a1a1a">${escapeXml(`Total ${clip(total, 24)}`)}</text>`);
    y += TOTAL_H;
  }
  const height = y + PAD;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" font-family="${FONT}"><rect width="100%" height="100%" fill="#ffffff"/>${parts.join("")}</svg>`;
  return { svg, thumbs };
}

/** JPEG pages for a list; products without a usable image keep a grey placeholder. */
export async function renderList({ title, total, products }) {
  const split = pages(listRows(products));
  const images = [];
  for (const [page, rows] of split.entries()) {
    const { svg, thumbs } = pageSvg(rows, { title, total, page, pageCount: split.length });
    const loaded = await Promise.all(thumbs.map(async (thumb) => ({ ...thumb, input: await thumbnail(thumb.url) })));
    const overlays = loaded.filter((thumb) => thumb.input).map(({ input, top, left }) => ({ input, top, left }));
    images.push(await sharp(Buffer.from(svg)).composite(overlays).jpeg({ quality: 88 }).toBuffer());
  }
  return images;
}
