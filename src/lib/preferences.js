const languages = {
  PT: ['🇧🇷 Portuguese', 'Português'],
  EN: ['🇬🇧 English', 'Inglês'],
  ES: ['🇪🇸 Spanish', 'Espanhol'],
  FR: ['🇫🇷 French', 'Francês'],
  DE: ['🇩🇪 German', 'Alemão'],
  IT: ['🇮🇹 Italian', 'Italiano'],
  JA: ['🇯🇵 Japanese', 'Japonês'],
  KO: ['🇰🇷 Korean', 'Coreano'],
};

export function readSetting(key, fallback) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

export function saveSetting(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Keep this session usable in browsers with blocked storage.
  }
}

export const languageOptions = Object.entries(languages)
  .map(([code, [value, label]]) => `<option value="${value}">${label} (${code})</option>`).join('');

export function languageCode(value) {
  return Object.keys(languages).find(code => languages[code][0] === value);
}

function loadLanguage(key, fallback) {
  const value = readSetting(key);
  return languageCode(value) ? value : languages[fallback][0];
}

export function initialPreferences() {
  return {
    language: loadLanguage('immergo_language', 'EN'),
    fromLanguage: loadLanguage('immergo_from_language', 'PT'),
    mode: readSetting('immergo_mode') === 'immergo_immersive' ? 'immergo_immersive' : 'preply_tutor',
  };
}
