# Strata NemoChonk `logprobs` Overlay

Patch non invasiva per abilitare `logprobs` / `top_logprobs` (OpenAI-compatible) sull'engine dedicato **NemoChonk (`strata-nemochonk`)** di [Niko1221/Strata](https://github.com/Niko1221/Strata), mantenendo intatti gli aggiornamenti ufficiali di Strata.

## Cosa modifica (`patches/ncx-logprobs.patch`)

- `engine/src/nemochonk/ncx/ncx_serve.inc`:
  - Legge `logprobs=K` e `allowed=...` dalla riga `GEN`.
  - Disattiva lo speculative decoding solo per le richieste con `logprobs` (zero overhead sulle richieste normali).
  - Emette la riga `LP <chosen_lp> <id>:<lp> ...` subito dopo `T <id>`, nel formato identico a `engine/src/program/generate.cpp`.
- `engine/src/nemochonk/ncx/ncx_batch.inc`:
  - Supporta l'emissione `LP` anche sull'admission `BGEN` (`max_tokens=1` con `--parallel > 1`).
- `terminal/serve/nemochonk_kind.py`:
  - Rimuove il rifiuto HTTP 400 su `logprobs`.
- `terminal/serve/server.py`:
  - Inoltra `logprobs=K` (e `allowed=...`) nei parametri `GEN` quando l'engine è NemoChonk.

## Come compilare in cloud (zero installazioni su Windows)

1. Vai su GitHub → **Actions** → **Build Strata NemoChonk (Windows HIP + logprobs)** → **Run workflow**.
2. Imposta:
   - `strata_tag`: il tag ufficiale installato sul tuo PC (es. `v0.2.48`).
   - `hip_arch`: `gfx1151` (Strix Halo).
3. A fine build, scarica l'artifact `strata-ncx-logprobs-<tag>-gfx1151.zip`.

## Come applicare l'overlay su Windows

1. Chiudi Strata.
2. Estrai lo zip scaricato.
3. Esegui da Prompt dei comandi:
   ```bat
   apply.bat "C:\percorso\alla\cartella\Strata"
   ```
   Lo script salva automaticamente i 3 file originali come `*.orig` e copia:
   - `strata-nemochonk.exe`
   - `serve\nemochonk_kind.py`
   - `serve\server.py`
4. Per ripristinare gli originali in qualsiasi momento:
   ```bat
   apply.bat restore "C:\percorso\alla\cartella\Strata"
   ```

## Quando esce una nuova versione di Strata

1. Aggiorna Strata normalmente dal sito ufficiale (`strata update` o nuovo `.zip`).
2. Rilancia il workflow GitHub Actions con il nuovo tag (es. `v0.2.49`).
3. Scarica il nuovo artifact e rilancia `apply.bat`.
