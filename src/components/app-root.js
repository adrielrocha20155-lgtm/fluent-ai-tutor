import './view-missions.js';
import './view-chat.js';
import './view-summary.js';
import './view-flashcards.js';
import './view-auth.js';
import { icon } from '../lib/icons.js';
import { initialPreferences, languageCode, languageOptions, readSetting, saveSetting } from '../lib/preferences.js';

const sections = {
  missions: ['book', 'Aulas'],
  flashcards: ['cards', 'Flashcards'],
  history: ['history', 'Histórico'],
};
const themes = { dark: 'escuro', light: 'claro', system: 'do sistema' };

class AppRoot extends HTMLElement {
  preferences = initialPreferences();
  theme = readSetting('theme', 'dark');
  mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

  connectedCallback() {
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    this.innerHTML = `
      <header class="site-header">
        <div class="header-inner">
          <button id="brand-home" aria-label="FluentIA, voltar às aulas">
            <img src="/fluent.svg" alt="" width="35" height="35">
            <span>Fluent<span>IA</span></span>
          </button>
          <nav aria-label="Principal">
            ${Object.entries(sections).map(([view, [symbol, label]]) =>
              `<button data-page="${view}">${icon(symbol, 18)}${label}</button>`).join('')}
          </nav>
          <div class="header-tools">
            <button id="preferences" aria-haspopup="dialog" title="Idiomas da aula"></button>
            <button id="logout-btn" class="icon-button" hidden title="Sair da conta" style="font-size:.82rem;padding:0 10px;width:auto;">Sair</button>
            <button id="theme-toggle" class="icon-button"></button>
          </div>
        </div>
      </header>
      <dialog aria-labelledby="preferences-title" class="language-dialog">
        <form method="dialog">
          <div class="section-heading">
            <h2 id="preferences-title">Idiomas da aula</h2>
            <button value="cancel" class="icon-button" aria-label="Fechar" type="button">${icon('close')}</button>
          </div>
          <label>Eu falo<select id="from-lang">${languageOptions}</select></label>
          <label>Idioma da imersão<select id="to-lang">${languageOptions}</select></label>
          <p>O modo Tutor, a trilha e os flashcards são de inglês. A escolha do idioma de prática vale para a conversa no modo Imersão.</p>
          <button value="save" class="btn-primary">Salvar preferências</button>
        </form>
      </dialog>
      <main tabindex="-1"></main>
    `;

    this.main = this.querySelector('main');
    this.prefsButton = this.querySelector('#preferences');
    const dialog = this.querySelector('dialog');
    const from = dialog.querySelector('#from-lang');
    const to = dialog.querySelector('#to-lang');
    this.prefsButton.onclick = () => {
      from.value = this.preferences.fromLanguage;
      to.value = this.preferences.language;
      dialog.returnValue = '';
      dialog.showModal();
    };
    dialog.querySelector('[value=cancel]').onclick = () => dialog.close('cancel');
    dialog.onclose = () => {
      if (dialog.returnValue !== 'save') return;
      this.preferences.fromLanguage = from.value;
      this.preferences.language = to.value;
      saveSetting('immergo_language', to.value);
      saveSetting('immergo_from_language', from.value);
      this.showLanguages();
    };
    this.showLanguages();
    if (!Object.hasOwn(themes, this.theme)) this.theme = 'dark';
    this.mediaQuery.addEventListener('change', () => this.applyTheme(), { signal });
    this.querySelector('#theme-toggle').onclick = () => {
      const names = Object.keys(themes);
      this.theme = names[(names.indexOf(this.theme) + 1) % names.length];
      saveSetting('theme', this.theme);
      this.applyTheme();
    };
    this.applyTheme();

    this.querySelector('#brand-home').onclick = () => {
      if (this.view !== 'auth') this.openSection('missions');
    };
    for (const button of this.querySelectorAll('[data-page]')) {
      button.onclick = () => this.openSection(button.dataset.page);
    }
    this.logoutBtn = this.querySelector('#logout-btn');
    this.navEl = this.querySelector('nav');
    this.logoutBtn.onclick = async () => {
      if (this.main.firstElementChild?.requestLeave?.() === false) return;
      await fetch('/api/users/logout', { method: 'POST' }).catch(() => {});
      this.currentUser = null;
      this.showAuth();
    };
    this.addEventListener('auth-success', event => {
      this.currentUser = event.detail?.user || null;
      this.navEl.hidden = false;
      this.logoutBtn.hidden = false;
      this.navigate({ view: 'missions' });
    }, { signal });
    this.addEventListener('navigate', event => this.navigate(event.detail), { signal });
    this.checkSession();
  }

