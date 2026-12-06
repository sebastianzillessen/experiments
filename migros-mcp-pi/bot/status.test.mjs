import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { lastUpdate, load, memory, statusText, temperature, uptime } from "./status.mjs";

test("parses the Pi's /proc and /sys values", () => {
  const meminfo = "MemTotal:         944000 kB\nMemFree:  100000 kB\nMemAvailable:     472000 kB\nSwapTotal:        102396 kB\nSwapFree:          51198 kB\n";
  assert.equal(memory(meminfo), "461 MB von 922 MB belegt (50 %), Swap 50 MB von 100 MB");
  assert.equal(load("0.52 0.40 0.31 1/123 4567\n", 4), "0.52 / 0.40 / 0.31 (1/5/15 min, 4 Kerne)");
  assert.equal(temperature("51540\n"), "51.5 °C");
  assert.equal(temperature(null), null);
  assert.equal(uptime("93784.12 300000.00\n"), "1 T 2 h");
  assert.equal(uptime("4000.5 1.0\n"), "1 h 6 min");
});

test("last update in Zurich time, also when there was none", () => {
  assert.equal(lastUpdate(null), "noch keins");
  assert.equal(
    lastUpdate('{"chatId":null,"outcome":"updated","detail":"abc -> def","finishedAt":"2026-12-07T03:12:00+00:00"}'),
    "Mo 07.12.2026, 04:12, aktualisiert (abc -> def)",
  );
});

test("statusText checks the services and names the next reminder", async () => {
  const ok = http.createServer((req, res) => res.end("ok")).listen(0);
  await new Promise((r) => ok.once("listening", r));
  const url = `http://127.0.0.1:${ok.address().port}/healthz`;
  const reminders = { items: [
    { dueAt: Date.parse("2099-01-02T17:00:00Z"), text: "später" },
    { dueAt: Date.parse("2099-01-01T17:00:00Z"), text: "Lieferung bestellen" },
  ] };
  const text = await statusText({ healthUrl: url, tunnelUrl: "http://127.0.0.1:9/ready", lastUpdateFile: "/nonexistent", reminders });
  ok.close();
  assert.match(text, /migros-mcp: ok/);
  assert.match(text, /Cloudflare-Tunnel: nicht erreichbar/);
  assert.match(text, /Erinnerungen: 2, nächste Do 01\.01\.2099, 18:00: Lieferung bestellen/);
  assert.match(text, /Letztes Update: noch keins/);
  assert.match(text, /RAM: \d+ MB von \d+ MB belegt/);
  console.log(text);
});
