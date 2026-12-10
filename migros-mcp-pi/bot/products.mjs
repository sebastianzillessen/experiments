// Product cards for Telegram: Claude calls show_products, the bot sends one
// message per product, a photo with caption when migros-mcp gave a picture.

const MAX_PRODUCTS = 5;

export const PRODUCT_TOOL = {
  name: "show_products",
  description:
    "Zeigt Produkte im Chat als Karten: Bild, Name, Preis, Hinweis und Link. Nutze es, wenn du konkrete Produkte vorstellst " +
    `(Suchergebnisse, Vorschläge, Details), höchstens ${MAX_PRODUCTS}. Die Karten erscheinen vor deiner Antwort; ` +
    "wiederhole die Produkte danach nicht als Liste, schreib nur eine kurze Einordnung oder Rückfrage.",
  input_schema: {
    type: "object",
    properties: {
      products: {
        type: "array",
        maxItems: MAX_PRODUCTS,
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "Produktname mit Marke und Grösse" },
            price: { type: "string", description: 'z.B. "CHF 3.50", bei Aktion "CHF 2.80 statt 3.50"' },
            detail: { type: "string", description: "Kurz: Grundpreis, Aktion, Herkunft oder warum es passt" },
            image: { type: "string", description: "Feld image aus get_product_details oder get_recipe_products; sonst weglassen" },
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

function httpsUrl(value) {
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/** HTML caption; fields are cut so it stays under Telegram's 1024-character caption limit. */
export function caption(product) {
  const lines = [`<b>${escapeHtml(String(product.name).slice(0, 200))}</b>`];
  if (product.price) lines.push(escapeHtml(String(product.price).slice(0, 80)));
  if (product.detail) lines.push(escapeHtml(String(product.detail).slice(0, 300)));
  const url = httpsUrl(product.url);
  if (url) lines.push(`<a href="${escapeHtml(url.slice(0, 300))}">Bei Migros ansehen</a>`);
  return lines.join("\n");
}

/** Telegram calls as [method, body], one per product. */
export function productMessages(chatId, products) {
  return (Array.isArray(products) ? products : [])
    .filter((product) => product?.name)
    .slice(0, MAX_PRODUCTS)
    .map((product) => {
      const photo = httpsUrl(product.image);
      return photo
        ? ["sendPhoto", { chat_id: chatId, photo, caption: caption(product), parse_mode: "HTML" }]
        : ["sendMessage", { chat_id: chatId, text: caption(product), parse_mode: "HTML", link_preview_options: { is_disabled: true } }];
    });
}

/** Sends the cards; a photo Telegram can't fetch falls back to the text card. */
export async function sendProducts(telegram, chatId, products) {
  const messages = productMessages(chatId, products);
  for (const [method, body] of messages) {
    try {
      await telegram(method, body);
    } catch (error) {
      if (method !== "sendPhoto") throw error;
      console.error(`product photo failed: ${error.message}`);
      await telegram("sendMessage", { chat_id: chatId, text: body.caption, parse_mode: "HTML", link_preview_options: { is_disabled: true } });
    }
  }
  return messages.length;
}
