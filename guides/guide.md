# Beginner's Guide to Token Inspector (v0.4.1)

🇬🇧 **English** | 🇮🇹 [Italiano](guide.it.md)

Welcome! This guide explains **without heavy math** what you are seeing inside **Token Inspector** and how to use it to understand how a modern Large Language Model (LLM) actually works under the hood.

---

## 1. How an LLM "Reads" and "Writes": Tokens (`BPE` & `UTF-8`)

An LLM does not read individual letters or whole words: it splits text into **tokens** (frequent chunks of characters called *BPE* — Byte Pair Encoding).

- In Token Inspector, click **`BPE`** above the generated continuations (`Generate A / B`) or above the generated sequence:
  - Each alternating colored pill is **one single token**.
  - The middle dot **`·`** is a **space** (almost always attached to the start of the next word, e.g. `·house`).
  - The symbol **`↵`** is a **newline**.
  - A **purple underline** marks a **multi-byte** token (accented letters like `è`, `é`, or emojis like `😀`, which take 2–4 bytes in UTF-8).
- Hover over any token to see its **`UTF-8`** hex bytes in the popover (e.g. `C3 A8 (2B)`).

> **Why does this matter?** It immediately shows why LLMs struggle to count letters in a word (they see chunks, not letters) and why a trailing space at the end of your prompt can change the entire prediction.

---

## 2. Probabilities, `Temperature`, `Top-p`, and `Min-p` (A vs B)

At every step, the model does not know just one answer: it assigns a **probability** to every possible next token. The table on the right shows the top candidates.

