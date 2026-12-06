import { expect, test, type Page } from "@playwright/test";
import { createTrip, freshPage } from "./helpers";
import { FakeSupabase } from "./fakeSupabase";

// The login shared with Salärli and the Familienplaner, against a mocked
// Supabase (tests/fakeSupabase.ts).

test.beforeEach(async ({ page }) => {
  await freshPage(page);
});

async function login(page: Page, email: string, password = "geheim123") {
  await expect(page.getByText("Ein Login für Packliste, Familienplaner und Salärli.")).toBeVisible();
  await page.getByLabel("E-Mail").fill(email);
  await page.getByLabel("Passwort").fill(password);
  await page.getByRole("button", { name: "Mit Passwort anmelden" }).click();
}

function personsKey(familyId: string) {
  return `packliste:family:${familyId}:persons`;
}

function person(familyId: string, name: string) {
  return { id: crypto.randomUUID(), familyId, name, initials: name[0], sortOrder: 0 };
}

test("Login, neue Familie anlegen: Owner, Änderungen landen auf dem Server", async ({ page }) => {
  const sb = new FakeSupabase();
  sb.addUser("anna@example.com", "geheim123", "Anna");
  await sb.install(page);
  await page.goto("/packliste/");

  await login(page, "anna@example.com");
  await expect(page.getByText("Schritt 1 von 3")).toBeVisible();
  await page.getByLabel("Familienname").fill("Familie Cloud");
  await page.getByRole("button", { name: "Weiter" }).click();
  await page.getByLabel("Personen").fill("Anna\nLeo");
  await page.getByRole("button", { name: "Weiter" }).click();
  await page.getByText("Leer starten", { exact: true }).click();
  await page.getByRole("button", { name: "Familie anlegen" }).click();

  await expect(page.getByRole("heading", { name: "Familie Cloud" })).toBeVisible();
  await expect(page.getByText("Deine Rolle: Owner")).toBeVisible();
  const [family] = [...sb.families.values()];
  expect(family.name).toBe("Familie Cloud");
  expect(sb.memberships).toHaveLength(1);
  expect(sb.memberships[0].role).toBe("owner");

  await createTrip(page, { name: "Herbstferien", days: 3 });
  await expect
    .poll(() => JSON.stringify(sb.families.get(family.id)!.data), { timeout: 10_000 })
    .toContain("Herbstferien");
});

test("Ein Konto, mehrere Familien mit eigener Rolle; Nur ansehen sperrt Änderungen", async ({ page }) => {
  const sb = new FakeSupabase();
  const anna = sb.addUser("anna@example.com", "geheim123", "Anna");
  const bob = sb.addUser("bob@example.com", "geheim123", "Bob");
  const shared = sb.addFamily("Ferien Müller", [[anna, "owner"], [bob, "viewer"]]);
  shared.data = { [personsKey(shared.id)]: [person(shared.id, "Oma Erna")] };
  sb.addFamily("Zuhause Bob", [[bob, "owner"]]);
  await sb.install(page);
  await page.goto("/packliste/");

  await login(page, "bob@example.com");
  await expect(page.getByRole("heading", { name: "Ferien Müller" })).toBeVisible();
  await expect(page.getByText("Deine Rolle: Nur ansehen")).toBeVisible();

  await page.goto("/packliste/#/familie");
  await expect(page.getByText("Oma Erna", { exact: true })).toBeVisible();
  await expect(page.getByText("Einladen und Rollen vergeben kann ein Owner")).toBeVisible();

  await page.getByLabel("Neue Person").fill("Hacker");
  await page.getByRole("button", { name: "Person hinzufügen" }).click();
  await expect(page.getByText("Nur ansehen: deine Rolle erlaubt keine Änderungen.", { exact: true })).toBeVisible();
  await expect(page.getByText("Hacker", { exact: true })).toHaveCount(0);
  expect(sb.calls.filter((c) => c.fn === "pl_save_family")).toHaveLength(0);

  // Both families with their own role; switch to the one Bob owns.
  const families = page.locator("h3", { hasText: "Deine Familien" }).locator("..");
  await expect(families.getByText("Nur ansehen", { exact: true })).toBeVisible();
  await expect(families.getByText("Owner", { exact: true })).toBeVisible();
  await families.getByRole("button", { name: "Öffnen" }).click();
  await expect(page.getByRole("heading", { name: "Zuhause Bob" })).toBeVisible();
  await expect(page.getByText("Deine Rolle: Owner")).toBeVisible();
  await expect(page.getByLabel("Jemanden einladen als")).toBeVisible();
});

test("Einladungs-Link: nach dem Login mit der eingeladenen Rolle dabei", async ({ page }) => {
  const sb = new FakeSupabase();
  const anna = sb.addUser("anna@example.com");
  sb.addUser("carla@example.com");
  const fam = sb.addFamily("Ferien Müller", [[anna, "owner"]]);
  sb.invites.push({ token: "einladung123", familyId: fam.id, role: "editor", accepted: false });
  await sb.install(page);
  await page.goto("/packliste/?invite=einladung123");

  await expect(page.getByText("Du wurdest zu „Ferien Müller“ eingeladen (Bearbeiten).")).toBeVisible();
  await login(page, "carla@example.com");
  await expect(page.getByRole("heading", { name: "Ferien Müller" })).toBeVisible();
  await expect(page.getByText("Deine Rolle: Bearbeiten")).toBeVisible();
  expect(sb.roleOf(fam.id, sb.users[1].id)).toBe("editor");
  expect(sb.invites[0].accepted).toBe(true);
});

test("Daten aus der Zeit vor dem Login ins Konto übernehmen", async ({ page }) => {
  const sb = new FakeSupabase();
  sb.addUser("anna@example.com");
  await sb.install(page);
  const localId = "4f9a0c1e-1111-4222-8333-944455556666";
  await page.addInitScript(
    ({ id, key, p }) => {
      if (sessionStorage.getItem("__seeded__")) return;
      sessionStorage.setItem("__seeded__", "1");
      localStorage.setItem("packliste:families", JSON.stringify([{ id, name: "Alte Liste", createdAt: "2025-01-01" }]));
      localStorage.setItem(key, JSON.stringify([p]));
    },
    { id: localId, key: personsKey(localId), p: person(localId, "Mia") },
  );
  await page.goto("/packliste/");

  await login(page, "anna@example.com");
  await expect(page.getByText("Packliste in dein Konto übernehmen?")).toBeVisible();
  await page.getByRole("button", { name: "Übernehmen" }).click();

  await expect(page.getByRole("heading", { name: "Alte Liste" })).toBeVisible();
  const uploaded = sb.families.get(localId);
  expect(uploaded?.name).toBe("Alte Liste");
  expect(JSON.stringify(uploaded?.data)).toContain("Mia");
  expect(sb.roleOf(localId, sb.users[0].id)).toBe("owner");
});
