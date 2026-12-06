import Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} missing`);
  return value;
}

const TELEGRAM_API = `https://api.telegram.org/bot${required("TELEGRAM_BOT_TOKEN")}`;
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

const claude = new Anthropic({ apiKey: required("CLAUDE_API_TOKEN") });

// Telegram shows Markdown as literal asterisks in plain messages.
const SYSTEM = `Du bist der Migros-Einkaufsassistent einer Familie in der Schweiz und antwortest in Telegram.
Du hast Zugriff auf das gemeinsame Migros-Konto: Produktsuche, Rezepte, Filialen, Aktionen, Warenkorb, Bestellungen, Kassenbons und Cumulus.

Antworte auf Deutsch, kurz und gut lesbar auf dem Handy:
- Kein Markdown (keine Sternchen, keine Rauten, keine Tabellen). Telegram zeigt es als Rohtext.
- Listen mit einem Eintrag pro Zeile, beginnend mit "• ". Mengen vorne: "• 2× Vollmilch".
- Lange Listen nach Kategorien gruppieren, Kategorie als eigene Zeile mit Doppelpunkt.
- Preise als "CHF 3.50".

Ändere den Warenkorb nur, wenn ausdrücklich darum gebeten wird. Ist ein Produkt mehrdeutig, frag nach statt zu raten.
Bestellen und bezahlen kannst du nicht: dafür gibt es get_checkout_link.
Verlangt Migros einen 2FA-Code, bitte um den aktuellen 6-stelligen Code aus der Authenticator-App.`;

const chats = new Map();

async function telegram(method, body) {
  const response = await fetch(`${TELEGRAM_API}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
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

async function runTool(mcp, toolUse) {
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

async function converse(messages) {
  return withMigros(async (mcp) => {
    const { tools } = await mcp.listTools();
    // Sorted, so the tool list is byte-identical between requests and stays cached.
    const claudeTools = tools
      .map((tool) => ({ name: tool.name, description: tool.description ?? "", input_schema: tool.inputSchema }))
      .sort((a, b) => a.name.localeCompare(b.name));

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
      const results = await Promise.all(toolUses.map((toolUse) => runTool(mcp, toolUse)));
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

  const chat = chatFor(chatId);
  const typing = setInterval(() => telegram("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {}), 4000);
  telegram("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
  try {
    chat.messages.push({ role: "user", content: text });
    await reply(chatId, await converse(chat.messages));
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

async function poll() {
  let offset = 0;
  console.log(`bot started, ${ALLOWED_USERS.size} allowed user(s), model ${MODEL}`);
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
