import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { DemoFleetAdapter, FleetAdapter } from "./fleet.js";

interface PendingWrite {
  deviceId: string;
  pointKey: string;
  value: number;
  expiresAt: number;
}

const pendingWrites = new Map<string, PendingWrite>();

function confirmToken(): string {
  return Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
}

function text(s: string) {
  return { content: [{ type: "text" as const, text: s }] };
}

function json(v: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] };
}

export function buildServer(adapter?: FleetAdapter): McpServer {
  const fleet = adapter ?? new DemoFleetAdapter();

  const server = new McpServer(
    { name: "panthera-fleet-mcp", version: "1.0.0" },
    {
      instructions:
        "HVAC fleet orchestration server. Read telemetry, trends, alarms and equipment metadata across building sites. " +
        "Writes (setpoints) are human-in-the-loop: call set_setpoint once to stage the change and receive a confirm token, " +
        "then call it again with confirm_token to execute. Use get_diagnostics_report for a composite view of a problem device.",
    }
  );

  server.registerTool(
    "list_sites",
    {
      title: "List sites",
      description: "List all building sites in the fleet with address and timezone.",
      inputSchema: {},
    },
    async () => json(await fleet.listSites())
  );

  server.registerTool(
    "list_devices",
    {
      title: "List devices",
      description: "List HVAC devices (ahu, vav, chiller, boiler, rtu), optionally filtered by site and/or type.",
      inputSchema: {
        site_id: z.string().optional().describe("Filter by site id (see list_sites)"),
        type: z.enum(["ahu", "vav", "chiller", "boiler", "rtu"]).optional().describe("Filter by device type"),
      },
    },
    async ({ site_id, type }) =>
      json(
        (await fleet.listDevices(site_id, type)).map((d) => ({
          id: d.id,
          siteId: d.siteId,
          name: d.name,
          type: d.type,
          model: d.model,
          installYear: d.installYear,
          pointCount: d.points.length,
        }))
      )
  );

  server.registerTool(
    "get_device",
    {
      title: "Get device details",
      description: "Get full device metadata including every telemetry point (key, name, unit, writable).",
      inputSchema: { device_id: z.string().describe("Device id, e.g. rs-ahu-3") },
    },
    async ({ device_id }) => {
      const d = await fleet.getDevice(device_id);
      if (!d) return text(`unknown device: ${device_id}`);
      return json(d);
    }
  );

  server.registerTool(
    "get_live_values",
    {
      title: "Get live point values",
      description: "Current values of all points on a device (temperatures, pressures, fan power, valve positions, status).",
      inputSchema: { device_id: z.string() },
    },
    async ({ device_id }) => json(await fleet.getLiveValues(device_id))
  );

  server.registerTool(
    "query_trend",
    {
      title: "Query trend history",
      description: "Timeseries history for one point on a device over a time range. Returns up to 2000 samples.",
      inputSchema: {
        device_id: z.string(),
        point_key: z.string().describe("Point key, e.g. sat, fan_power — see get_device"),
        hours_back: z.number().min(0.25).max(720).default(24).describe("How far back from now, in hours (max 720)"),
        interval_minutes: z.number().min(1).max(360).default(15).describe("Sample interval in minutes"),
      },
    },
    async ({ device_id, point_key, hours_back, interval_minutes }) => {
      const end = new Date();
      const start = new Date(end.getTime() - hours_back * 3600_000);
      return json(await fleet.queryTrend(device_id, point_key, start, end, interval_minutes));
    }
  );

  server.registerTool(
    "list_alarms",
    {
      title: "List alarms",
      description: "List fleet alarms, optionally only active ones, filtered by device and/or severity.",
      inputSchema: {
        active_only: z.boolean().default(false),
        device_id: z.string().optional(),
        severity: z.enum(["critical", "warning", "info"]).optional(),
      },
    },
    async ({ active_only, device_id, severity }) =>
      json(await fleet.listAlarms({ activeOnly: active_only, deviceId: device_id, severity }))
  );

  server.registerTool(
    "acknowledge_alarm",
    {
      title: "Acknowledge alarm",
      description: "Mark an alarm as acknowledged by id. Does not clear the underlying condition.",
      inputSchema: { alarm_id: z.string() },
    },
    async ({ alarm_id }) => {
      const a = await fleet.acknowledgeAlarm(alarm_id);
      return a ? json(a) : text(`unknown alarm: ${alarm_id}`);
    }
  );

  server.registerTool(
    "set_setpoint",
    {
      title: "Set a setpoint (staged)",
      description:
        "Two-phase write: first call WITHOUT confirm_token stages the change and returns a confirm token plus a summary. " +
        "Second call WITH confirm_token executes it. Never execute without explicit user approval of the staged change.",
      inputSchema: {
        device_id: z.string(),
        point_key: z.string().describe("Writable setpoint key, e.g. sat_sp — see get_device for writable points"),
        value: z.number(),
        confirm_token: z.string().optional().describe("Token returned by the staging call — required to execute"),
      },
    },
    async ({ device_id, point_key, value, confirm_token }) => {
      if (!confirm_token) {
        const device = await fleet.getDevice(device_id);
        if (!device) return text(`unknown device: ${device_id}`);
        const point = device.points.find((p) => p.key === point_key);
        if (!point) return text(`device ${device_id} has no point '${point_key}' — points: ${device.points.map((p) => p.key).join(", ")}`);
        if (!point.writable) return text(`point '${point_key}' on ${device_id} is read-only`);
        const live = await fleet.getLiveValues(device_id);
        const token = confirmToken();
        pendingWrites.set(token, { deviceId: device_id, pointKey: point_key, value, expiresAt: Date.now() + 5 * 60_000 });
        return json({
          staged: true,
          confirm_token: token,
          summary: `${device.name}: change '${point.name}' from ${live[point_key]}${point.unit} to ${value}${point.unit}`,
          expires_in: "5 minutes",
          instruction: "Confirm with the operator before calling again with this confirm_token.",
        });
      }
      const pending = pendingWrites.get(confirm_token);
      if (!pending) return text("invalid or expired confirm_token — stage the write again");
      if (pending.expiresAt < Date.now()) {
        pendingWrites.delete(confirm_token);
        return text("confirm_token expired — stage the write again");
      }
      if (pending.deviceId !== device_id || pending.pointKey !== point_key || pending.value !== value) {
        return text("confirm_token does not match these write parameters — stage the write again");
      }
      pendingWrites.delete(confirm_token);
      const result = await fleet.writeSetpoint(device_id, point_key, value);
      return json({ executed: true, device_id, point_key, ...result });
    }
  );

  server.registerTool(
    "get_diagnostics_report",
    {
      title: "Diagnostics report",
      description:
        "Composite diagnostic view of a device: live values, 24h trend statistics for key points, active alarms, " +
        "and heuristic findings (short-cycling, setpoint deviation, abnormal power draw). The primary tool for 'why is X misbehaving' questions.",
      inputSchema: { device_id: z.string() },
    },
    async ({ device_id }) => {
      const device = await fleet.getDevice(device_id);
      if (!device) return text(`unknown device: ${device_id}`);

      const live = await fleet.getLiveValues(device_id);
      const alarms = await fleet.listAlarms({ activeOnly: true, deviceId: device_id });
      const end = new Date();
      const start = new Date(end.getTime() - 24 * 3600_000);

      const keyPoints = device.points.filter((p) => p.kind === "sensor" || p.kind === "counter").slice(0, 6);
      const trends: Record<string, { min: number; max: number; avg: number; samples: number }> = {};
      for (const p of keyPoints) {
        const samples = await fleet.queryTrend(device_id, p.key, start, end, 30);
        const vals = samples.map((s) => s.value);
        trends[p.key] = {
          min: Math.min(...vals),
          max: Math.max(...vals),
          avg: Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100,
          samples: vals.length,
        };
      }

      // heuristics
      const findings: string[] = [];
      const startsKey = device.type === "rtu" ? "comp_starts_24h" : "fan_starts_24h";
      if (typeof live[startsKey] === "number" && (live[startsKey] as number) > 12) {
        findings.push(
          `SHORT-CYCLING: ${live[startsKey]} starts in 24h (healthy ≤ 12). Typical causes: oversized equipment, faulty pressure/temperature cutout, control wiring fault, failing motor starter.`
        );
      }
      const spPairs: [string, string][] = [
        ["sat", "sat_sp"],
        ["space_temp", "space_temp_sp"],
        ["chw_supply", "chw_supply_sp"],
        ["hw_supply", "hw_supply_sp"],
      ];
      for (const [meas, sp] of spPairs) {
        if (typeof live[meas] === "number" && typeof live[sp] === "number") {
          const dev = (live[meas] as number) - (live[sp] as number);
          if (Math.abs(dev) > 2) {
            findings.push(
              `SETPOINT DEVIATION: ${meas} is ${Math.abs(dev).toFixed(1)}°F ${dev > 0 ? "above" : "below"} setpoint. ${dev > 0 ? "Cooling capacity, valve failure, or airflow restriction suspected." : "Heating/cooling overshoot or sensor drift suspected."}`
            );
          }
        }
      }
      if (device.type === "ahu" && typeof live.fan_power === "number" && typeof live.fan_speed === "number") {
        const expected = 8.4 * Math.pow((live.fan_speed as number) / 62, 3); // fan affinity law vs baseline
        if ((live.fan_power as number) > expected * 1.25) {
          findings.push(`ABNORMAL POWER: fan drawing ${live.fan_power}kW — ~25%+ above affinity-law expectation for ${live.fan_speed}% speed. Check for dirty filters, closed dampers, or belt slip.`);
        }
      }
      if (findings.length === 0) findings.push("No heuristic anomalies detected in the last 24h.");

      return json({
        device: { id: device.id, name: device.name, type: device.type, model: device.model, installYear: device.installYear },
        live_values: live,
        trend_stats_24h: trends,
        active_alarms: alarms,
        findings,
      });
    }
  );

  server.registerPrompt(
    "diagnose-device",
    {
      title: "Diagnose a device",
      description: "Structured diagnostic walkthrough for a misbehaving HVAC device.",
      argsSchema: { device_id: z.string(), symptom: z.string().optional() },
    },
    async ({ device_id, symptom }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text:
              `Diagnose device ${device_id}${symptom ? ` — reported symptom: ${symptom}` : ""}.\n\n` +
              "1. Call get_diagnostics_report for the device and read findings, active alarms, and trend stats.\n" +
              "2. Pull query_trend for any implicated point to confirm the pattern over time.\n" +
              "3. Rank probable causes by evidence, cheapest-to-check first.\n" +
              "4. Propose verification steps a field tech can perform, and only stage setpoint changes with operator approval.",
          },
        },
      ],
    })
  );

  return server;
}
