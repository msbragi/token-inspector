# Token Inspector / Predict

🇬🇧 [English](README.md) | 🇮🇹 **Italiano**

Applicazione web leggera e senza dipendenze esterne per ispezionare la distribuzione di probabilità del prossimo token e confrontare **`min-p` (A vs B)** a parità di **`Temperature`** e **`Top-p`** su **llama.cpp**, **vLLM**, **Strata** o qualsiasi server di inferenza **OpenAI-compatibile**.

Ispirato a **DwarfStar / Predict** di **Salvatore Sanfilippo** (**antirez**) — qui il suo video di presentazione originale: [https://www.youtube.com/watch?v=vWOQFvroB1I&t=61s](https://www.youtube.com/watch?v=vWOQFvroB1I&t=61s).

> Nuovo a token, entropia, perplessità o `min-p`? Leggi la **[Guida per Neofiti](guides/guide.it.md)** (disponibile anche in [Inglese](guides/guide.md)) con spiegazioni semplici e 5 mini-esperimenti pronti in 5 minuti.

## Funzionalità

- **Singolo binario standalone (Go 1.24 stdlib):** incorpora l'intero frontend tramite `//go:embed` e include un reverse proxy SSE trasparente (`/api/proxy`) per evitare problemi di CORS e Mixed Content con server remoti o su VPN.
- **Confronto istantaneo lato client:** recupera una sola volta i `top_logprobs` di base (`T = 1.0`) e ricalcola `Temperature`, `Top-p`, `Min-p A` e `Min-p B` in tempo reale senza chiamate di rete aggiuntive, segnalando esplicitamente quando la finestra top-K è troncata (`top-p > cov` / `≈ slice`) o `T > 1` amplifica la coda non osservata.
- **Tour guidato interattivo (`▶ Tour`, EN/IT):** demo integrata pilotata da file JSON esterni (`web/static/tours/demo-en.json`, `demo-it.json`) con cursore virtuale animato, highlight, sidebar FIFO a bolle, controlli pausa/avanti/velocità e protezione automatica di `localStorage` per non alterare la tua sessione.
- **Entropia (`H`), Perplessità (`PPL`), Surprisal e viste `Heatmap` / `BPE`:** mostra entropia di Shannon e perplessità (`2^H`) inline per `Base`, `After A` e `After B` (con icona `?` e tooltip sul *top-K lower bound*), byte UTF-8 in hex e surprisal nel popover, più un toggle a 3 vie `Plain | Heatmap | BPE` su continuazioni e sequenze generate.
- **Curva di distribuzione live (`Chart`) e Monte Carlo `Roll 100×`:** grafico SVG puro collassabile sopra la tabella con scala `Lin | Log`, soglie di cutoff A/B in tempo reale e simulatore da 100 estrazioni per confrontare frequenze empiriche vs teoriche.
- **A/B Prompt Diff (modalità `Predict | Compare`):** selettore nella topbar per confrontare due prompt in parallelo (preservando gli spazi esatti per testare la *trailing space trap*), con divergenza di Jensen-Shannon e tabella ordinata per `Δp`.
- **What-If Branching leggero (`⎇`):** crea rami alternativi da qualsiasi token candidato in tabella con **`Main`** sempre visibile sopra la risposta e rami numerati **`Branch 1`**, **`Branch 2`**, …, espandibili direttamente con **`+ 1 random`** o **`▶ Fill branch`** dalla card A o B.
- **Ispettore Reasoning (`<think>`), Thought Steering e controlli `Thinking`:** riconosce automaticamente `reasoning_content` e blocchi `<think>...</think>` (separando il ragionamento in un blocco collassabile `Think` anche nelle card di `Generate A/B`), offre il selettore **`Thinking` (`Default | On | Off`)** in `Sampling`, l'opzione **`Exclude thinking`** per contare `Max new tokens` sui soli token di risposta, e il supporto a `<think>...</think>` nel prefill tradotto automaticamente nei tag nativi del modello (es. `<|channel>thought\n...<channel|>` su Gemma 4).
- **Fallback pulito senza `logprobs` e senza prefill nativo:** se un engine rifiuta `logprobs` (es. `NemoChonk-Nano-95B-A7B` su Strata), mostra il badge **`Logprobs Unavailable`** dentro la tabella dei token, disabilita in modo pulito i controlli basati sulle probabilità e lascia funzionare **`Generate A/B`** e **`▶ Fill branch`** senza `logprobs`. Con `assistant_prefill: false` sul profilo, usa automaticamente un *soft prefill* in memoria con deduplicazione dell'eco.
- **Tabella probabilità in stile DwarfStar, campionamento A/B sui branch e continuazioni in streaming:** barre di probabilità grezza/relativa, `After A` / `After B`, divisori tratteggiati di cutoff, **`+ 1 random`** e **`▶ Fill branch`** dal vivo token per token su entrambe le card A e B, ricerca/filtri (`All`, `Kept by A`, `Kept by B`, `Diff B − A`), `Load more` (fino a `top_logprobs = 100`) e `Generate A` / `Generate B` paralleli con evidenziazione dei token sotto la soglia A.
- **Profili multi-engine JSONC (`config.json`):** supporta commenti `//` e `/* */`, salvataggio automatico di `active_profile`, assistant prefill nativo (`llama.cpp` / `vLLM`) e modalità fallback **Generate & Inspect** a singolo passaggio per i motori il cui chat template chiude il turno assistant (es. `Strata`).

## Avvio Rapido

### 1. Download o Compilazione ed Esecuzione (Binario Standalone)

Scarica un binario precompilato per Linux, macOS o Windows dalla pagina [GitHub Releases](https://github.com/msbragi/token-inspector/releases), oppure compila dai sorgenti:

```bash
go build -o bin/token-inspector ./cmd/token-inspector
./bin/token-inspector
```

Apri **http://localhost:8090** nel browser.

### 2. Configurazione opzionale (`config.json`)

Il binario funziona subito con i valori predefiniti integrati. Per personalizzare i profili dei server, copia il file di esempio commentato:

```bash
cp config.example.json config.json
```

Modifica `config.json` (formato JSONC con supporto a commenti `//` e `/* */`; `config.json` è ignorato da Git):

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

> **Nota sull'ordine dei sampler in `llama.cpp`:** di default, `llama.cpp` applica `top_k` e `min_p` *prima* di `temperature`. Passare `"top_k": 0` e `"samplers": ["temperature", "top_p", "min_p"]` in `extra_body` allinea 1:1 la generazione con la tabella delle probabilità.

### 3. Flag CLI e Modalità Sviluppo

```bash
# Indirizzo di ascolto e file di configurazione personalizzati
./bin/token-inspector -addr 127.0.0.1:8090 -config ./config.json

# Modalità sviluppo (serve ./web/static da disco senza ricompilare)
go run ./cmd/token-inspector -dev
```

### 4. Cross-Compilazione

```bash
GOOS=windows GOARCH=amd64 go build -o bin/token-inspector.exe ./cmd/token-inspector
GOOS=darwin  GOARCH=arm64 go build -o bin/token-inspector-mac ./cmd/token-inspector
GOOS=linux   GOARCH=amd64 go build -o bin/token-inspector-linux ./cmd/token-inspector
```

## Struttura del Progetto

```text
.
├── cmd/token-inspector/main.go     # Entrypoint CLI (-addr, -dev, -config)
├── internal/
│   ├── config/                     # Loader JSONC e persistenza active_profile
│   └── server/                     # Server file statici (no-store + cache-busting) e proxy SSE
├── web/
│   ├── embed.go                    # //go:embed all:static
│   └── static/                     # HTML5, CSS3, Vanilla JS ES Modules
│       ├── index.html
│       ├── style.css
│       └── js/
│           ├── sampling.js         # Matematica pura per temperature, top-p, min-p, entropia, UTF-8
│           ├── chart.js            # Curva SVG di distribuzione e simulatore Monte Carlo
│           ├── diff.js             # A/B Prompt Diff e divergenza di Jensen-Shannon
│           ├── reasoning.js        # Parser <think> / reasoning_content e prefill troncato
│           ├── api.js              # Client OpenAI-compatibile e parser SSE
│           ├── state.js            # Stato, branching e persistenza sessionStorage
│           └── ui.js               # Cablaggio UI interattiva
├── guides/                         # Guide utente (EN / IT)
├── tests/                          # Unit test Node.js per i moduli frontend
└── config.example.json             # Template JSONC commentato dei profili
```

## Workflow di Sviluppo

Questo progetto è stato realizzato utilizzando il sistema [hybrid-ai-workflow](https://github.com/msbragi/hybrid-ai-workflow) per la stesura iniziale e la realizzazione, mentre le successive fasi di rifinitura sono state effettuate dall'agente di coding di frontiera.

## Verifica e Test

```bash
# Backend (Go 1.24 stdlib)
go vet ./... && go test -v ./...

# Frontend (test runner integrato in Node 18.19+)
npm test
```

## Licenza

Questo progetto è rilasciato sotto [Licenza MIT](LICENSE).
