import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { listRows, pages, renderList } from "./listimage.mjs";

const many = (count, category) => Array.from({ length: count }, (_, i) => ({ name: `Produkt ${i}`, price: "CHF 1.00", category }));

test("rows put each category header before its products", () => {
  const rows = listRows([{ name: "Milch", category: "Milch" }, { name: "Brot", category: "Brot" }, { name: "Käse", category: "Milch" }]);
  assert.deepEqual(rows.map((row) => row.category ?? row.product.name), ["Milch", "Milch", "Käse", "Brot", "Brot"]);
});

test("long lists are split into pages, a header never last on a page", () => {
  const split = pages(listRows([...many(11), ...many(5, "Vorrat")]));
  assert.deepEqual(split.map((page) => page.length), [11, 6]);
  assert.ok(split.every((page) => !page.at(-1).category));
});

test("a list is drawn as JPEG pages; images from other hosts are not fetched", async () => {
  const fetched = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    fetched.push(url);
    throw new Error("offline");
  };
  try {
    const images = await renderList({
      title: "Warenkorb",
      total: "CHF 30.00",
      products: [{ name: "Milch & <Co>", quantity: 2, image: "http://migros-mcp:8000/mcp" }, ...many(20)],
    });
    assert.equal(images.length, 2);
    const meta = await sharp(images[0]).metadata();
    assert.equal(meta.format, "jpeg");
    for (const image of images) assert.ok((await sharp(image).metadata()).height <= 1280);
    assert.deepEqual(fetched, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});
