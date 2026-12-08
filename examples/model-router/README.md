# Model router (standalone example)

A self-contained version of the routing rules from LastLLM. Works with any OpenAI-compatible `POST /chat/completions` API. No dependencies.

## Rules

| Situation | What happens |
|---|---|
| 429, 5xx, 401/402/403, timeout, network error | Auto mode: next model in the chain; the failed one cools down |
| 400, 404, 413, 422 | Stop. The request itself is wrong, another model would fail too |
| Provider over its per-minute or per-day limit | Model is skipped without calling it |
| No first response within the limit (default 60 s) | Counts as a timeout. Once the answer starts, it may take as long as it needs |
| Manual mode | One model, no fallback |

API keys are never put into errors or stats; only masked keys (`sk-a…1111`).

## Use

```js
import { ModelRouter } from "./router.mjs";

const router = new ModelRouter({
  mode: "auto",
  models: [
    { id: "big",   provider: "a", baseUrl: "https://api.provider-a.example/v1", model: "big-model",   apiKey: process.env.A_KEY },
    { id: "small", provider: "b", baseUrl: "https://api.provider-b.example/v1", model: "small-model", apiKey: process.env.B_KEY },
  ],
  limits: { a: { rpm: 40 }, b: { rpm: 20, rpd: 50 } },
});

const { model, response } = await router.chat({ messages: [{ role: "user", content: "Hi" }] });
console.log(model, await response.json());
```

## Tests

```bash
node --test
```
