// The Overseer mark as a guide on the home page. As the page scrolls, the mark leaves the headline,
// settles in the corner and says the line of the part the visitor has reached.
//
// The lines are the page's own text: each part marked data-guide holds one `.says` paragraph. This
// script only chooses which one to show beside the mark (IntersectionObserver); all the motion is
// CSS in site.css. A visitor who asked for reduced motion, or a browser without
// IntersectionObserver, gets none of this: the lines stay where they are written, in each part.
(function () {
  'use strict';
  if (!('IntersectionObserver' in window) || !window.matchMedia) return;
  const root = document.documentElement;
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  // Where the browser ties animations to the scroll position, the flight follows the scroll and ends
  // as the headline's mark leaves the top of the window; elsewhere the mark flies in its own time as
  // soon as the page starts to move.
  const tied = !!window.CSS && CSS.supports('animation-timeline: scroll()');
  let guide = null, line = null, slot = null, edge = null, parts = [], watchers = [], current = null, said = '';
  const reached = new Set();

  // Where the mark starts (over the headline's mark) and how far the page scrolls before it lands.
  // The seat is the corner of the guide's own box, which nothing moves, so this is right wherever
  // the page is scrolled to when it is measured.
  function measure() {
    const corner = guide.getBoundingClientRect();
    const from = slot.getBoundingClientRect();
    const bottom = from.bottom + window.scrollY;
    const range = tied ? Math.round(bottom) : 48;
    root.style.setProperty('--guide-dx', `${from.left - corner.left}px`);
    root.style.setProperty('--guide-dy', `${bottom - corner.bottom}px`);
    root.style.setProperty('--guide-scale', String(guide.querySelector('.guide-seat').offsetWidth / from.width));
    root.style.setProperty('--guide-range', `${range}px`);
    edge.style.top = `${range}px`;
  }

  // Each word is its own element so the line can arrive a word at a time; it is still plain text.
  function say() {
    const source = current && current.querySelector('.says span');
    const text = source ? source.textContent.trim() : '';
    if (!text || text === said) return;
    said = text;
    line.textContent = '';
    text.split(/\s+/).forEach((word, i) => {
      if (i) line.append(' ');
      const span = document.createElement('span');
      span.className = 'w';
      span.style.setProperty('--i', String(i));
      span.textContent = word;
      line.append(span);
    });
    guide.dataset.beat = guide.dataset.beat === 'a' ? 'b' : 'a';
  }

  function start() {
    guide = document.querySelector('.guide');
    slot = document.querySelector('.hero-mark');
    if (!guide || !slot) { root.classList.remove('guided'); return; }
    line = guide.querySelector('.guide-line');
    parts = Array.from(document.querySelectorAll('[data-guide]'));
    edge = document.createElement('i');
    edge.className = 'guide-edge';
    document.body.append(edge);
    root.classList.add('guided');
    guide.hidden = false;
    measure();
    void guide.offsetWidth;                // the mark starts in place: it does not glide there from the corner
    guide.classList.add('ready');
    window.addEventListener('resize', measure);

    // The mark talks about the last part whose top has reached the middle of the window. The watched
    // area is the upper half of the window and everything above it, so a part counts from the moment
    // its top crosses the middle, and a jump down the page (a link, the End key) lands on the right one.
    const middle = new IntersectionObserver(entries => {
      for (const entry of entries) entry.isIntersecting ? reached.add(entry.target) : reached.delete(entry.target);
      const now = parts.filter(part => reached.has(part)).pop();
      if (!now || now === current) return;
      current = now;
      if (root.classList.contains('docked')) say();
    }, { rootMargin: '1000000px 0px -50% 0px' });
    parts.forEach(part => middle.observe(part));

    // The mark has landed once the page has scrolled past the edge; it speaks only from there.
    const landing = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      const docked = !entry.isIntersecting && entry.boundingClientRect.top < 0;
      root.classList.toggle('docked', docked);
      if (docked) say();
    });
    landing.observe(edge);
    watchers = [middle, landing];
  }

  function stop() {
    watchers.forEach(watcher => watcher.disconnect());
    watchers = [];
    reached.clear();
    window.removeEventListener('resize', measure);
    if (edge) edge.remove();
    if (guide) { guide.hidden = true; guide.classList.remove('ready'); line.textContent = ''; }
    current = null; said = '';
    root.classList.remove('guided', 'docked');
  }

  // Before the first paint, so the lines do not show in the page and then move to the mark.
  if (!calm.matches) root.classList.add('guided');
  const ready = () => { if (!calm.matches) start(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready);
  else ready();
  calm.addEventListener('change', () => { stop(); if (!calm.matches) start(); });
})();
