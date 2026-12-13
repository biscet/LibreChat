![LibreChat](media/librechat.svg)

# LibreChat for local inference

**English** · [Русский](README.ru.md) · [v0.8.11](https://github.com/biscet/LibreChat/releases/tag/v0.8.11) · [Upstream v0.8.9](https://github.com/LibreChat-AI/LibreChat/releases/tag/v0.8.9) · [MIT license](LICENSE)

This fork of LibreChat adds context accounting for OpenAI-compatible servers, optional scheduling for two-slot inference, and first-turn web search through MCP. It includes an expanded Russian translation. Bring your own models, endpoints and LibreChat configuration.

## What's new in v0.8.11

| Change | How it works |
| --- | --- |
| [Markdown profiles](docs/markdown-quality.md) | Enable `markdownQuality` in `librechat.yaml` to tailor formatting to chats, documentation, articles, guides and artifacts. With `profile: auto`, LibreChat selects a profile from the request in English or Russian. Use `prompt` mode for guidance alone. |
| Line-by-line feedback | After streaming, `feedback` checks heading levels, code fences, lists, tables, link labels and image descriptions. It saves the findings with the answer so they remain available after reload. |
| **Improve Markdown** | If the latest answer has outstanding issues, this button asks the model to revise it in the same branch. Your draft stays in the input box. The model may rephrase the answer. |
| Automatic formatting fixes | In `repair` mode, LibreChat can adjust heading markers and spacing or close an unfinished code block. It checks the result again and keeps the original if the fix fails. Usage for an extra model call is recorded as `markdown-repair`. |
| Explicit output formats | For a JSON-only request, LibreChat asks for raw JSON and omits the built-in artifact check for that turn. Requests for verbatim text or code only skip Markdown guidance and review. |
| Mixed scripts in a word | The built-in artifact tool flags unexpected letters in text, titles and captions, such as a Greek `κ` in `chicκen`. It allows common combinations such as kanji and kana. With `feedback` or `repair`, the model can check a Markdown artifact once for both formatting and mixed scripts. |
| Word corrections in drafts | With the standard artifact tool, the model can check long replies using `format="prose"` and send just the corrected words for unambiguous matches. LibreChat preserves code and URLs and asks for confirmation if a replacement may have lost a letter or gained a stray capital. |

## What the fork adds

### Reuse of the prompt prefix (KV cache)

| Feature | Behavior |
| --- | --- |
| Prefix reuse between turns | On a two-slot inference server, LibreChat sends the conversation to slot 0. Memory updates and title generation use slot 1 after the foreground work finishes and 1.2 seconds pass without another foreground request. When the next chat turn starts with the same tokens, the server can reuse the matching prefix in slot 0 and skip processing those tokens again. The length of that prefix determines how much work is saved. [ThunderLLM CPU test for prefix reuse](https://github.com/biscet/ThunderLLM/tree/runtime/integrations/librechat#check-native-prefix-reuse-on-cpu) |
| Slot routing | Set `THUNDER_QWEN_MODEL`, `THUNDER_QWEN_ENDPOINT` and `THUNDER_CHAT_COMPLETIONS_URL` to the model ID, LibreChat endpoint name and exact completion URL. The server must support two slots and the route must forward `id_slot`. This layout is intended for one interactive client. Leave the URL unset for a single-slot backend or a server shared by several interactive users. |
| Stable prompt templates | A model spec can set `rawPromptPrefixSha256` to the SHA-256 of a known prompt template. When the template, endpoint and model match, the client sends the original text so a compatible backend can look up the prefix before expanding variables such as the date. Edited prompts use normal client-side expansion. |

### Context and model controls

| Feature | Behavior |
| --- | --- |
| Reasoning and reply budget | When assistant reasoning is sent back in the history, LibreChat includes the `reasoning` and `reasoning_content` fields in the token count and skips text already counted in a reasoning block or the other field. The history pruner reserves room for the configured completion allowance and keeps tool calls paired with their results. |
| Long messages after a cold start | For the model selected by `THUNDER_QWEN_MODEL`, LibreChat loads the tokenizer before counting. When a saved user turn contains a text segment longer than 4,096 characters, it recounts the message so an old byte-based estimate does not cause premature history pruning. |
| Reasoning effort | The menu for the original Qwen3.8 27B and its Q6K alias offers the server default, `none`, `low`, `medium` and `xhigh`. For Qwen4 or another compatible model, reuse the same control by listing the levels your server accepts under `options` for `reasoning_effort` in the endpoint’s `customParams.paramDefinitions`. |
| Sampling and streamed usage | OpenAI-compatible requests preserve the conversation’s `top_p`, including zero, and respect explicit `topP` overrides and parameter exclusions. With `addParams.streamUsage` enabled, a streaming request asks the provider for input and output token counts and reads them from the final usage chunk. |

### Web search and MCP tools

| Feature | Behavior |
| --- | --- |
| Use your own search provider | Set `webSearch.mcpServer` to connect the web-search control to an installed MCP server for both temporary and saved agents. LibreChat checks the agent capability, the user’s web-search permission and access to the MCP tools. |
| Search the original question | Set `webSearch.mcpFirstQuery.toolName` and `queryKey` to send the user’s wording verbatim on the first matching search in a new chat. `maxQueryChars` defaults to 2,048. If the model proposes different wording, the tool result records both queries. Follow-up searches can refine the wording. |
| Search before the first answer | With `mcpFirstQuery.presearch.enabled` and web search switched on in a new chat, LibreChat can issue a visible search call before the first model response on Chat Completions. Supply additional tool arguments through `presearch.extraArgs`. The usual executor handles filtering and cancellation. The selected preset skips this step for a standalone greeting or an explicit final request to skip search. Subagents, summaries and resumed runs keep their normal behavior. |
| Load tool schemas on demand | With deferred tools enabled, `THUNDER_DEFER_MCP_SERVERS` lists the MCP servers whose schemas can stay out of the initial prompt until needed. This and the greeting rule apply to the preset selected by `THUNDER_QWEN_PRESET` on the configured model and endpoint. Explicit per-tool settings take precedence. |

### Markdown and artifacts

| Feature | Behavior |
| --- | --- |
| Markdown preview over LAN HTTP | The browser renders Markdown directly. Saved artifacts without an outer code fence retain their headings, links and images. |
| Draft validation before the final answer | The built-in artifact prompt asks the model to run `validate_markdown_artifact` on its draft. The tool reports the line and format issue so the model can revise and recheck the draft before sending it. |
| [Answer formatting](docs/markdown-quality.md) | Set a `markdownQuality` profile for selected models and endpoints. Use `prompt` for guidance, `feedback` to review completed answers or `repair` to also fix headings and code fences. **Improve Markdown** requests a new answer on the current branch. |
| Word checks in drafts | The tool checks visible text, including titles and captions. In standard mode the model can send a revision number and a list of replacements. Repeated words and ambiguous markup require a full draft. In `feedback` and `repair` modes the tool returns artifact advice in a single pass. |

### Diagnostics, interface and deployment

| Feature | Behavior |
| --- | --- |
| Slot and token diagnostics | Set `THUNDER_LATENCY_LOG` to record request roles, slot assignments and queue times as JSON Lines. With `THUNDER_INPUT_TOKENS_URL`, sampled foreground requests also report tokens for the template, instructions, memory, tool schemas, history, tool results and latest user message. `THUNDER_LATENCY_CANARY_USER_ID` and `THUNDER_LATENCY_CANARY_FILE` let one test account compare the `optimized` and `baseline` modes or skip memory updates with `read-only-memory`. The `untrimmed` mode keeps two-slot scheduling while bypassing the preset’s automatic tool deferral and greeting rule. |
| Russian translation and accessibility | The Russian locale adds 1,694 translation keys over upstream v0.8.9. Untitled chats use the localized new-chat heading. Screen readers get localized labels for notifications, the conversation list, the sidebar resize handle and the button that closes an attached conversation. |
| Source builds and CPU embeddings | The Compose override builds the API image from this checkout. Installation verifies the version and file hashes of `@librechat/agents` 4.2.7 before applying the context changes to its CommonJS and ES module builds. An optional RAG image runs sentence-transformers with CPU PyTorch. [Compose override](compose.fork.yaml) · [CPU RAG Dockerfile](integrations/rag-cpu/Dockerfile) |

## Build and run

From a clean checkout, copy the upstream environment template and configure it for your installation. Create independent random values for the encryption, JWT and search secrets on a new installation. Preserve the existing values on upgrade. [LibreChat environment configuration](https://www.librechat.ai/docs/configuration/dotenv)

```sh
cp .env.example .env
# Configure .env, then build and start the fork.
docker compose -f docker-compose.yml -f compose.fork.yaml up -d --build api
curl -fsS http://localhost:3080/health
```

The Compose override builds the API from this checkout. To load your own YAML, mount it read-only at `/app/librechat.yaml` in your deployment's Compose override. Point the endpoints at inference servers reachable from the API container.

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
