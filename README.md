# claude-model-proxy

A small local proxy that exposes third-party gateway models to Claude Code. It bridges a gateway's OpenAI-style `/v1/models` response into the Anthropic model list that Claude Code understands.

## Why it exists

Claude Code only lists model IDs starting with `claude-` in its `/model` picker. Many third-party gateways (e.g. `ai.chainservice.io`) expose IDs without that prefix:

| Upstream ID | ID Claude Code needs to see |
|---|---|
| `deepseek-v4-pro` | `claude-deepseek-v4-pro` |
| `deepseek/deepseek-flash` | `claude-deepseek/deepseek-flash` |
| `glm-5.3` | `claude-glm-5.3` |

This proxy sits in between and automatically adds the prefix on responses and strips it from requests. Everything else is passed through untouched.

## How it works

```
Claude Code
    │  ANTHROPIC_BASE_URL=http://127.0.0.1:8899
    │  Authorization: Bearer <your token>   ← auth passthrough; the proxy stores no keys
    ▼
claude-model-proxy (localhost:8899)
    │  GET  /v1/models   → add "claude-" prefix to every id, convert to Anthropic format
    │  POST /v1/messages → strip "claude-" prefix, restore the real upstream model id
    ▼
Upstream gateway (OpenAI / Anthropic-compatible API)
```

Details:

- `GET /v1/models`: buffers the upstream JSON, prefixes both `id` and `display_name` with `claude-`, and fills in Anthropic fields such as `type` and `created_at`.
- Other methods (e.g. `POST /v1/messages`): parses the `model` field in the request body, strips the `claude-` prefix, and forwards the request; non-JSON bodies are passed through as-is.
- Headers: forwarded as-is except hop-by-hop headers. If the client sends `Authorization`, it is used directly; if it only sends `x-api-key` (the Anthropic SDK default), it is converted to a `Bearer` token.

## Quick start

Run from the project root (all paths are relative):

```bash
# Foreground start with the gateway URL
UPSTREAM_URL=https://ai.chainservice.io node proxy.js

# Or positional arguments: port, upstream
node proxy.js 8899 https://ai.chainservice.io
```

A successful startup prints:

```
Model proxy listening on http://127.0.0.1:8899
Upstream: https://ai.chainservice.io
```

Then configure `~/.claude/settings.json`:

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "http://127.0.0.1:8899",
    "ANTHROPIC_AUTH_TOKEN": "sk-your-gateway-key",
    "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY": "1"
  }
}
```

Restart Claude Code and the `claude-` prefixed gateway models appear in the `/model` menu.

## Configuration

| Setting | Priority | Default | Description |
|---|---|---|---|
| Port | `argv[2]` > env `PROXY_PORT` > default | `8899` | Local listening port |
| Upstream | `argv[3]` > env `UPSTREAM_URL` | none (required) | Prints usage and exits with code 1 if missing |

The proxy itself **stores no credentials**; authentication is passed through from the client. Keys should live only in `~/.claude/settings.json`.

## Running in the background

From the project root:

```bash
UPSTREAM_URL=https://ai.chainservice.io ./start.sh
```

`start.sh` changes to its own directory before starting `proxy.js`, so it works when invoked from anywhere. If startup fails, it prints the log contents and exits with a non-zero code.

View the log:

```bash
tail -f /tmp/claude-model-proxy.log
```

The proxy logs each request's method and path, every model prefix transformation, and the transformed model list for `/v1/models`.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `/v1/messages` returns 401 | Missing or invalid Authorization header | Check that `ANTHROPIC_AUTH_TOKEN` is valid |
| No models in `/model` | Model discovery disabled, or proxy not running | Ensure `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1` and check `lsof -iTCP:8899` |
| `/v1/models` times out | Upstream model endpoint is slow | First discovery can take a few seconds; retry or raise the client timeout |
| Exits immediately on start | No upstream URL given | Set `UPSTREAM_URL` or pass it as a positional argument |
| `proxy error` | Upstream unreachable / TLS issue | Check network connectivity; `proxy.js` connects with `rejectUnauthorized: false` |

## Security notes

- Never hardcode API keys in source code. This proxy uses auth passthrough instead.
- If a key was ever stored in plaintext in the source, revoke it at the gateway console and issue a new one.
- The proxy listens on `127.0.0.1` only and is not exposed to the local network.
