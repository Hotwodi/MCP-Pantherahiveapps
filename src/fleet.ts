// Demo fleet adapter — deterministic, realistic HVAC telemetry for two sites.
// The FleetAdapter interface is the seam where a real BACnet/fleet backend plugs in.

export interface Site {
  id: string;
  name: string;
  address: string;
  timezone: string;
}

export type DeviceType = "ahu" | "vav" | "chiller" | "boiler" | "rtu";

export interface PointDef {
  key: string;
  name: string;
  unit: string;
  kind: "sensor" | "setpoint" | "status" | "output" | "counter";
  writable?: boolean;
  base: number;
  amp: number;
  periodHours: number;
}

export interface Device {
  id: string;
  siteId: string;
  name: string;
  type: DeviceType;
  model: string;
  installYear: number;
  points: PointDef[];
}

export interface Alarm {
  id: string;
  deviceId: string;
  severity: "critical" | "warning" | "info";
  message: string;
  active: boolean;
  acknowledged: boolean;
  raisedAt: string;
  clearedAt?: string;
}

export interface TrendSample {
  ts: string;
  value: number;
}

export interface FleetAdapter {
  listSites(): Promise<Site[]>;
  listDevices(siteId?: string, type?: string): Promise<Device[]>;
  getDevice(deviceId: string): Promise<Device | undefined>;
  getLiveValues(deviceId: string): Promise<Record<string, number | string>>;
  queryTrend(deviceId: string, pointKey: string, start: Date, end: Date, intervalMin: number): Promise<TrendSample[]>;
  listAlarms(opts: { activeOnly?: boolean; deviceId?: string; severity?: string }): Promise<Alarm[]>;
  acknowledgeAlarm(alarmId: string): Promise<Alarm | undefined>;
  writeSetpoint(deviceId: string, pointKey: string, value: number): Promise<{ previous: number; value: number }>;
}

// ---------- deterministic pseudo-random noise ----------

function hash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

function noise(seedKey: string, tMin: number): number {
  // stable per-minute noise in [-1, 1]
  return hash(`${seedKey}:${Math.floor(tMin)}`) * 2 - 1;
}

// ---------- demo model ----------

function ahuPoints(shortCycling: boolean): PointDef[] {
  return [
    { key: "sat", name: "Discharge air temperature", unit: "°F", kind: "sensor", base: 55, amp: 1.5, periodHours: 24 },
    { key: "sat_sp", name: "Discharge air temperature setpoint", unit: "°F", kind: "setpoint", writable: true, base: 55, amp: 0, periodHours: 24 },
    { key: "rat", name: "Return air temperature", unit: "°F", kind: "sensor", base: 74, amp: 2, periodHours: 24 },
    { key: "oat", name: "Outside air temperature", unit: "°F", kind: "sensor", base: 68, amp: 12, periodHours: 24 },
    { key: "fan_speed", name: "Supply fan speed", unit: "%", kind: "output", base: 62, amp: 8, periodHours: 24 },
    { key: "fan_power", name: "Supply fan power", unit: "kW", kind: "sensor", base: 8.4, amp: 2.2, periodHours: 24 },
    { key: "duct_static", name: "Duct static pressure", unit: "inH2O", kind: "sensor", base: 1.1, amp: 0.15, periodHours: 24 },
    { key: "cooling_valve", name: "Cooling valve position", unit: "%", kind: "output", base: 35, amp: 20, periodHours: 24 },
    { key: "fan_status", name: "Supply fan status", unit: "", kind: "status", base: 1, amp: 0, periodHours: 24 },
    { key: "fan_starts_24h", name: "Fan starts (rolling 24h)", unit: "starts", kind: "counter", base: shortCycling ? 41 : 6, amp: 1, periodHours: 24 },
  ];
}

function chillerPoints(): PointDef[] {
  return [
    { key: "chw_supply", name: "CHW supply temperature", unit: "°F", kind: "sensor", base: 44, amp: 1, periodHours: 24 },
    { key: "chw_supply_sp", name: "CHW supply temperature setpoint", unit: "°F", kind: "setpoint", writable: true, base: 44, amp: 0, periodHours: 24 },
    { key: "chw_return", name: "CHW return temperature", unit: "°F", kind: "sensor", base: 54, amp: 2, periodHours: 24 },
    { key: "power_kw", name: "Compressor power", unit: "kW", kind: "sensor", base: 120, amp: 45, periodHours: 24 },
    { key: "cop", name: "Coefficient of performance", unit: "", kind: "sensor", base: 4.8, amp: 0.4, periodHours: 24 },
    { key: "status", name: "Chiller status", unit: "", kind: "status", base: 1, amp: 0, periodHours: 24 },
  ];
}

