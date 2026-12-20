let scriptReady;

function loadScript(siteKey) {
  if (!scriptReady) {
    scriptReady = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://www.google.com/recaptcha/enterprise.js?render=' + encodeURIComponent(siteKey);
      script.onload = () => window.grecaptcha.enterprise.ready(resolve);
      script.onerror = () => reject(new Error('reCAPTCHA unavailable'));
      document.head.append(script);
    }).catch(error => {
      scriptReady = null;
      throw error;
    });
  }
  return scriptReady;
}

export async function getRecaptchaToken() {
  const signal = AbortSignal.timeout(10000);
  const response = await fetch('/api/status', { signal });
  if (!response.ok) throw new Error('Tutor unavailable');
  const { recaptcha_site_key: key } = await response.json();
  if (!key) return null;

  let timeout;
  try {
    return await Promise.race([
      loadScript(key).then(() => window.grecaptcha.enterprise.execute(key, { action: 'LOGIN' })),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new DOMException('reCAPTCHA timeout', 'TimeoutError')), 10000);
      }),
    ]);
  } catch (error) {
    scriptReady = null;
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
