// Decorative icons inherit their button or label color.
const paths = {
  book: 'M12 6C9 4 5 4 2 5v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1-7-1-10 1v14',
  cards: 'M5 18 2 7l11-3 1 3 M9 9h12v11H9z M12.5 13h5 M12.5 16h3',
  history: 'M3 4v5h5 M3.4 9A9 9 0 1 1 4 16 M12 7v5l3.5 2',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5',
  moon: 'M20.8 14a9 9 0 1 1-10.9-11 8 8 0 0 0 10.9 11Z',
  system: 'M2 4h20v13H2z M12 17v4 M8 21h8',
  sliders: 'M3 7h4m4 0h10M3 17h10m4 0h4 M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M2 12h20 M12 2c-5 6-5 14 0 20 5-6 5-14 0-20',
  right: 'M4 12h16m-7-7 7 7-7 7',
  chevron: 'm9 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  check: 'm5 12 4 4L19 6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
  close: 'M6 6l12 12M6 18 18 6',
  microphone: 'M9 5a3 3 0 1 1 6 0v7a3 3 0 1 1-6 0z M5 10v2a7 7 0 0 0 14 0v-2 M12 19v3 M9 22h6',
  teacher: 'm2 9 10-5 10 5-10 5z M6 11v5q6 5 12 0v-5 M22 9v6',
  bars: 'M4 10v4 M8 6v12 M12 3v18 M16 7v10 M20 10v4',
  chat: 'M21 11a9 8 0 0 1-9 8q-2 0-4-.8L3 20l1.4-4A9 8 0 1 1 21 11Z M8 11h.1m3.9 0h.1m3.9 0h.1',
  target: 'M21.5 10a9.5 9.5 0 1 1-7.5-7.5 M17 11a5 5 0 1 1-4-4 M12 12l7-7 M17 7V4l3-3v3h3l-3 3z',
  trend: 'M3 18l6-6 4 4 8-10M15 6h6v6',
  star: 'm12 2 3.1 6.5 7 .9-5.1 5 1.3 7-6.3-3.3-6.3 3.3 1.3-7-5.1-5 7-.9z',
  play: 'M6 4.7Q6 3 7.6 4L20 11q1.6 1 0 2L7.6 20Q6 21 6 19.3Z',
  repeat: 'M17 2l4 4-4 4 M3 11V9a3 3 0 0 1 3-3h15 M7 22l-4-4 4-4 M21 13v2a3 3 0 0 1-3 3H3',
  time: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l4 2',
  route: 'M8 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M22 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M8 6h10a3 3 0 0 1 0 6H6a3 3 0 0 0 0 6h10',
};

export function icon(name, size = 20) {
  return `<svg aria-hidden="true" focusable="false" width="${size}" height="${size}" viewBox="0 0 24 24"
    fill="${name === 'play' ? 'currentColor' : 'none'}" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
}
