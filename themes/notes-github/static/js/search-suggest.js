// search-suggest.js — suggestions while you type in the search box at the top.
//
// * Type two letters or more: the best matching notes appear below the box,
//   with the folder they are in and a piece of text around the match.
// * ↑ / ↓ choose, Enter opens the chosen note, Esc closes the list.
//   Enter without choosing (or "Show all results") gives the full result
//   list of search.js, as before.
// * Press / anywhere on the page to jump to the search box.
//
// It uses the same index as search.js (window.siteSearchData, from
// /index.json or /nl/index.json) but searches fuzzily, so typos and
// half-typed words also match; titles count most.
(() => {
  const form = document.getElementById('search-form');
  const input = form && form.querySelector('input[name="q"]');
  if (!input || typeof Fuse === 'undefined') return;

  const nl = document.documentElement.lang === 'nl';
  const T = nl
    ? { all: 'Toon alle resultaten voor', none: 'Niets gevonden voor', home: 'Start' }
    : { all: 'Show all results for', none: 'Nothing found for', home: 'Home' };
  const MAX = 8;

  // --- the list below the box -------------------------------------------------
  const box = document.createElement('div');
  box.className = 'nb-suggest';
  box.id = 'nb-suggest';
  box.setAttribute('role', 'listbox');
  box.hidden = true;
  input.parentElement.style.position = 'relative';
  input.parentElement.appendChild(box);
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', box.id);
  input.setAttribute('aria-expanded', 'false');

  let fuse = null, items = [], active = -1, lastQuery = '';

  function getFuse() {
    if (fuse) return Promise.resolve(fuse);
    return (window.siteSearchData || Promise.resolve([])).then((data) => {
      fuse = new Fuse(data, {
        keys: [{ name: 'title', weight: 4 }, { name: 'summary', weight: 1.5 }, { name: 'content', weight: 1 }],
        includeMatches: true,
        ignoreLocation: true,
        threshold: 0.4,
        minMatchCharLength: 2,
        useExtendedSearch: true,
      });
      return fuse;
    });
  }

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const words = (q) => q.toLowerCase().split(/\s+/).filter((w) => w.length > 1);

  // mark the query words in a piece of text
  function mark(text, q) {
    let html = esc(text);
    for (const w of words(q).sort((a, b) => b.length - a.length)) {
      const re = new RegExp('(' + esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi');
      html = html.replace(re, '<mark>$1</mark>');
    }
    return html;
  }

  // ~110 characters around the first query word that occurs in the text
  function snippet(item, q) {
    const text = (item.content || item.summary || '').replace(/\s+/g, ' ');
    const lower = text.toLowerCase();
    let at = -1;
    for (const w of words(q)) { const i = lower.indexOf(w); if (i >= 0 && (at < 0 || i < at)) at = i; }
    if (at < 0) return (item.summary || text).slice(0, 110);
    const start = Math.max(0, at - 35);
    return (start > 0 ? '…' : '') + text.slice(start, start + 110).trim() + '…';
  }

  // "Math › Public Key Cryptography" from /math/public_key_cryptography/01d_rsa/
  function where(item) {
    const parts = item.relpermalink.split('/').filter(Boolean);
    if (parts[0] === 'nl') parts.shift();
    parts.pop();
    if (!parts.length) return T.home;
    return parts.map((p) => decodeURIComponent(p).replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())).join(' › ');
  }

  function render(q, results) {
    items = results.slice(0, MAX).map((r) => r.item);
    active = -1;
    let html = '';
    if (!items.length) {
      html = `<div class="nb-suggest-empty">${T.none} “${esc(q)}”</div>`;
    } else {
      html = items.map((it, i) => `
        <a class="nb-suggest-item" role="option" id="nb-suggest-${i}" href="${esc(it.relpermalink)}" data-i="${i}">
          <span class="nb-suggest-title">${mark(it.title, q)}</span>
          <span class="nb-suggest-where">${esc(where(it))}</span>
          <span class="nb-suggest-text">${mark(snippet(it, q), q)}</span>
        </a>`).join('');
    }
    html += `<a class="nb-suggest-all" role="option" id="nb-suggest-all" href="#" data-i="all">${T.all} “${esc(q)}” ↵</a>`;
    box.innerHTML = html;
    open(true);
  }

  function open(on) {
    box.hidden = !on;
    input.setAttribute('aria-expanded', on ? 'true' : 'false');
    if (!on) { active = -1; input.removeAttribute('aria-activedescendant'); }
  }

  function highlight(i) {
    const els = box.querySelectorAll('[role="option"]');
    if (!els.length) return;
    active = (i + els.length) % els.length;
    els.forEach((el, n) => el.classList.toggle('active', n === active));
    input.setAttribute('aria-activedescendant', els[active].id);
    els[active].scrollIntoView({ block: 'nearest' });
  }

  function showAll() {
    open(false);
    // the full result list of search.js
    form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  }

  // --- typing -------------------------------------------------------------------
  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { open(false); return; }
    timer = setTimeout(() => {
      getFuse().then((f) => {
        if (input.value.trim() !== q) return;   // typed on meanwhile
        lastQuery = q;
        // every word has to match somewhere, in any order; short words (rsa,
        // ssh, gpg) must occur literally, longer ones may contain a typo
        const term = (w) => (w.length <= 3 ? "'" + w : w);
        const query = { $and: words(q).map((w) => ({ $or: [{ title: term(w) }, { summary: term(w) }, { content: term(w) }] })) };
        render(q, words(q).length ? f.search(query) : []);
      });
    }, 90);
  });

  input.addEventListener('focus', () => { getFuse(); if (input.value.trim().length >= 2 && box.innerHTML) open(true); });

  input.addEventListener('keydown', (e) => {
    if (box.hidden && e.key === 'ArrowDown' && input.value.trim().length >= 2) { open(true); }
    if (box.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); highlight(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(active - 1); }
    else if (e.key === 'Escape') { open(false); }
    else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      const el = box.querySelectorAll('[role="option"]')[active];
      if (el.dataset.i === 'all') showAll(); else location.href = el.href;
    } else if (e.key === 'Enter') {
      open(false);   // no choice: search.js shows all results
    }
  });

  box.addEventListener('mousemove', (e) => {
    const el = e.target.closest('[role="option"]');
    if (el) highlight([...box.querySelectorAll('[role="option"]')].indexOf(el));
  });
  box.addEventListener('mousedown', (e) => {
    const el = e.target.closest('[role="option"]');
    if (!el) return;
    if (el.dataset.i === 'all') { e.preventDefault(); showAll(); }
  });

  document.addEventListener('click', (e) => { if (!form.contains(e.target)) open(false); });

  // "/" jumps to the search box (not while typing somewhere else)
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    e.preventDefault();
    const hs = document.getElementById('header-search');
    if (hs && getComputedStyle(hs).display === 'none') hs.style.display = 'block';   // mobile
    input.focus();
    input.select();
  });
})();
