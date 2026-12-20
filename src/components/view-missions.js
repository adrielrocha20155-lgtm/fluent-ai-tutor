import lessons from '../data/lessons.json';
import { escapeHtml as esc } from '../lib/html.js';
import { icon } from '../lib/icons.js';
import { readSetting, saveSetting } from '../lib/preferences.js';
import { levels, learningPath, matchesLesson, conversationLesson, reviewLesson, fluencyDrillLesson } from '../lib/practice.js';
import './view-missions.css';

const topics = [
  ['Entrevista de TI', 'IT Job Interview (Behavioral & Tech)'],
  ['Viagem', 'Airport, Hotel & Travel Situations'],
  ['Reunião', 'Daily Standup & Technical Meeting'],
  ['Dia a dia', 'Casual Everyday Conversation'],
];

const number = value => String(value).padStart(2, '0');
const score = value => value ? Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) : '—';

async function load(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Failed to load study data');
  return response.json();
}

class ViewMissions extends HTMLElement {
  level = readSetting('preply_level');
  profile = null;
  history = [];
  deck = null;
  pendingSave = Promise.resolve();

  connectedCallback() {
    this.innerHTML = `
      <div class="container study">
        <div class="study-heading section-heading">
          <h1>${this.section === 'history' ? 'Histórico de aulas' : 'Minhas aulas'}</h1>
          <div class="segmented mode-switch" role="group" aria-label="Modo da aula">
            <button id="mode-teacher" data-mode="preply_tutor" title="O tutor pode explicar no seu idioma">${icon('teacher', 18)} Tutor 1 a 1</button>
            <button id="mode-immersive" data-mode="immergo_immersive" title="Conversa apenas no idioma praticado">${icon('bars', 18)} Imersão</button>
          </div>
        </div>
        <div class="study-notice" role="status"></div>
        <div id="study-content" aria-busy="true"><div class="skeleton"></div></div>
      </div>`;
    this.content = this.querySelector('#study-content');
    this.refreshMode();
    this.addEventListener('click', this.handleClick);
    this.loadData();
  }

  async loadData() {
    const topic = this.querySelector('#free-topic-input')?.value;
    const query = this.search?.value;
    this.content.setAttribute('aria-busy', 'true');
    this.notice('Carregando seu progresso…');
    const history = this.section === 'history';
    const [progress, cards] = await Promise.allSettled(history
      ? [load('/api/lessons/history?limit=100')]
      : [load('/api/lessons/profile'), load('/api/flashcards/due?limit=1')]);
    if (!this.isConnected) return;
    this.profile = history ? progress.value?.profile : progress.value;
    this.history = progress.value?.history || [];
    this.deck = cards?.value;
    if (!levels.includes(this.level)) {
      this.level = levels.includes(this.profile?.current_level) ? this.profile.current_level : 'A2';
    }
    const missing = [!this.profile && 'o progresso', !history && !this.deck && 'os flashcards'].filter(Boolean);
    this.notice(missing.length ? `Não foi possível carregar ${missing.join(' e ')}.` : '', true);
    this.content.setAttribute('aria-busy', 'false');
    if (history) this.renderHistory();
    else {
      this.renderDashboard();
      if (topic) this.querySelector('#free-topic-input').value = topic;
      if (query) {
        this.search.value = query;
        this.renderLessons();
      }
    }
  }

  notice(message, retry = false) {
    const notice = this.querySelector('.study-notice');
    notice.textContent = message;
    if (message && retry) notice.insertAdjacentHTML('beforeend', '<button data-action="retry">Tentar novamente</button>');
  }

  refreshMode() {
    for (const button of this.querySelectorAll('[data-mode]')) {
      button.setAttribute('aria-pressed', button.dataset.mode === this.preferences.mode);
    }
  }

