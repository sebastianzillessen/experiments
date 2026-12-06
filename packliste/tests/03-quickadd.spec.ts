import { expect, test } from "@playwright/test";
import { createTrip, freshPage, setupNewFamily, tripItemRow } from "./helpers";

// The trip's omnibox searches and adds in one field. Phone layout: the list
// rows with their steppers; the desktop board has the same field.
test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async ({ page }) => {
  await freshPage(page);
});

test("Omnibox: neues Item, Menge pro Tag, Suche statt Duplikat", async ({ page }) => {
  await setupNewFamily(page, {
    familyName: "Familie QA",
    persons: ["Anna"],
    preset: "Strand-Wochenende",
  });
  await createTrip(page, {
    name: "QA-Trip",
    days: 5,
    conditions: ["Sonne", "Schwimmen"],
  });

  const input = page.getByLabel("Suchen oder hinzufügen");
  await expect(input).toBeVisible();

  // --- New item: offered as "hinzufügen", lands on the trip ---
  await input.fill("Trinkflasche");
  await expect(page.getByRole("button", { name: /„Trinkflasche" hinzufügen · Gemeinsam/ })).toBeVisible();
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(tripItemRow(page, "Trinkflasche").getByText("0/1")).toBeVisible();

  // --- A multiple of the trip days counts per day: 10 on 5 days = 2/Tag ---
  await input.fill("Boxershorts 10");
  const addBoxers = page.getByRole("button", { name: /„Boxershorts" hinzufügen/ });
  await expect(addBoxers).toContainText("10×");
  await expect(addBoxers).toContainText("(2/Tag)");
  await input.press("Enter");
  await expect(tripItemRow(page, "Boxershorts").getByText("0/10")).toBeVisible();

  // --- Something already on the list is found, even with a typo, not added again ---
  await input.fill("Sonnenkreme");
  await expect(page.getByText(/^\d+ Treffer$/)).toBeVisible();
  await expect(page.getByRole("button", { name: /hinzufügen/ })).toHaveCount(0);
  await expect(tripItemRow(page, "Sonnencreme")).toBeVisible();

  // --- New items also go into the template for the next trip ---
  await page.goto("/packliste/#/vorlage");
  await expect(page.getByText("Trinkflasche", { exact: true })).toBeVisible();
  await expect(page.getByText("Boxershorts", { exact: true })).toBeVisible();
});
