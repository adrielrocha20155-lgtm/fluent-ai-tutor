import { escapeHtml } from '../lib/html.js';

const ratings = [
  ['again', 'Errei'],
  ['hard', 'Difícil'],
  ['good', 'Bom'],
  ['easy', 'Fácil'],
];

function formatInterval(seconds) {
  if (!Number.isFinite(seconds)) return '';
  if (seconds < 86400) return `${Math.ceil(seconds / 60)} min`;
  const days = seconds / 86400;
  return `${days} ${days === 1 ? 'dia' : 'dias'}`;
}

class ViewFlashcards extends HTMLElement {
  constructor() {
    super();
    this.deck = null;
    this.reviewedInSession = 0;
    this.isFlipped = false;
    this.pending = null;
    this.error = '';
    this.onKeyDown = this.onKeyDown.bind(this);
  }

  connectedCallback() {
    this.innerHTML = `
      <style>
        .fc-shell {
          max-width: 820px;
          margin: 0 auto;
          padding: 12px clamp(16px, 4vw, 24px) calc(40px + env(safe-area-inset-bottom));
          overflow-wrap: anywhere;
        }
        .fc-shell button { min-height: 44px; }
        .fc-shell button:disabled { opacity: .65; cursor: wait; }
        .fc-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
        }
        .fc-shell h1 { margin: 24px 0 8px; font-size: clamp(1.45rem, 4vw, 1.9rem); }
        .fc-stats {
          display: flex;
          flex-wrap: wrap;
          gap: 4px 20px;
          color: var(--color-text-sub);
          font-size: .9rem;
          font-variant-numeric: tabular-nums;
        }
        .fc-stats strong { color: var(--color-text-main); }
        .fc-stats > strong { color: var(--color-accent-secondary); }
        .fc-status {
          min-height: 1.6em;
          margin: 8px 0;
          color: var(--color-text-sub);
          font-size: .9rem;
        }
        .fc-status.is-error { color: var(--color-text-main); font-weight: 700; }
        .fc-card, .fc-empty {
          position: relative;
          padding: clamp(18px, 4vw, 32px);
          text-align: center;
        }
        .fc-card .fc-row {
          color: var(--color-text-sub);
          font-size: .83rem;
          text-align: start;
        }
        .fc-tag {
          border-radius: var(--radius-full);
          background: var(--color-surface-elevated);
          color: var(--color-accent-secondary);
          font-size: .8rem;
          font-weight: 700;
          padding: 5px 12px;
        }
        .fc-copy {
          display: grid;
          align-content: center;
          gap: 12px;
          min-height: 172px;
          padding: 24px 0;
        }
        .fc-copy p { margin: 0; }
        .fc-copy .fc-phrase {
          font-size: clamp(1.2rem, 4vw, 1.55rem);
          font-weight: 700;
          color: var(--color-text-main);
          line-height: 1.4;
          white-space: pre-wrap;
        }
        .fc-copy .fc-phrase[lang="en"] { color: var(--color-accent-secondary); }
        #flip-btn::after { content: ''; position: absolute; inset: 0; border-radius: var(--radius-lg); }
        #speak-answer-btn { position: relative; z-index: 1; }
        .fc-rating { border: 0; margin: 18px 0 0; padding: 0; min-width: 0; }
        .fc-rating legend { text-align: center; margin: 0 auto 10px; color: var(--color-text-sub); }
        .fc-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
        .rate-btn {
          display: grid;
          gap: 3px;
          padding: 12px;
          background: var(--color-surface);
          border: var(--glass-border);
          border-radius: var(--radius-md);
          font-weight: 700;
          font-size: 1rem;
          color: var(--color-text-main);
        }
        .rate-btn small { font-weight: 600; color: var(--color-text-sub); }
        .rate-btn:hover { border-color: var(--color-accent-secondary); background: var(--color-surface-elevated); }
        .rate-btn kbd, .fc-hint {
          font: inherit;
          font-size: .8rem;
          border: var(--glass-border);
          border-radius: 5px;
          padding: 0 5px;
          margin-right: 4px;
        }
        .fc-rating .rate-again { background: var(--color-danger-bg); }
        .fc-rating .rate-hard { background: var(--color-warning-bg); }
        .fc-rating .rate-good { background: var(--color-success-bg); }
        .fc-rating .rate-easy { background: var(--color-surface-elevated); }
        @media (max-width: 560px) {
          .fc-grid { grid-template-columns: repeat(2, 1fr); }
          .fc-shell .btn-secondary { padding-inline: 12px; }
          .fc-copy { min-height: 140px; }
        }
        @media (pointer: coarse) { .fc-hint, .rate-btn kbd { display: none; } }
      </style>
      <section class="fc-shell" aria-labelledby="fc-title">
        <nav class="fc-row" aria-label="Revisão">
          <button id="fc-back-btn" class="btn-secondary">← Voltar às aulas</button>
          <button id="fc-generate-btn" class="btn-secondary">Gerar cartões</button>
        </nav>
        <h1 id="fc-title">Revisão espaçada</h1>
        <div class="fc-stats"></div>
        <p class="fc-status" role="status"></p>
        <div id="fc-deck"></div>
      </section>
    `;

    this.querySelector('#fc-back-btn').onclick = () => this.dispatchEvent(
      new CustomEvent('navigate', { bubbles: true, detail: { view: 'missions' } }),
    );
    this.querySelector('#fc-generate-btn').onclick = () => this.refresh('generate');
    window.addEventListener('keydown', this.onKeyDown);
    this.refresh('initial');
  }

