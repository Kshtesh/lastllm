import { test } from "node:test";
import assert from "node:assert/strict";
import { ModelRouter, ProviderLimits, RouterError, maskKey } from "./router.mjs";

const models = [
  { id: "big", provider: "a", baseUrl: "http://a.test/v1", model: "big-1", apiKey: "sk-aaaaaaaaaaaa1111" },
  { id: "mid", provider: "b", baseUrl: "http://b.test/v1", model: "mid-1", apiKey: "sk-bbbbbbbbbbbb2222" },
  { id: "small", provider: "c", baseUrl: "http://c.test/v1", model: "small-1", apiKey: "sk-cccccccccccc3333" },
];
const reply = status => new Response(JSON.stringify({ ok: status === 200 }), { status });
function fakeFetch(script) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push(url);
    const host = new URL(url).host;
    const r = script[host];
    if (r instanceof Error) throw r;
    return reply(typeof r === "function" ? r() : r ?? 200);
  };
  fn.calls = calls;
  return fn;
}

test("AUTO: 429 on the first model falls back to the next one", async () => {
  const fetch = fakeFetch({ "a.test": 429, "b.test": 200 });
  const r = new ModelRouter({ models, fetch });
  const out = await r.chat({ messages: [] });
  assert.equal(out.model, "mid");
  assert.deepEqual(out.attempts, [{ id: "big", status: 429 }]);
});

test("AUTO: 400 stops the chain (another model would fail the same way)", async () => {
  const fetch = fakeFetch({ "a.test": 400 });
  const r = new ModelRouter({ models, fetch });
  await assert.rejects(r.chat({}), RouterError);
  assert.equal(fetch.calls.length, 1);
});

test("AUTO: a failed model is on cooldown, then comes back", async () => {
  let t = 0;
  let aStatus = 503;
  const fetch = fakeFetch({ "a.test": () => aStatus, "b.test": 200 });
  const r = new ModelRouter({ models, fetch, now: () => t, cooldownMs: 60_000 });
  assert.equal((await r.chat({})).model, "mid");
  aStatus = 200;
  t = 30_000;
  assert.equal((await r.chat({})).model, "mid", "still on cooldown");
  t = 61_000;
  assert.equal((await r.chat({})).model, "big", "main model is back");
});

test("MANUAL: no fallback", async () => {
  const fetch = fakeFetch({ "a.test": 429 });
  const r = new ModelRouter({ models, fetch, mode: "manual", selectedId: "big" });
  await assert.rejects(r.chat({}), /big: HTTP 429/);
  assert.equal(fetch.calls.length, 1);
});

test("provider limit: a model over its per-minute limit is skipped, not called", async () => {
  const t = 0;
  const fetch = fakeFetch({});
  const r = new ModelRouter({ models, fetch, now: () => t, limits: { a: { rpm: 2 } } });
  await r.chat({}); await r.chat({});
  const third = await r.chat({});
  assert.equal(third.model, "mid");
  assert.equal(third.attempts[0].skipped, "provider limit");
});

test("ProviderLimits: per-day window", () => {
  let t = 0;
  const l = new ProviderLimits({ x: { rpd: 2 } }, () => t);
  l.record("x"); l.record("x");
  assert.equal(l.canCall("x"), false);
  t = 86_400_001;
  assert.equal(l.canCall("x"), true);
});

test("network errors fall back, keys stay masked", async () => {
  const fetch = fakeFetch({ "a.test": new TypeError("fetch failed"), "b.test": 200 });
  const r = new ModelRouter({ models, fetch });
  const out = await r.chat({});
  assert.equal(out.model, "mid");
  assert.equal(out.attempts[0].error, "network");
  assert.equal(out.attempts[0].key, "sk-a…1111", "key is masked");
});

test("maskKey never returns the full key", () => {
  assert.equal(maskKey("short"), "****");
  assert.equal(maskKey("sk-1234567890abcdef"), "sk-1…cdef");
});

test("no first response within the limit = timeout, next model", async () => {
  const slow = (url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  const fetch = async (url, init) => new URL(url).host === "a.test" ? slow(url, init) : reply(200);
  const r = new ModelRouter({ models, fetch, firstResponseMs: 20 });
  const out = await r.chat({});
  assert.equal(out.model, "mid");
  assert.equal(out.attempts[0].error, "timeout");
});