function boilerPoints(): PointDef[] {
  return [
    { key: "hw_supply", name: "HW supply temperature", unit: "°F", kind: "sensor", base: 160, amp: 8, periodHours: 24 },
    { key: "hw_supply_sp", name: "HW supply temperature setpoint", unit: "°F", kind: "setpoint", writable: true, base: 160, amp: 0, periodHours: 24 },
    { key: "firing_rate", name: "Firing rate", unit: "%", kind: "output", base: 30, amp: 15, periodHours: 24 },
    { key: "status", name: "Boiler status", unit: "", kind: "status", base: 1, amp: 0, periodHours: 24 },
  ];
}

function rtuPoints(): PointDef[] {
  return [
    { key: "space_temp", name: "Space temperature", unit: "°F", kind: "sensor", base: 73, amp: 1.5, periodHours: 24 },
    { key: "space_temp_sp", name: "Space temperature setpoint", unit: "°F", kind: "setpoint", writable: true, base: 72, amp: 0, periodHours: 24 },
    { key: "mode", name: "Operating mode (0=off 1=heat 2=cool)", unit: "", kind: "status", base: 2, amp: 0, periodHours: 24 },
    { key: "comp_starts_24h", name: "Compressor starts (rolling 24h)", unit: "starts", kind: "counter", base: 9, amp: 2, periodHours: 24 },
    { key: "fan_status", name: "Fan status", unit: "", kind: "status", base: 1, amp: 0, periodHours: 24 },
  ];
}

function vavPoints(): PointDef[] {
  return [
    { key: "space_temp", name: "Space temperature", unit: "°F", kind: "sensor", base: 72.5, amp: 1, periodHours: 24 },
    { key: "space_temp_sp", name: "Space temperature setpoint", unit: "°F", kind: "setpoint", writable: true, base: 72, amp: 0, periodHours: 24 },
    { key: "airflow", name: "Airflow", unit: "cfm", kind: "sensor", base: 420, amp: 130, periodHours: 24 },
    { key: "damper_pos", name: "Damper position", unit: "%", kind: "output", base: 55, amp: 20, periodHours: 24 },
    { key: "reheat_valve", name: "Reheat valve position", unit: "%", kind: "output", base: 5, amp: 4, periodHours: 24 },
  ];
}

function dev(id: string, siteId: string, name: string, type: DeviceType, model: string, year: number, points: PointDef[]): Device {
  return { id, siteId, name, type, model, installYear: year, points };
}

export class DemoFleetAdapter implements FleetAdapter {
  private sites: Site[] = [
    { id: "riverside", name: "Riverside Medical Plaza", address: "1180 Riverside Dr, Austin TX", timezone: "America/Chicago" },
    { id: "northgate", name: "Northgate Office Park", address: "440 Northgate Blvd, Round Rock TX", timezone: "America/Chicago" },
  ];

  private devices: Device[] = [
    dev("rs-ahu-1", "riverside", "AHU-1 (West wing)", "ahu", "Trane IntelliPak 40T", 2016, ahuPoints(false)),
    dev("rs-ahu-2", "riverside", "AHU-2 (East wing)", "ahu", "Trane IntelliPak 40T", 2016, ahuPoints(false)),
    dev("rs-ahu-3", "riverside", "AHU-3 (Surgical suite)", "ahu", "AAON RN-25", 2009, ahuPoints(true)),
    dev("rs-chw-1", "riverside", "CHILLER-1", "chiller", "Carrier AquaEdge 19DV", 2019, chillerPoints()),
    dev("rs-blr-1", "riverside", "BOILER-1", "boiler", "Cleaver-Brooks ClearFire", 2019, boilerPoints()),
    dev("rs-vav-201", "riverside", "VAV-2-01", "vav", "Price SDV-8", 2016, vavPoints()),
    dev("rs-vav-202", "riverside", "VAV-2-02", "vav", "Price SDV-8", 2016, vavPoints()),
    dev("rs-vav-203", "riverside", "VAV-2-03", "vav", "Price SDV-8", 2016, vavPoints()),
    dev("rs-vav-204", "riverside", "VAV-2-04", "vav", "Price SDV-8", 2016, vavPoints()),
    dev("ng-rtu-1", "northgate", "RTU-1", "rtu", "Lennox L-Series 15T", 2021, rtuPoints()),
    dev("ng-rtu-2", "northgate", "RTU-2", "rtu", "Lennox L-Series 15T", 2021, rtuPoints()),
    dev("ng-vav-101", "northgate", "VAV-1-01", "vav", "Price SDV-6", 2021, vavPoints()),
    dev("ng-vav-102", "northgate", "VAV-1-02", "vav", "Price SDV-6", 2021, vavPoints()),
  ];

  private alarms: Alarm[];
  private overrides = new Map<string, number>(); // "device:point" -> value

