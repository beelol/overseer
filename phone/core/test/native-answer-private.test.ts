/** Task3 source-only baseline: actual paired encrypted phone request path.
 * MockGateway captures decrypted frames; native authority/bytes are qualified separately.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isRequestId } from "../src/uuid.ts";
import { type Harness, newClient, newPhone, type Phone, untilState, waitFor } from "./helpers.ts";
import { MockGateway } from "./mock-gateway.ts";

const SECRET = "answerMarker63827";
let gateway: MockGateway;
let phone: Phone;
const running: Harness[] = [];
beforeEach(async () => {
  gateway = new MockGateway({ controlDelayMs: 15 });
  await gateway.start(0);
  phone = newPhone();
});
afterEach(async () => {
  for (const h of running.splice(0)) await h.client.stop();
  await gateway.stop();
});
function client(): Harness {
  const h = newClient(phone); running.push(h); return h;
}
async function paired(): Promise<Harness> {
  const h = client(); await h.client.start();
  await h.client.pair(gateway.openPairing(), "Synthetic Pending Phone", "ios");
  await untilState(h, "online"); return h;
}
function parameters(text = SECRET) {
  return { run_id: "run-synthetic", request_key: "req-synthetic", revision: 1,
    answer: { kind: "questions" as const, answers: { "field-0": [text] } } };
}
function frames() { return gateway.received.filter((r) => r.method === "run.request.answer"); }
function assertPrivate(h: Harness, marker = SECRET) {
  expect(phone.store.writes.every((w) => !w.value?.includes(marker))).toBe(true);
  expect([...phone.store.values.values()].every((v) => !v.includes(marker))).toBe(true);
  expect([...phone.secrets.values.values()].every((v) => !v.includes(marker))).toBe(true);
  expect(JSON.stringify(h.client.outbox())).not.toContain(marker);
  expect(JSON.stringify(h.outbox)).not.toContain(marker);
  expect(JSON.stringify(h.events)).not.toContain(marker);
  expect(h.logs.join("\n")).not.toContain(marker);
  expect(h.client.outbox().filter((e) => e.method === "run.request.answer")).toEqual([]);
}

describe("Task3 private native answers", () => {
  it("typed and raw callers send once with a control id without storing ordinary or secret answers", async () => {
    const h = await paired();
    for (const [raw,text] of [[false,SECRET],[true,"ordinaryAnswer63827"]] as const) {
      const p = parameters(text);
      const receipt = raw ? await h.client.requestRaw("run.request.answer", p, { control: true })
        : await h.client.request("run.request.answer", p);
      expect(receipt).toEqual({ request_key: p.request_key, revision: 1,
        delivery: "written", lifecycle: "answered_awaiting_native" });
      const frame = frames().at(-1);
      expect(frame?.params).toEqual(p);
      expect(isRequestId(frame?.requestId ?? "")).toBe(true);
      assertPrivate(h,text);
    }
    expect(frames()).toHaveLength(2);
    expect(gateway.executions).toBe(2);
  });

  it("disconnected answers refuse immediately and never survive client restart", async () => {
    const h = await paired(); await h.client.stop();
    const result = await h.client.request("run.request.answer", parameters(), { timeoutMs: 150 })
      .then(() => ({ code: "unexpected_success" }), (error: unknown) => error);
    expect(result).toMatchObject({ code: "not_connected" });
    assertPrivate(h); expect(frames()).toEqual([]);
    const second = client(); await second.client.start(); await untilState(second,"online");
    await second.client.request("state",{}); // real post-reconnect response, not a fixed delay
    expect(frames()).toEqual([]); assertPrivate(second);
  });

  it("lost acknowledgement rejects without automatic resend after reconnect", async () => {
    const h = await paired(); gateway.cutBeforeReply(1,"run.request.answer");
    const outcome = await h.client.requestRaw("run.request.answer",parameters(),{timeoutMs:500})
      .then(() => "fulfilled", () => "rejected");
    expect(outcome).toBe("rejected");
    await untilState(h,"online"); await h.client.request("state",{});
    expect(frames()).toHaveLength(1); expect(gateway.executions).toBe(1);
    assertPrivate(h);
  });

  it("keeps pairing, request-id and frame-size guards before any send or retention", async () => {
    const unpaired = client();
    await expect(unpaired.client.request("run.request.answer",parameters())).rejects.toMatchObject({code:"unpaired"});
    const h = await paired();
    await expect(h.client.requestRaw("run.request.answer",parameters(),{requestId:"bad"}))
      .rejects.toMatchObject({code:"bad_request_id"});
    await expect(h.client.request("run.request.answer",parameters(SECRET+"x".repeat(1024*1024))))
      .rejects.toMatchObject({code:"request_too_large"});
    expect(frames()).toEqual([]); assertPrivate(h); assertPrivate(unpaired);
  });

  it("skips a stored native answer on load and never sends it, while ordinary controls are delivered", async () => {
    const first = await paired(); await first.client.stop();
    // A stored entry naming a native answer, which the outbox never writes, next to an ordinary control.
    const createdAt = Date.now();
    phone.store.values.set("overseer.outbox",JSON.stringify([
      {requestId:"fixture-stored-native",method:"run.request.answer",params:parameters(),
        createdAt,attempts:1,firstSentAt:createdAt},
      {requestId:"fixture-stored-follow",method:"run.follow_up",
        params:{run_id:"run-synthetic",prompt:"retained ordinary control"},
        createdAt,attempts:0,firstSentAt:null},
    ]));
    const second = client(); await second.client.start();
    expect(second.client.outbox().some((e) => e.method === "run.request.answer")).toBe(false);
    expect(JSON.stringify(second.client.outbox())).not.toContain(SECRET);
    await untilState(second,"online");
    await waitFor(() => second.client.outbox().some((e) => e.requestId === "fixture-stored-follow" && e.state === "done"),"ordinary control delivered");
    await second.client.request("state",{});
    expect(frames()).toEqual([]);
    expect(gateway.received.filter((r) => r.method === "run.follow_up").map((r) => r.params["prompt"]))
      .toEqual(["retained ordinary control"]);
    expect(gateway.executions).toBe(1); assertPrivate(second);
  });

  it("other controls retain their existing durable offline queue", async () => {
    const h = await paired(); await gateway.stop(); await untilState(h,"unreachable");
    const follow = h.client.request("run.follow_up",{run_id:"run-synthetic",prompt:"ordinary durable followup"});
    // Attach rejection now so cleanup on a failed assertion cannot create an unhandled promise.
    const outcome = follow.then((value) => ({value}), (error:unknown) => ({error}));
    await waitFor(() => h.client.outbox().some((e) => e.method === "run.follow_up"),"durable followup queued");
    await waitFor(() => phone.store.values.get("overseer.outbox")?.includes("ordinary durable followup"),"durable followup persisted");
    await gateway.start(); await untilState(h,"online");
    expect(await outcome).toEqual({value:{turn:1,prompt:"ordinary durable followup"}});
    expect(frames()).toEqual([]);
  });
});
