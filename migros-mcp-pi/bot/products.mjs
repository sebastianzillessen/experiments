// Products for Telegram: Claude calls show_products. A few products become
// cards (one message each, a photo when migros-mcp gave a picture); many,
// like a basket, become a text list first and then a picture with a small
// product image per row.

import { renderList } from "./listimage.mjs";

const MAX_CARDS = 5;
const MAX_LIST = 100;
// Telegram's limit is 4096 characters per message.
const MESSAGE_LIMIT = 4000;

export const PRODUCT_TOOL = {
  name: "show_products",
  description:
    "Zeigt Produkte im Chat, als Karten (Bild, Name, Preis, Hinweis, Link) oder als Liste (eine Nachricht, eine Zeile pro Produkt). " +
    "Nutze es, wenn du konkrete Produkte vorstellst oder den Warenkorb, eine Bestellung oder einen Kassenbon zeigst. " +
    `Ohne view: bis ${MAX_CARDS} Produkte Karten, sonst Liste. Die Ausgabe erscheint vor deiner Antwort; ` +
    "wiederhole die Produkte danach nicht, schreib nur eine kurze Einordnung oder Rückfrage.",
  input_schema: {
    type: "object",
    properties: {
      view: { type: "string", enum: ["cards", "list"], description: `cards höchstens ${MAX_CARDS} Produkte, list bis ${MAX_LIST}` },
      title: { type: "string", description: 'Nur für die Liste, z.B. "Warenkorb"' },
      total: { type: "string", description: 'Nur für die Liste, z.B. "CHF 45.20"' },
      products: {
        type: "array",
        maxItems: MAX_LIST,
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "Produktname mit Marke und Grösse" },
            quantity: { type: "number", description: "Anzahl, z.B. im Warenkorb" },
            price: { type: "string", description: 'z.B. "CHF 3.50", bei Aktion "CHF 2.80 statt 3.50"; in der Liste der Zeilenpreis' },
            detail: { type: "string", description: "Kurz: Grundpreis, Aktion, Herkunft oder warum es passt" },
            category: { type: "string", description: "Nur für die Liste: gruppiert lange Listen, z.B. Milchprodukte" },
            image: { type: "string", description: "Feld image aus get_product_details oder get_recipe_products, auch in der Liste; sonst weglassen" },
            url: { type: "string", description: "Produktlink, nur wenn ein Tool ihn geliefert hat" },
          },
          required: ["name"],
        },
      },
    },
    required: ["products"],
  },
};

const escapeHtml = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const cut = (text, length) => escapeHtml(String(text).slice(0, length));

function httpsUrl(value) {
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

const quantityPrefix = (product) => (Number.isFinite(product.quantity) && product.quantity > 0 ? `${product.quantity}× ` : "");

/** Card caption; fields are cut so it stays under Telegram's 1024-character caption limit. */
export function caption(product) {
  const lines = [`<b>${quantityPrefix(product)}${cut(product.name, 200)}</b>`];
  if (product.price) lines.push(cut(product.price, 80));
  if (product.detail) lines.push(cut(product.detail, 300));
  const url = httpsUrl(product.url);
  if (url) lines.push(`<a href="${cut(url, 300)}">Bei Migros ansehen</a>`);
  return lines.join("\n");
}

function listLine(product) {
  const url = httpsUrl(product.url);
  const name = url ? `<a href="${cut(url, 300)}">${cut(product.name, 120)}</a>` : cut(product.name, 120);
  const price = product.price ? ` · ${cut(product.price, 40)}` : "";
  const detail = product.detail ? `\n   <i>${cut(product.detail, 100)}</i>` : "";
  return `• ${quantityPrefix(product)}${name}${price}${detail}`;
}

/** List lines, grouped by category in first-seen order when any product has one. */
export function listLines({ title, total, products }) {
  const lines = title ? [`<b>${cut(title, 100)}</b>`, ""] : [];
  const groups = new Map();
  for (const product of products) {
    const key = product.category ? String(product.category) : "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(product);
  }
  for (const [category, items] of groups) {
    if (category) lines.push(`<b>${cut(category, 60)}:</b>`);
    lines.push(...items.map(listLine));
    if (groups.size > 1) lines.push("");
  }
  if (total) lines.push(`<b>Total ${cut(total, 40)}</b>`);
  return lines;
}

/** Joins lines into messages under Telegram's limit, never splitting a line. */
function chunks(lines) {
  const messages = [""];
  for (const line of lines) {
    const last = messages.length - 1;
    if (messages[last] && messages[last].length + line.length + 1 > MESSAGE_LIMIT) messages.push(line);
    else messages[last] = messages[last] ? `${messages[last]}\n${line}` : line;
  }
  return messages.map((text) => text.trim()).filter(Boolean);
}

const textMessage = (chatId, text) => ["sendMessage", { chat_id: chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } }];

