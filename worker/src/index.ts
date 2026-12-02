import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { buildServer } from "../../src/server.js";

export default {
  async fetch(request: Request, env: { MCP_API_KEY?: string }): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({ ok: true, server: "panthera-fleet-mcp", version: "1.0.0" });
    }

    if (url.pathname !== "/mcp") {
      return Response.json(
        { error: "MCP endpoint is /mcp — see https://github.com/Hotwodi/MCP-Pantherahiveapps" },
        { status: 404 }
      );
    }

    // optional bearer auth — set MCP_API_KEY as a worker secret to require it
    if (env.MCP_API_KEY) {
      const auth = request.headers.get("authorization") ?? "";
      if (auth !== `Bearer ${env.MCP_API_KEY}`) {
        return Response.json({ error: "unauthorized" }, { status: 401 });
      }
    }

    // stateless mode: fresh server + transport per request
    const server = buildServer();
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);

    try {
      return await transport.handleRequest(request);
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : String(err) },
        { status: 500 }
      );
    }
  },
};
