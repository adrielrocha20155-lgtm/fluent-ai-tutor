import './view-summary.css';
import { escapeHtml } from '../lib/html.js';
import { icon } from '../lib/icons.js';
import { levels, reviewLesson } from '../lib/practice.js';

function sessionMeta(result) {
  const date = new Date(result.created_at);
  const seconds = Math.floor(result.duration_seconds);
  const metadata = [];
  if (result.level) metadata.push(escapeHtml(result.level));
  if (result.created_at && Number.isFinite(date.getTime())) {
    const label = date.toLocaleString('pt-BR', { dateStyle: 'medium', timeStyle: 'short' });
    metadata.push(`<time datetime="${date.toISOString()}">${label}</time>`);
  }
  if (Number.isFinite(seconds) && seconds > 0) {
    const minutes = Math.floor(seconds / 60);
    metadata.push([minutes && `${minutes} min`, seconds % 60 && `${seconds % 60} s`].filter(Boolean).join(' '));
  }
  return metadata.join(' · ');
}

const categoryLabels = {
  'Pragmatics/Register': 'Pragmática & Tom',
};

function comparison(item) {
  if (typeof item === 'string') return `<p>${escapeHtml(item)}</p>`;
  const category = categoryLabels[item.category] || item.category || 'Correção';
  return `
    <article>
      <h3>${escapeHtml(category)}</h3>
      <div class="report-pair">
        ${item.quote ? `<div><strong>Você disse</strong><span lang="en">${escapeHtml(item.quote)}</span></div>` : ''}
        ${item.correction ? `
          <div class="report-natural">
            <strong>Forma natural</strong>
            <span lang="en">${escapeHtml(item.correction)}</span>
            <div class="shadowing-controls">
              <button type="button" class="shadowing-btn" data-speak="${escapeHtml(item.correction)}" data-rate="0.85" aria-pressed="false" title="Ouvir em ritmo mais lento">Ouvir 0.85x</button>
              <button type="button" class="shadowing-btn" data-speak="${escapeHtml(item.correction)}" data-rate="1.0" aria-pressed="false" title="Ouvir em velocidade natural">Ouvir 1.0x</button>
            </div>
          </div>` : ''}
      </div>
      ${item.explanation ? `<p>${escapeHtml(item.explanation)}</p>` : ''}
    </article>`;
}

function cafPanel(result) {
  const { caf_complexity, caf_accuracy, caf_fluency } = result;
  if (!(caf_complexity || caf_accuracy || caf_fluency)) return '';
  const metrics = [
    ['Complexidade', caf_complexity],
    ['Precisão', caf_accuracy],
    ['Fluência', caf_fluency],
  ];
  return `
    <section class="glass-panel">
      <h2>${icon('bars')} Tríade CAF</h2>
      <div class="caf-bars">
        ${metrics.map(([label, raw]) => {
          const val = Math.max(0, Math.min(100, Math.round(Number(raw) || 0)));
          return `
            <div class="caf-row">
              <div class="caf-row-head"><span>${label}</span><b>${val}/100</b></div>
              <div class="caf-track"><div class="caf-fill" style="width: ${val}%"></div></div>
            </div>`;
        }).join('')}
      </div>
    </section>`;
}

function focusedPractice(result) {
  const level = [result.estimated_cefr, result.level].find(value => levels.includes(value)) || 'A2';
  const areas = result.weak_areas?.length ? result.weak_areas : [result.grammar_focus || result.title || 'fluency'];
  const mission = reviewLesson(level, { top_weak_areas: areas.map(area => ({ area })) });
  // A reopened report may be older than the recent examples in the adaptive profile.
  const examples = (result.needs_work || []).map(item => item?.correction).filter(Boolean).slice(0, 3);
  mission.title = 'Prática focada nesta aula';
  mission.objectives = [
    'Review key phrases from the selected lesson',
    'Use them naturally in 2–3 new situations',
    'Build automaticity with zero pressure',
  ];
  if (examples.length) {
    mission.roleplay_scenario += `. Elicit these natural phrases in new contexts: ${JSON.stringify(examples)}.`;
  }
  return mission;
}

