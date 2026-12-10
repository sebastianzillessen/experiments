import Anthropic from "@anthropic-ai/sdk";
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  REMINDER_TOOLS,
  REMINDER_TOOL_NAMES,
  ReminderStore,
  formatZurich,
  runReminderTool,
} from "./reminders.mjs";
import { PRODUCT_TOOL, sendProducts } from "./products.mjs";
import { statusText } from "./status.mjs";

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} missing`);
  return value;
}

// TELEGRAM_API_BASE only for tests against a fake Telegram.
const TELEGRAM_API = `${process.env.TELEGRAM_API_BASE ?? "https://api.telegram.org"}/bot${required("TELEGRAM_BOT_TOKEN")}`;
const ALLOWED_USERS = new Set(
  required("TELEGRAM_ALLOWED_USERS").split(",").map((id) => id.trim()).filter(Boolean),
);
const MCP_URL = process.env.MCP_URL ?? "http://migros-mcp:8000/mcp";
const MODEL = process.env.CLAUDE_MODEL ?? "claude-sonnet-5-5";
const EFFORT = process.env.CLAUDE_EFFORT ?? "medium";
const MAX_TOOL_ROUNDS = 15;
// A conversation is only ever appended to (thinking blocks are bound to the
// exact history), so it restarts after a quiet spell instead of being trimmed.
const IDLE_RESET_MS = 2 * 60 * 60 * 1000;

const REMINDER_CHECK_MS = 30_000;
// Shared with the Pi (./control): /update leaves a request there, the
// systemd path unit runs scripts/update.sh, which leaves the result.
const CONTROL_DIR = process.env.CONTROL_DIR ?? "/control";
const UPDATE_REQUEST = join(CONTROL_DIR, "update-request");
const UPDATE_RESULT = join(CONTROL_DIR, "update-result.json");
const LAST_UPDATE = join(CONTROL_DIR, "last-update.json");
const HEALTH_URL = new URL("/healthz", MCP_URL).href;
// cloudflared's metrics server: /ready is 200 while the tunnel is connected.
const TUNNEL_READY_URL = process.env.TUNNEL_READY_URL ?? "http://cloudflared:2000/ready";

const claude = new Anthropic({ apiKey: required("CLAUDE_API_TOKEN") });
const reminders = new ReminderStore(process.env.REMINDERS_FILE ?? "/data/reminders.json");

// Telegram shows Markdown as literal asterisks in plain messages.
const SYSTEM = `Du bist der Migros-Einkaufsassistent einer Familie in der Schweiz und antwortest in Telegram.
Du hast Zugriff auf das gemeinsame Migros-Konto: Produktsuche, Rezepte, Filialen, Aktionen, Warenkorb, Bestellungen, Kassenbons und Cumulus.

Antworte auf Deutsch, kurz und gut lesbar auf dem Handy:
- Kein Markdown (keine Sternchen, keine Rauten, keine Tabellen). Telegram zeigt es als Rohtext.
- Listen mit einem Eintrag pro Zeile, beginnend mit "• ". Mengen vorne: "• 2× Vollmilch".
- Lange Listen nach Kategorien gruppieren, Kategorie als eigene Zeile mit Doppelpunkt.
- Preise als "CHF 3.50".

Stellst du konkrete Produkte vor oder zeigst Warenkorb, Bestellung oder Kassenbon, nutze show_products statt einer Textliste: wenige Produkte als Karten, viele als Liste. Gib bei jedem Produkt das Feld image aus get_product_details mit, auch in der Liste: der Bot zeigt daraus kleine Produktfotos.

Ändere den Warenkorb nur, wenn ausdrücklich darum gebeten wird. Ist ein Produkt mehrdeutig, frag nach statt zu raten.
Bestellen und bezahlen kannst du nicht: dafür gibt es get_checkout_link.
Verlangt Migros einen 2FA-Code, bitte um den aktuellen 6-stelligen Code aus der Authenticator-App.

