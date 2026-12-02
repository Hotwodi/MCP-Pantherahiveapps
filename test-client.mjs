// smoke test: spawn the server over stdio, exercise every tool
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: "node",
  args: ["dist/index.js"],
});

const client = new Client({ name: "smoke-test", version: "0.1.0" });
await client.connect(transport);

const { tools } = await client.listTools();
console.log("TOOLS:", tools.map((t) => t.name).join(", "));

const { prompts } = await client.listPrompts();
console.log("PROMPTS:", prompts.map((p) => p.name).join(", "));

const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args });
  const txt = r.content[0].text;
  return txt.length > 400 ? txt.slice(0, 400) + "…" : txt;
};

console.log("\n--- list_sites ---");
console.log(await call("list_sites", {}));

console.log("\n--- list_devices type=ahu ---");
console.log(await call("list_devices", { type: "ahu" }));

console.log("\n--- get_live_values rs-ahu-3 ---");
console.log(await call("get_live_values", { device_id: "rs-ahu-3" }));

console.log("\n--- query_trend sat 6h ---");
console.log(await call("query_trend", { device_id: "rs-ahu-3", point_key: "sat", hours_back: 6, interval_minutes: 60 }));

console.log("\n--- list_alarms active ---");
console.log(await call("list_alarms", { active_only: true }));

console.log("\n--- acknowledge alm-1003 ---");
console.log(await call("acknowledge_alarm", { alarm_id: "alm-1003" }));

console.log("\n--- get_diagnostics_report rs-ahu-3 ---");
console.log(await call("get_diagnostics_report", { device_id: "rs-ahu-3" }));

console.log("\n--- set_setpoint staged ---");
const staged = JSON.parse((await client.callTool({ name: "set_setpoint", arguments: { device_id: "rs-ahu-3", point_key: "sat_sp", value: 56 } })).content[0].text);
console.log(JSON.stringify(staged, null, 2));

console.log("\n--- set_setpoint executed with token ---");
console.log(await call("set_setpoint", { device_id: "rs-ahu-3", point_key: "sat_sp", value: 56, confirm_token: staged.confirm_token }));

console.log("\n--- verify: live sat_sp now ~56 ---");
const live = JSON.parse((await client.callTool({ name: "get_live_values", arguments: { device_id: "rs-ahu-3" } })).content[0].text);
console.log("sat_sp =", live.sat_sp);

console.log("\n--- error paths ---");
console.log(await call("get_live_values", { device_id: "nope" }).catch((e) => "err: " + e.message));
console.log(await call("query_trend", { device_id: "rs-ahu-3", point_key: "bogus", hours_back: 1 }));
console.log(await call("set_setpoint", { device_id: "rs-ahu-3", point_key: "sat", value: 50 }));

await client.close();
console.log("\nSMOKE TEST PASS");
process.exit(0);
