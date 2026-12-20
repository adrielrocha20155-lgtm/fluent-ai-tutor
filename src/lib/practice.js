export const levels = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];

export function learningPath(curriculum, level, completedIds = []) {
  const completed = new Set(completedIds);
  const lessons = curriculum.filter(item => item.level === level).sort((a, b) => a.order - b.order);
  const next = lessons.find(lesson => !completed.has(lesson.id));
  const count = lessons.filter(lesson => completed.has(lesson.id)).length;
  return { lessons, completed, next, count };
}

const normalize = text => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function matchesLesson(lesson, query) {
  const text = [lesson.title, lesson.module, lesson.grammar_focus, lesson.vocabulary_focus,
    lesson.desc, lesson.methodology, lesson.pronunciation_focus].join(' ');
  return normalize(text).includes(normalize(query.trim()));
}

export function conversationLesson(level, topic) {
  return {
    id: `free-${Date.now()}`,
    level,
    order: 0,
    module: 'Open Conversation',
    title: `Free Topic: ${topic}`,
    methodology: 'CLT',
    grammar_focus: 'Adaptive to your CEFR level & recurring weak areas',
    communicative_function: `Natural 1-on-1 conversation about ${topic}`,
    vocabulary_focus: `Topic vocabulary for: ${topic}`,
    pronunciation_focus: 'Natural rhythm, stress & connected speech',
    desc: `Prática aberta 1-on-1 focada em: ${topic}`,
    warmup_prompt: `Let's warm up briefly and dive into "${topic}".`,
    roleplay_scenario: `Interactive Preply session exploring "${topic}" with real-world follow-up questions.`,
    target_role: 'Preply English Tutor',
    is_free_topic: true,
    custom_topic: topic,
    objectives: [
      `Speak naturally about "${topic}" (70–80% student talking time)`,
      'Practice targeted corrections from your adaptive profile',
      'Wrap up with concrete feedback & homework'
    ]
  };
}

export function reviewLesson(level, profile) {
  const areas = (profile?.top_weak_areas || []).slice(0, 4).map(w => w.area);
  const focusSummary = areas.length ? areas.join(', ') : 'past tenses, prepositions & fluency';
  return {
    id: `review-${Date.now()}`,
    level: profile?.estimated_level || level,
    order: 0,
    module: 'Targeted Error Review',
    title: 'Revisão Focada nos Meus Erros',
    methodology: 'PPP',
    grammar_focus: `Spaced-repetition drill on: ${focusSummary}`,
    communicative_function: 'Self-correction and mastery of recurring mistakes',
    vocabulary_focus: 'Natural phrasing replacements for past mistakes',
    pronunciation_focus: 'Clear endings & natural phrasing',
    desc: `Sessão intensiva para corrigir e consolidar: ${focusSummary}`,
    warmup_prompt: 'Ready for a quick targeted review of your recent speaking focus areas?',
    roleplay_scenario: `Structured 1-on-1 drill & mini-roleplay specifically targeting: ${focusSummary}`,
    target_role: 'Preply English Tutor',
    is_error_review: true,
    objectives: [
      'Review 2–3 exact sentences from your recent lessons',
      'Practice natural replacements in spontaneous speech',
      'Confirm mastery with zero repeated slips'
    ]
  };
}

export function fluencyDrillLesson(level, topic = 'Something memorable from my week or work') {
  return {
    id: `fluency-drill-${Date.now()}`,
    level,
    order: 0,
    mode: 'fluency_drill',
    module: 'Fluency Development (4/3/2)',
    title: `Fluency Drill: ${topic}`,
    methodology: '4/3/2',
    grammar_focus: 'Automaticity & lexical access speed (zero mid-speech corrections)',
    communicative_function: `Retell the same story faster across 3 rounds (2:00 → 1:30 → 1:00)`,
    vocabulary_focus: `Familiar vocabulary for: ${topic}`,
    pronunciation_focus: 'Speech rate, smoothness & reduced hesitation',
    desc: `Treino de fluência em 3 rodadas aceleradas (2m → 90s → 60s) sobre: ${topic}`,
    warmup_prompt: `Tell me about "${topic}" for 2 minutes without worrying about mistakes.`,
    roleplay_scenario: `3-round 4/3/2 fluency drill on "${topic}" with increasing time pressure.`,
    target_role: 'Fluency Coach',
    is_free_topic: true,
    custom_topic: topic,
    objectives: [
      'Rodada 1 (2:00): Fale com liberdade usando vocabulário familiar',
      'Rodada 2 (1:30): Reconte a mesma história com mais agilidade',
      'Rodada 3 (1:00): Versão final rápida, fluida e sem pausas'
    ]
  };
}
