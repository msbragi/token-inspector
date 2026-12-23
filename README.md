# Token Inspector / Predict

🇬🇧 **English** | 🇮🇹 [Italiano](README.it.md)

Lightweight, zero-dependency web app to inspect next-token probability distributions and compare **`min-p` (A vs B)** under shared **`Temperature`** and **`Top-p`** against **llama.cpp**, **vLLM**, **Strata**, or any **OpenAI-compatible** inference server.

Inspired by **Salvatore Sanfilippo**'s (**antirez**) **DwarfStar / Predict** — see his original video walkthrough: [https://www.youtube.com/watch?v=vWOQFvroB1I&t=61s](https://www.youtube.com/watch?v=vWOQFvroB1I&t=61s).

## Features

- **Single standalone binary (Go 1.24 stdlib):** embeds the entire frontend via `//go:embed` and includes a transparent SSE reverse proxy (`/api/proxy`) to avoid CORS and Mixed Content issues with remote/VPN servers.
- **Instant client-side sampling comparison:** fetches base (`T = 1.0`) `top_logprobs` once and recalculates `Temperature`, `Top-p`, `Min-p A`, and `Min-p B` in real time with zero extra network calls.
- **DwarfStar-style probability table:** raw probability bars, relative probability (`p / p_max`), renormalized `After A` / `After B`, inline dashed `A cutoff` / `B cutoff` dividers, search/filter (`All`, `Kept by A`, `Kept by B`, `Diff B − A`), `Load more` (up to `top_logprobs = 100` on engines that support it), and click-any-token to append.
- **Parallel streaming continuations (`Generate A` / `Generate B`):** highlights tokens chosen **below A's cutoff** in green with a live counter and hover popover showing rank, probability, relative %, `After A`, and `After B`.
- **Multi-engine JSONC profiles (`config.json`):** supports `//` and `/* */` comments, automatic persistence of `active_profile`, true assistant prefill (`llama.cpp` / `vLLM`), and single-pass **Generate & Inspect** fallback for engines whose chat template closes assistant turns (e.g. `Strata`).

## Quick Start

### 1. Download or Build & Run (Standalone Binary)

Download a prebuilt binary for Linux, macOS, or Windows from the [GitHub Releases](https://github.com/msbragi/token-inspector/releases) page, or build from source:

```bash
go build -o bin/token-inspector ./cmd/token-inspector
./bin/token-inspector
```

Open **http://localhost:8090** in your browser.

### 2. Optional Configuration (`config.json`)

The binary works out of the box with built-in defaults. To customize server profiles, copy the commented example file:

```bash
cp config.example.json config.json
```

Edit `config.json` (JSONC with `//` and `/* */` comments supported; `config.json` is gitignored):

```jsonc
{
  "active_profile": "llamacpp-local",
  "defaults": {
    "top_logprobs": 20,
    "temperature": 1.0,
    "min_p_a": 0.05,
    "min_p_b": 0.005,
    "continuations": 4,
    "max_new_tokens": 64
  },
  "profiles": {
    "llamacpp-local": {
      "label": "llama.cpp (Local)",
      "base_url": "http://127.0.0.1:8080/v1",
      "default_model": "",
      "use_proxy": true,
      "assistant_prefill": true,
      "raw_completions": true,
      "extra_body": {
        "continue_final_message": true,
        "add_generation_prompt": false,
        "top_k": 0,
        "samplers": ["temperature", "top_p", "min_p"]
      }
    }
  }
}
```

> **Note on `llama.cpp` sampler order:** by default, `llama.cpp` runs `top_k` and `min_p` *before* `temperature`. Passing `"top_k": 0` and `"samplers": ["temperature", "top_p", "min_p"]` in `extra_body` aligns generation 1:1 with the probability table.

### 3. CLI Flags & Development Mode

```bash
# Custom listen address and config path
./bin/token-inspector -addr 127.0.0.1:8090 -config ./config.json

# Development mode (serves ./web/static from disk without rebuilding)
go run ./cmd/token-inspector -dev
```

### 4. Cross-Compilation

```bash
GOOS=windows GOARCH=amd64 go build -o bin/token-inspector.exe ./cmd/token-inspector
GOOS=darwin  GOARCH=arm64 go build -o bin/token-inspector-mac ./cmd/token-inspector
GOOS=linux   GOARCH=amd64 go build -o bin/token-inspector-linux ./cmd/token-inspector
```

## Project Structure

```text
.
├── cmd/token-inspector/main.go     # CLI entrypoint (-addr, -dev, -config)
├── internal/
│   ├── config/                     # JSONC config loader & active_profile persister
│   └── server/                     # Static file server (no-store + cache-busting) & SSE proxy
├── web/
│   ├── embed.go                    # //go:embed all:static
│   └── static/                     # HTML5, CSS3, Vanilla JS ES Modules
│       ├── index.html
│       ├── style.css
│       └── js/
│           ├── sampling.js         # Pure temperature, top-p, min-p A/B math
│           ├── api.js              # OpenAI-compatible client & SSE parser
│           ├── state.js            # State helpers & localStorage persistence
│           └── ui.js               # Interactive UI wiring
├── tests/                          # Node.js unit tests for frontend modules
└── config.example.json             # Commented JSONC profile template
```

## Development Workflow

This project was built using the [hybrid-ai-workflow](https://github.com/msbragi/hybrid-ai-workflow) system for the initial drafting and implementation, while subsequent refinement and polishing phases were carried out by a frontier coding agent.

## Verification & Tests

```bash
# Backend (Go 1.24 stdlib)
go vet ./... && go test -v ./...

# Frontend (Node 18.19+ built-in test runner)
npm test
```

## License

This project is licensed under the [MIT License](LICENSE).
