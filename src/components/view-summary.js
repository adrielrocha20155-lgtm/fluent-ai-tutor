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

function comparison(item) {
  if (typeof item === 'string') return `<p>${escapeHtml(item)}</p>`;
  return `
    <article>
      <h3>${escapeHtml(item.category || 'Correção')}</h3>
      <div class="report-pair">
        ${item.quote ? `<div><strong>Você disse</strong><span lang="en">${escapeHtml(item.quote)}</span></div>` : ''}
        ${item.correction ? `<div class="report-natural"><strong>Forma natural</strong><span lang="en">${escapeHtml(item.correction)}</span></div>` : ''}
      </div>
      ${item.explanation ? `<p>${escapeHtml(item.explanation)}</p>` : ''}
    </article>`;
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
  }
}

customElements.define('view-summary', ViewSummary);
