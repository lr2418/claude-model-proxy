#!/usr/bin/env node
/**
 * Local proxy that converts a gateway's OpenAI-style /v1/models response
 * into the Anthropic format expected by Claude Code.
 *
 * Usage: node proxy.js [port] [upstream]
 *   port:     argv[2] > env PROXY_PORT > default 8899
 *   upstream: argv[3] > env UPSTREAM_URL > exits with an error if missing
 *
 * Model ID mapping:
 *   upstream → proxy: adds the "claude-" prefix (required by Claude Code's
 *                     gateway model discovery filter)
 *   proxy → upstream: strips the "claude-" prefix to restore the real model ID
 */

const http = require("http");
const https = require("https");
const { URL } = require("url");

const PORT = parseInt(process.argv[2] || process.env.PROXY_PORT || "8899", 10);
const UPSTREAM = process.argv[3] || process.env.UPSTREAM_URL;

if (!UPSTREAM) {
  console.error(
    "Missing upstream URL.\n" +
      "Usage: node proxy.js [port] [upstream]\n" +
      "   or: UPSTREAM_URL=https://your-gateway.example.com node proxy.js"
  );
  process.exit(1);
}

const CLAUDE_PREFIX = "claude-";

function addClaudePrefix(id) {
  return CLAUDE_PREFIX + id;
}

function stripClaudePrefix(id) {
  if (typeof id === "string" && id.startsWith(CLAUDE_PREFIX)) {
    return id.slice(CLAUDE_PREFIX.length);
  }
  return id;
}

const server = http.createServer((req, res) => {
  const upstreamUrl = new URL(req.url, UPSTREAM);
  const isModelsEndpoint = req.method === "GET" && upstreamUrl.pathname === "/v1/models";

  // Log every incoming request
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);

  // Copy client headers, dropping hop-by-hop and interfering fields
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const lower = k.toLowerCase();
    if (
      lower === "proxy-connection" ||
      lower === "transfer-encoding" ||
      lower === "host" ||
      lower === "content-length" // rewritten below because the body may be transformed
    )
      continue;
    headers[k] = v;
  }
  headers["host"] = upstreamUrl.hostname;
  // Auth passthrough: use the client's own Authorization header (Claude Code's
  // ANTHROPIC_AUTH_TOKEN). If the client only sent x-api-key (Anthropic SDK
  // default), convert it to a Bearer token.
  if (!headers["authorization"] && headers["x-api-key"]) {
    headers["authorization"] = `Bearer ${headers["x-api-key"]}`;
  }

  const options = {
    hostname: upstreamUrl.hostname,
    port: upstreamUrl.port || 443,
    path: upstreamUrl.pathname + upstreamUrl.search,
    method: req.method,
    headers,
    rejectUnauthorized: false,
  };

  const upstreamReq = https.request(options, (upstreamRes) => {
    if (isModelsEndpoint && upstreamRes.statusCode === 200) {
      // Buffer the body, transform the format, and add the claude- prefix to model ids
      let body = "";
      upstreamRes.on("data", (chunk) => (body += chunk.toString()));
      upstreamRes.on("end", () => {
        try {
          const data = JSON.parse(body);
          const models = data.data || [];

          // Inject the fields required by the Anthropic format and prefix model ids
          const transformed = {
            data: models.map((m) => ({
              id: addClaudePrefix(m.id),
              type: "model",
              display_name: m.display_name ? addClaudePrefix(m.display_name) : addClaudePrefix(m.id),
              created_at: m.created_at || "2024-01-01T00:00:00Z",
            })),
            has_more: false,
            first_id: models.length > 0 ? addClaudePrefix(models[0].id) : null,
            last_id: models.length > 0 ? addClaudePrefix(models[models.length - 1].id) : null,
          };

          const json = JSON.stringify(transformed);
          res.writeHead(200, {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(json),
          });
          res.end(json);
          console.log(
            `[transform] GET /v1/models → ${models.length} models: ${transformed.data.map((m) => m.id).join(", ")}`
          );
        } catch (e) {
          console.error("[transform] parse error:", e.message);
          res.writeHead(502);
          res.end("Proxy: failed to parse upstream /v1/models response");
        }
      });
    } else {
      // Pass through unchanged
      res.writeHead(upstreamRes.statusCode, upstreamRes.headers);
      upstreamRes.pipe(res);
    }
  });

  upstreamReq.on("error", (e) => {
    console.error("[proxy] upstream error:", e.message);
    res.writeHead(502);
    res.end(`Proxy error: ${e.message}`);
  });

  // Buffer and transform the request body: strip the claude- prefix to restore the real model ID
  if (req.method !== "GET" && req.method !== "HEAD") {
    let reqBody = "";
    req.on("data", (chunk) => (reqBody += chunk.toString()));
    req.on("end", () => {
      try {
        const parsed = JSON.parse(reqBody);
        if (parsed.model && typeof parsed.model === "string") {
          const original = parsed.model;
          parsed.model = stripClaudePrefix(parsed.model);
          if (original !== parsed.model) {
            console.log(`[req-transform] model: "${original}" → "${parsed.model}"`);
          }
        }
        const transformed = JSON.stringify(parsed);
        upstreamReq.setHeader("content-length", Buffer.byteLength(transformed));
        upstreamReq.write(transformed);
      } catch (e) {
        // Non-JSON body: forward as-is
        upstreamReq.setHeader("content-length", Buffer.byteLength(reqBody));
        upstreamReq.write(reqBody);
      }
      upstreamReq.end();
    });
  } else {
    upstreamReq.end();
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Model proxy listening on http://127.0.0.1:${PORT}`);
  console.log(`Upstream: ${UPSTREAM}`);
  console.log(`Transform: /v1/models (OpenAI → Anthropic format, claude- prefix added)`);
  console.log(`Model mapping: claude- prefix ↔ stripped for upstream`);
  console.log("");
  console.log(`Set ANTHROPIC_BASE_URL=http://127.0.0.1:${PORT} in Claude Code settings`);
});
