import { expect, test } from "@playwright/test";
import { createTrip, freshPage, setupNewFamily } from "./helpers";

test.beforeEach(async ({ page }) => {
  await freshPage(page);
});

test("Omnibox: mehrere @Personen bekommen das Item je einmal", async ({ page }) => {
  await setupNewFamily(page, { persons: ["Lilly", "Mia"], preset: "Strand-Wochenende" });
  await createTrip(page, { name: "Wochenende", days: 2, conditions: ["Sonne"] });
  const input = page.getByLabel("Suchen oder hinzufügen");
  // One drag handle per trip item on the board.
  const rows = (name: string) => page.getByRole("button", { name: `„${name}" verschieben`, exact: true });

  // "PJ @L @M": one pyjama each for Lilly and Mia.
  await input.fill("PJ @L @M");
  await expect(page.getByRole("button", { name: /„PJ" hinzufügen.*Lilly & Mia/ })).toBeVisible();
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(page.getByText('„PJ" hinzugefügt · Lilly & Mia', { exact: true })).toBeVisible();
  await expect(rows("PJ")).toHaveCount(2);

  // Lilly already has a cuddly toy: "@L @M" only adds Mia's.
  await input.fill("Kuscheltier @L");
  await input.press("Enter");
  await expect(rows("Kuscheltier")).toHaveCount(1);
  await input.fill("Kuscheltier @L @M");
  await expect(page.getByRole("button", { name: /„Kuscheltier" hinzufügen.*· Mia/ })).toBeVisible();
  await input.press("Enter");
  await expect(rows("Kuscheltier")).toHaveCount(2);

  // Both already have it: searching, not adding.
  await input.fill("PJ @L @M");
  await expect(page.getByRole("button", { name: /hinzufügen/ })).toHaveCount(0);
});

test("Omnibox: ohne @ gilt die ausgewählte Person statt Gemeinsam", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setupNewFamily(page, { persons: ["Lilly", "Mia"], preset: "Strand-Wochenende" });
  await createTrip(page, { name: "Wochenende", days: 2, conditions: ["Sonne"] });
  const input = page.getByLabel("Suchen oder hinzufügen");

  await page.getByRole("button", { name: /^Mia/ }).click();
  await input.fill("Kuscheltier");
  await expect(page.getByRole("button", { name: /„Kuscheltier" hinzufügen.*· Mia/ })).toBeVisible();
  await input.press("Enter");
  await expect(page.getByText('„Kuscheltier" hinzugefügt · Mia', { exact: true })).toBeVisible();

  // An @ still wins over the selection.
  await input.fill("Stirnlampe @L");
  await expect(page.getByRole("button", { name: /„Stirnlampe" hinzufügen.*· Lilly/ })).toBeVisible();

  // Without a selection the default stays shared.
  await input.fill("");
  await page.getByRole("button", { name: /^Alle/ }).click();
  await input.fill("Stirnlampe");
  await expect(page.getByRole("button", { name: /„Stirnlampe" hinzufügen.*· Gemeinsam/ })).toBeVisible();
});
