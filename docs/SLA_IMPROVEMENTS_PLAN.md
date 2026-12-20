# Plano de Implementação Científica (SLA) — FluentIA

Este documento registra o plano técnico e pedagógico para evoluir o **FluentIA** com base em evidências de **Aquisição de Segunda Língua (SLA)** e **Ciência Cognitiva**.
Todos os 7 itens aprovados foram implementados e validados. Caso outra IA assuma o projeto futuramente, cada seção abaixo documenta exatamente onde e como cada funcionalidade foi construída.

---

## Escopo Implementado
1. **Pushed Output & Self-Repair (Merrill Swain)**
2. **Noticing Visual Silencioso (Richard Schmidt)**
3. **Fluency Development — Drill 4/3/2 (`120s → 90s → 60s`) (Paul Nation)**
4. **Flashcards com Interleaving Contrastivo (Robert Bjork)** *(sem resposta por voz/IA para economizar tokens)*
5. **Shadowing Suprassegmental `0.85x` e `1.0x` nas Frases Corrigidas (Derwing & Munro)**
6. **Tríade CAF: Complexity, Accuracy, Fluency** *(no SQLite, avaliação e UI)*
7. **Camada de Pragmática & Registro** *(na avaliação pós-aula e relatório)*

---

## Checklist & Registro de Implementação