  async checkSession() {
    try {
      const res = await fetch('/api/users/me');
      if (res.status === 401) {
        this.showAuth();
        return;
      }
      if (res.ok) {
        const data = await res.json();
        this.currentUser = data.user;
        this.navEl.hidden = false;
        this.logoutBtn.hidden = Boolean(data.dev_mode);
        this.navigate({ view: 'missions' });
        return;
      }
    } catch {
      // Fallback to missions if status check fails unexpectedly.
    }
    this.navigate({ view: 'missions' });
  }

  showAuth() {
    this.navEl.hidden = true;
    this.logoutBtn.hidden = true;
    this.navigate({ view: 'auth' });
  }

  disconnectedCallback() {
    this.listeners.abort();
  }

  showLanguages() {
    const from = languageCode(this.preferences.fromLanguage);
    const to = languageCode(this.preferences.language);
    this.prefsButton.innerHTML = `${icon('globe', 17)}${from} ${icon('right', 14)} ${to} ${icon('down', 15)}`;
    this.prefsButton.setAttribute('aria-label', `Idiomas da aula, de ${from} para ${to}`);
  }

  applyTheme() {
    const light = this.theme === 'system' ? !this.mediaQuery.matches : this.theme === 'light';
    document.body.classList.toggle('light-mode', light);
    const button = this.querySelector('#theme-toggle');
    button.innerHTML = icon(this.theme === 'system' ? 'system' : light ? 'moon' : 'sun');
    button.title = `Mudar tema (atual ${themes[this.theme]})`;
    button.setAttribute('aria-label', button.title);
  }

  openSection(view) {
    if (this.view === view) {
      window.scrollTo(0, 0);
      return;
    }
    if (this.main.firstElementChild?.requestLeave?.() === false) return;
    this.navigate({ view });
  }

  navigate({ view, mission, result, mode, language, fromLanguage }) {
    const previous = this.view;
    const elementName = {
      auth: 'view-auth',
      chat: 'view-chat', summary: 'view-summary', flashcards: 'view-flashcards',
      missions: 'view-missions', history: 'view-missions',
    }[view];
    if (!elementName) return;
    const page = document.createElement(elementName);
    this.view = view;
    this.dataset.view = view;
    this.prefsButton.hidden = view === 'chat' || view === 'auth';
    if (view === 'chat') {
      page.mode = mode || this.preferences.mode;
      page.language = page.mode === 'immergo_immersive' ? language || this.preferences.language : '🇬🇧 English';
      page.fromLanguage = fromLanguage || this.preferences.fromLanguage;
      page.mission = mission;
    } else if (view === 'summary') {
      page.result = result;
    } else {
      page.preferences = this.preferences;
      page.section = view;
    }
    for (const button of this.querySelectorAll('[data-page]')) {
      const active = button.dataset.page === (result?.fromHistory ? 'history' : view);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    document.title = `${sections[view]?.[1] ?? (view === 'chat' ? 'Sala de aula' : 'Feedback')} · FluentIA`;
    page.classList.add('fade-in');
    this.main.replaceChildren(page);
    if (previous) this.main.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

customElements.define('app-root', AppRoot);