  constructor() {
    const now = Date.now();
    const h = 3600_000;
    this.alarms = [
      { id: "alm-1001", deviceId: "rs-ahu-3", severity: "critical", message: "Supply fan short-cycling: 41 starts in rolling 24h (threshold 12). Compressor/fan mechanical wear risk.", active: true, acknowledged: false, raisedAt: new Date(now - 9 * h).toISOString() },
      { id: "alm-1002", deviceId: "rs-ahu-3", severity: "warning", message: "Discharge air temperature deviating > 2.5°F from setpoint for 3+ hours.", active: true, acknowledged: false, raisedAt: new Date(now - 5 * h).toISOString() },
      { id: "alm-1003", deviceId: "ng-rtu-2", severity: "warning", message: "Space temperature 2.1°F above setpoint for 2+ hours during occupied mode.", active: true, acknowledged: true, raisedAt: new Date(now - 3 * h).toISOString() },
      { id: "alm-0997", deviceId: "rs-chw-1", severity: "warning", message: "High condenser water approach temperature — possible fouled tubes.", active: false, acknowledged: true, raisedAt: new Date(now - 40 * h).toISOString(), clearedAt: new Date(now - 22 * h).toISOString() },
      { id: "alm-0995", deviceId: "rs-vav-203", severity: "warning", message: "Damper commanded 40% but feedback stuck at 100%.", active: false, acknowledged: true, raisedAt: new Date(now - 90 * h).toISOString(), clearedAt: new Date(now - 70 * h).toISOString() },
      { id: "alm-1004", deviceId: "rs-blr-1", severity: "info", message: "Boiler runtime exceeds seasonal baseline by 12%.", active: true, acknowledged: false, raisedAt: new Date(now - 26 * h).toISOString() },
    ];
    // make the problem device actually deviate: bias AHU-3 sat upward via override-free baseline trick
    const ahu3 = this.devices.find((d) => d.id === "rs-ahu-3")!;
    ahu3.points.find((p) => p.key === "sat")!.base = 58.4; // ~3.4°F above its 55°F setpoint
  }

  async listSites(): Promise<Site[]> {
    return this.sites;
  }

  async listDevices(siteId?: string, type?: string): Promise<Device[]> {
    return this.devices.filter((d) => (!siteId || d.siteId === siteId) && (!type || d.type === type));
  }

  async getDevice(deviceId: string): Promise<Device | undefined> {
    return this.devices.find((d) => d.id === deviceId);
  }

  private valueAt(device: Device, point: PointDef, at: Date): number {
    const key = `${device.id}:${point.key}`;
    const ov = this.overrides.get(key);
    const tMin = at.getTime() / 60000;
    const wave = point.amp * Math.sin((2 * Math.PI * (at.getTime() / 3600000)) / point.periodHours - 1.2);
    const n = noise(key, tMin) * point.amp * 0.15;
    const v = (ov !== undefined && point.writable ? ov : point.base) + wave + n;
    return Math.round(v * 100) / 100;
  }

  async getLiveValues(deviceId: string): Promise<Record<string, number | string>> {
    const device = await this.getDevice(deviceId);
    if (!device) throw new Error(`unknown device: ${deviceId}`);
    const now = new Date();
    const out: Record<string, number | string> = {};
    for (const p of device.points) {
      const v = this.valueAt(device, p, now);
      out[p.key] = p.kind === "status" || p.kind === "counter" ? Math.round(v) : v;
    }
    return out;
  }

  async queryTrend(deviceId: string, pointKey: string, start: Date, end: Date, intervalMin: number): Promise<TrendSample[]> {
    const device = await this.getDevice(deviceId);
    if (!device) throw new Error(`unknown device: ${deviceId}`);
    const point = device.points.find((p) => p.key === pointKey);
    if (!point) throw new Error(`device ${deviceId} has no point '${pointKey}' — points: ${device.points.map((p) => p.key).join(", ")}`);
    if (end.getTime() <= start.getTime()) throw new Error("end must be after start");
    const maxSamples = 2000;
    const samples: TrendSample[] = [];
    for (let t = start.getTime(); t <= end.getTime() && samples.length < maxSamples; t += intervalMin * 60000) {
      samples.push({ ts: new Date(t).toISOString(), value: this.valueAt(device, point, new Date(t)) });
    }
    return samples;
  }

  async listAlarms(opts: { activeOnly?: boolean; deviceId?: string; severity?: string }): Promise<Alarm[]> {
    return this.alarms.filter(
      (a) =>
        (!opts.activeOnly || a.active) &&
        (!opts.deviceId || a.deviceId === opts.deviceId) &&
        (!opts.severity || a.severity === opts.severity)
    );
  }

  async acknowledgeAlarm(alarmId: string): Promise<Alarm | undefined> {
    const alarm = this.alarms.find((a) => a.id === alarmId);
    if (alarm) alarm.acknowledged = true;
    return alarm;
  }

  async writeSetpoint(deviceId: string, pointKey: string, value: number): Promise<{ previous: number; value: number }> {
    const device = await this.getDevice(deviceId);
    if (!device) throw new Error(`unknown device: ${deviceId}`);
    const point = device.points.find((p) => p.key === pointKey);
    if (!point) throw new Error(`device ${deviceId} has no point '${pointKey}'`);
    if (!point.writable) throw new Error(`point '${pointKey}' on ${deviceId} is read-only`);
    const previous = this.valueAt(device, point, new Date());
    this.overrides.set(`${deviceId}:${pointKey}`, value);
    return { previous, value };
  }
}