Du kannst Erinnerungen setzen, auflisten und löschen, zum Beispiel "erinnere mich Freitag um 18 Uhr, die Lieferung zu bestellen". Jede Nachricht beginnt mit der aktuellen Zeit in Zürich; damit rechnest du relative Angaben um. Bestätige eine gesetzte Erinnerung mit Wochentag, Datum und Uhrzeit.
Nachrichten, die mit "(Automatische Nachricht" beginnen, schickt der Bot selbst, wenn eine Erinnerung fällig ist.`;

const chats = new Map();
// One turn per chat at a time: a reminder firing while you write must not
// interleave with your message in the same history.
const chatLocks = new Map();

function exclusive(chatId, work) {
  const previous = chatLocks.get(chatId) ?? Promise.resolve();
  const run = previous.then(work, work);
  chatLocks.set(chatId, run.catch(() => {}));
  return run;
}

/** Text block with the current time: per message, so the system prompt stays cached. */
function nowBlock() {
  return { type: "text", text: `Jetzt in Zürich: ${formatZurich(Date.now())}` };
}

/** body is JSON, or FormData for uploads (list pictures). */
async function telegram(method, body) {
  const response = await fetch(`${TELEGRAM_API}/${method}`, {
    method: "POST",
    ...(body instanceof FormData ? { body } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = await response.json();
  if (!data.ok) throw new Error(`telegram ${method}: ${data.description}`);
  return data.result;
}

async function reply(chatId, text) {
  // Telegram's limit is 4096 characters per message.
  for (let i = 0; i < text.length; i += 4000) {
    await telegram("sendMessage", { chat_id: chatId, text: text.slice(i, i + 4000) });
  }
}

async function withMigros(work) {
  const mcp = new Client({ name: "migros-telegram-bot", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL));
  await mcp.connect(transport);
  try {
    return await work(mcp);
  } finally {
    // The bridge runs one migros-mcp process per session: free it right away.
    await transport.terminateSession().catch(() => {});
    await mcp.close();
  }
}

async function runTool(mcp, chatId, toolUse) {
  if (REMINDER_TOOL_NAMES.has(toolUse.name)) {
    const result = runReminderTool(reminders, chatId, toolUse.name, toolUse.input);
    return { type: "tool_result", tool_use_id: toolUse.id, content: result.text, is_error: result.isError === true };
  }
  if (toolUse.name === PRODUCT_TOOL.name) {
    try {
      const { shown, picture } = await sendProducts(telegram, chatId, toolUse.input);
      const note = picture ? " Ein Bild der Liste mit Produktfotos folgt von selbst; erwähne es nicht." : "";
      return { type: "tool_result", tool_use_id: toolUse.id, content: `Gezeigt (${shown} Nachricht(en)).${note}` };
    } catch (error) {
      return { type: "tool_result", tool_use_id: toolUse.id, content: `Produkte nicht gesendet: ${error.message}. Nenne die Produkte als Text.`, is_error: true };
    }
  }
  try {
    const result = await mcp.callTool({ name: toolUse.name, arguments: toolUse.input });
    const text = result.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");
    return {
      type: "tool_result",
      tool_use_id: toolUse.id,
      content: text || "(keine Daten)",
      is_error: result.isError === true,
    };
  } catch (error) {
    return { type: "tool_result", tool_use_id: toolUse.id, content: `Fehler: ${error.message}`, is_error: true };
  }
}

function textOf(response) {
  return response.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

async function converse(chatId, messages) {
  return withMigros(async (mcp) => {
    const { tools } = await mcp.listTools();
    // Sorted, so the tool list is byte-identical between requests and stays cached.
    const claudeTools = [
      ...tools.map((tool) => ({ name: tool.name, description: tool.description ?? "", input_schema: tool.inputSchema })),
      ...REMINDER_TOOLS,
      PRODUCT_TOOL,
    ].sort((a, b) => a.name.localeCompare(b.name));

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const response = await claude.beta.messages.create({
        model: MODEL,
        max_tokens: 16000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: EFFORT },
        cache_control: { type: "ephemeral" },
        system: SYSTEM,
        tools: claudeTools,
        messages,
      });
      messages.push({ role: "assistant", content: response.content });

      if (response.stop_reason === "refusal") return "Dabei kann ich leider nicht helfen.";
      if (response.stop_reason !== "tool_use") {
        const text = textOf(response) || "(keine Antwort)";
        return response.stop_reason === "max_tokens" ? `${text}\n\n(Antwort abgeschnitten)` : text;
      }

      const toolUses = response.content.filter((block) => block.type === "tool_use");
      const results = await Promise.all(toolUses.map((toolUse) => runTool(mcp, chatId, toolUse)));
      messages.push({ role: "user", content: results });
    }
    return "Das hat zu viele Schritte gebraucht. Formulier die Frage bitte etwas enger.";
  });
}

function chatFor(chatId) {
  const now = Date.now();
  let chat = chats.get(chatId);
  if (!chat || now - chat.lastAt > IDLE_RESET_MS) {
    chat = { messages: [], lastAt: now };
    chats.set(chatId, chat);
  }
  chat.lastAt = now;
  return chat;
}

async function handle(message) {
  const userId = String(message.from?.id ?? "");
  if (!ALLOWED_USERS.has(userId)) return;
  const chatId = message.chat.id;
  const text = message.text?.trim();
  if (!text) return reply(chatId, "Ich verstehe nur Textnachrichten.");

  if (text === "/start" || text === "/neu") {
    chats.delete(chatId);
    return reply(chatId, "Neues Gespräch. Was brauchst du von der Migros?");
  }
  if (text === "/update") return requestUpdate(chatId);
  if (text === "/status") {
    return reply(chatId, await statusText({ healthUrl: HEALTH_URL, tunnelUrl: TUNNEL_READY_URL, lastUpdateFile: LAST_UPDATE, reminders }));
  }

  return exclusive(chatId, () => turn(chatId, [nowBlock(), { type: "text", text }]));
}

/** One Claude turn in a chat: typing indicator, answer, and recovery on failure. */
async function turn(chatId, content) {
  const chat = chatFor(chatId);
  const typing = setInterval(() => telegram("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {}), 4000);
  telegram("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
  try {
    chat.messages.push({ role: "user", content });
    await reply(chatId, await converse(chatId, chat.messages));
  } catch (error) {
    // A failed turn can leave a tool call without its result: start over.
    chats.delete(chatId);
    console.error(`turn failed: ${error.constructor.name}: ${error.message}`);
    const busy = error instanceof Anthropic.RateLimitError || error instanceof Anthropic.InternalServerError;
    await reply(chatId, busy ? "Claude ist gerade überlastet. Versuch es gleich nochmal." : "Da ist etwas schiefgegangen. Versuch es nochmal (/neu startet frisch).").catch(() => {});
  } finally {
    clearInterval(typing);
  }
}

/**
 * Sends a due reminder, then lets Claude help right away: for a delivery,
 * the basket and the checkout link. The reminder itself goes out first, so
 * it arrives even if Migros or Claude fail.
 */
async function fire(reminder) {
  const late = Date.now() - reminder.dueAt > 10 * 60 * 1000 ? ` (fällig war ${formatZurich(reminder.dueAt)})` : "";
  await exclusive(reminder.chatId, async () => {
    await reply(reminder.chatId, `⏰ Erinnerung: ${reminder.text}${late}`);
    await turn(reminder.chatId, [
      nowBlock(),
      {
        type: "text",
        text:
          `(Automatische Nachricht: Die Erinnerung "${reminder.text}" ist fällig. Hilf mir, das jetzt zu erledigen. ` +
          `Geht es um eine Migros-Lieferung, zeig kurz, was im Warenkorb ist, und gib mir den Link zum Bestellen.)`,
      },
    ]);
  });
}

/** /update: the same update as at night, started now. */
async function requestUpdate(chatId) {
  if (existsSync(UPDATE_REQUEST)) return reply(chatId, "Ein Update ist schon angestossen. Ich melde mich, sobald es fertig ist.");
  try {
    writeFileSync(`${UPDATE_REQUEST}.tmp`, String(chatId));
    renameSync(`${UPDATE_REQUEST}.tmp`, UPDATE_REQUEST);
  } catch (error) {
    console.error(`update request failed: ${error.message}`);
    return reply(chatId, "Update konnte nicht angestossen werden: der Ordner control fehlt oder ist nicht beschreibbar (siehe README).");
  }
  return reply(chatId, "Update angestossen. Das dauert ein paar Minuten; der Bot startet dabei vielleicht neu. Ich melde mich mit dem Ergebnis.");
}

const UPDATE_TEXT = {
  unchanged: (d) => `Update: nichts Neues, es bleibt bei ${d}.`,
  updated: (d) => `Update erledigt (${d}), Smoke-Test ok.`,
  rolled_back: (d) => `Update fehlgeschlagen (${d}), die vorherige Version läuft wieder.`,
  failed: (d) => `Update fehlgeschlagen (${d}).`,
};

/** Reports a finished update, also after it restarted this bot. Nightly runs carry no chat: they go to every allowed user. */
async function checkUpdateResult() {
  if (!existsSync(UPDATE_RESULT)) return;
  let result;
  try {
    result = JSON.parse(readFileSync(UPDATE_RESULT, "utf8"));
    unlinkSync(UPDATE_RESULT);
  } catch (error) {
    console.error(`update result unreadable: ${error.message}`);
    return;
  }
  const chats = result.chatId == null ? [...ALLOWED_USERS] : [String(result.chatId)].filter((id) => ALLOWED_USERS.has(id));
  const text = (UPDATE_TEXT[result.outcome] ?? UPDATE_TEXT.failed)(result.detail ?? "");
  const hint = result.outcome === "unchanged" || result.outcome === "updated"
    ? ""
    : "\nDetails auf dem Pi: journalctl --user -u migros-mcp-update.service -n 50";
  for (const chatId of chats) {
    await reply(chatId, text + hint).catch((error) => console.error(`update report failed: ${error.message}`));
  }
}

function checkReminders() {
  let due;
  try {
    due = reminders.takeDue();
  } catch (error) {
    console.error(`reminders failed: ${error.message}`);
    return;
  }
  for (const reminder of due) {
    fire(reminder).catch((error) => console.error(`reminder ${reminder.id} failed: ${error.message}`));
  }
}

async function poll() {
  let offset = 0;
  console.log(`bot started, ${ALLOWED_USERS.size} allowed user(s), model ${MODEL}, ${reminders.items.length} reminder(s)`);
  telegram("setMyCommands", {
    commands: [
      { command: "status", description: "Pi und Dienste: RAM, CPU, Temperatur, Updates" },
      { command: "update", description: "Update jetzt prüfen und einspielen" },
      { command: "neu", description: "Neues Gespräch beginnen" },
    ],
  }).catch((error) => console.error(`setMyCommands failed: ${error.message}`));
  checkReminders();
  checkUpdateResult();
  setInterval(() => {
    checkReminders();
    checkUpdateResult();
  }, REMINDER_CHECK_MS);
  for (;;) {
    let updates;
    try {
      updates = await telegram("getUpdates", { offset, timeout: 50, allowed_updates: ["message"] });
    } catch (error) {
      console.error(`polling failed: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 5000));
      continue;
    }
    for (const update of updates) {
      offset = update.update_id + 1;
      if (update.message) await handle(update.message);
    }
  }
}

poll();
