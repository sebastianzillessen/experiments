import { test } from "node:test";
import assert from "node:assert/strict";
import { caption, productMessages, sendProducts } from "./products.mjs";

const milk = { name: "M-Budget Vollmilch 1 l", price: "CHF 1.40", image: "https://image.migros.ch/milk.jpg", url: "https://www.migros.ch/de/product/1" };

test("a product with a picture becomes a photo card", () => {
  const [[method, body]] = productMessages(42, [milk]);
  assert.equal(method, "sendPhoto");
  assert.equal(body.photo, milk.image);
  assert.equal(body.caption, '<b>M-Budget Vollmilch 1 l</b>\nCHF 1.40\n<a href="https://www.migros.ch/de/product/1">Bei Migros ansehen</a>');
});

test("without a usable picture it is a text card", () => {
  const messages = productMessages(42, [{ name: "Brot" }, { name: "Käse", image: "javascript:alert(1)" }]);
  assert.deepEqual(messages.map(([method]) => method), ["sendMessage", "sendMessage"]);
});

test("names are escaped and odd input is dropped", () => {
  assert.equal(caption({ name: "Salz & <Pfeffer>", url: "http://insecure" }), "<b>Salz &amp; &lt;Pfeffer&gt;</b>");
  assert.equal(productMessages(42, [null, {}, ...Array(9).fill(milk)]).length, 5);
  assert.deepEqual(productMessages(42, "nope"), []);
});

test("a photo Telegram can't fetch is sent as text", async () => {
  const sent = [];
  const telegram = async (method, body) => {
    if (method === "sendPhoto") throw new Error("wrong file identifier");
    sent.push([method, body.text]);
  };
  assert.equal(await sendProducts(telegram, 42, [milk]), 1);
  assert.equal(sent[0][0], "sendMessage");
  assert.match(sent[0][1], /Vollmilch/);
});
