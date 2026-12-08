// Multi-provider model router: a small, self-contained version of the routing
// rules used inside LastLLM (the full project is private).
//
// What it does:
//   - MANUAL mode: one model, no fallback.
//   - AUTO mode: an ordered chain of models. On a "switchable" failure
//     (429, 5xx, timeout, network) it moves to the next model and puts the
//     failed one on cooldown. On a request error (400/404/413/422) it stops:
//     another model would fail the same way.
//   - Per-provider rate limits (requests per minute / per day) are checked
//     before a call, so a model over its limit is skipped instead of hit.
//   - Timeout applies to the FIRST response only (headers / first token).
//     A model that has started answering is allowed to finish.
//   - API keys never leave the router: errors and stats carry masked keys.
//
// Works with any OpenAI-compatible POST /chat/completions endpoint.

export const SWITCH_STATUSES = new Set([401, 402, 403, 408, 409, 425, 429, 500, 502, 503, 504, 529]);
export const NEVER_SWITCH = new Set([400, 404, 413, 422]);

export function maskKey(key) {
  const k = String(key || "");
  return k.length <= 8 ? "****" : `${k.slice(0, 4)}…${k.slice(-4)}`;
}

/** Sliding-window counters per provider. `now` is injectable for tests. */
export class ProviderLimits {
  constructor(limits = {}, now = () => Date.now()) {
    this.limits = limits; // { nvidia: { rpm: 40 }, openrouter: { rpm: 20, rpd: 50 } }
    this.now = now;
    this.calls = new Map(); // provider -> timestamps
  }
  #recent(provider, windowMs) {
    const t = this.now();
    return (this.calls.get(provider) || []).filter(x => t - x < windowMs).length;
  }
  canCall(provider) {
    const l = this.limits[provider];
    if (!l) return true;
    if (l.rpm && this.#recent(provider, 60_000) >= l.rpm) return false;
    if (l.rpd && this.#recent(provider, 86_400_000) >= l.rpd) return false;
    return true;
  }
  record(provider) {
    const list = this.calls.get(provider) || [];
    const t = this.now();
    list.push(t);
    // keep one day of history
    this.calls.set(provider, list.filter(x => t - x < 86_400_000));
  }
}

export class RouterError extends Error {
  constructor(message, attempts) { super(message); this.name = "RouterError"; this.attempts = attempts; }
}

export class ModelRouter {
  /**
   * @param {object} o
   * @param {Array<{id:string, provider:string, baseUrl:string, model:string, apiKey:string}>} o.models
   * @param {"manual"|"auto"} [o.mode]
   * @param {string} [o.selectedId]   model for MANUAL mode
   * @param {string[]} [o.chain]      ordered model ids for AUTO mode
   * @param {object} [o.limits]       per-provider limits
   * @param {number} [o.firstResponseMs] timeout until first response
   * @param {number} [o.cooldownMs]   how long a failed model is skipped
   * @param {Function} [o.fetch]      injectable fetch
   * @param {Function} [o.now]        injectable clock
   */
  constructor(o) {
    this.models = new Map(o.models.map(m => [m.id, m]));
    this.mode = o.mode || "auto";
    this.selectedId = o.selectedId || o.models[0]?.id;
    this.chain = o.chain || o.models.map(m => m.id);
    this.firstResponseMs = o.firstResponseMs ?? 60_000;
    this.cooldownMs = o.cooldownMs ?? 60_000;
    this.fetch = o.fetch || globalThis.fetch;
    this.now = o.now || (() => Date.now());
    this.limits = new ProviderLimits(o.limits, this.now);
    this.cooldownUntil = new Map();
    this.stats = new Map(); // id -> { ok, failed, lastError }
  }

  /** Models to try, in order, for the current mode. */
  plan() {
    if (this.mode === "manual") return [this.models.get(this.selectedId)].filter(Boolean);
    const t = this.now();
    return this.chain
      .map(id => this.models.get(id))
      .filter(Boolean)
      .filter(m => (this.cooldownUntil.get(m.id) || 0) <= t);
  }

  #stat(id) {
    if (!this.stats.has(id)) this.stats.set(id, { ok: 0, failed: 0, lastError: null });
    return this.stats.get(id);
  }

  async #callOnce(m, body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error("no first response")), this.firstResponseMs);
    try {
      const res = await this.fetch(`${m.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${m.apiKey}` },
        body: JSON.stringify({ ...body, model: m.model }),
        signal: ctrl.signal,
      });
      clearTimeout(timer); // headers arrived: from here the model may take as long as it needs
      return res;
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }

  /**
   * Send one chat request. Returns { model, response } where response is the
   * raw fetch Response (stream it or call .json()).
   */
  async chat(body) {
    const attempts = [];
    const candidates = this.plan();
    if (!candidates.length) throw new RouterError("no model available (all on cooldown or none configured)", attempts);

    for (const m of candidates) {
      if (!this.limits.canCall(m.provider)) {
        attempts.push({ id: m.id, skipped: "provider limit" });
        continue;
      }
      this.limits.record(m.provider);
      try {
        const response = await this.#callOnce(m, body);
        if (response.ok) {
          this.#stat(m.id).ok++;
          return { model: m.id, response, attempts };
        }
        const status = response.status;
        const err = `HTTP ${status}`;
        this.#stat(m.id).failed++;
        this.#stat(m.id).lastError = err;
        attempts.push({ id: m.id, status });
        if (NEVER_SWITCH.has(status)) {
          throw new RouterError(`${m.id}: ${err} (request error, not retried on other models)`, attempts);
        }
        if (this.mode === "manual" || !SWITCH_STATUSES.has(status)) {
          throw new RouterError(`${m.id}: ${err}`, attempts);
        }
        this.cooldownUntil.set(m.id, this.now() + this.cooldownMs);
      } catch (err) {
        if (err instanceof RouterError) throw err;
        const reason = err?.name === "AbortError" || /first response/.test(String(err?.message)) ? "timeout" : "network";
        this.#stat(m.id).failed++;
        this.#stat(m.id).lastError = reason;
        attempts.push({ id: m.id, error: reason, key: maskKey(m.apiKey) });
        if (this.mode === "manual") throw new RouterError(`${m.id}: ${reason}`, attempts);
        this.cooldownUntil.set(m.id, this.now() + this.cooldownMs);
      }
    }
    throw new RouterError("all models in the chain failed", attempts);
  }
}
