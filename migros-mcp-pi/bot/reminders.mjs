// Reminders for the Telegram bot: stored in a JSON file on the bot's volume,
// so they survive restarts and updates. Times are wall-clock times in
// Europe/Zurich: a weekly "Friday 18:00" stays at 18:00 across the DST switch.

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const TIME_ZONE = "Europe/Zurich";
export const REPEATS = ["none", "daily", "weekly"];
const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

const parts = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** Wall-clock parts of an instant in Zurich. */
function zurichParts(ms) {
  const p = Object.fromEntries(parts.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}

/** "2026-12-11T18:00" (Zurich wall clock) -> epoch ms, or null if invalid. */
export function zurichToEpoch(local) {
  const m = LOCAL_TIME.exec(local ?? "");
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const wanted = Date.UTC(y, mo - 1, d, h, mi);
  // Two passes: the offset at the first guess can differ near a DST switch.
  let guess = wanted;
  for (let i = 0; i < 2; i++) {
    const p = zurichParts(guess);
    const shown = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
    guess += wanted - shown;
  }
  const check = zurichParts(guess);
  // A time skipped by the spring switch (02:30) does not exist.
  if (check.y !== y || check.mo !== mo || check.d !== d || check.h !== h || check.mi !== mi) return null;
  return guess;
}

/** Epoch ms -> "2026-12-11T18:00" in Zurich. */
export function epochToZurich(ms) {
  const p = zurichParts(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

const WEEKDAY = new Intl.DateTimeFormat("de-CH", { timeZone: TIME_ZONE, weekday: "short" });

/** "Fr 11.12.2026, 18:00" for messages to the user. */
export function formatZurich(ms) {
  const p = zurichParts(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${WEEKDAY.format(new Date(ms))} ${pad(p.d)}.${pad(p.mo)}.${p.y}, ${pad(p.h)}:${pad(p.mi)}`;
}

/** The same wall-clock time one day or one week later. */
export function nextOccurrence(localTime, repeat) {
  const m = LOCAL_TIME.exec(localTime);
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const step = repeat === "weekly" ? 7 : 1;
  const date = new Date(Date.UTC(y, mo - 1, d + step));
  const pad = (n) => String(n).padStart(2, "0");
  let next = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(h)}:${pad(mi)}`;
  // Spring switch: 02:30 does not exist that day, so take 03:30.
  if (zurichToEpoch(next) === null) next = next.replace(/T\d{2}/, `T${pad(h + 1)}`);
  return next;
}

export class ReminderStore {
  constructor(file) {
    this.file = file;
    this.items = [];
    try {
      this.items = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  save() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.items, null, 2), { mode: 0o600 });
    // Rename is atomic: a crash leaves the old file, never half of a new one.
    renameSync(tmp, this.file);
  }

  /** Returns the new reminder, or an error text the model can act on. */
  add(chatId, { local_time, text, repeat }, now = Date.now()) {
    const dueAt = zurichToEpoch(local_time);
    if (dueAt === null) return { error: `Ungültige Zeit "${local_time}". Format: JJJJ-MM-TTTHH:MM, Zeitzone Zürich.` };
    if (dueAt <= now) return { error: `${formatZurich(dueAt)} liegt in der Vergangenheit.` };
    if (!REPEATS.includes(repeat)) return { error: `repeat muss none, daily oder weekly sein.` };
    const item = { id: randomUUID().slice(0, 8), chatId, text: text.trim(), localTime: local_time, dueAt, repeat };
    this.items.push(item);
    this.save();
    return { reminder: item };
  }

  list(chatId) {
    return this.items.filter((r) => r.chatId === chatId).sort((a, b) => a.dueAt - b.dueAt);
  }

  remove(chatId, id) {
    const before = this.items.length;
    this.items = this.items.filter((r) => !(r.chatId === chatId && r.id === id));
    if (this.items.length === before) return false;
    this.save();
    return true;
  }

  /**
   * Takes the due reminders out (repeating ones move to their next time,
   * skipping any it missed) and saves before anything is sent, so a crash
   * cannot send the same reminder twice.
   */
  takeDue(now = Date.now()) {
    const due = this.items.filter((r) => r.dueAt <= now);
    if (due.length === 0) return [];
    const fired = due.map((r) => ({ ...r }));
    this.items = this.items.flatMap((r) => {
      if (r.dueAt > now) return [r];
      if (r.repeat === "none") return [];
      let localTime = r.localTime;
      let dueAt = r.dueAt;
      while (dueAt <= now) {
        localTime = nextOccurrence(localTime, r.repeat);
        dueAt = zurichToEpoch(localTime);
      }
      return [{ ...r, localTime, dueAt }];
    });
    this.save();
    return fired;
  }
}

/** Tool definitions for Claude. Strict: inputs always match the schema. */
export const REMINDER_TOOLS = [
  {
    name: "set_reminder",
    description:
      "Legt eine Erinnerung an, die der Bot zur angegebenen Zeit in diesen Chat schickt, z. B. um rechtzeitig eine Migros-Lieferung zu bestellen. " +
      "Zeit als lokale Zürcher Zeit. Relative Angaben wie 'Freitag 18 Uhr' oder 'in 2 Stunden' rechnest du mit der aktuellen Zeit aus der Nachricht um. " +
      "Fehlt die Uhrzeit, frag nach.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        local_time: { type: "string", description: "Zürcher Zeit, Format JJJJ-MM-TTTHH:MM, z. B. 2026-12-11T18:00" },
        text: { type: "string", description: "Woran erinnert wird, kurz, z. B. 'Lieferung für das Wochenende bestellen'" },
        repeat: { type: "string", enum: REPEATS, description: "none = einmal, daily = täglich, weekly = wöchentlich" },
      },
      required: ["local_time", "text", "repeat"],
      additionalProperties: false,
    },
  },
  {
    name: "list_reminders",
    description: "Listet die offenen Erinnerungen dieses Chats mit ihrer id.",
    strict: true,
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "delete_reminder",
    description: "Löscht eine Erinnerung dieses Chats. Die id kommt aus list_reminders.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
];

const REPEAT_LABEL = { none: "einmalig", daily: "täglich", weekly: "wöchentlich" };

/** Runs one reminder tool for a chat. Returns the text for the tool_result. */
export function runReminderTool(store, chatId, name, input) {
  if (name === "set_reminder") {
    const result = store.add(chatId, input);
    if (result.error) return { text: result.error, isError: true };
    const r = result.reminder;
    return { text: `Erinnerung ${r.id} gesetzt: ${formatZurich(r.dueAt)}, ${REPEAT_LABEL[r.repeat]}: ${r.text}` };
  }
  if (name === "list_reminders") {
    const list = store.list(chatId);
    if (list.length === 0) return { text: "Keine offenen Erinnerungen." };
    return { text: list.map((r) => `${r.id}: ${formatZurich(r.dueAt)}, ${REPEAT_LABEL[r.repeat]}: ${r.text}`).join("\n") };
  }
  if (name === "delete_reminder") {
    return store.remove(chatId, input.id)
      ? { text: `Erinnerung ${input.id} gelöscht.` }
      : { text: `Keine Erinnerung mit id ${input.id} in diesem Chat.`, isError: true };
  }
  return null;
}

export const REMINDER_TOOL_NAMES = new Set(REMINDER_TOOLS.map((t) => t.name));
