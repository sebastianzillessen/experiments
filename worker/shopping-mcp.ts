// Minimal MCP server for shopping.zillessen.dev: two harmless tools to try
// the sign-in from claude.ai before a real server (migros-mcp) goes behind
// it. Cloudflare Access in front does the OAuth; this only reports what
// arrives. Stateless Streamable HTTP: one JSON answer per POST, no SSE.

const SERVER_INFO = { name: "shopping-test", version: "0.1.0" };
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

interface RpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const TOOLS = [
  {
    name: "ping",
    description: "Answers with pong and the server time. Use it to check that the connection works.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "whoami",
    description: "Shows who the request arrives as, according to Cloudflare Access.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

/** Claims of the Access JWT, decoded but not verified: display only. */
function accessClaims(request: Request): Record<string, unknown> | null {
  const jwt = request.headers.get("cf-access-jwt-assertion");
  const payload = jwt?.split(".")[1];
  if (!payload) return null;
  try {
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const claims = JSON.parse(json) as Record<string, unknown>;
    const { email, iss, aud, exp, iat, type } = claims;
    return { email, iss, aud, exp, iat, type };
  } catch {
    return null;
  }
}

function whoami(request: Request): string {
  const claims = accessClaims(request);
  const email = request.headers.get("cf-access-authenticated-user-email");
  return JSON.stringify(
    {
      signedIn: Boolean(claims || email),
      email: email ?? claims?.email ?? null,
      accessToken: claims,
      // Whether the client sent its own bearer token. The token itself stays private.
      authorizationHeader: request.headers.has("authorization"),
      note: claims || email
        ? "Cloudflare Access let this request through."
        : "No Access identity: the server is not protected yet.",
    },
    null,
    2,
  );
}

function result(id: RpcRequest["id"], value: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result: value };
}

function error(id: RpcRequest["id"], code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function answer(message: RpcRequest, request: Request) {
  switch (message.method) {
    case "initialize": {
      const asked = message.params?.protocolVersion;
      const protocolVersion =
        typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0];
      return result(message.id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions: "Test server: only ping and whoami.",
      });
    }
    case "ping":
      return result(message.id, {});
    case "tools/list":
      return result(message.id, { tools: TOOLS });
    case "tools/call": {
      const name = message.params?.name;
      if (name === "ping") {
        return result(message.id, {
          content: [{ type: "text", text: `pong · ${new Date().toISOString()}` }],
        });
      }
      if (name === "whoami") {
        return result(message.id, { content: [{ type: "text", text: whoami(request) }] });
      }
      return error(message.id, -32602, `Unknown tool: ${String(name)}`);
    }
    default:
      return error(message.id, -32601, `Method not found: ${message.method}`);
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export async function handleShoppingMcp(request: Request): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname === "/") {
    return new Response("shopping.zillessen.dev: MCP test server. Endpoint: /mcp\n", {
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  if (url.pathname !== "/mcp") return new Response("Not found", { status: 404 });

  // No server-initiated stream: clients fall back to plain POSTs.
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(error(null, -32700, "Parse error"), 400);
  }

  const messages = (Array.isArray(body) ? body : [body]) as RpcRequest[];
  // Notifications and responses carry no id and get no answer.
  const answers = messages.filter((m) => m && m.id !== undefined && m.method).map((m) => answer(m, request));
  if (answers.length === 0) return new Response(null, { status: 202 });
  return json(Array.isArray(body) ? answers : answers[0]);
}
