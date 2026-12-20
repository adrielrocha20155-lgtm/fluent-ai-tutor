/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { icon } from '../lib/icons.js';
import { languageCode } from '../lib/preferences.js';

class LiveTranscript extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.followLatest = true;
    this.render();
    this.container = this.shadowRoot.querySelector('.transcript-container');
    this.latest = this.shadowRoot.querySelector('button');
    this.status = this.shadowRoot.querySelector('[role="status"]');
    this.container.addEventListener('scroll', () => {
      const { scrollHeight, scrollTop, clientHeight } = this.container;
      if (!clientHeight) return;
      this.followLatest = scrollHeight - scrollTop - clientHeight < 20;
      this.latest.hidden = this.followLatest;
    });
    this.latest.onclick = () => {
      this.followLatest = true;
      this.latest.hidden = true;
      this.container.focus({ preventScroll: true });
      this.scrollToLatest();
    };
    // Space scrolls the transcript or activates its button, without toggling the mic.
    this.shadowRoot.addEventListener('keydown', event => {
      if (event.code === 'Space') event.stopPropagation();
    });
    this.resizeObserver = new ResizeObserver(() => this.scrollToLatest());
  }

  connectedCallback() {
    this.resizeObserver.observe(this.container);
  }

  disconnectedCallback() {
    this.resizeObserver.disconnect();
    cancelAnimationFrame(this.scrollFrame);
    this.scrollFrame = null;
  }

  scrollToLatest() {
    if (!this.followLatest || this.scrollFrame != null || !this.isConnected) return;
    this.scrollFrame = requestAnimationFrame(() => {
      this.scrollFrame = null;
      if (this.followLatest) this.container.scrollTop = this.container.scrollHeight;
    });
  }

  addInputTranscript(text) {
    this.updateTranscript('user', text);
  }

  addOutputTranscript(text) {
    this.updateTranscript('model', text);
  }

  addNoticingPill({ said, natural, rule_hint } = {}) {
    if (!said && !natural) return;
    this.shadowRoot.querySelector('.empty')?.remove();
    const pill = document.createElement('div');
    pill.className = 'noticing-pill';
    pill.setAttribute('role', 'note');

    const badge = document.createElement('span');
    badge.className = 'noticing-badge';
    badge.textContent = 'Noticing';
    pill.append(badge);

    const pair = document.createElement('span');
    pair.className = 'noticing-pair';
    if (said) {
      const s = document.createElement('s');
      s.lang = 'en';
      s.textContent = said;
      pair.append(s, ' → ');
    }
    if (natural) {
      const strong = document.createElement('strong');
      strong.lang = 'en';
      strong.textContent = natural;
      pair.append(strong);
    }
    pill.append(pair);

    if (rule_hint) {
      const hint = document.createElement('span');
      hint.className = 'noticing-hint';
      hint.textContent = rule_hint;
      pill.append(hint);
    }

    const target = this.lastUserBubble || this.container;
    target.append(pill);
    this.scrollToLatest();
  }

  finalizeAll() {
    if (!this.turn) return;
    // Announce the completed turn once instead of reading individual syllables.
    this.status.replaceChildren(this.turn.label + '. ', this.turn.message.cloneNode(true));
    this.turn = null;
  }

  updateTranscript(role, chunk) {
    if (!chunk) return;
    if (this.turn && this.turn.role !== role) this.finalizeAll();
    if (!this.turn) {
      if (!chunk.trim()) return;
      this.shadowRoot.querySelector('.empty')?.remove();
      const bubble = document.createElement('div');
      bubble.className = 'bubble ' + role;
      const speaker = document.createElement('strong');
      speaker.textContent = role === 'user' ? 'Você' : 'Tutor';
      const message = document.createElement('p');
      message.lang = languageCode(this.closest('view-chat')?.language)?.toLowerCase() || 'en';
      message.dir = 'auto';
      const text = document.createTextNode('');
      message.append(text);
      bubble.append(speaker, message);
      this.container.append(bubble);
      if (role === 'user') this.lastUserBubble = bubble;
      this.turn = { role, text, message, label: speaker.textContent };
    }

    // Only a speaker change or finalizeAll ends the turn. Subwords such as
    // " cook" + "ed" must keep the original spaces, even across STT segments.
    this.turn.text.appendData(chunk);
    this.scrollToLatest();
  }

  render() {
    this.shadowRoot.innerHTML = `
      <style>
        :host {
          display: block;
          position: relative;
          overflow: hidden;
          min-width: 0;
        }
        .transcript-container {
          position: absolute;
          inset: 0;
          overflow-y: auto;
          scrollbar-width: thin;
          padding: 16px;
        }
        .transcript-container:focus-visible,
        button:focus-visible {
          outline: 2px solid var(--color-accent-secondary);
          outline-offset: -3px;
        }
        .empty {
          display: grid;
          align-content: center;
          justify-items: center;
          gap: 12px;
          text-align: center;
          margin: auto;
          max-width: 34ch;
          min-height: 100%;
          color: var(--color-text-sub);
          font-size: .95rem;
          line-height: 1.6;
        }
        .empty svg { color: var(--color-accent-secondary); }
        .bubble {
          width: fit-content;
          max-width: 88%;
          box-sizing: border-box;
          padding: 10px 14px;
          border-radius: 4px 14px 14px;
          background: var(--color-surface-elevated);
          color: var(--color-text-main);
          overflow-wrap: anywhere;
        }
        .bubble + .bubble { margin-top: 14px; }
        .bubble.user {
          margin-inline-start: auto;
          background: rgba(var(--color-accent-primary-rgb), .13);
          border-radius: 14px 4px 14px 14px;
        }
        strong {
          display: block;
          font-size: .8rem;
          color: var(--color-text-sub);
        }
        .user strong { color: var(--color-accent-secondary); }
        p {
          margin: 3px 0 0;
          line-height: 1.55;
        }
        .noticing-pill {
          display: flex;
          flex-wrap: wrap;
          align-items: baseline;
          gap: 6px 8px;
          margin-top: 8px;
          padding: 6px 10px;
          border-radius: 10px;
          border: 1px solid color-mix(in srgb, var(--color-accent-secondary) 32%, transparent);
          background: color-mix(in srgb, var(--color-accent-secondary) 10%, var(--color-surface));
          font-size: .8rem;
          line-height: 1.4;
          color: var(--color-text-main);
        }
        .noticing-badge {
          font-size: .68rem;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: .04em;
          color: var(--color-accent-secondary);
        }
        .noticing-pair s { color: var(--color-text-sub); }
        .noticing-pair strong {
          display: inline;
          font-size: inherit;
          color: var(--color-accent-secondary);
        }
        .noticing-hint {
          color: var(--color-text-sub);
          font-size: .76rem;
        }
        button {
          position: absolute;
          inset: auto 50% 10px auto;
          transform: translateX(50%);
          background: var(--color-surface);
          color: var(--color-accent-secondary);
          border: var(--glass-border);
          border-radius: var(--radius-full);
          box-shadow: var(--shadow-sm);
          padding: 10px 16px;
          font: 700 .85rem var(--font-body);
          white-space: nowrap;
          cursor: pointer;
        }
        [role="status"] {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip-path: inset(50%);
        }
      </style>
      <div class="transcript-container" role="region" aria-label="Falas da aula" tabindex="0">
        <div class="empty">
          ${icon('chat', 32)}
          Fale no seu ritmo. Suas falas e as do tutor vão aparecer aqui durante a aula.
        </div>
      </div>
      <button hidden>Ir para a última fala ↓</button>
      <div role="status" aria-atomic="true"></div>
    `;
  }
}

customElements.define('live-transcript', LiveTranscript);
