import { escapeHtml } from '../lib/html.js';

class ViewAuth extends HTMLElement {
  mode = 'login';
  inviteRequired = true;
  error = '';
  busy = false;

  async connectedCallback() {
    try {
      const res = await fetch('/api/status');
      if (res.ok) {
        const status = await res.json();
        this.inviteRequired = Boolean(status.invite_required);
      }
    } catch {
      // Default to showing invite field safely.
    }
    this.render();
  }

  render() {
    const isRegister = this.mode === 'register';
    this.innerHTML = `
      <style>
        .auth-shell {
          max-width: 440px;
          margin: clamp(28px, 7vh, 72px) auto;
          padding: 0 16px 40px;
        }
        .auth-card {
          padding: clamp(22px, 4vw, 32px);
          display: grid;
          gap: 18px;
        }
        .auth-card h1 {
          margin: 0;
          font-size: 1.55rem;
        }
        .auth-sub {
          margin: 4px 0 0;
          color: var(--color-text-sub);
          font-size: .92rem;
        }
        .auth-tabs {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 6px;
          padding: 4px;
          border-radius: var(--radius-md);
          background: var(--color-surface-elevated);
        }
        .auth-tabs button {
          min-height: 40px;
          border: 0;
          border-radius: calc(var(--radius-md) - 2px);
          background: transparent;
          color: var(--color-text-sub);
          font-weight: 700;
          cursor: pointer;
        }
        .auth-tabs button[aria-pressed="true"] {
          background: var(--color-surface);
          color: var(--color-text-main);
          box-shadow: 0 1px 4px rgba(0, 0, 0, .18);
        }
        .auth-form {
          display: grid;
          gap: 14px;
        }
        .auth-form label {
          display: grid;
          gap: 6px;
          font-size: .88rem;
          font-weight: 600;
          color: var(--color-text-sub);
        }
        .auth-form input {
          min-height: 44px;
          padding: 10px 12px;
          border-radius: var(--radius-md);
          border: 1px solid var(--color-border);
          background: var(--color-surface-elevated);
          color: var(--color-text-main);
          font: inherit;
        }
        .auth-error {
          margin: 0;
          padding: 10px 12px;
          border-radius: var(--radius-md);
          background: rgba(248, 113, 113, .14);
          border: 1px solid rgba(248, 113, 113, .4);
          color: #fca5a5;
          font-size: .88rem;
          font-weight: 600;
        }
        .auth-submit {
          min-height: 46px;
          margin-top: 4px;
        }
      </style>
      <div class="auth-shell">
        <section class="glass-panel auth-card">
          <div>
            <h1>${isRegister ? 'Criar conta no FluentIA' : 'Entrar no FluentIA'}</h1>
            <p class="auth-sub">Seu progresso CEFR, histórico e flashcards ficam salvos na sua conta.</p>
          </div>
          <div class="auth-tabs" role="group" aria-label="Modo de acesso">
            <button type="button" data-auth-mode="login" aria-pressed="${!isRegister}">Entrar</button>
            <button type="button" data-auth-mode="register" aria-pressed="${isRegister}">Criar conta</button>
          </div>
          ${this.error ? `<p class="auth-error" role="alert">${escapeHtml(this.error)}</p>` : ''}
          <form class="auth-form" id="auth-form">
            ${isRegister ? `
              <label>
                Seu nome
                <input type="text" name="display_name" placeholder="Ex: Maria Silva" autocomplete="name" required>
              </label>` : ''}
            <label>
              E-mail
              <input type="email" name="email" placeholder="voce@email.com" autocomplete="email" required>
            </label>
            <label>
              Senha
              <input type="password" name="password" placeholder="Mínimo 6 caracteres" minlength="6" autocomplete="${isRegister ? 'new-password' : 'current-password'}" required>
            </label>
            ${isRegister && this.inviteRequired ? `
              <label>
                Código de convite
                <input type="text" name="invite_code" placeholder="Código enviado pelo administrador" required>
              </label>` : ''}
            <button type="submit" class="btn-primary auth-submit" ${this.busy ? 'disabled' : ''}>
              ${this.busy ? 'Aguarde…' : (isRegister ? 'Criar minha conta' : 'Entrar')}
            </button>
          </form>
        </section>
      </div>
    `;

    for (const btn of this.querySelectorAll('[data-auth-mode]')) {
      btn.onclick = () => {
        this.mode = btn.dataset.authMode;
        this.error = '';
        this.render();
      };
    }

    this.querySelector('#auth-form').onsubmit = async event => {
      event.preventDefault();
      if (this.busy) return;
      const form = new FormData(event.currentTarget);
      const payload = Object.fromEntries(form.entries());
      const endpoint = isRegister ? '/api/users/register' : '/api/users/login';
      this.busy = true;
      this.error = '';
      this.render();
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          this.error = data.detail || 'Não foi possível autenticar. Confira seus dados.';
          this.busy = false;
          this.render();
          return;
        }
        this.dispatchEvent(new CustomEvent('auth-success', { bubbles: true, detail: { user: data.user } }));
      } catch {
        this.error = 'Erro de conexão com o servidor. Tente novamente.';
        this.busy = false;
        this.render();
      }
    };
  }
}

customElements.define('view-auth', ViewAuth);
