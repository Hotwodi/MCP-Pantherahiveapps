# panthera-fleet-mcp

An MCP (Model Context Protocol) server for HVAC fleet orchestration: building sites, devices, live telemetry, trend history, alarms, AI-assisted diagnostics, and human-in-the-loop setpoint writes.

Ships with a fully working **demo fleet** (two buildings, 13 devices: AHUs, VAVs, chiller, boiler, RTUs — including a short-cycling AHU with realistic faults) so the server is useful out of the box for evaluation, development, and demos. The `FleetAdapter` interface in `src/fleet.ts` is the seam where a real BACnet/fleet backend plugs in.

## Tools

| Tool | What it does |
|---|---|
| `list_sites` | All building sites in the fleet |
| `list_devices` | Devices (ahu/vav/chiller/boiler/rtu), filterable by site and type |
| `get_device` | Full metadata + every point (key, unit, writable) |
| `get_live_values` | Current values of all points on a device |
| `query_trend` | Timeseries history for one point, up to 30 days back |
| `list_alarms` | Fleet alarms — active-only, device, severity filters |
| `acknowledge_alarm` | Mark an alarm acknowledged |
| `set_setpoint` | **Two-phase gated write**: stage → confirm token → execute |
| `get_diagnostics_report` | Composite diagnostic view: live values, 24h trend stats, active alarms, heuristic findings (short-cycling, setpoint deviation, abnormal power draw) |

Plus the `diagnose-device` prompt: a structured diagnostic walkthrough for a misbehaving unit.

## Write safety model

`set_setpoint` never writes directly. First call stages the change and returns a human-readable summary plus a 5-minute confirm token; the second call with that token executes. An AI assistant physically cannot change a setpoint without surfacing the exact change for operator approval first.

## Run it

```bash
npm install
npm run build

# stdio (Claude Desktop / Cursor / any MCP client)
node dist/index.js

# remote streamable-HTTP (hosted deployments)
node dist/index.js --http          # http://localhost:3000/mcp, /health for checks
MCP_API_KEY=secret node dist/index.js --http   # optional bearer auth
```

### Claude Desktop / client config

```json
{
  "mcpServers": {
    "panthera-fleet": {
      "command": "npx",
      "args": ["-y", "panthera-fleet-mcp"]
    }
  }
}
```

### Remote client config (once hosted)

```json
{
  "mcpServers": {
    "panthera-fleet": {
      "url": "https://your-host.example.com/mcp",
      "headers": { "Authorization": "Bearer YOUR_KEY" }
    }
  }
}
```

## Try it

Ask your AI client:

- *"What sites and devices do I have?"*
- *"Why is AHU-3 at Riverside misbehaving?"* — the diagnostic story: it will find the short-cycling fan (41 starts/24h), the discharge-air deviation, correlate the alarms, and rank probable causes.
- *"Show me the fan power trend on AHU-1 for the last 24 hours."*
- *"Raise the discharge air setpoint on AHU-3 to 56 degrees"* — watch the staged-write approval flow.

## Publishing to the official MCP registry

Prereqs: an npm account, the `mcp-publisher` CLI, and either a GitHub account (easiest) or DNS control of a domain.

1. **Choose your namespace.** This repo's `server.json` uses `io.github.YOUR-USERNAME/panthera-fleet-mcp` — replace `TODO-YOUR-GITHUB-USERNAME` in both `server.json` and `package.json` (`mcpName` field, add it if missing: `"mcpName": "io.github.YOUR-USERNAME/panthera-fleet-mcp"`). For a branded domain namespace instead (`com.pantherahive/fleet-mcp`), use DNS auth in step 4.
2. **Publish the package** — the registry verifies package ownership against the npm artifact:
   ```bash
   npm publish --access public
   ```
   (If the unscoped name `panthera-fleet-mcp` is taken, use `@your-scope/panthera-fleet-mcp` and update `server.json` `identifier` accordingly.)
3. **Push this repo to GitHub** at the URL in `server.json` → `repository.url`.
4. **Authenticate and publish**:
   ```bash
   # install: https://github.com/modelcontextprotocol/registry/releases
   mcp-publisher login github        # or: mcp-publisher login dns  (domain namespaces)
   mcp-publisher publish             # validates server.json, verifies ownership, publishes
   ```
5. **Optional — add a remote endpoint.** If you host the HTTP transport publicly, add this to `server.json` and republish:
   ```json
   "remotes": [{ "type": "streamable-http", "url": "https://your-host.example.com/mcp" }]
   ```

Then list it on the community directories for discovery: [smithery.ai](https://smithery.ai), [glama.ai/mcp/servers](https://glama.ai/mcp/servers), [pulsemcp.com](https://pulsemcp.com).

## Architecture

```
src/
  fleet.ts   — FleetAdapter interface + DemoFleetAdapter (deterministic telemetry,
               seeded alarms, in-memory setpoint overrides)
  server.ts  — MCP tool/prompt registrations, two-phase write state machine
  index.ts   — transports: stdio (default) or stateless streamable HTTP (--http)
```

To connect a real backend: implement `FleetAdapter` against your fleet API (or a BACnet gateway) and pass it to `buildServer(adapter)` in `index.ts`. Tool surface, write-gating, and diagnostics composition stay unchanged.

## License

Apache-2.0