- **`Temperature`**: controls how sharp or flat the probability ranking is.
  - `0` = **Greedy** (always picks the #1 token: 100% deterministic).
  - `1` = the model's natural distribution.
  - `> 1` = boosts lower-probability tokens (more creative, but also easier to derail).
- **`Top-p` (Nucleus)**: keeps only the top tokens whose cumulative probability reaches `p` (e.g. `0.9` = 90%).
- **`Min-p` (A vs B comparison)**: keeps only tokens whose probability is at least a fraction of the #1 leader.
  - Example: if #1 has `50%` and `min-p = 0.05` (5%), every token above `50% × 0.05 = 2.5%` is kept.
  - **Why is `min-p` so effective?** When the model is *confident* (#1 is 90%), it cuts off the hallucination tail; when the model is *creative/uncertain* (many tokens around 10–15%), it leaves room for sensible variety.

### The **`Chart`** (`Lin | Log`) and **`Roll 100×`**
- Click **`Chart`** above the table to open a compact SVG probability curve with dashed cutoff lines for **A** (indigo) and **B** (teal).
  - Switch to **`Log`** scale to inspect the small-probability tail clearly.
  - Drag the `Temperature` and `Min-p` sliders and watch the cutoffs move live!
- Click **`Roll 100× A`** or **`Roll 100× B`**: simulates **100 random draws** from the filtered distribution so you can feel what probability means in practice (e.g. a token with `th 12%` shows up roughly 10–15 times out of 100).

---

## 3. Confidence vs Creativity: `H` (Entropy), `PPL` (Perplexity), `Surprisal` & `Heatmap`

Above the table and inside the **A** and **B** cards you will see two key numbers:

- **`H` (Shannon Entropy, in bits):** measures how **uncertain** the model is at this step.
  - `H = 0 bit` → 100% sure of a single token.
  - `H = 1 bit` → 50/50 split between two choices.
  - `H = 3 bit` → roughly 8 plausible choices.
- **`PPL` (Perplexity = $2^H$):** the most intuitive number of all — read it literally as:
  > **"How many plausible choices the model has in mind right now."**
  - `PPL 1.0` = autopilot (e.g. after *"The capital of France is"*).
  - `PPL 7.5` = creative fork (e.g. starting a story or picking a character's name).
  - If you see `H ≈` (with the **`?`** icon), entropy is a lower bound computed over the visible top-K tokens because some probability mass remains in the tail.
- **`Surprisal` (in the hover popover):** measures how **surprising** *that specific chosen token* was (0 bit = expected; > 2 bit = rare/creative choice).

### The **`Heatmap`** View
Click **`Heatmap`** above generated continuations or sequences:
- **Green:** autopilot (grammar, articles, obvious continuations).
- **Amber/Yellow:** a few plausible alternatives existed.
- **Red:** creative or surprising choice (names, plot twists, rare words).

---

## 4. Context Sensitivity: **`Compare`** Mode (A/B Prompt Diff)

In the top-left bar, click **`Compare`** (next to `Predict`):
- Enter two similar prompts (type **Prompt A**, click **`Copy A → B`**, then change a single word, tone, language, or add a trailing space).
- Click **`Compare Prompts`**: both prompts are inspected in parallel and you get:
  - **`JS divergence`** (`0.000` = identical distributions, `1.000` = completely different worlds).
  - A unified table sorted by **`Δp`**: **green** for tokens that gained probability in Prompt B, **red** for tokens that lost probability.

---

## 5. The Butterfly Effect: *What-If* Branching (`⎇`)

LLMs are **autoregressive**: every token they pick becomes part of the context used to predict the next token.

- In **`Predict`**, hover over any row in the token table (e.g. the 2nd or 3rd candidate) and click the **`⎇`** icon on the right:
  - **`Main`** is always anchored at index 0 above *Assistant reply*, and each fork adds **`Branch 1`**, **`Branch 2`**, …
  - The alternative token is appended to `Branch 1` and the next-token table immediately recalculates.
  - Use **`+ 1 random`** or **`▶ Fill branch`** directly inside card **A** or card **B** to grow each branch token-by-token (stopping anytime with **`■ Stop`**), and click between **`Main`** and **`Branch 1`** to compare how a single different word transforms the sentence (click **`×`** to close a branch).

---

## 6. Reasoning Models (`Thinking` Control) & No-Logprobs Fallback

Modern reasoning models (e.g. Gemma 4, Qwen3/4, NemoChonk, DeepSeek-R1) generate an internal reasoning block before writing the final answer.

- **Control `Thinking` directly from `Sampling`:** choose **`Default`** (server default), **`On`**, or **`Off`** (sends `chat_template_kwargs: { enable_thinking: false }`). For example, on Gemma 4 with an empty reply prefix, `Default` starts with its native `<|channel>` thinking token, while switching to **`Off`** jumps straight to the answer tokens.
- **Collapsible `Think` & `Exclude thinking`:** inside **`Generate A` / `Generate B`**, reasoning tokens are kept inside a collapsed **`▸ Think (N chars)`** block separate from the final answer. Keep **`Exclude thinking`** checked so `Max new tokens` counts only answer tokens even when the model thinks at length.
- **Sampling into the active branch:** click any candidate row in the table, click **`+ 1 random`** inside card **A** or **B** for a single weighted draw, or click **`▶ Fill branch`** to step live token-by-token (watching the table and chart update at every token, with automatic streaming fallback on engines without `logprobs` or `prefill`).
- **Thought steering with `<think>...</think>`:** on profiles with `assistant_prefill: true`, you can leave *Assistant reply so far* empty for native thinking, or wrap a draft thought in `<think>...</think>` (or leave `<think>` open) to steer the model's reasoning — tags are automatically mapped to model-native tokens (such as Gemma 4 `<|channel>thought\n` / `<channel|>`).
- **Engines without `logprobs` or native prefill:** if a server rejects `logprobs`, Token Inspector displays a **`Logprobs Unavailable`** banner inside the token table, cleanly disables `+ 1 random` and `Chart`, and keeps **`Generate A/B`** and **`▶ Fill branch`** working normally. When `assistant_prefill: false` is set on a profile, continuations automatically use in-memory soft prefill without touching your prompt.

---

## 5 Quick Experiments to Try (5 Minutes)

1. **Autopilot vs Creativity:** try *"The capital of Italy is"* (`PPL ≈ 1`) vs *"Once upon a time there was a"* (`PPL` jumps and the `Chart` curve flattens).
2. **The Trailing Space Trap:** switch to **`Compare`**, type `Write a story about a` in Prompt A, click **`Copy A → B`**, add one trailing space to Prompt B, and compare!
3. **Live `Min-p` Effect:** open **`Chart`** in **`Log`** mode, move `Min-p A` from `0.05` to `0.2`, and click **`Roll 100× A`** vs **`Roll 100× B`**.
4. **Story Heatmap & Token Boundaries:** click **`Generate B`** on a short story and flip **`Plain` → `Heatmap` → `BPE`** to see where the model improvises (red) vs cruises on grammar (green).
5. **What-If Fork:** on an open-ended sentence, click **`⎇`** on the 3rd candidate in the table, grow **`Branch 1`** with **`▶ Fill branch`** on card **B**, and jump back and forth between **`Main`** and **`Branch 1`**.
