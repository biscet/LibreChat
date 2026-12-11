<img src="client/public/assets/logo.svg" alt="LibreChat" width="72">

# LibreChat for local inference

**English** · [Русский](README.ru.md) · [Upstream v0.8.9](https://github.com/LibreChat-AI/LibreChat/releases/tag/v0.8.9) · [MIT license](LICENSE)

This fork of LibreChat adds context accounting for OpenAI-compatible servers, optional scheduling for two-slot inference, and first-turn web search through MCP. It includes an expanded Russian translation. Bring your own models, endpoints and LibreChat configuration.

## Build and run

From a clean checkout, copy the upstream environment template and configure it for your installation. Create independent random values for the encryption, JWT and search secrets on a new installation. Preserve the existing values on upgrade. [LibreChat environment configuration](https://www.librechat.ai/docs/configuration/dotenv)

```sh
cp .env.example .env
# Configure .env, then build and start the fork.
docker compose -f docker-compose.yml -f compose.fork.yaml up -d --build api
curl -fsS http://localhost:3080/health
```

The Compose override builds the API from this checkout. To load your own YAML, mount it read-only at `/app/librechat.yaml` in your deployment's Compose override. Point the endpoints at inference servers reachable from the API container.

## What the fork adds

| Feature | Behavior |
| --- | --- |
| Context accounting | Counts replayed reasoning without double-counting aliases, reserves output tokens and keeps tool calls paired with results during history pruning. The install step verifies the pinned agents package and its file hashes. |
| Web research | Routes the web-search control through a configured MCP server. The first search can use the user's original question. Later searches can refine it. The normal tool executor handles authorization, filtering and cancellation. |
| Local inference | Can warm the tokenizer, recount long stored turns and schedule chat, title and memory requests on a two-slot backend. OpenAI-compatible streaming preserves usage and sampling settings. |
| Interface | Expands Russian translations and accessible labels. |
| Reasoning effort | The same menu works with Qwen3.8 27B, Qwen4 and other compatible models. For a custom endpoint, list the effort levels your server accepts in the `options` of the `reasoning_effort` entry in `customParams.paramDefinitions`. |

## Optional integration settings

- **Two-slot scheduling.** Set `THUNDER_QWEN_MODEL`, `THUNDER_QWEN_ENDPOINT` and `THUNDER_CHAT_COMPLETIONS_URL` to your chosen model identifier, LibreChat endpoint name and exact completion URL. On a server that supports two slots and `id_slot`, foreground chat uses slot 0. Memory and titles wait for foreground work to finish and use slot 1. Leave the URL unset on a single-slot backend. [ThunderLLM integration](https://github.com/biscet/ThunderLLM/tree/runtime/integrations/librechat)
- **MCP search.** `webSearch.mcpServer` selects your installed server. `webSearch.mcpFirstQuery` accepts its tool name and query argument. Enabling `presearch.enabled` inside that block schedules the first search when the user turns web search on for a new conversation. For the preset named by `THUNDER_QWEN_PRESET`, greetings and explicit requests to skip search bypass this presearch. `THUNDER_DEFER_MCP_SERVERS` accepts a comma-separated list of MCP servers whose tools may be loaded on demand for that preset.
- **Server-side templates.** A model spec can set `rawPromptPrefixSha256` to the SHA-256 of a known, client-visible template. The client then sends that exact template verbatim to LibreChat. Edited prompts and other targets keep the usual client-side expansion.
- **CPU embeddings.** An optional RAG image adds CPU PyTorch and sentence-transformers to the pinned LibreChat RAG base. [Dockerfile](integrations/rag-cpu/Dockerfile)

## Verify from source

Use the Node version in `.nvmrc` and run these commands from the repository root.

```sh
npm ci
npm run frontend
node patches/agents-context/test-budget.cjs
node patches/agents-context/test-usage.cjs
node --test api/server/controllers/agents/qwen-latency.test.cjs
```

For a deployment previously customized with compiled assets, remove the old JavaScript, compressed-asset and service-worker bind mounts when switching to the fork image. The new image builds those assets from source. Review the v1.3.19 configuration changes before deploying. [Upstream upgrade notes](https://www.librechat.ai/changelog/v0.8.9)