  disconnectedCallback() {
    window.removeEventListener('keydown', this.onKeyDown);
    clearTimeout(this.reloadTimer);
    this.pending?.abort();
    this.pending = null;
    this.stopSpeech();
  }

  get card() {
    return this.deck?.due_cards[0];
  }

  onKeyDown(event) {
    if (!this.card || this.pending || this.error || event.defaultPrevented ||
        event.repeat || event.isComposing || event.ctrlKey || event.altKey ||
        event.metaKey || event.shiftKey || event.target.isContentEditable ||
        event.target.closest?.('header, nav, dialog, input, textarea, select, a, [role="textbox"]')) return;

    if (event.code === 'Space') {
      // Let native buttons handle Space, including Play and rating controls.
      if (event.target.closest?.('button, [role="button"]')) return;
      event.preventDefault();
      this.flipCard();
    } else if (this.isFlipped && /^[1-4]$/.test(event.key)) {
      event.preventDefault();
      this.refresh('review', ratings[Number(event.key) - 1][0]);
    }
  }

  async refresh(action, rating) {
    if (this.pending) return;
    if (action === 'review' && (!this.card || !this.isFlipped || this.error ||
        !ratings.some(([key]) => key === rating))) return;

    clearTimeout(this.reloadTimer);
    this.stopSpeech();
    const controller = new AbortController();
    this.pending = controller;
    const timeout = setTimeout(() => controller.abort(), action === 'generate' ? 90000 : 15000);
    const status = this.querySelector('.fc-status');
    const deckEl = this.querySelector('#fc-deck');
    const generate = this.querySelector('#fc-generate-btn');
    this.error = '';
    status.classList.remove('is-error');
    status.textContent = action === 'review' ? 'Salvando avaliação…'
      : action === 'generate' ? 'Criando cartões com base nas suas aulas…' : 'Carregando cartões…';
    generate.disabled = true;
    deckEl.setAttribute('aria-busy', 'true');
    deckEl.querySelectorAll('button').forEach(btn => { btn.disabled = true; });

    let message = '';
    try {
      let path = '/api/flashcards/due';
      const options = { signal: controller.signal };
      if (action === 'review') {
        path = `/api/flashcards/${this.card.id}/review`;
        options.method = 'POST';
        options.headers = { 'Content-Type': 'application/json' };
        options.body = JSON.stringify({ rating });
      } else if (action === 'generate') {
        path = '/api/flashcards/generate';
        if (this.preferences?.fromLanguage) {
          path += '?native_language=' + encodeURIComponent(this.preferences.fromLanguage);
        }
        options.method = 'POST';
      }
      const response = await fetch(path, options);
      if (!response.ok) throw new Error('Flashcard request failed');
      const data = await response.json();
      if (controller.signal.aborted || this.pending !== controller) throw new Error('Request canceled');
      if (!Array.isArray(data.due_cards) || data.due_cards.some(card =>
        !Number.isInteger(card?.id) || typeof card.front !== 'string' || typeof card.back_answer !== 'string') ||
          ![data.total_cards, data.due_count, data.mastered_count].every(Number.isInteger)) {
        throw new Error('Invalid deck');
      }
      this.isFlipped = action === 'reload' && this.isFlipped && this.card?.id === data.due_cards[0]?.id;
      this.deck = data;

      if (action === 'initial' && !data.total_cards) {
        this.pending = null;
        return this.refresh('generate');
      }
      if (action === 'review') {
        this.reviewedInSession++;
        message = 'Avaliação salva.';
      } else if (action === 'generate') {
        message = data.created_count > 0
          ? data.created_count === 1 ? '1 novo cartão criado.' : `${data.created_count} novos cartões criados.`
          : 'Nenhum cartão novo encontrado no histórico.';
      }
    } catch {
      // A failed POST may already have been stored. Read the latest queue before another rating.
      this.error = action === 'review' ? 'Não foi possível confirmar a avaliação. Atualize a fila para continuar.'
        : action === 'generate' ? 'Não foi possível confirmar a criação de cartões.'
        : 'Não foi possível carregar os cartões. Verifique sua conexão.';
    } finally {
      clearTimeout(timeout);
      if (this.pending === controller) {
        this.pending = null;
        generate.disabled = Boolean(this.error);
        deckEl.removeAttribute('aria-busy');
        status.classList.toggle('is-error', Boolean(this.error));
        status.textContent = this.error || message;
        this.renderDeck();
      }
    }
  }