  handleClick = event => {
    const button = event.target.closest('button');
    if (!button) return;
    const { level, mode, lesson, record, topic, action } = button.dataset;
    if (mode) {
      this.preferences.mode = mode;
      saveSetting('immergo_mode', mode);
      this.refreshMode();
    } else if (level && level !== this.level) {
      this.selectLevel(level);
    } else if (lesson) {
      this.launch(lessons.find(item => item.id === lesson));
    } else if (record) {
      this.go({ view: 'summary', result: { ...this.history[Number(record)], fromHistory: true } });
    } else if (topic) {
      const input = this.querySelector('#free-topic-input');
      input.value = topic;
      input.focus();
    } else if (action === 'retry') {
      this.loadData();
    } else if (action === 'review') {
      const targeted = this.profile?.recent_needs_work?.length || this.profile?.top_weak_areas?.length;
      this.launch(targeted ? reviewLesson(this.level, this.profile)
        : conversationLesson(this.level, 'Everyday English Conversation & Fluency'));
    } else if (action === 'fluency_drill') {
      const topic = this.querySelector('#free-topic-input')?.value.trim()
        || 'Something memorable from my week or work';
      this.launch(fluencyDrillLesson(this.level, topic));
    } else if (action === 'clear') {
      this.search.value = '';
      this.renderLessons();
      this.search.focus();
    } else if (action) {
      this.go({ view: action });
    }
  };

