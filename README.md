# pi-ckey-provider

A [pi](https://pi.dev) extension that adds **CKey** ([ckey.vn](https://ckey.vn)) as a model provider.

CKey is a Vietnamese LLM gateway in front of OpenAI, Anthropic, Google, DeepSeek, Qwen, GLM, Kimi, MiniMax, Grok and friends. `https://api.xah.io/v1` speaks OpenAI Chat Completions, so every model is reachable from pi with tools, streaming and reasoning traces working.

> **Unofficial.** Not affiliated with or endorsed by CKey. The endpoint is OpenAI-compatible but the catalog is community-supplied: model ids, limits and prices change without notice.

## Install

```bash
pi install git:github.com/tungmv/pi-ckey-provider
```

Try it once without installing:

```bash
pi -e git:github.com/tungmv/pi-ckey-provider
```

## Authenticate

Either export the key:

```bash
export CKEY_API_KEY=sk-...
```

or run `/login` inside pi and pick **CKey** — the key is stored in `~/.pi/agent/auth.json` like any other provider. Grab a key from your [ckey.vn](https://ckey.vn) dashboard.

## Use

```bash
pi --model "ckey/dungcsnd113/deepseek-v4.1-flash-1017-free" -p "explain this stack trace"
pi --model "ckey/claude-opus-5" -p "review src/parser.ts"
```

`pi --list-models | grep ckey` shows the catalog. `/model` searches it, and `/thinking` controls reasoning effort on the models that support it.

## Models

The catalog is fetched live from `GET /v1/models` and refreshed on startup, then cached in `~/.pi/agent/models-store.json` so an offline start still lists everything. A small curated set — the free tier plus a few everyday models — is built in, so the provider works even with no network:

| Model id | Notes |
| --- | --- |
| `dungcsnd113/deepseek-v4.1-flash-1017-free` | free tier, reasoning |
| `openai/glm-5.2-free` | free tier |
| `openai/grok-4.5-free` | free tier |
| `deepseek-v4.1-flash` | cheap daily driver |
| `claude-opus-5` | |
| `claude-sonnet-4.6` | 1M context |
| `claude-haiku-4.5` | 200K context |
| `gpt-5.5` | |
| `gemini-2.5-flash-lite` | 1M context |
| `MiniMax-H3` | |

Everything else in the gateway's `/v1/models` response is registered too, minus embeddings, image, TTS and video entries that cannot serve chat completions.

## How it maps onto pi

- **Pricing.** CKey quotes VND per 1M tokens; pi tracks USD, so costs are converted at a fixed `26,000 VND/USD`. Models whose id marks them free are reported at zero cost. Treat the numbers as an estimate — your CKey invoice is authoritative.
- **Context and output limits.** The gateway reports `context` and `max_output` as `0` for most entries; those fall back to 128K context and 32K output. Curated models carry hand-checked limits.
- **Reasoning.** Models matching DeepSeek / Qwen / GLM / Kimi / Grok / GPT-5 / Gemini-3 style ids are marked as reasoning models. The gateway streams traces as `reasoning_content`, which pi renders as a thinking block. `/thinking` maps to `reasoning_effort` and cannot fully disable reasoning on models that always emit it. Claude ids stay non-reasoning because the gateway forwards them to an Anthropic-shaped backend.
- **Auth.** `Authorization: Bearer <key>`, with the stored credential taking precedence over `CKEY_API_KEY`.

## Notes

- Free models are rate limited by other people's capacity: expect queues and occasional rewrites mid-stream.
- Image input is not advertised. The gateway accepts `image_url` content parts on some models but it is not reliable, so every model registers as text-only.
- Anthropic/OpenAI-native endpoints behind the gateway may behave differently from the OpenAI-compatible surface this extension uses.

## License

MIT
