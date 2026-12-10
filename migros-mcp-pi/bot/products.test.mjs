import { test } from "node:test";
import assert from "node:assert/strict";
import { caption, listLines, productMessages, sendProducts } from "./products.mjs";

const milk = { name: "M-Budget Vollmilch 1 l", price: "CHF 1.40", image: "https://image.migros.ch/milk.jpg", url: "https://www.migros.ch/de/product/1" };
const many = (count) => Array.from({ length: count }, (_, i) => ({ name: `Produkt ${i}`, price: "CHF 1.00" }));

test("a product with a picture becomes a photo card", () => {
  const [[method, body]] = productMessages(42, { products: [milk] });
  assert.equal(method, "sendPhoto");
  assert.equal(body.photo, milk.image);
  assert.equal(body.caption, '<b>M-Budget Vollmilch 1 l</b>\nCHF 1.40\n<a href="https://www.migros.ch/de/product/1">Bei Migros ansehen</a>');
});

test("without a usable picture it is a text card", () => {
  const messages = productMessages(42, { products: [{ name: "Brot" }, { name: "Käse", image: "javascript:alert(1)" }] });
  assert.deepEqual(messages.map(([method]) => method), ["sendMessage", "sendMessage"]);
});

test("names are escaped and odd input is dropped", () => {
  assert.equal(caption({ name: "Salz & <Pfeffer>", url: "http://insecure" }), "<b>Salz &amp; &lt;Pfeffer&gt;</b>");
  assert.equal(productMessages(42, { view: "cards", products: [null, {}, ...Array(9).fill(milk)] }).length, 5);
  assert.deepEqual(productMessages(42, { products: "nope" }), []);
  assert.deepEqual(productMessages(42, undefined), []);
});

test("more than five products become one list message", () => {
  const messages = productMessages(42, { products: many(6) });
  assert.equal(messages.length, 1);
  assert.equal(messages[0][0], "sendMessage");
});

test("a basket list has title, quantities, categories and total", () => {
  const lines = listLines({
    title: "Warenkorb",
    total: "CHF 4.20",
    products: [
      { ...milk, quantity: 2, price: "CHF 2.80", category: "Milch" },
      { name: "Brot", price: "CHF 1.40", category: "Brot", detail: "Aktion" },
    ],
  });
  assert.deepEqual(lines, [
    "<b>Warenkorb</b>",
    "",
    "<b>Milch:</b>",
    '• 2× <a href="https://www.migros.ch/de/product/1">M-Budget Vollmilch 1 l</a> · CHF 2.80',
    "",
    "<b>Brot:</b>",
    "• Brot · CHF 1.40\n   <i>Aktion</i>",
    "",
    "<b>Total CHF 4.20</b>",
  ]);
});

test("a long list is split between lines, under Telegram's limit", () => {
  const long = many(50).map((product) => ({ ...product, detail: "x".repeat(100) }));
  const messages = productMessages(42, { products: long });
  assert.ok(messages.length > 1);
  for (const [, body] of messages) assert.ok(body.text.length <= 4096);
  assert.equal(messages.map(([, body]) => body.text).join("\n").match(/• /g).length, 50);
});

test("a photo Telegram can't fetch is sent as text", async () => {
  const sent = [];
  const telegram = async (method, body) => {
    if (method === "sendPhoto") throw new Error("wrong file identifier");
    sent.push([method, body.text]);
  };
  assert.equal(await sendProducts(telegram, 42, { products: [milk] }), 1);
  assert.equal(sent[0][0], "sendMessage");
  assert.match(sent[0][1], /Vollmilch/);
});

test("a list goes out as one uploaded picture, or an album for several pages", async () => {
  const calls = [];
  const telegram = async (method, body) => calls.push([method, body]);
  await sendProducts(telegram, 42, { products: many(8) }, async () => [Buffer.from("a")]);
  await sendProducts(telegram, 42, { products: many(8) }, async () => [Buffer.from("a"), Buffer.from("b")]);
  assert.deepEqual(calls.map(([method]) => method), ["sendPhoto", "sendMediaGroup"]);
  assert.ok(calls[0][1] instanceof FormData);
  assert.equal(JSON.parse(calls[1][1].get("media")).length, 2);
});

test("a list that can't be drawn goes out as text", async () => {
  const calls = [];
  const telegram = async (method, body) => calls.push([method, body]);
  await sendProducts(telegram, 42, { products: many(8) }, async () => {
    throw new Error("no fonts");
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "sendMessage");
  assert.match(calls[0][1].text, /Produkt 7/);
});