  selectLevel(level) {
    this.level = level;
    saveSetting('preply_level', level);
    this.search.value = '';
    this.renderPath();
    this.querySelector(`[data-level="${level}"]`).focus({ preventScroll: true });
    // Preserve selection order when a student quickly explores several levels.
    this.pendingSave = this.pendingSave.then(async () => {
      const response = await fetch('/api/lessons/profile/level', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ level }),
        signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) throw new Error();
    }).catch(() => {
      if (this.isConnected && this.level === level) this.notice('O nível escolhido ficou salvo apenas neste navegador.');
    });
  }

  go(detail) {
    this.dispatchEvent(new CustomEvent('navigate', { bubbles: true, detail }));
  }

  launch(mission) {
    if (mission) this.go({ view: 'chat', mission, ...this.preferences });
  }

  renderDashboard() {
    this.content.innerHTML = `
      <div class="study-grid">
        <section class="featured" aria-label="Aula em destaque"></section>
        <section id="progress" class="study-panel"></section>
        <section class="curriculum" aria-label="Trilha de estudos">
          <div class="section-heading">
            <h2>Trilha de estudos</h2>
            <label class="search-box">${icon('search', 17)}
              <input id="search" type="search" placeholder="Buscar neste nível" aria-label="Buscar aulas neste nível">
            </label>
          </div>
          <div id="level-tabs" role="group" aria-label="Nível da trilha"></div>
          <div class="missions-list"></div>
        </section>
        <aside class="practice-tools">
          <section class="study-panel">
            <h2><span class="tile violet">${icon('microphone', 21)}</span>Conversação livre</h2>
            <p>Escolha um cenário ou proponha um tema para praticar com o tutor.</p>
            <div class="chips">
              ${topics.map(([label, topic]) => `<button data-topic="${esc(topic)}">${label}</button>`).join('')}
            </div>
            <form id="free-form">
              <input id="free-topic-input" maxlength="200" placeholder="Seu tema de conversa" aria-label="Tema da conversa">
              <button id="start-free-lesson-btn" title="Abrir conversa" aria-label="Abrir conversa">${icon('right')}</button>
            </form>
            <div class="drill-launch">
              <button id="start-fluency-drill-btn" type="button" class="btn-secondary" data-action="fluency_drill">
                ${icon('bars', 17)} Fluency Drill (2m → 90s → 60s)
              </button>
              <small>3 rodadas aceleradas para destravar a fala sem correções no meio.</small>
            </div>
          </section>
          ${this.focusPanel()}
          <details class="study-panel lesson-guide">
            <summary>Como funciona a aula?</summary>
            <p>No modo Tutor, você faz um aquecimento, aprende uma estrutura e pratica em uma situação real. Em Imersão, a conversa acontece só no idioma escolhido.</p>
            <p>Você fala a maior parte do tempo. O tutor adapta o vocabulário ao seu nível e retoma suas frases com correções naturais, sem interromper seu raciocínio.</p>
            <p>No final, reveja o feedback, a tarefa de cinco minutos e os cartões de revisão.</p>
          </details>
        </aside>
      </div>`;
    this.search = this.querySelector('#search');
    this.search.oninput = () => this.renderLessons();
    this.querySelector('#free-form').onsubmit = event => {
      event.preventDefault();
      const topic = this.querySelector('#free-topic-input').value.trim() || 'Everyday English Conversation & Fluency';
      this.launch(conversationLesson(this.level, topic));
    };
    this.renderPath();
  }

  renderPath() {
    this.path = learningPath(lessons, this.level, this.profile?.completed_lesson_ids);
    const { lessons: current, count, next } = this.path;
    const featured = next || current[0];
    const total = this.profile?.total_lessons;
    const due = Number(this.deck?.due_count || 0);
    const percentage = Math.round(100 * count / current.length);
    this.querySelector('.featured').innerHTML = `
      <div class="lesson-kicker">
        <span>${!this.profile ? 'Aula em destaque' : next ? 'Próxima aula' : 'Nível concluído'}</span>
        ${this.level} · Aula ${number(featured.order)}
      </div>
      <h2 lang="en">${esc(featured.title)}</h2>
      <p lang="en">${esc(featured.desc)}</p>
      <button id="start-btn" data-lesson="${featured.id}">${icon(next ? 'play' : 'repeat', 16)} ${next ? 'Começar aula' : 'Revisar nível'}</button>`;

    this.querySelector('#progress').innerHTML = `
      <div class="section-heading">
        <h2>Seu progresso</h2>
        <button data-action="history" class="text-link" id="toggle-history-btn">Histórico ${icon('chevron', 15)}</button>
      </div>
      <div class="path-stats">
        <div class="progress-ring" style="--progress: ${percentage}%"><span>${this.level}</span></div>
        <div>
          <strong>${this.profile ? `${count} de ${current.length} aulas` : 'Nível selecionado'}</strong>
          <span>${this.profile ? `${percentage}% da trilha ${this.level}` : this.level}</span>
          ${this.profile?.level_reasoning ? `<span class="cefr-estimate">Estimativa CEFR ${esc(this.profile.estimated_level)} · ${esc(this.profile.estimated_subscore)}/100</span>` : ''}
        </div>
      </div>
      <div class="study-stats">
        <div>${icon('book', 17)} <b>${total ?? '—'}</b> ${total === 1 ? 'aula feita' : 'aulas feitas'}</div>
        <div>${icon('star', 17)} ${total ? `<b>${score(this.profile.average_score)}</b> de média` : 'Sem média'}</div>
      </div>
      ${this.cafSummary()}
      <button class="review-link" data-action="flashcards" id="open-flashcards-btn">
        ${icon('cards')} ${due ? `${due} ${due === 1 ? 'cartão para revisar' : 'cartões para revisar'}` : due === 0 && this.deck?.total_cards ? 'Revisões em dia' : 'Ver flashcards'}
        ${icon('right', 17)}
      </button>`;

    this.querySelector('#level-tabs').innerHTML = levels.map(level => {
      const path = learningPath(lessons, level, this.profile?.completed_lesson_ids);
      return `<button data-level="${level}" aria-pressed="${level === this.level}">
        ${level} <small>${this.profile ? `${path.count}/${path.lessons.length}` : ''}</small>
      </button>`;
    }).join('');
    this.renderLessons();
  }

  renderLessons() {
    const { lessons: current, completed, next } = this.path;
    this.querySelector('.missions-list').innerHTML = current
      .filter(lesson => matchesLesson(lesson, this.search.value))
      .map(lesson => {
        const done = completed.has(lesson.id);
        const active = next === lesson && this.profile;
        return `
          <button class="mission-card ${done ? 'done' : active ? 'next' : ''}" data-lesson="${lesson.id}">
            <span class="lesson-order">${done ? icon('check', 19) : number(lesson.order)}</span>
            <span class="lesson-copy" lang="en">
              <strong>${esc(lesson.title)}</strong>
              <span>${esc(lesson.grammar_focus)}</span>
            </span>
            <span class="method">${done ? 'Concluída' : esc(lesson.methodology)}</span>
            ${icon('chevron', 18)}
          </button>`;
      }).join('') || `<div class="study-panel no-results" role="status">
        Nenhuma aula encontrada em ${this.level}. <button data-action="clear" class="text-link">Limpar busca</button>
      </div>`;
  }

  cafSummary() {
    const caf = this.profile?.caf_averages;
    if (!caf || !(caf.complexity || caf.accuracy || caf.fluency)) return '';
    const metrics = [
      ['Complexidade', caf.complexity],
      ['Precisão', caf.accuracy],
      ['Fluência', caf.fluency],
    ];
    return `
      <div class="caf-bars" aria-label="Médias CAF">
        ${metrics.map(([label, raw]) => {
          const val = Math.max(0, Math.min(100, Math.round(Number(raw) || 0)));
          return `
            <div class="caf-row">
              <div class="caf-row-head"><span>${label}</span><b>${val}</b></div>
              <div class="caf-track"><div class="caf-fill" style="width: ${val}%"></div></div>
            </div>`;
        }).join('')}
      </div>`;
  }

  focusPanel() {
    const profile = this.profile;
    const mistakes = (profile?.detailed_mistakes || []).slice(0, 3);
    const hasPractice = profile?.recent_needs_work?.length || profile?.top_weak_areas?.length;
    return `
      <section class="study-panel focus">
        <h2><span class="tile amber">${icon('target', 21)}</span>Prática focada</h2>
        ${hasPractice ? `
          <div class="chips">${profile.top_weak_areas.slice(0, 5).map(({ area, count }) =>
            `<span>${esc(area)} · ${esc(count)}×</span>`).join('')}</div>
          ${mistakes.map(({ quote, correction, explanation }) => `
            <details>
              <summary><s lang="en">${esc(quote)}</s><strong lang="en">${esc(correction)}</strong></summary>
              <p>${esc(explanation)}</p>
            </details>`).join('')}
        ` : '<p>Após as aulas, suas correções aparecem aqui para você praticar em voz alta.</p>'}
        <button id="start-error-review-btn" class="btn-secondary" data-action="review">
          ${icon('bars', 18)} ${hasPractice ? 'Praticar correções' : 'Treinar fluência'}
        </button>
      </section>`;
  }

  renderHistory() {
    const profile = this.profile;
    const hasEstimate = Boolean(profile?.level_reasoning || this.history.some(item => item.estimated_cefr));
    const date = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeStyle: 'short' });
    const formatDate = value => Number.isFinite(Date.parse(value)) ? date.format(new Date(value)) : 'Data indisponível';
    this.content.innerHTML = `
      <div class="study-grid">
        <section class="curriculum">
          ${this.history.length ? `
            <p>${this.history.length < profile.total_lessons ? 'Últimas 100 aulas. ' : ''}Abra uma aula para rever o feedback e a tarefa.</p>
            <div class="missions-list">
              ${this.history.map((item, index) => `
                <button class="mission-card" data-record="${index}">
                  <span class="lesson-order">${esc(item.level)}</span>
                  <span class="lesson-copy">
                    <strong>${esc(item.title)}</strong>
                    <span>${esc(formatDate(item.created_at))} · ${esc(item.mode === 'immergo_immersive' ? 'Imersão' : 'Tutor 1 a 1')}</span>
                  </span>
                  <span class="history-score">${icon('star', 16)} ${score(item.score)}</span>
                  ${icon('chevron', 18)}
                </button>`).join('')}
            </div>` : `
            <div class="study-panel">
              <h2>${profile ? 'Sua primeira aula começa aqui' : 'Histórico indisponível'}</h2>
              <p>${profile ? 'Conclua uma aula por voz para ver seu feedback e acompanhar sua evolução.' : 'Tente carregar o histórico novamente.'}</p>
              <button class="btn-primary" data-action="missions">Ver aulas</button>
            </div>`}
        </section>
        <aside class="practice-tools">
          <section class="study-panel">
            <h2><span class="tile">${icon('trend')}</span>Nível estimado</h2>
            ${hasEstimate ? `<strong>CEFR ${esc(profile.estimated_level)} · ${esc(profile.estimated_subscore)}/100</strong>` : ''}
            <p>${esc(profile?.level_reasoning || (hasEstimate ? 'Estimativa baseada nas aulas avaliadas.' : 'Sua estimativa CEFR aparece após a primeira avaliação de nível.'))}</p>
          </section>
          ${this.focusPanel()}
        </aside>
      </div>`;
  }
}

customElements.define('view-missions', ViewMissions);