### 1. Pushed Output & Self-Repair (Swain)
- **Status:** `[x] Implementado`
- **Arquivos modificados:** `src/lib/lesson-prompt.js`
- **Como foi implementado:**
  - Em `lessonPrompt()`, nos modos `preply_tutor` e `immergo_immersive`, foi adicionada a regra de **Graduated Elicitation (Swain's Pushed Output)**: para erros fora do foco, o tutor mantém *recasting* natural; para desvios no *Target Grammar Focus* ou nas *Recurring Weak Areas*, o tutor faz 1 pergunta de elicitação gentil (ex.: *"Wait — did that happen yesterday or every day?"* / *"Try starting with 'I have been...'"*) dando oportunidade de *self-repair* antes de modelar a frase correta, preservando o baixo Filtro Afetivo.

---

### 2. Noticing Visual Silencioso (Schmidt)
- **Status:** `[x] Implementado`
- **Arquivos modificados:** `src/lib/lesson-prompt.js`, `src/components/live-transcript.js`, `src/components/view-chat.js`
- **Como foi implementado:**
  - Criada `noticingTool(onNoticing)` (`report_noticing` via `FunctionCallDefinition`) em `src/lib/lesson-prompt.js` com os parâmetros `{ said, natural, rule_hint }`, instruindo o tutor a chamá-la silenciosamente quando detectar erros claros/recorrentes sem interromper a fala.
  - Em `src/components/live-transcript.js`, implementado `addNoticingPill({ said, natural, rule_hint })` com estilização no Shadow DOM para exibir uma pílula discreta inline (`Você disse → Forma natural` + dica curta).
  - Em `src/components/view-chat.js`, a tool `report_noticing` é registrada na sessão ao vivo (desativada no modo `fluency_drill`) e responde silenciosamente `{ status: "shown" }` ao Gemini Live sem interromper o áudio.

---

### 3. Modo Fluency Development — Drill 4/3/2 (`2 min → 90s → 60s`) (Paul Nation)
- **Status:** `[x] Implementado`
- **Arquivos modificados:** `src/lib/practice.js`, `src/components/view-missions.js`, `src/components/view-chat.js`, `src/components/view-chat.css`, `src/lib/lesson-prompt.js`
- **Como foi implementado:**
  - Adicionada `fluencyDrillLesson(level, topic)` (`mode: 'fluency_drill'`) em `src/lib/practice.js`.
  - Adicionado botão/atalho **"Fluency Drill (2m → 90s → 60s)"** em `src/components/view-missions.js` na seção `Conversação livre`.
  - Em `src/components/view-chat.js` e `src/components/view-chat.css`, quando `mission.mode === 'fluency_drill'`, é exibida uma barra de 3 rodadas com contagem regressiva (`Rodada 1 · 2:00`, `Rodada 2 · 1:30`, `Rodada 3 · 1:00`) e botão `"Próxima rodada"`.
  - Em `lessonPrompt()`, o modo `fluency_drill` instrui o tutor a não fazer correções gramaticais durante as falas, apenas encorajar a recontagem mais rápida entre rodadas e focar a avaliação final em ritmo e fluência.

---

### 4. Flashcards com Interleaving Contrastivo (Bjork) — *Sem voz/IA*
- **Status:** `[x] Implementado`
- **Arquivos modificados:** `server/db.py`
- **Como foi implementado:**
  - Em `server/db.py`, criado o helper determinístico `_interleave_cards(cards)` e integrado em `get_due_flashcards()` após a busca ordenada por `next_review_at ASC, interval_days ASC, id ASC`.
  - A fila de revisão alterna `weak_area` e `category` consecutivos sempre que houver cartões distintos disponíveis, evitando prática em bloco (*blocked practice*) e mantendo **custo zero de tokens** (sem resposta por voz nos flashcards).

---

### 5. Shadowing Suprassegmental `0.85x` e `1.0x` (Derwing & Munro)
- **Status:** `[x] Implementado`
- **Arquivos modificados:** `src/components/view-summary.js`, `src/components/view-summary.css`
- **Como foi implementado:**
  - Em `comparison(item)` de `src/components/view-summary.js`, foram adicionados os botões **`Ouvir 0.85x`** e **`Ouvir 1.0x`** ao lado de *"Forma natural"*, usando `window.speechSynthesis` (`en-US`, custo zero de tokens), com classe ativa `.is-playing` durante a reprodução e limpeza automática no `disconnectedCallback()`.

---

### 6. Tríade CAF: Complexity, Accuracy, Fluency
- **Status:** `[x] Implementado`
- **Arquivos modificados:** `server/db.py`, `server/feedback.py`, `server/main.py`, `src/lib/lesson-prompt.js`, `src/components/view-chat.js`, `src/components/view-missions.js`, `src/components/view-summary.js`
- **Como foi implementado:**
  - **Banco (`server/db.py`):** Adicionadas as colunas `caf_complexity INTEGER DEFAULT 0`, `caf_accuracy INTEGER DEFAULT 0`, `caf_fluency INTEGER DEFAULT 0` em `lesson_logs` com migração automática. `log_lesson()` aplica `_clamp_caf()` (`0..100`), `_row_to_dict()` expõe os campos, e `get_learning_profile()` calcula `caf_averages` e `caf_latest`.
  - **Avaliação (`server/feedback.py` & `server/main.py`):** `Evaluation` e `LessonLogPayload` passaram a incluir `caf_complexity`, `caf_accuracy` e `caf_fluency` (`0–100`), instruídos no `evaluation_prompt()` e retornados em `/api/lessons/log` e `/api/lessons/evaluate`.
  - **Frontend (`src/lib/lesson-prompt.js`, `view-chat.js`, `view-summary.js`, `view-missions.js`):** Incluídos os 3 campos na `completionTool` e exibidas as 3 barras de progresso (**Complexidade**, **Precisão**, **Fluência**) tanto no relatório pós-aula (`view-summary.js`) quanto no card `"Seu progresso"` do dashboard (`view-missions.js`).

---

### 7. Camada de Pragmática & Registro
- **Status:** `[x] Implementado`
- **Arquivos modificados:** `server/feedback.py`, `server/db.py`, `server/main.py`, `src/lib/lesson-prompt.js`, `src/components/view-chat.js`, `src/components/view-summary.js`
- **Como foi implementado:**
  - **Backend:** Adicionada a categoria `"Pragmatics/Register"` às categorias aceitas em `needs_work` (`server/feedback.py` e prompt de geração de flashcards em `server/main.py`), criado o campo `pragmatics_note: str = ""` em `Evaluation`, `LessonLogPayload` e `lesson_logs` (`pragmatics_note TEXT DEFAULT ''`).
  - **Frontend:** `completionTool` inclui `pragmatics_note` e `"Pragmatics/Register"`. Em `view-summary.js`, a categoria é exibida como **`Pragmática & Tom`** e o campo `pragmatics_note` aparece em bloco dedicado no relatório pós-aula.
