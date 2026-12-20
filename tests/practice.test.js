import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { conversationLesson, learningPath, levels, matchesLesson, reviewLesson } from '../src/lib/practice.js';
import { lessonPrompt } from '../src/lib/lesson-prompt.js';

const curriculum = JSON.parse(readFileSync(new URL('../src/data/lessons.json', import.meta.url)));

test('all 60 lessons have distinct IDs, complete prompts and sequential CEFR paths', () => {
  assert.equal(curriculum.length, 60);
  assert.equal(new Set(curriculum.map(lesson => lesson.id)).size, curriculum.length);
  assert.deepEqual([...new Set(curriculum.map(lesson => lesson.level))].sort(), levels);
  for (const level of levels) {
    const { lessons } = learningPath(curriculum, level);
    for (const [index, lesson] of lessons.entries()) {
      assert.equal(lesson.order, index + 1);
      assert.ok(lesson.warmup_prompt && lesson.grammar_focus && lesson.roleplay_scenario);
      assert.ok(lesson.objectives.length);
      assert.ok(['PPP', 'ESA', 'CLT', 'TBL'].includes(lesson.methodology));
    }
  }
});

test('repeated lessons, free practice and other levels do not inflate completion', () => {
  const path = learningPath(curriculum, 'A2', ['a2-1', 'a2-1', 'a2-3', 'free-1', 'a1-2']);
  assert.equal(path.count, 2);
  assert.equal(path.next.id, 'a2-2');
  const full = learningPath(curriculum, 'A2', path.lessons.map(item => item.id));
  assert.equal(full.count, 14);
  assert.equal(full.next, undefined);
});

test('search matches accents and lesson content independently of letter case', () => {
  const lesson = curriculum.find(item => item.id === 'a1-3');
  assert.ok(matchesLesson(lesson, ' cafe '));
  assert.ok(matchesLesson(lesson, 'POLITE REQUESTS'));
  assert.ok(!matchesLesson(lesson, 'conditionals'));
});

test('conversation, targeted practice and immersion preserve adaptive instructions', () => {
  const free = conversationLesson('C1', 'Design meeting');
  assert.equal(free.methodology, 'CLT');
  assert.equal(free.level, 'C1');
  const immersion = lessonPrompt(free, 'English', 'Portuguese', 'immergo_immersive', null);
  assert.match(immersion, /Speak ONLY English/);
  assert.match(immersion, /Design meeting/);
  assert.match(immersion, /student's current level \(C1\)/);
  const profile = {
    total_lessons: 4, estimated_level: 'B1', estimated_subscore: 42,
    top_weak_areas: [{ area: 'prepositions', count: 2 }],
    recent_needs_work: ['I went home'], recent_homework: 'Tell a story',
  };
  const review = reviewLesson('C1', profile);
  assert.equal(review.methodology, 'PPP');
  assert.equal(review.level, 'B1');
  const guided = lessonPrompt(review, 'English', 'Portuguese', 'preply_tutor', profile);
  for (const text of ['Stage 1', 'Stage 4', 'Recasting', '70–80%', 'prepositions', 'Tell a story', 'I went home', 'complete_mission']) {
    assert.ok(guided.includes(text), text);
  }
});
