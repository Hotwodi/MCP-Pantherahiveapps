import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { buildServer } from "../../src/server.js";

interface Env {
  MCP_SERVICE_KEY?: string;
  MAIN_API_BASE?: string;
}

const MAIN_API = (env: Env) => env.MAIN_API_BASE ?? "https://pantherahive.com";

// Validate a PantheraHive MCP key against the master wallet/entitlement system.
// Returns { valid, userId, tier, balance } — keys map to accounts, never a separate balance.
async function validateKey(env: Env, key: string): Promise<{ valid: boolean; tier?: string; balance?: number }> {
  if (!env.MCP_SERVICE_KEY) return { valid: false };
  try {
    const r = await fetch(`${MAIN_API(env)}/api/mcp/validate`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-internal-key": env.MCP_SERVICE_KEY },
      body: JSON.stringify({ key }),
    });
    if (!r.ok) return { valid: false, debug: `validate-http-${r.status}` };
    return (await r.json()) as any;
  } catch (e) {
    return { valid: false, debug: `validate-fetch-${String((e as any)?.message ?? e).slice(0, 80)}` };
  }
}

// Fire-and-forget weighted metering — deducts against the master wallet AFTER
// serving. Pricing is decided server-side; we only report which tool ran.
function meter(env: Env, ctx: ExecutionContext, key: string, tool: string): void {
  if (!env.MCP_SERVICE_KEY) return;
  ctx.waitUntil(
    fetch(`${MAIN_API(env)}/api/mcp/meter`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-internal-key": env.MCP_SERVICE_KEY },
      body: JSON.stringify({ key, tool }),
    }).catch(() => {})
  );
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({ ok: true, server: "panthera-fleet-mcp", version: "1.1.0" });
    }

    if (url.pathname !== "/mcp") {
      return Response.json(
        { error: "MCP endpoint is /mcp — see https://github.com/Hotwodi/MCP-Pantherahiveapps" },
        { status: 404 }
      );
    }

    // Every call requires a PantheraHive MCP key (minted at POST /api/mcp/keys).
    const auth = request.headers.get("authorization") ?? "";
    const key = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!key) {
      return Response.json(
        { error: "unauthorized", hint: "mint a key at pantherahive.com — POST /api/mcp/keys — then pass it as Bearer" },
        { status: 401 }
      );
    }

    const validation = await validateKey(env, key);
    if (!validation.valid) {
      return Response.json({ error: "invalid or revoked key", debug: (validation as any).debug }, { status: 401 });
    }
    if ((validation.balance ?? 0) <= 0) {
      return Response.json(
        { error: "INSUFFICIENT_CREDITS", hint: "master wallet balance is zero — top up at pantherahive.com" },
        { status: 402 }
      );
    }

    // Peek at the JSON-RPC payload so metering can report the tool name.
    // Bodies are small; clone before the transport consumes it.
    let tool: string | null = null;
    if (request.method === "POST") {
      try {
        const clone = request.clone();
        const body = (await clone.json()) as any;
        if (body?.method === "tools/call") tool = body?.params?.name ?? null;
      } catch {
        /* non-JSON bodies just don't meter */
      }
    }

    // stateless mode: fresh server + transport per request
    const server = buildServer();
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);

    try {
      const response = await transport.handleRequest(request);
      if (tool) meter(env, ctx, key, tool);
      return response;
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : String(err) },
        { status: 500 }
      );
    }
  },
};
