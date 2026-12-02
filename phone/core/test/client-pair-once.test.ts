import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Harness, newClient, newPhone, type Phone, untilEntered, untilState, waitFor } from "./helpers.ts";
import { MockGateway } from "./mock-gateway.ts";

let gateway: MockGateway;
let phone: Phone;
const running: Harness[] = [];

beforeEach(async () => {
  gateway = new MockGateway();
  await gateway.start(0);
  phone = newPhone();
});

afterEach(async () => {
  for (const h of running.splice(0)) await h.client.stop();
  await gateway.stop();
});

function client(overrides: Parameters<typeof newClient>[1] = {}): Harness {
  const h = newClient(phone, overrides);
  running.push(h);
  return h;
}

/** The pairing path, seen from three sides: the app's calls, the wire, and the gateway. */
function pairingPath(): { calls: number; onTheWire: number; atTheGateway: number; ownerAsked: number } {
  return {
    calls: running.reduce((sum, h) => sum + h.pairCalls, 0),
    onTheWire: phone.sockets.handshakes(2),
    atTheGateway: gateway.pairingHandshakes,
    ownerAsked: gateway.confirmCalls,
  };
}

const ONCE = { calls: 1, onTheWire: 1, atTheGateway: 1, ownerAsked: 1 };

describe("pair once (AC-141)", () => {
  it("rejects a development pin whose gateway fingerprint differs before opening a socket or saving keys", async () => {
    await gateway.stop();
    gateway = new MockGateway({ instance: "dev-a" });
    await gateway.start(0);
    const h = client({
      instancePolicy: {
        instance: "dev-a",
        address: { host: "127.0.0.1", port: gateway.port },
        fingerprint: "0000000000000000",
      },
    });
    await h.client.start();
    await expect(h.client.pair(gateway.openPairing(), "Pinned phone", "ios")).rejects.toMatchObject({
      code: "pairing_failed",
      attempts: [{ outcome: "instance_mismatch" }],
    });
    expect(phone.sockets.connections).toHaveLength(0);
    expect(phone.secrets.writes).toEqual([]);
    expect(gateway.pairingOpen).toBe(true);
  });

  it("standard-only refuses an authenticated development gateway without consuming its code", async () => {
    await gateway.stop();
    gateway = new MockGateway({ instance: "dev-a" });
    await gateway.start(0);
    const h = client();
    let paired = 0;
    h.client.on("paired", () => void (paired += 1));
    await h.client.start();
    await expect(h.client.pair(gateway.openPairing(), "Release phone", "ios")).rejects.toMatchObject({
      code: "pairing_failed",
      attempts: [{ outcome: "instance_mismatch" }],
    });
    expect(h.client.state).toBe("unpaired");
    expect(h.client.gateway).toBeNull();
    expect(h.states).not.toContain("online");
    expect(paired).toBe(0);
    expect(gateway.pairingOpen).toBe(true);
    expect(gateway.confirmCalls).toBe(0);
    expect(gateway.devices.size).toBe(0);
    expect(phone.secrets.writes).toEqual([]);
    expect(h.client.lastContact).toBeNull();
    expect(phone.store.values.has("overseer.lastContact")).toBe(false);
  });

  it("a standard client does not downgrade to a gateway built for version one", async () => {
    await gateway.stop();
    gateway = new MockGateway({ frameVersion: 1 });
    await gateway.start(0);
    const h = client();
    await h.client.start();
    await expect(h.client.pair(gateway.openPairing(), "Release phone", "ios")).rejects.toMatchObject({
      code: "pairing_failed",
      attempts: [{ outcome: "refused" }],
    });
    expect(phone.sockets.connections).toHaveLength(1);
    expect(gateway.pairingOpen).toBe(true);
    expect(gateway.confirmCalls).toBe(0);
    expect(gateway.devices.size).toBe(0);
    expect(h.client.lastContact).toBeNull();
  });

  it("wipes the temporary device private key after an authenticated instance refusal", async () => {
    await gateway.stop();
    gateway = new MockGateway({ instance: "dev-b" });
    await gateway.start(0);
    let randomCall = 0;
    const wiped: { before: number; bytes: Uint8Array }[] = [];
    const fill = Uint8Array.prototype.fill;
    const fillSpy = vi.spyOn(Uint8Array.prototype, "fill").mockImplementation(function (this: Uint8Array, value, start, end) {
      if (value === 0 && this.length === 32) wiped.push({ before: this[0] as number, bytes: this });
      return fill.call(this, value, start, end);
    });
    try {
      const h = client({
        random: (length) => new Uint8Array(length).fill(++randomCall),
        instancePolicy: { instance: "dev-a", address: { host: "127.0.0.1", port: gateway.port }, fingerprint: gateway.fingerprint },
      });
      await h.client.start();
      await expect(h.client.pair(gateway.openPairing(), "Dev phone", "ios")).rejects.toMatchObject({ code: "pairing_failed" });
      const deviceKey = wiped.find((entry) => entry.before === 1);
      expect(deviceKey).toBeDefined();
      expect(deviceKey?.bytes.every((byte) => byte === 0)).toBe(true);
    } finally {
      fillSpy.mockRestore();
    }
  });

  it("an exact development pin uses only its address and stores state in its own namespace", async () => {
    await gateway.stop();
    gateway = new MockGateway({ instance: "dev-a" });
    await gateway.start(0);
    const h = client({
      extras: [{ host: "127.0.0.9", port: gateway.port }],
      instancePolicy: { instance: "dev-a", address: { host: "127.0.0.1", port: gateway.port }, fingerprint: gateway.fingerprint.toUpperCase() },
    });
    await h.client.start();
    h.client.setDiscovered([{ host: "127.0.0.8", port: gateway.port }]);
    await h.client.pair(gateway.openPairing({ addresses: ["127.0.0.7"] }), "Dev phone", "ios");
    await untilState(h, "online");
    expect(h.attempts.map((a) => a.address.host)).toEqual(["127.0.0.1", "127.0.0.1"]);
    const route = Buffer.from(`127.0.0.1|${gateway.port}`, "utf8").toString("hex");
    const prefix = `overseer.instance.dev-a.${gateway.fingerprint}.${route}.`;
    expect(phone.store.keys().filter((key) => key.startsWith(prefix)).length).toBeGreaterThan(1);
    expect(phone.secrets.keys()).toEqual([`${prefix}keys`]);
    expect(phone.store.keys().some((key) => key.startsWith("overseer.") && !key.startsWith(prefix))).toBe(false);
    expect([...phone.store.keys(), ...phone.secrets.keys()].every((key) => /^[A-Za-z0-9._-]+$/.test(key))).toBe(true);
  });

  it("an exact development client refuses another authenticated instance and an old frame without falling back", async () => {
    await gateway.stop();
    gateway = new MockGateway({ instance: "dev-b" });
    await gateway.start(0);
    const policy = { instance: "dev-a" as const, address: { host: "127.0.0.1", port: gateway.port }, fingerprint: gateway.fingerprint };
    const wrong = client({ instancePolicy: policy, extras: [{ host: "localhost", port: gateway.port }] });
    await wrong.client.start();
    await expect(wrong.client.pair(gateway.openPairing(), "Dev phone", "ios")).rejects.toMatchObject({
      attempts: [{ address: policy.address, outcome: "instance_mismatch" }],
    });
    expect(phone.sockets.connections).toHaveLength(1);
    expect(gateway.pairingOpen).toBe(true);

    await gateway.stop();
    gateway = new MockGateway({ instance: "dev-a", frameVersion: 1 });
    await gateway.start(policy.address.port);
    const retiredPolicy = { ...policy, fingerprint: gateway.fingerprint };
    const retired = client({ instancePolicy: retiredPolicy });
    await retired.client.start();
    await expect(retired.client.pair(gateway.openPairing(), "Dev phone", "ios")).rejects.toMatchObject({
      attempts: [{ address: policy.address, outcome: "refused" }],
    });
    expect(gateway.pairingOpen).toBe(true);
    expect(gateway.confirmCalls).toBe(0);
  });

  it("rejects malformed development policies before reading storage or opening a socket", () => {
    const invalid = [
      { instance: "dev-", address: { host: "127.0.0.1", port: gateway.port }, fingerprint: gateway.fingerprint },
      { instance: "dev-a", address: { host: "127.0.0.1" }, fingerprint: gateway.fingerprint },
      { instance: "dev-a", address: { host: "127.0.0.1", port: gateway.port }, fingerprint: "wrong" },
    ];
    for (const instancePolicy of invalid) {
      expect(() => client({ instancePolicy: instancePolicy as never })).toThrowError(expect.objectContaining({ code: "invalid_params" }));
    }
    expect(phone.store.writes).toEqual([]);
    expect(phone.secrets.writes).toEqual([]);
    expect(phone.sockets.connections).toEqual([]);
  });

  it("keeps an existing pairing and queued work quarantined while another instance answers", async () => {
    await gateway.stop();
    const a = new MockGateway({ instance: "dev-a" });
    gateway = a;
    await a.start(0);
    const port = a.port;
    const policy = { instance: "dev-a" as const, address: { host: "127.0.0.1", port }, fingerprint: a.fingerprint };
    const h = client({ instancePolicy: policy });
    await h.client.start();
    await h.client.pair(a.openPairing(), "Dev phone", "ios");
    await untilState(h, "online");
    a.emit({ from: "a" });
    await waitFor(() => h.client.cursor === 1, "A's first event");

    await a.stop();
    const b = new MockGateway({ instance: "dev-b", keys: a.keys });
    gateway = b;
    await b.start(port);
    await waitFor(() => h.attempts.some((attempt) => attempt.outcome === "instance_mismatch"), "the B refusal");
    const pending = h.client.request("run.follow_up", { run_id: "run-a", prompt: "only A" });
    await waitFor(() => h.client.outbox()[0]?.state === "queued", "the quarantined request");
    expect(h.client.gateway?.gatewayFingerprint).toBe(a.fingerprint);
    expect(h.client.cursor).toBe(1);
    expect(b.received.some((request) => request.method === "run.follow_up")).toBe(false);
    const route = Buffer.from(`127.0.0.1|${port}`, "utf8").toString("hex");
    expect(phone.secrets.keys()).toEqual([`overseer.instance.dev-a.${a.fingerprint}.${route}.keys`]);

    await b.stop();
    gateway = a;
    await a.start(port);
    await untilState(h, "online");
    await expect(pending).resolves.toEqual({ turn: 1, prompt: "only A" });
    expect(a.received.filter((request) => request.method === "run.follow_up")).toHaveLength(1);
  });

  it("a new dev pin starts with fresh pairing, cursor and outbox state", async () => {
    const standard = client();
    await standard.client.start();
    await standard.client.pair(gateway.openPairing(), "Release phone", "ios");
    await untilState(standard, "online");
    await gateway.stop();
    await untilState(standard, "unreachable");
    await expect(standard.client.request("run.follow_up", { run_id: "old", prompt: "never cross" }, { timeoutMs: 20 })).rejects.toMatchObject({ code: "request_timeout" });
    await waitFor(() => phone.store.values.get("overseer.outbox")?.includes("never cross"), "the standard outbox");
    await standard.client.stop();

    gateway = new MockGateway({ instance: "dev-a" });
    await gateway.start(0);
    const dev = client({
      instancePolicy: { instance: "dev-a", address: { host: "127.0.0.1", port: gateway.port }, fingerprint: gateway.fingerprint },
    });
    await dev.client.start();
    expect(dev.client.state).toBe("unpaired");
    expect(dev.client.cursor).toBe(0);
    expect(dev.client.outbox()).toEqual([]);
    await dev.client.pair(gateway.openPairing(), "Dev phone", "ios");
    await untilState(dev, "online");
    expect(gateway.received.some((request) => request.method === "run.follow_up")).toBe(false);
    expect(phone.store.values.get("overseer.outbox")).toContain("never cross");

    const changedPin = client({
      instancePolicy: { instance: "dev-a", address: { host: "127.0.0.1", port: gateway.port }, fingerprint: "0000000000000000" },
    });
    await changedPin.client.start();
    expect(changedPin.client.state).toBe("unpaired");
    expect(changedPin.client.outbox()).toEqual([]);

    const changedAddress = client({
      instancePolicy: { instance: "dev-a", address: { host: "127.0.0.1", port: gateway.port + 1 }, fingerprint: gateway.fingerprint },
    });
    await changedAddress.client.start();
    expect(changedAddress.client.state).toBe("unpaired");
    expect(changedAddress.client.cursor).toBe(0);
    expect(changedAddress.client.outbox()).toEqual([]);
  });

  it("after pairing, nothing ever pairs again: 20 cycles, a changed address, a gateway restart, app restarts", async () => {
    let h = client();
    await h.client.start();
    await h.client.pair(gateway.openPairing(), "Test Phone", "ios");
    await untilState(h, "online");
    expect(pairingPath()).toEqual(ONCE);
    let events = 0;
    const seqs = h.seqs;

    // 20 times connected and disconnected, from either side.
    for (let cycle = 1; cycle <= 20; cycle++) {
      if (cycle % 2 === 0) gateway.dropAll();
      else phone.sockets.cutAll();
      await untilEntered(h, "online", cycle + 1);
      gateway.emit({ cycle });
      events += 1;
      await waitFor(() => seqs.length === events, `the event of cycle ${cycle}`);
    }
    expect(h.states.filter((s) => s === "online").length).toBe(21);
    expect(gateway.accepted).toBe(1 + 21);
    expect(pairingPath()).toEqual(ONCE);

    // The Mac's address changes: the same gateway somewhere else.
    const before = gateway.port;
    await gateway.stop();
    await untilState(h, "unreachable");
    await gateway.start(0);
    expect(gateway.port).not.toBe(before);
    h.client.setDiscovered([{ host: "127.0.0.1", port: gateway.port }]);
    await untilState(h, "online");
    gateway.emit({ moved: true });
    events += 1;
    await waitFor(() => seqs.length === events, "the event after the move");
    expect(pairingPath()).toEqual(ONCE);

    // The gateway restarts: every connection is cut, then it listens again.
    const port = gateway.port;
    await gateway.stop();
    await untilState(h, "unreachable");
    await gateway.start(port);
    await untilState(h, "online");
    expect(pairingPath()).toEqual(ONCE);

    // Phone access is turned off and on again.
    await gateway.turnOff();
    await untilState(h, "off");
    await gateway.turnOn();
    await untilState(h, "online");
    expect(pairingPath()).toEqual(ONCE);

    // The app is closed and opened again, three times; once while the Mac is away.
    for (let restart = 0; restart < 3; restart++) {
      await h.client.stop();
      if (restart === 1) await gateway.stop();
      h = client();
      h.client.on("event", (event) => void seqs.push(event.seq));
      await h.client.start();
      if (restart === 1) {
        await untilState(h, "unreachable");
        await gateway.start(port);
      }
      await untilState(h, "online");
      expect(h.client.gateway?.deviceId).toBe("device-1");
      gateway.emit({ restart });
      events += 1;
      await waitFor(() => seqs.length >= events, "the event after the restart");
    }

    // Thirty days without use: only the clock is different.
    await h.client.stop();
    const later = () => Date.now() + 30 * 24 * 60 * 60 * 1000;
    h = client({ now: later });
    await h.client.start();
    await untilState(h, "online");

    expect(pairingPath()).toEqual(ONCE);
    expect(gateway.devices.size).toBe(1);
    expect(phone.secrets.writes.filter((w) => w.key === "overseer.keys").length).toBe(1);
    expect(seqs.slice(0, events)).toEqual(gateway.events.map((e) => e.seq));
    expect(running.flatMap((r) => r.states)).not.toContain("unpaired");
    expect(running.flatMap((r) => r.states)).not.toContain("revoked");
  });

  it("the device's keys are its identity: the same keys reach the same gateway by another route", async () => {
    const h = client();
    await h.client.start();
    await h.client.pair(gateway.openPairing(), "Test Phone", "ios");
    await untilState(h, "online");
    const key = gateway.devices.get("device-1")?.publicKey;
    await gateway.stop();
    await gateway.start(0);
    await untilState(h, "unreachable");
    // The route is given by hand: a manual address always works.
    h.client.setExtras([{ host: "localhost", port: gateway.port }]);
    h.client.wake();
    await untilState(h, "online");
    expect(h.attempts.at(-1)).toMatchObject({ outcome: "connected", address: { host: "localhost" } });
    expect(gateway.devices.get("device-1")?.publicKey).toBe(key);
    expect(pairingPath()).toEqual(ONCE);
  });
});