const validProducts = (input) => (Array.isArray(input?.products) ? input.products : []).filter((product) => product?.name);
const isListView = (input) => (input?.view ?? (validProducts(input).length > MAX_CARDS ? "list" : "cards")) === "list";

/** Telegram calls as [method, body]; a list as text, the fallback when it can't be drawn. */
export function productMessages(chatId, input) {
  const products = validProducts(input);
  if (isListView(input)) {
    return chunks(listLines({ ...input, products: products.slice(0, MAX_LIST) })).map((text) => textMessage(chatId, text));
  }
  return products.slice(0, MAX_CARDS).map((product) => {
    const photo = httpsUrl(product.image);
    return photo
      ? ["sendPhoto", { chat_id: chatId, photo, caption: caption(product), parse_mode: "HTML" }]
      : textMessage(chatId, caption(product));
  });
}

/** Uploads list pictures: one photo, or an album of up to 10. */
export function photoUpload(chatId, images) {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  const file = (image) => new Blob([image], { type: "image/jpeg" });
  if (images.length === 1) {
    form.append("photo", file(images[0]), "liste.jpg");
    return ["sendPhoto", form];
  }
  form.append("media", JSON.stringify(images.map((_, i) => ({ type: "photo", media: `attach://page${i}` }))));
  images.forEach((image, i) => form.append(`page${i}`, file(image), `liste-${i + 1}.jpg`));
  return ["sendMediaGroup", form];
}

/**
 * Sends the products. A list goes out as text right away, with a hint; the
 * picture is drawn in the background (2 s and more on the Pi), so Claude's
 * answer doesn't wait for it. The hint goes away when the picture is there.
 * Returns how many messages went out now, and the background drawing.
 */
export async function sendProducts(telegram, chatId, input, render = renderList) {
  const messages = productMessages(chatId, input);
  for (const [method, body] of messages) {
    try {
      await telegram(method, body);
    } catch (error) {
      if (method !== "sendPhoto") throw error;
      console.error(`product photo failed: ${error.message}`);
      await telegram(...textMessage(chatId, body.caption));
    }
  }
  const products = validProducts(input).slice(0, MAX_LIST);
  if (!products.length || !isListView(input)) return { shown: messages.length, picture: null };

  const hint = await telegram("sendMessage", { chat_id: chatId, text: "🖼 Bild mit Produktfotos wird erstellt, das dauert einen Moment …" });
  const picture = render({ title: input.title, total: input.total, products })
    .then(async (images) => {
      // An album holds at most 10 pictures.
      for (let i = 0; i < images.length; i += 10) await telegram(...photoUpload(chatId, images.slice(i, i + 10)));
    })
    .catch((error) => console.error(`list picture failed: ${error.message}`))
    .finally(() => telegram("deleteMessage", { chat_id: chatId, message_id: hint?.message_id }).catch(() => {}));
  return { shown: messages.length, picture };
}
