# Guida per Neofiti a Token Inspector (v0.4.1)

🇬🇧 [English](guide.md) | 🇮🇹 **Italiano**

Benvenuto! Questa guida spiega **senza formule complicate** cosa stai guardando in **Token Inspector** e come usarlo per capire davvero come "pensa" un modello linguistico (LLM) sotto il cofano.

---

## 1. Come "legge" e "scrive" un LLM: i Token (`BPE` e `UTF-8`)

Un LLM non legge lettere né parole intere: spezza il testo in **token** (pezzetti di parole frequenti, detti *BPE*).

- In Token Inspector, clicca **`BPE`** sopra le continuazioni generate (`Generate A / B`) o sopra la sequenza:
  - Ogni mattoncino colorato alternato è **un singolo token**.
  - Il puntino **`·`** è uno **spazio** (quasi sempre attaccato all'inizio della parola successiva, es. `·casa`).
  - Il simbolo **`↵`** è un **a capo**.
  - Una **sottolineatura viola** indica un token **multi-byte** (lettere accentate italiane come `è`, `à`, o emoji come `😀`, che in UTF-8 occupano 2–4 byte).
- Se passi il mouse su un token, nel popover vedi la riga **`UTF-8`** (es. `C3 A8 (2B)`).

> **Perché è utile saperlo?** Spiega subito perché gli LLM faticano a contare le lettere in una parola (vedono mattoncini, non lettere) e perché aggiungere uno spazio alla fine del prompt può cambiare completamente la risposta.

---

## 2. Probabilità, `Temperature`, `Top-p` e `Min-p` (A vs B)

Ad ogni passo, il modello non "sa" una sola parola: assegna una **probabilità** a ogni possibile token successivo. La tabella a destra ti mostra i candidati migliori.

- **`Temperature`**: controlla quanto "appiattire" o "appuntire" la classifica.
  - `0` = **Greedy** (sceglie sempre e solo il 1° token: deterministico al 100%).
  - `1` = distribuzione naturale del modello.
  - `> 1` = alza le probabilità dei token meno probabili (più creativo, ma anche più facile che deragli).
- **`Top-p`**: tiene solo i primi token fino a raggiungere una certa somma di probabilità (es. `0.9` = 90%).
- **`Min-p` (confronto A vs B)**: tiene solo i token che valgono almeno una certa percentuale del 1° classificato.
  - Esempio: se il 1° token ha il `50%` e `min-p = 0.05` (5%), vengono tenuti tutti i token sopra `50% × 0.05 = 2.5%`.
  - **Perché `min-p` è così apprezzato?** Quando il modello è *sicurissimo* (1° token al 90%), taglia via la coda di allucinazioni; quando è *creativo/incerto* (tanti token al 10–15%), lascia spazio a molte scelte sensate.

### Il grafico **`Chart`** (`Lin | Log`) e **`Roll 100×`**
- Clicca **`Chart`** sopra la tabella: vedrai la curva delle probabilità con le soglie tratteggiate di **A** (indaco) e **B** (verde acqua).
  - Usa **`Log`** quando vuoi vedere bene i token di coda molto piccoli.
  - Muovi gli slider di `Temperature` e `Min-p` e guarda le soglie spostarsi dal vivo!
- Clicca **`Roll 100× A`** o **`Roll 100× B`**: simula **100 estrazioni casuali** dal cappello dei token rimasti dopo il filtro, così vedi concretamente cosa significa una probabilità (es. un token con `th 12%` uscirà circa 10–15 volte su 100).

---

## 3. Sicurezza vs Creatività: `H` (Entropia), `PPL` (Perplessità), `Surprisal` e `Heatmap`

Sopra la tabella e nelle card **A** e **B** vedi due numeri fondamentali:

- **`H` (Entropia, in bit):** misura quanta **incertezza** ha il modello in quel punto.
  - `H = 0 bit` → il modello è sicuro al 100% di una sola parola.
  - `H = 1 bit` → è indeciso 50/50 tra due scelte.
  - `H = 3 bit` → è indeciso tra circa 8 scelte.
- **`PPL` (Perplessità = $2^H$):** è il numero più intuitivo di tutti! Leggilo letteralmente come:
  > **"Quante scelte plausibili ha in testa il modello in questo preciso momento."**
  - `PPL 1.0` = pilota automatico (es. dopo *"La capitale della Francia è"*).
  - `PPL 7.5` = bivio creativo (es. l'inizio di una storia o la scelta di un nome).
  - Se vedi `H ≈` (con l'icona **`?`**), significa che stiamo stimando `H` sui top-K token visibili e c'è ancora un po' di probabilità nella coda nascosta.
- **`Surprisal` (Sorpresa, nel popover):** misura quanto è stato **sorprendente** *quel singolo token scelto* (0 bit = scontato; > 2 bit = scelta rara/creativa).

### La vista **`Heatmap`**
Clicca **`Heatmap`** sopra le continuazioni generate:
- **Verde:** il modello era in pilota automatico (grammatica, articoli, parole scontate).
- **Giallo/Ambra:** c'erano alcune alternative valide.
- **Rosso:** punto creativo o sorprendente (nomi, svolte narrative, aggettivi rari).

---

## 4. Sensibilità al contesto: modalità **`Compare`** (A/B Prompt Diff)

In alto a sinistra nella barra, clicca **`Compare`** (accanto a `Predict`):
- Inserisci due prompt simili (puoi scrivere **Prompt A**, cliccare **`Copy A → B`** e cambiare una sola parola, il tono, la lingua o aggiungere uno spazio finale).
- Clicca **`Compare Prompts`**: il modello valuta entrambi in parallelo e ti mostra:
  - **`JS divergence`** (da `0.000` = risposte identiche, a `1.000` = mondi completamente diversi).
  - La tabella ordinata per **`Δp`**: in **verde** i token che hanno guadagnato probabilità in Prompt B, in **rosso** quelli che l'hanno persa.

---

## 5. L'effetto farfalla: rami *What-if* (`⎇`)

Gli LLM sono **autoregressivi**: ogni token che scelgono diventa parte del testo su cui calcoleranno il token successivo.

- In **`Predict`**, passa il mouse su una riga della tabella (es. il 2° o 3° token candidato) e clicca l'icona **`⎇`** a destra:
  - **`Main`** resta sempre visibile in posizione 0 sopra *Assistant reply*, mentre ogni biforcazione crea **`Branch 1`**, **`Branch 2`**, …
  - Il token alternativo viene aggiunto a `Branch 1` e vedi subito come **tutta la classifica del passo successivo si trasforma**.
  - Usa **`+ 1 random`** oppure **`▶ Fill branch`** dentro la card **A** o **B** per far crescere ogni ramo token per token (fermandolo quando vuoi con **`■ Stop`**) e clicca tra **`Main`** e **`Branch 1`** per confrontare i futuri alternativi (e **`×`** per chiudere un ramo).

---

## 6. Modelli che ragionano (`Thinking`) e Fallback senza `logprobs`

I modelli moderni con ragionamento (es. Gemma 4, Qwen3/4, NemoChonk, DeepSeek-R1) producono prima un blocco interno di ragionamento e poi la risposta finale.

- **Controllo `Thinking` in `Sampling`:** scegli tra **`Default`** (comportamento nativo del server), **`On`** e **`Off`** (invia `chat_template_kwargs: { enable_thinking: false }`). Ad esempio, su Gemma 4 con prefisso vuoto, `Default` apre con il token nativo `<|channel>`, mentre **`Off`** mostra subito i token della risposta vera.
- **`Think` collassabile ed `Exclude thinking`:** nelle card di **`Generate A` / `Generate B`**, il ragionamento viene tenuto separato in un blocco chiuso **`▸ Think (N chars)`** sopra la risposta. Lasciando attiva la spunta **`Exclude thinking`**, `Max new tokens` conta solo i token della risposta finale anche se il ragionamento è lungo.
- **Campionare nel branch attivo:** clicca qualsiasi riga della tabella, premi **`+ 1 random`** nella card **A** o **B** per estrarre 1 token casuale, oppure **`▶ Fill branch`** per avanzare dal vivo token per token (vedendo tabella e grafico aggiornarsi a ogni passo, con fallback automatico in streaming sui motori senza `logprobs` o `prefill`).
- **Guidare il ragionamento con `<think>...</think>`:** sui profili con `assistant_prefill: true` puoi lasciare vuoto *Assistant reply so far* per il thinking nativo, oppure scrivere una bozza tra `<think>...</think>` (o lasciare `<think>` aperto) per guidare il ragionamento — i tag vengono tradotti automaticamente nel formato nativo del modello (es. `<|channel>thought\n` / `<channel|>` su Gemma 4).
- **Motori senza `logprobs` o senza prefill nativo:** se un engine rifiuta `logprobs`, Token Inspector mostra **`Logprobs Unavailable`** dentro la tabella dei token, disabilita `+ 1 random` e `Chart`, e lascia funzionare regolarmente **`Generate A/B`** e **`▶ Fill branch`**. Con `assistant_prefill: false`, le continuazioni usano automaticamente un *soft prefill* in memoria senza modificare il prompt visibile.

---

## 5 mini-esperimenti da provare subito (5 minuti)

1. **Pilota automatico vs Creatività:** scrivi *"La capitale dell'Italia è"* (guarda `PPL ≈ 1`) e poi *"C'era una volta un"* (guarda `PPL` esplodere e la curva in `Chart` appiattirsi).
2. **La trappola dello spazio finale:** vai in **`Compare`**, metti `Scrivi una storia su un` in A, clicca **`Copy A → B`**, aggiungi uno spazio in fondo a B e confronta!
3. **Effetto `Min-p` dal vivo:** apri **`Chart`** in modalità **`Log`**, muovi `Min-p A` da `0.05` a `0.2` e premi **`Roll 100× A`** vs **`Roll 100× B`**.
4. **Mappa di calore di un racconto:** fai **`Generate B`** su una breve storia e passa tra **`Plain` → `Heatmap` → `BPE`** per vedere dove il modello "improvvisa" (rosso) e dove va in automatico (verde).
5. **Bivio *What-if*:** su una frase aperta, clicca **`⎇`** sul 3° candidato della tabella, fai crescere **`Branch 1`** con **`▶ Fill branch`** sulla card **B** e salta tra **`Main`** e **`Branch 1`** per vedere l'effetto farfalla autoregressivo.
