import assert from 'node:assert/strict';
import test from 'node:test';

// Minimal DOM boundary for exercising the Web Component with no browser or real API.
class Element {
  nodes = new Map();
  classList = { remove() {}, toggle() {} };
  querySelector(selector) {
    if (!this.nodes.has(selector)) this.nodes.set(selector, new Element());
    return this.nodes.get(selector);
  }
  querySelectorAll() { return []; }
  focus() {}
  setAttribute() {}
  removeAttribute() {}
}

let Flashcards;
globalThis.window = new EventTarget();
globalThis.HTMLElement = Element;
globalThis.customElements = { define(_, component) { Flashcards = component; } };
await import('../src/components/view-flashcards.js');

const card = {
  id: 5, front: 'A <tag>', back_answer: 'I hear you.', back_explanation: '<img src=x>',
  repetitions: 1, interval_days: 1,
  review_intervals: { again: 60, hard: 259200, good: 518400, easy: 518400 },
};
const due = { due_cards: [card], due_count: 1, total_cards: 1, mastered_count: 0 };
const done = { ...due, due_cards: [], due_count: 0 };

test('hides the answer, escapes both sides and displays server intervals', () => {
  const view = new Flashcards();
  view.deck = due;
  view.renderDeck();
  const deck = view.querySelector('#fc-deck');
  assert.match(deck.innerHTML, /A &lt;tag&gt;/);
  assert.doesNotMatch(deck.innerHTML, /I hear you|data-rating/);
  view.flipCard();
  assert.match(deck.innerHTML, /I hear you/);
  assert.match(deck.innerHTML, /&lt;img src=x&gt;/);
  assert.match(deck.innerHTML, /Em 1 min/);
  assert.match(deck.innerHTML, /Em 3 dias/);
  assert.match(deck.innerHTML, /Em 6 dias/);
});

test('one rating per revealed card even while waiting for a response', async t => {
  const view = new Flashcards();
  view.deck = due;
  let resolve;
  const request = t.mock.method(globalThis, 'fetch', () => new Promise(r => { resolve = r; }));
  await view.refresh('review', 'again');
  assert.equal(request.mock.callCount(), 0);
  view.flipCard();
  const save = view.refresh('review', 'hard');
  await view.refresh('review', 'easy');
  await view.refresh('generate');
  assert.equal(request.mock.callCount(), 1);
  const [url, options] = request.mock.calls[0].arguments;
  assert.equal(url, '/api/flashcards/5/review');
  assert.deepEqual(JSON.parse(options.body), { rating: 'hard' });
  resolve(Response.json(done));
  await save;
  assert.equal(view.reviewedInSession, 1);
  assert.equal(view.isFlipped, false);
  assert.equal(view.card, undefined);
});

test('failed saves require a queue refresh and preserve the answer if still due', async t => {
  const view = new Flashcards();
  view.deck = due;
  view.flipCard();
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  await view.refresh('review', 'hard');
  assert.ok(view.error);
  assert.equal(view.reviewedInSession, 0);
  await view.refresh('review', 'good');
  assert.equal(request.mock.callCount(), 1);
  request.mock.mockImplementation(async () => Response.json(due));
  await view.refresh('reload');
  assert.equal(request.mock.calls[1].arguments[0], '/api/flashcards/due');
  assert.equal(view.error, '');
  assert.equal(view.isFlipped, true);
});

test('Space respects native controls, held keys and modifier shortcuts', () => {
  const view = new Flashcards();
  view.deck = due;
  const space = { code: 'Space', target: {}, preventDefault() {} };
  view.onKeyDown({ ...space, target: { closest: selector => selector.includes('button') } });
  view.onKeyDown({ ...space, repeat: true });
  view.onKeyDown({ ...space, ctrlKey: true });
  assert.equal(view.isFlipped, false);
  view.onKeyDown(space);
  assert.equal(view.isFlipped, true);
});

test('only an empty deck triggers initial generation and disconnect cancels pending work', async t => {
  const view = new Flashcards();
  const request = t.mock.method(globalThis, 'fetch', async url => Response.json(
    url.endsWith('/due') ? { ...done, total_cards: 0 } : { ...due, created_count: 1 },
  ));
  await view.refresh('initial');
  assert.equal(request.mock.callCount(), 2);
  assert.equal(view.card.id, card.id);
  const reload = view.refresh('reload');
  view.disconnectedCallback();
  assert.equal(request.mock.calls[2].arguments[1].signal.aborted, true);
  await reload;
  assert.equal(request.mock.callCount(), 3);
  assert.equal(view.card.id, card.id);
});
