import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ReminderStore,
  epochToZurich,
  formatZurich,
  nextOccurrence,
  runReminderTool,
  zurichToEpoch,
} from "./reminders.mjs";

const tempFile = () => join(mkdtempSync(join(tmpdir(), "reminders-")), "reminders.json");

test("Zurich wall clock in winter (UTC+1) and summer (UTC+2)", () => {
  assert.equal(new Date(zurichToEpoch("2026-12-11T18:00")).toISOString(), "2026-12-11T17:00:00.000Z");
  assert.equal(new Date(zurichToEpoch("2026-07-03T18:00")).toISOString(), "2026-07-03T16:00:00.000Z");
  assert.equal(epochToZurich(Date.parse("2026-12-11T17:00:00Z")), "2026-12-11T18:00");
});

test("invalid and non-existent times are rejected", () => {
  assert.equal(zurichToEpoch("11.12.2026 18:00"), null);
  assert.equal(zurichToEpoch("2026-02-30T10:00"), null);
  // 2027-03-28 02:30 is skipped by the spring switch.
  assert.equal(zurichToEpoch("2027-03-28T02:30"), null);
});

test("weekly repeat keeps 18:00 across the DST switch", () => {
  const next = nextOccurrence("2027-03-26T18:00", "weekly");
  assert.equal(next, "2027-04-02T18:00");
  assert.equal(new Date(zurichToEpoch(next)).toISOString(), "2027-04-02T16:00:00.000Z");
  assert.equal(nextOccurrence("2026-12-31T09:15", "daily"), "2027-01-01T09:15");
});

test("a repeat landing in the skipped hour moves one hour later", () => {
  assert.equal(nextOccurrence("2027-03-27T02:30", "daily"), "2027-03-28T03:30");
});

test("add rejects past times and unknown repeats", () => {
  const store = new ReminderStore(tempFile());
  const now = Date.parse("2026-12-06T12:00:00Z");
  assert.match(store.add(1, { local_time: "2026-12-06T12:00", text: "x", repeat: "none" }, now).error, /Vergangenheit/);
  assert.match(store.add(1, { local_time: "2026-12-07T12:00", text: "x", repeat: "monthly" }, now).error, /repeat/);
  assert.equal(store.list(1).length, 0);
});

test("reminders survive a restart and are scoped to their chat", () => {
  const file = tempFile();
  const now = Date.parse("2026-12-06T12:00:00Z");
  const first = new ReminderStore(file);
  const { reminder } = first.add(42, { local_time: "2026-12-11T18:00", text: "Lieferung bestellen", repeat: "none" }, now);

  const restarted = new ReminderStore(file);
  assert.deepEqual(restarted.list(42).map((r) => r.id), [reminder.id]);
  assert.equal(restarted.list(7).length, 0);
  assert.equal(restarted.remove(7, reminder.id), false);
  assert.equal(restarted.remove(42, reminder.id), true);
  assert.equal(new ReminderStore(file).list(42).length, 0);
});

test("takeDue fires once, saved before sending; weekly moves on and skips missed weeks", () => {
  const file = tempFile();
  const store = new ReminderStore(file);
  const created = Date.parse("2026-12-01T12:00:00Z");
  store.add(1, { local_time: "2026-12-04T18:00", text: "einmal", repeat: "none" }, created);
  store.add(1, { local_time: "2026-12-04T18:00", text: "jede Woche", repeat: "weekly" }, created);
  store.add(1, { local_time: "2027-01-01T08:00", text: "später", repeat: "none" }, created);

  // The Pi was off for two weeks: one message each, not one per missed week.
  const now = Date.parse("2026-12-19T12:00:00Z");
  const fired = store.takeDue(now);
  assert.deepEqual(fired.map((r) => r.text).sort(), ["einmal", "jede Woche"]);
  assert.deepEqual(store.takeDue(now), []);

  const reloaded = new ReminderStore(file);
  const weekly = reloaded.list(1).find((r) => r.text === "jede Woche");
  assert.equal(weekly.localTime, "2026-12-25T18:00");
  assert.deepEqual(reloaded.list(1).map((r) => r.text), ["jede Woche", "später"]);
});

test("tool results are readable German for the model", () => {
  const store = new ReminderStore(tempFile());
  const set = runReminderTool(store, 5, "set_reminder", { local_time: "2099-12-11T18:00", text: "Lieferung", repeat: "weekly" });
  assert.match(set.text, /gesetzt: Fr 11\.12\.2099, 18:00, wöchentlich: Lieferung/);
  assert.match(runReminderTool(store, 5, "list_reminders", {}).text, /Lieferung/);
  assert.equal(runReminderTool(store, 5, "delete_reminder", { id: "nope" }).isError, true);
  assert.equal(runReminderTool(store, 5, "search_products", {}), null);
  assert.equal(formatZurich(Date.parse("2026-12-11T17:00:00Z")), "Fr 11.12.2026, 18:00");
});