  flipCard() {
    if (this.pending || this.error || !this.card) return;
    this.stopSpeech();
    this.isFlipped = !this.isFlipped;
    this.renderDeck();
  }

  stopSpeech() {
    if (this.utterance) {
      this.utterance = null;
      window.speechSynthesis.cancel();
    }
  }

  speakAnswer() {
    this.stopSpeech();
    const utterance = new SpeechSynthesisUtterance(this.card.back_answer);
    this.utterance = utterance;
    utterance.lang = 'en-US';
    utterance.rate = 0.95;
    utterance.onend = utterance.onerror = event => {
      if (this.utterance !== utterance) return;
      this.utterance = null;
      if (event.type === 'error') this.querySelector('.fc-status').textContent = 'Áudio indisponível neste dispositivo.';
    };
    window.speechSynthesis.speak(utterance);
  }

  renderDeck() {
    const deckEl = this.querySelector('#fc-deck');
    if (this.deck) {
      const { due_count, total_cards, mastered_count } = this.deck;
      this.querySelector('.fc-stats').innerHTML = `
        <strong>${due_count} para revisar</strong>
        <span>Nesta sessão <strong>${this.reviewedInSession}</strong></span>
        <span>Dominados <strong>${mastered_count}</strong></span>
        <span>Total <strong>${total_cards}</strong></span>
      `;
    }
    if (this.error) {
      deckEl.innerHTML = '<button id="fc-reload" class="btn-secondary">Atualizar fila</button>';
      const retry = deckEl.querySelector('#fc-reload');
      retry.onclick = () => this.refresh('reload');
      retry.focus();
      return;
    }
    const card = this.card;
    if (!card) {
      const next = Date.parse(this.deck.next_review_at);
      const date = Number.isFinite(next)
        ? new Date(next).toLocaleString('pt-BR', { dateStyle: 'medium', timeStyle: 'short' }) : '';
      deckEl.innerHTML = `
        <div class="fc-empty glass-panel">
          <h2 tabindex="-1">${this.deck.total_cards ? 'Tudo revisado por enquanto' : 'Seu primeiro cartão'}</h2>
          <p>${date ? `Próxima revisão em ${date}.`
            : 'Conclua uma aula de conversação para praticar as correções aqui.'}</p>
          <button id="fc-reload" class="btn-secondary">Atualizar fila</button>
        </div>
      `;
      deckEl.querySelector('#fc-reload').onclick = () => this.refresh('reload');
      deckEl.querySelector('h2').focus();
      // "Again" can be due in a minute. Wake the queue once without polling.
      const delay = next - Date.now();
      if (delay > 0 && delay <= 3600000) {
        this.reloadTimer = setTimeout(() => this.refresh('reload'), delay + 500);
      }
      return;
    }
    const canListen = this.isFlipped && window.speechSynthesis && window.SpeechSynthesisUtterance;
    const topic = [card.category, card.weak_area].filter(Boolean).join(' · ');
    deckEl.innerHTML = `
      <article class="fc-card glass-panel">
        <div class="fc-row">
          <span class="fc-tag">${this.isFlipped ? 'Resposta natural' : escapeHtml(topic || 'Prática')}</span>
          ${canListen ? '<button id="speak-answer-btn" class="btn-secondary">Ouvir resposta</button>'
            : `<span>${!card.last_reviewed_at ? 'Cartão novo' :
              `Repetições: ${escapeHtml(card.repetitions)} · Intervalo: ${formatInterval(card.interval_days * 86400 || 60)}`}</span>`}
        </div>
        <div class="fc-copy" id="fc-copy">
          ${this.isFlipped ? `
            <p class="fc-phrase" lang="en">${escapeHtml(card.back_answer)}</p>
            ${card.back_explanation ? `<p>${escapeHtml(card.back_explanation)}</p>` : ''}
          ` : `
            <p>Tente responder em voz alta</p>
            <p class="fc-phrase">${escapeHtml(card.front)}</p>
          `}
        </div>
        <button id="flip-btn" class="${this.isFlipped ? 'btn-secondary' : 'btn-primary'}" aria-describedby="fc-copy">
          <kbd class="fc-hint" aria-hidden="true">Espaço</kbd>
          ${this.isFlipped ? 'Ver pergunta' : 'Mostrar resposta'}
        </button>
      </article>
      ${this.isFlipped ? `
        <fieldset class="fc-rating">
          <legend>Como foi lembrar a resposta?</legend>
          <div id="rating-bar" class="fc-grid">
            ${ratings.map(([key, label], i) => {
              const interval = formatInterval(card.review_intervals?.[key]);
              return `<button class="rate-btn rate-${key}" data-rating="${key}" aria-keyshortcuts="${i + 1}">
                <span><kbd aria-hidden="true">${i + 1}</kbd> ${label}</span>
                ${interval ? `<small>Em ${interval}</small>` : ''}
              </button>`;
            }).join('')}
          </div>
        </fieldset>
      ` : ''}
    `;
    const listen = deckEl.querySelector('#speak-answer-btn');
    if (listen) listen.onclick = () => this.speakAnswer();
    deckEl.querySelectorAll('.rate-btn').forEach(btn => {
      btn.onclick = () => this.refresh('review', btn.dataset.rating);
    });
    const flip = deckEl.querySelector('#flip-btn');
    flip.onclick = () => this.flipCard();
    flip.focus();
  }
}

customElements.define('view-flashcards', ViewFlashcards);
