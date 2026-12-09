// /status: the Pi and the stack at a glance. Read without the Docker
// socket: /proc and /sys inside a container show the host (the Pi), the
// other containers answer their health endpoints over the Docker network.

import { readFileSync, statfsSync } from "node:fs";
import { cpus } from "node:os";
import { formatZurich } from "./reminders.mjs";

function read(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

const mb = (kb) => `${Math.round(kb / 1024)} MB`;
const gb = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

export function memory(meminfo = read("/proc/meminfo")) {
  if (!meminfo) return null;
  const value = (key) => Number(new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(meminfo)?.[1] ?? NaN);
  const total = value("MemTotal");
  const available = value("MemAvailable");
  const swapTotal = value("SwapTotal");
  const swapUsed = swapTotal - value("SwapFree");
  let text = `${mb(total - available)} von ${mb(total)} belegt (${Math.round(((total - available) / total) * 100)} %)`;
  if (swapTotal > 0) text += `, Swap ${mb(swapUsed)} von ${mb(swapTotal)}`;
  return text;
}

export function load(loadavg = read("/proc/loadavg"), cores = cpus().length) {
  if (!loadavg) return null;
  const [one, five, fifteen] = loadavg.split(" ").map(Number);
  return `${one.toFixed(2)} / ${five.toFixed(2)} / ${fifteen.toFixed(2)} (1/5/15 min, ${cores} Kerne)`;
}

export function temperature(raw = read("/sys/class/thermal/thermal_zone0/temp")) {
  const milli = Number(raw);
  return raw && Number.isFinite(milli) ? `${(milli / 1000).toFixed(1)} °C` : null;
}

export function uptime(raw = read("/proc/uptime")) {
  if (!raw) return null;
  const seconds = Number(raw.split(" ")[0]);
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return days > 0 ? `${days} T ${hours} h` : `${hours} h ${minutes} min`;
}

export function disk(path = "/") {
  try {
    const s = statfsSync(path);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    return `${gb(total - free)} von ${gb(total)} belegt, ${gb(free)} frei`;
  } catch {
    return null;
  }
}

async function reachable(url) {
  if (!url) return "nicht konfiguriert";
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
    return response.ok ? "ok" : `antwortet mit ${response.status}`;
  } catch {
    return "nicht erreichbar";
  }
}

const UPDATE_LABEL = { unchanged: "nichts Neues", updated: "aktualisiert", rolled_back: "zurückgerollt", failed: "fehlgeschlagen" };

export function lastUpdate(raw) {
  if (!raw) return "noch keins";
  try {
    const u = JSON.parse(raw);
    const when = Number.isFinite(Date.parse(u.finishedAt)) ? formatZurich(Date.parse(u.finishedAt)) : u.finishedAt;
    return `${when}, ${UPDATE_LABEL[u.outcome] ?? u.outcome} (${u.detail})`;
  } catch {
    return "unlesbar";
  }
}

/** The /status message: plain text, one fact per line. */
export async function statusText({ healthUrl, tunnelUrl, lastUpdateFile, reminders }) {
  const [mcp, tunnel] = await Promise.all([reachable(healthUrl), reachable(tunnelUrl)]);
  const next = reminders.items.toSorted((a, b) => a.dueAt - b.dueAt)[0];
  const lines = [
    "Pi",
    `• RAM: ${memory() ?? "unbekannt"}`,
    `• CPU-Last: ${load() ?? "unbekannt"}`,
    `• Temperatur: ${temperature() ?? "unbekannt"}`,
    `• Speicher: ${disk() ?? "unbekannt"}`,
    `• Läuft seit: ${uptime() ?? "unbekannt"}`,
    "",
    "Dienste",
    `• migros-mcp: ${mcp}`,
    `• Cloudflare-Tunnel: ${tunnel}`,
    `• Bot: läuft, ${Math.round(process.memoryUsage().rss / 1024 / 1024)} MB RAM`,
    "",
    `Letztes Update: ${lastUpdate(read(lastUpdateFile))}`,
    `Erinnerungen: ${reminders.items.length}${next ? `, nächste ${formatZurich(next.dueAt)}: ${next.text}` : ""}`,
  ];
  return lines.join("\n");
}
