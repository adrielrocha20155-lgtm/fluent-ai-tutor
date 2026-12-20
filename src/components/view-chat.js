import "./audio-visualizer.js";
import "./live-transcript.js";
import "./view-chat.css";
import { GeminiLiveAPI, MultimodalLiveResponseType as ResponseType } from "../lib/gemini-live/geminilive.js";
import { AudioStreamer, AudioPlayer } from "../lib/gemini-live/mediaUtils.js";
import { languageCode } from "../lib/preferences.js";
import { escapeHtml } from "../lib/html.js";
import { completionTool, lessonPrompt, noticingTool } from "../lib/lesson-prompt.js";
import { getRecaptchaToken } from "../lib/recaptcha.js";

const DRILL_ROUNDS = [
  { round: 1, label: "Rodada 1", duration: 120 },
  { round: 2, label: "Rodada 2", duration: 90 },
  { round: 3, label: "Rodada 3", duration: 60 },
];

function formatCountdown(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const stateLabels = {
  idle: "Pronto para conversar?",
  connecting: "Conectando ao tutor…",
  listening: "Ouvindo você",
  muted: "Microfone desligado",
  thinking: "O tutor está preparando a resposta…",
  speaking: "O tutor está falando",
  saving: "Preparando seu feedback…",
};

function connectionMessage(error) {
  if (error?.status === 429) return "Muitas tentativas seguidas. Aguarde um minuto e tente de novo.";
  if (error?.status === 403) return "Não foi possível validar o acesso. Confira sua conexão e tente de novo.";
  switch (error?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Permita o uso do microfone nas configurações do navegador e tente novamente.";
    case "NotFoundError":
      return "Não encontramos um microfone. Conecte um e tente novamente.";
    case "NotReadableError":
      return "Microfone indisponível. Feche outros aplicativos que estejam usando o áudio.";
    case "TimeoutError":
      return "A conexão demorou demais. Confira sua internet e tente novamente.";
    default:
      return "Não foi possível conectar ao tutor. Verifique o áudio e sua conexão.";
  }
}

class ViewChat extends HTMLElement {
  constructor() {
    super();
    this.transcript = [];
    this.turn = null;
    this.duration = 0;
    this.isMuted = false;
    this.slowMode = false;
    this.phase = "idle";
    this.mode = "preply_tutor";
    this.language = "English";
    this.fromLanguage = "Portuguese";
    this.drillRound = 0;
    this.drillNotifiedEnd = false;
  }

  connectedCallback() {
    if (!this.mission) return;
    this.render();
    this.bindEvents();
  }

  disconnectedCallback() {
    this.listeners?.abort();
    this.saveController?.abort();
    this.finishPlayback?.();
    this.releaseMedia();
  }

  get hasSpeech() {
    return (this.turn?.speaker === "Student" && !!this.turn.text.trim())
      || this.transcript.some(entry => entry.speaker === "Student");
  }

  get hasUnsavedWork() {
    return this.phase !== "complete" && (["live", "finishing"].includes(this.phase) || this.hasSpeech || !!this.report);
  }

  requestLeave() {
    if (!this.hasUnsavedWork) return true;
    return window.confirm(this.report
      ? "O envio do feedback ainda não foi confirmado. Sair e perder a opção de reenviar?"
      : "Sair sem gerar feedback? A transcrição desta aula será descartada.");
  }

  navigate(view, result) {
    this.phase = "complete";
    this.dispatchEvent(new CustomEvent("navigate", {
      bubbles: true,
      detail: { view, result },
    }));
  }

  get isFluencyDrill() {
    return this.mission?.mode === "fluency_drill";
  }

  render() {
    const { level, methodology, title, objectives = [] } = this.mission;
    const immersion = this.mode === "immergo_immersive";
    this.innerHTML = `
      <div class="classroom-shell">
        <div class="classroom-nav">
          <button id="back-to-missions" class="btn-secondary">← Voltar às aulas</button>
          <button id="toggle-transcript-btn" class="btn-secondary" aria-controls="transcript-pane"></button>
        </div>
        <div class="lesson-heading">
          <div>
            <div class="lesson-meta">
              <span>${escapeHtml(level || "Livre")}</span>
              <span>${escapeHtml(methodology || "CLT")}</span>
              <span>${this.isFluencyDrill ? "Fluency Drill 4/3/2" : immersion ? "Imersão" : "Tutor individual"}</span>
              <span>${escapeHtml(languageCode(this.fromLanguage) || this.fromLanguage)} → ${escapeHtml(languageCode(this.language) || this.language)}</span>
            </div>
            <h1>${escapeHtml(title)}</h1>
          </div>
          <time id="call-time" aria-label="Duração da aula" role="timer">00:00</time>
        </div>
        ${this.isFluencyDrill ? `
          <div class="fluency-drill-bar glass-panel" role="region" aria-label="Estágios do Fluency Drill">
            <div class="drill-steps">
              ${DRILL_ROUNDS.map((r, idx) => `
                <div class="drill-step ${idx === 0 ? "active" : ""}" data-round="${idx}">
                  <span class="drill-step-label">${r.label} · ${formatCountdown(r.duration)}</span>
                </div>`).join("")}
            </div>
            <div class="drill-controls">
              <strong id="drill-countdown" aria-live="off">${formatCountdown(DRILL_ROUNDS[0].duration)}</strong>
              <button id="next-round-btn" class="btn-secondary" disabled>Próxima rodada</button>
            </div>
          </div>` : ""}
        ${objectives.length ? `
          <details class="lesson-goals">
            <summary>Objetivos da aula (${objectives.length})</summary>
            <ul>${objectives.map(obj => `<li>${escapeHtml(obj)}</li>`).join("")}</ul>
          </details>` : ""}
        <div id="classroom-main" class="classroom-main">
          <section class="orb-stage glass-panel" aria-label="Conversa por voz">
            <div class="voice-meter" aria-hidden="true">
              <span>Tutor</span><audio-visualizer id="model-viz"></audio-visualizer>
            </div>
            <div id="voice-orb" class="voice-orb" aria-hidden="true">
              <svg viewBox="0 0 48 48" width="48" height="48" fill="none" stroke="currentColor"
                   stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                <rect x="17" y="5" width="14" height="25" rx="7"/>
                <path d="M10 23a14 14 0 0 0 28 0M24 37v6M18 43h12"/>
                <path class="mic-off" d="M5 5l38 38"/>
              </svg>
            </div>
            <div id="orb-state-label" role="status" tabindex="-1"></div>
            <p id="call-help">Ao iniciar, permita o acesso ao microfone. O tutor vai abrir a conversa.</p>
            <button id="start-call-btn" class="btn-primary">Iniciar aula por voz</button>
            <button id="cancel-call-btn" class="btn-secondary" hidden>Cancelar conexão</button>
            <button id="reconnect-btn" class="btn-primary" hidden>Reconectar</button>
            <button id="retry-feedback-btn" class="btn-primary" hidden>Tentar enviar novamente</button>
            <div class="voice-meter" aria-hidden="true">
              <span>Você</span><audio-visualizer id="user-viz"></audio-visualizer>
            </div>
          </section>
          <section id="transcript-pane" class="glass-panel" aria-label="Transcrição ao vivo">
            <h2>Transcrição ao vivo</h2>
            <live-transcript></live-transcript>
          </section>
        </div>
        <div class="call-bar glass-panel" hidden>
          <div id="active-controls">
            <button id="mute-btn" class="btn-secondary" aria-keyshortcuts="Space"
              title="Atalho de teclado: espaço" aria-pressed="false">Silenciar</button>
            <button id="hint-btn" class="btn-secondary">Pedir dica</button>
            <button id="speed-btn" class="btn-secondary" aria-pressed="false">Fala mais lenta</button>
          </div>
          <button id="end-call-btn" class="btn-secondary">Encerrar e receber feedback</button>
        </div>
      </div>`;

    this.status = this.querySelector("#orb-state-label");
    this.stage = this.querySelector(".orb-stage");
    this.liveText = this.querySelector("live-transcript");
    this.toggleTranscript(!immersion);
    this.setPhase("idle");
  }

  toggleTranscript(visible) {
    this.querySelector("#transcript-pane").hidden = !visible;
    this.querySelector("#classroom-main").classList.toggle("no-transcript", !visible);
    const button = this.querySelector("#toggle-transcript-btn");
    button.setAttribute("aria-expanded", String(visible));
    button.textContent = visible ? "Ocultar transcrição" : "Ver transcrição";
  }

  setStatus(state, message = stateLabels[state]) {
    if (this.stage.dataset.state === state && this.status.textContent === message) return;
    this.stage.dataset.state = state;
    this.status.textContent = message;
  }

  setPhase(phase, message) {
    this.phase = phase;
    this.dataset.phase = phase;
    this.querySelector("#start-call-btn").hidden = phase !== "idle";
    this.querySelector("#call-help").hidden = phase !== "idle";
    this.querySelector("#cancel-call-btn").hidden = phase !== "connecting";
    this.querySelector("#reconnect-btn").hidden = phase !== "dropped";
    this.querySelector("#retry-feedback-btn").hidden = phase !== "retry";
    this.querySelector("#active-controls").hidden = phase !== "live";
    this.querySelector(".call-bar").hidden = phase !== "live" && !(phase === "dropped" && this.hasSpeech);
    const isError = phase === "dropped" || phase === "retry";
    const state = phase === "live" ? (this.isMuted ? "muted" : "listening") : phase;
    this.setStatus(isError ? "error" : state, message);
    this.updateDrillBar(this.isFluencyDrill ? undefined : 0);
  }

  bindEvents() {
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    window.addEventListener("beforeunload", (e) => {
      if (this.hasUnsavedWork) {
        e.preventDefault();
        e.returnValue = true;
      }
    }, { signal });
    window.addEventListener("keydown", (e) => {
      if (e.code !== "Space" || this.phase !== "live" || e.defaultPrevented
        || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.target.isContentEditable
        || e.target.closest?.("button, input, select, textarea, summary, a, [role='button']")) return;
      e.preventDefault();
      if (!e.repeat) this.toggleMute();
    }, { signal });

    this.querySelector("#back-to-missions").onclick = () => {
      if (this.requestLeave()) this.navigate("missions");
    };
    this.querySelector("#toggle-transcript-btn").onclick = () => {
      this.toggleTranscript(this.querySelector("#transcript-pane").hidden);
    };
    this.querySelector("#start-call-btn").onclick = () => this.startSession();
    this.querySelector("#reconnect-btn").onclick = () => this.startSession();
    this.querySelector("#cancel-call-btn").onclick = () => {
      this.releaseMedia();
      if (this.hasSpeech) this.setPhase("dropped", "Conexão cancelada. Você pode retomar ou encerrar a aula.");
      else this.setPhase("idle");
    };
    this.querySelector("#mute-btn").onclick = () => this.toggleMute();
    this.querySelector("#hint-btn").onclick = () => {
      if (this.phase !== "live") return;
      this.setStatus("thinking", "Pedindo uma dica ao tutor…");
      const support = this.mode === "immergo_immersive" ? this.language : this.fromLanguage;
      this.session.client.sendTextMessage(
        `I'm a bit stuck. Please give me a quick hint or natural phrase in ${this.language} with a brief explanation in ${support}, then let me continue.`
      );
    };
    this.querySelector("#speed-btn").onclick = (event) => {
      if (this.phase !== "live") return;
      this.slowMode = !this.slowMode;
      event.currentTarget.setAttribute("aria-pressed", String(this.slowMode));
      this.session.client.sendTextMessage(this.slowMode
        ? "Please speak slightly slower and enunciate clearly from now on."
        : "You can speak at a natural normal pace now.");
    };
    this.querySelector("#end-call-btn").onclick = () => this.finishSession();
    this.querySelector("#retry-feedback-btn").onclick = () => this.saveFeedback();
    const nextRoundBtn = this.querySelector("#next-round-btn");
    if (nextRoundBtn) {
      nextRoundBtn.onclick = () => this.advanceDrillRound(true);
    }
  }

  updateDrillBar(remaining = DRILL_ROUNDS[this.drillRound]?.duration ?? 0) {
    if (!this.isFluencyDrill) return;
    const countdown = this.querySelector("#drill-countdown");
    const nextBtn = this.querySelector("#next-round-btn");
    if (countdown) countdown.textContent = formatCountdown(remaining);
    for (const step of this.querySelectorAll(".drill-step")) {
      const idx = Number(step.dataset.round);
      step.classList.toggle("active", idx === this.drillRound);
      step.classList.toggle("done", idx < this.drillRound);
    }
    if (nextBtn) {
      nextBtn.disabled = this.phase !== "live";
      nextBtn.textContent = this.drillRound < DRILL_ROUNDS.length - 1 ? "Próxima rodada" : "Concluir drill";
    }
  }

  advanceDrillRound(manual = false) {
    if (!this.isFluencyDrill || this.phase !== "live") return;
    if (this.drillRound >= DRILL_ROUNDS.length - 1) {
      if (manual) this.finishSession();
      return;
    }
    this.drillRound += 1;
    this.drillRoundStarted = Date.now();
    this.drillNotifiedEnd = false;
    const round = DRILL_ROUNDS[this.drillRound];
    this.updateDrillBar(round.duration);
    this.session?.client.sendTextMessage(
      `Moving to Round ${round.round} (${round.duration} seconds). Briefly cue me in 1 sentence to retell the same story faster!`
    );
  }

  toggleMute() {
    if (this.phase !== "live") return;
    this.isMuted = !this.isMuted;
    this.session.streamer.setMuted(this.isMuted);
    if (this.isMuted) this.session.client.sendMessage({ type: "audio_stream_end" });
    this.querySelector("#user-viz").setActive(!this.isMuted);
    const button = this.querySelector("#mute-btn");
    button.setAttribute("aria-pressed", String(this.isMuted));
    button.textContent = this.isMuted ? "Ativar microfone" : "Silenciar";
    this.stage.classList.toggle("is-muted", this.isMuted);
    if (this.stage.dataset.state !== "speaking") this.setStatus(this.isMuted ? "muted" : "listening");
  }

  async loadProfile() {
    try {
      const response = await fetch("/api/lessons/profile", { signal: AbortSignal.timeout(5000) });
      if (response.ok) return await response.json();
    } catch {
      // Teacher mode still works with the chosen level if history is unavailable.
    }
    return null;
  }

  async startSession() {
    if (!["idle", "dropped"].includes(this.phase)) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.crypto?.randomUUID) {
      this.setPhase("dropped", "Para usar o microfone, abra o site em HTTPS ou localhost em um navegador atualizado.");
      return;
    }

    this.sessionId ??= crypto.randomUUID();
    this.setPhase("connecting", "Aguardando acesso ao microfone…");
    const client = new GeminiLiveAPI();
    const streamer = new AudioStreamer(client);
    const player = new AudioPlayer();
    const session = { client, streamer, player };
    this.session = session;

    // Every callback and continuation belongs to this connection, even after a retry.
    const current = () => this.session === session;
    const drop = message => {
      if (!current()) return;
      if (this.phase === "finishing") return this.finishSession();
      this.releaseMedia();
      this.setPhase("dropped", message);
    };
    client.onError = () => drop("A conexão com o tutor falhou. Verifique sua internet e tente de novo.");
    client.onClose = event => drop(event?.reason === "Session time limit reached"
      ? "O tempo desta sessão acabou. Encerre para receber o feedback ou reconecte para continuar."
      : "A conexão foi interrompida. Reconecte para continuar.");
    client.onReceiveResponse = response => {
      if (current()) this.receiveResponse(response, drop);
    };
    client.addFunction(completionTool(args => {
      if (current() && this.hasSpeech) this.finishSession(args);
    }));
    if (!this.isFluencyDrill) {
      client.addFunction(noticingTool(args => {
        if (current()) this.liveText?.addNoticingPill(args);
      }));
    }

    try {
      // Open both audio contexts inside the user gesture. No PCM is sent before setup.
      streamer.setMuted(this.isMuted);
      const [profile, started] = await Promise.all([this.loadProfile(), streamer.start(), player.init()]);
      if (!current() || started === false) return;
      streamer.mediaStream?.getAudioTracks()[0]?.addEventListener?.("ended", () => {
        drop("O microfone foi desconectado. Conecte um dispositivo para retomar.");
      });
      this.setStatus("connecting");
      client.setSystemInstructions(lessonPrompt(this.mission, this.language, this.fromLanguage, this.mode, profile));
      client.setInputAudioTranscription(true);
      client.setOutputAudioTranscription(true);
      const token = await getRecaptchaToken();
      if (!current()) return;
      await client.connect(token, this.sessionId);
      if (!current()) return;

      const userViz = this.querySelector("#user-viz");
      userViz.connect(streamer.audioContext, streamer.source);
      userViz.setActive(!this.isMuted);
      this.querySelector("#model-viz").connect(player.audioContext, player.gainNode);
      session.started = Date.now();
      if (this.isFluencyDrill) {
        this.drillRoundStarted ??= Date.now();
      }
      session.timer = setInterval(() => this.updateTimer(), 1000);
      this.setPhase("live");
      this.status.focus({ preventScroll: true });

      const opening = this.hasSpeech
        ? `We reconnected. Continue smoothly using this recent dialogue as context: ${JSON.stringify(this.transcript.slice(-4))}`
        : this.isFluencyDrill
          ? "Begin the 4/3/2 Fluency Drill now. Briefly invite me to start Round 1 (2 minutes) on the topic, then listen without interrupting."
          : "Begin the lesson now. Greet me and ask the first warm-up question, then wait for my answer.";
      client.sendTextMessage(opening + (this.slowMode ? " Speak slightly slower and enunciate clearly." : ""));
    } catch (error) {
      drop(connectionMessage(error));
    }
  }

  updateTimer() {
    const started = this.session?.started;
    const elapsed = this.duration + (started ? Math.max(0, Date.now() - started) : 0);
    const seconds = Math.floor(elapsed / 1000);
    this.querySelector("#call-time").textContent = [Math.floor(seconds / 60), seconds % 60]
      .map(value => String(value).padStart(2, "0")).join(":");
    if (this.isFluencyDrill && this.phase === "live" && this.drillRoundStarted) {
      const round = DRILL_ROUNDS[this.drillRound];
      const remaining = Math.max(0, round.duration - Math.floor((Date.now() - this.drillRoundStarted) / 1000));
      this.updateDrillBar(remaining);
      if (remaining === 0) {
        if (this.drillRound < DRILL_ROUNDS.length - 1) {
          this.advanceDrillRound(false);
        } else if (!this.drillNotifiedEnd) {
          this.drillNotifiedEnd = true;
          this.session?.client.sendTextMessage(
            "Round 3 (60s) time is up! Briefly praise my fluency and call complete_mission."
          );
        }
      }
    }
    return elapsed;
  }

  releaseMedia(playToEnd = false) {
    const session = this.session;
    if (!session) return;
    this.duration = this.updateTimer();
    this.session = null;
    clearInterval(session.timer);
    clearTimeout(session.finishTimer);
    this.finalizeTurn();
    this.querySelector("#user-viz").disconnect();
    this.querySelector("#model-viz").disconnect();
    session.streamer.stop();
    session.client.disconnect();

    // The tool can complete while the student's browser is still playing the
    // tutor's final sentence. Keep only the speaker alive for the queued PCM.
    const remaining = (session.audioEnd || 0) - performance.now();
    if (playToEnd && remaining > 0) {
      this.playbackDone = new Promise(resolve => {
        this.finishPlayback = () => {
          clearTimeout(timer);
          session.player.destroy();
          this.finishPlayback = null;
          resolve();
        };
        const timer = setTimeout(this.finishPlayback, Math.min(remaining + 100, 15000));
      });
    } else {
      session.player.destroy();
    }
  }

  finalizeTurn() {
    if (this.turn?.text.trim()) {
      this.transcript.push({ speaker: this.turn.speaker, text: this.turn.text.trim() });
    }
    this.turn = null;
    this.liveText.finalizeAll();
  }

  receiveResponse({ type, data }, drop) {
    const { player, client } = this.session;
    if (this.phase === "finishing" && type !== ResponseType.INPUT_TRANSCRIPTION) return;
    switch (type) {
      case ResponseType.AUDIO:
        this.setStatus("speaking");
        // Gemini streams mono PCM16. Each queued sample takes two bytes.
        if (data instanceof ArrayBuffer) {
          const queuedUntil = Math.max(this.session.audioEnd || 0, performance.now());
          this.session.audioEnd = queuedUntil + (data.byteLength / 2) / player.sampleRate * 1000;
        }
        player.play(data).catch(() => drop("Não foi possível reproduzir o áudio. Confira a saída de som."));
        break;
      case ResponseType.INTERRUPTED:
      case ResponseType.TURN_COMPLETE:
        if (type === ResponseType.INTERRUPTED) {
          this.session.audioEnd = 0;
          player.interrupt();
        }
        this.finalizeTurn();
        this.setStatus(this.isMuted ? "muted" : "listening");
        break;
      case ResponseType.TOOL_CALL:
        for (const call of data.functionCalls ?? []) {
          if (call.name === "complete_mission") {
            if (client.callFunction(call.name, call.args) === false && this.hasSpeech) this.finishSession();
            break;
          }
          if (call.name === "report_noticing") {
            client.callFunction(call.name, call.args);
            if (call.id) client.sendToolResponse(call.id, { status: "shown" });
          }
        }
        break;
      case ResponseType.INPUT_TRANSCRIPTION:
      case ResponseType.OUTPUT_TRANSCRIPTION: {
        const input = type === ResponseType.INPUT_TRANSCRIPTION;
        const speaker = input ? "Student" : "Tutor";
        if (this.turn && this.turn.speaker !== speaker) this.finalizeTurn();
        this.turn ??= { speaker, text: "" };
        this.turn.text += data.text || "";
        if (input) {
          this.liveText.addInputTranscript(data.text, data.finished);
          if (this.phase === "finishing") {
            if (data.finished) this.finishSession();
          } else if (data.finished && !this.isMuted) this.setStatus("thinking");
        } else {
          this.liveText.addOutputTranscript(data.text, data.finished);
        }
        break;
      }
      case ResponseType.ERROR:
        drop("A sessão foi interrompida. Reconecte para continuar.");
        break;
    }
  }

  finishSession(feedback) {
    if (this.report || !["live", "dropped", "finishing"].includes(this.phase)) return;
    if (!feedback && this.phase === "live") {
      // Stop capturing immediately, but allow the last transcription to arrive.
      this.setPhase("finishing", "Concluindo a transcrição…");
      this.session.streamer.stop();
      this.session.player.interrupt();
      if (!this.isMuted) this.session.client.sendMessage({ type: "audio_stream_end" });
      this.session.finishTimer = setTimeout(() => this.finishSession(), 1200);
      return;
    }
    this.releaseMedia(Boolean(feedback));
    if (!this.hasSpeech) {
      this.navigate("summary", { incomplete: true });
      return;
    }

    this.report = {
      session_id: this.sessionId,
      lesson_id: String(this.mission.id),
      title: this.mission.title,
      level: this.mission.level || "Free",
      topic: this.mission.custom_topic || this.mission.desc || "",
      grammar_focus: this.mission.grammar_focus || "",
      mode: this.mode,
      native_language: this.fromLanguage,
      duration_seconds: Math.round(this.duration / 1000),
    };

    if (feedback?.score && feedback.estimated_cefr && feedback.cefr_score_0_100 != null) {
      const { score, estimated_cefr, cefr_score_0_100, caf_complexity, caf_accuracy, caf_fluency,
        level_reasoning, went_well, needs_work, weak_areas, pragmatics_note, homework, summary_note } = feedback;
      this.feedback = {
        score, estimated_cefr, cefr_score_0_100, caf_complexity, caf_accuracy, caf_fluency,
        level_reasoning, went_well, needs_work, weak_areas, pragmatics_note, homework, summary_note,
        transcript_summary: this.transcript.map(t => `${t.speaker}: ${t.text}`).join("\n"),
      };
    }
    this.saveFeedback();
  }

  async saveFeedback() {
    if (this.saveController || !this.report || this.phase === "complete") return;
    this.setPhase("saving");
    const controller = new AbortController();
    this.saveController = controller;
    const timeoutId = setTimeout(() => controller.abort(), 60000);
    const send = (path, details) => fetch(`/api/lessons/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({ ...this.report, ...details }),
    });

    try {
      let response;
      if (this.feedback) {
        response = await send("log", this.feedback);
        // A malformed tool response may be replaced by a transcript evaluation.
        if (response.status === 422) this.feedback = null;
      }
      if (!this.feedback) response = await send("evaluate", { transcript: this.transcript });
      if (!response.ok) throw new Error("Evaluation failed");
      const data = await response.json();
      await this.playbackDone;
      if (!this.isConnected) return;
      if (data.status === "incomplete") {
        this.navigate("summary", { incomplete: true });
      } else if (data.status === "ok" && data.record) {
        this.navigate("summary", data.record);
      } else {
        throw new Error("Report unavailable");
      }
    } catch {
      if (this.isConnected) {
        this.setPhase("retry", "Não foi possível confirmar o feedback. Sua transcrição continua nesta tela.");
        this.querySelector("#retry-feedback-btn").focus({ preventScroll: true });
      }
    } finally {
      clearTimeout(timeoutId);
      this.saveController = null;
    }
  }
}

customElements.define("view-chat", ViewChat);
