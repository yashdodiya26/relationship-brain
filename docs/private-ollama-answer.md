# Private Ollama Business Memory preview

The evidence-search preview remains available independently of generation. For a single authorized demo workspace, an admin can explicitly generate source-cited answers using a private Ollama instance. Generation is off by default; no external AI provider/fallback is present in application code.

## Before enabling
1. Install a local model supporting Ollama structured JSON outputs, e.g. an installed local `qwen2.5:7b`. Confirm the model runs locally.
2. Disable Ollama cloud features at the model host using `OLLAMA_NO_CLOUD=1` (restart and verify log `Ollama cloud disabled: true`). Restrict egress and do not expose Ollama publicly. See https://docs.ollama.com/faq and https://docs.ollama.com/capabilities/structured-outputs.
3. Configure the application server, not browser code:
   - BUSINESS_MEMORY_ENABLED=true
   - BUSINESS_MEMORY_OLLAMA_ENABLED=true
   - BUSINESS_MEMORY_OLLAMA_LOCAL_ONLY_CONFIRMED=true (only after step 2 is verified)
   - BUSINESS_MEMORY_OLLAMA_WORKSPACE_ID=<authorized workspace UUID>
   - BUSINESS_MEMORY_OLLAMA_MODEL=<local installed model>
   - BUSINESS_MEMORY_OLLAMA_URL=http://127.0.0.1:11434 (same machine, local server only)
4. For a separate private-network server, use an HTTPS reverse proxy bound to an RFC1918 IPv4 address, with a trusted certificate covering that IP and an authenticated bearer-token check. Set BUSINESS_MEMORY_OLLAMA_PROXY_TOKEN on the server (at least 32 chars). DNS/public endpoints, redirects, and unencrypted off-host traffic are rejected. Hosted Vercel loopback is disabled; a private network route or a future customer-side authenticated connector is required and is not implemented here.

Open /memory, enter a question and click Generate private AI answer. Only the explicit answer action can send the question and up to six bounded source excerpts to the workspace-bound model. Evidence search never sends data to the model. Server config and credentials are never returned to the browser.

## Safeguards and limitations
- Existing authenticated owner/admin scope and tenant-filtered retrieval are required.
- Request-supplied sources, model names, hostnames and credentials are not used.
- Model output is schema-constrained and independently validated. Each claim requires valid retrieved source IDs and exact verbatim supporting quotes. This verifies reference identity and quote provenance, not whether the interpretation logically follows; human review remains necessary.
- No prompt/tool execution, no HTML rendering of model content, and no automatic customer messages. Historical content is expressly untrusted. Prompt-injection resistance is not absolute.
- Inference: 20-second network/read timeout, 22 KB request cap, 32 KB response cap, six excerpts, at most five claims, no redirect/fallback. Cold start may time out.
- Per-instance single active request guard; production requires gateway-wide concurrency/rate limits and organization-specific connector routing.
- The application cannot remotely prove that Ollama itself won't forward requests. Verify cloud disabled and network isolation before setting confirmation.
- No live model, production database, or deployment has been accessed or modified.

## Verification
`node --test test/businessMemory.test.js test/privateOllama.test.js`: 14/14 focused tests passed locally using mocked database and Ollama responses. Browser JS/server route syntax checked. Live model structured output, isolated database/tenant tests, real 20-second abort behavior, connector reachability and browser E2E remain staging gates.