function report(result) {
  const score = Number(result.score);
  const wentWell = result.went_well || result.notes || [];
  const needsWork = (result.needs_work || []).filter(Boolean);
  const tags = result.weak_areas || [];
  return `
    <header class="report-header">
      <div class="report-meta">
        <strong>${result.fromHistory ? icon('history', 17) + ' Relatório da aula' : icon('check', 17) + ' Feedback salvo'}</strong>
        <span>${sessionMeta(result)}</span>
      </div>
      <div class="report-title">
        <h1>${escapeHtml(result.title || 'Resumo da aula')}</h1>
        ${score >= 1 && score <= 5 ? `
          <strong class="report-rating">${icon('star', 18)} Nota ${score}/5</strong>` : ''}
      </div>
      ${result.summary_note ? `<p>${escapeHtml(result.summary_note)}</p>` : ''}
    </header>

    <div class="report-grid">
      <div class="report-column">
        ${wentWell.length ? `
          <section class="glass-panel">
            <h2>${icon('check')} O que você fez bem</h2>
            <ul>${wentWell.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
          </section>` : ''}
        <section class="glass-panel">
          <h2>${icon('chat')} Como falar com mais naturalidade</h2>
          ${needsWork.length ? `<p class="shadowing-tip">Ouça em 0.85x ou 1.0x e repita em voz alta focando no ritmo.</p>` : ''}
          ${result.pragmatics_note ? `
            <div class="pragmatics-note">
              <strong>Pragmática &amp; Tom</strong>
              <p>${escapeHtml(result.pragmatics_note)}</p>
            </div>` : ''}
          ${needsWork.length ? needsWork.map(comparison).join('') : '<p>O tutor não apontou correções nesta aula.</p>'}
        </section>
      </div>
      <div class="report-column">
        ${result.estimated_cefr ? `
          <section class="glass-panel">
            <h2>${icon('trend')} Nível estimado</h2>
            <div class="report-level">
              <strong>CEFR ${escapeHtml(result.estimated_cefr)}</strong>
              ${result.cefr_score_0_100 != null ? `<span>${escapeHtml(result.cefr_score_0_100)}/100</span>` : ''}
            </div>
            ${result.level_reasoning ? `<p>${escapeHtml(result.level_reasoning)}</p>` : ''}
          </section>` : ''}
        ${cafPanel(result)}
        <section class="glass-panel report-actions">
          <h2>${icon('target')} ${result.homework ? 'Tarefa de 5 minutos' : 'Próximos passos'}</h2>
          ${result.homework ? `<p>${escapeHtml(result.homework)}</p>` : ''}
          ${tags.length ? `
            <div class="report-tags">${tags.map(tag => `<span>${escapeHtml(tag)}</span>`).join('')}</div>` : ''}
          <button class="btn-primary" id="practice-mistakes-btn">${icon('microphone', 18)} Praticar por voz</button>
          <button class="btn-secondary" id="review-cards-btn">${icon('cards', 18)} Abrir flashcards</button>
        </section>
      </div>
    </div>
    ${result.transcript_summary ? `
      <details class="glass-panel">
        <summary>Trecho da transcrição</summary>
        <p class="report-transcript" lang="en">${escapeHtml(result.transcript_summary)}</p>
      </details>` : ''}`;
}

class ViewSummary extends HTMLElement {
  set result(value) {
    this._result = value;
    if (this.isConnected) this.render();
  }

  connectedCallback() {
    this.render();
  }

  disconnectedCallback() {
    window.speechSynthesis?.cancel();
  }

  speakPhrase(button) {
    const text = button.dataset.speak;
    const rate = Number(button.dataset.rate) || 1.0;
    const synth = window.speechSynthesis;
    if (!text || !synth || typeof window.SpeechSynthesisUtterance !== 'function') {
      button.textContent = 'Áudio indisponível';
      button.disabled = true;
      return;
    }
    const wasPlaying = button.classList.contains('is-playing');
    synth.cancel();
    for (const btn of this.querySelectorAll('.shadowing-btn')) {
      btn.classList.remove('is-playing');
      btn.setAttribute('aria-pressed', 'false');
    }
    if (wasPlaying) return;

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'en-US';
    utterance.rate = rate;
    const clear = () => {
      button.classList.remove('is-playing');
      button.setAttribute('aria-pressed', 'false');
    };
    utterance.onend = clear;
    utterance.onerror = clear;
    button.classList.add('is-playing');
    button.setAttribute('aria-pressed', 'true');
    synth.speak(utterance);
  }

  navigate(detail) {
    this.dispatchEvent(new CustomEvent('navigate', { bubbles: true, detail }));
  }

  render() {
    const result = this._result;
    if (!result) return;
    this.innerHTML = `
      <div class="lesson-report">
        <button id="home-btn" class="report-back">
          ${icon('right', 18)} ${result.fromHistory ? 'Voltar ao histórico' : 'Voltar às aulas'}
        </button>
        ${result.incomplete ? `
          <section class="glass-panel">
            <h1>Aula encerrada</h1>
            <p>Não houve fala suficiente para gerar o relatório. Na próxima aula, confira se o microfone está ativo e pratique algumas frases em voz alta.</p>
          </section>` : report(result)}
      </div>`;

    this.querySelector('#home-btn').onclick = () => this.navigate({ view: result.fromHistory ? 'history' : 'missions' });
    if (result.incomplete) return;
    this.querySelector('#review-cards-btn').onclick = () => this.navigate({ view: 'flashcards' });
    this.querySelector('#practice-mistakes-btn').onclick = () => this.navigate({
      view: 'chat', mission: focusedPractice(result),
    });
    for (const button of this.querySelectorAll('.shadowing-btn')) {
      button.onclick = () => this.speakPhrase(button);
    }
  }
}

customElements.define('view-summary', ViewSummary);
