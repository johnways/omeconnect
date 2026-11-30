// OMECOnnect payment queue ("Pila") - customer side (database: phase28).
//   Bills screen card: choose the OMECO office, see "Now serving" and how many
//   numbers were given today, tap "Get a number", then follow your number:
//   people ahead, estimated wait, and alerts (10 numbers away + your turn).
//   Home screen: a small live chip while you have a number today.
// Rules (enforced by the database): verified customers only, one number per
// customer per day, office hours only. Server values shown with textContent.
(function () {
  'use strict';

  const cfg = window.OMECO_CONFIG || {};
  const BASE = String(cfg.supabaseUrl || '').replace(/\/+$/, '');
  const KEY = cfg.supabaseAnonKey || '';
  const $ = (id) => document.getElementById(id);
  const POLL_MS = 15000;
  const OFFICE_KEY = 'omeconnect.queueOffice';
  const DAY = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    Object.entries(attrs).forEach(([k, v]) => {
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    });
    children.flat().forEach((c) => { if (c !== null && c !== undefined && c !== false) node.append(c); });
    return node;
  }

  const session = () => (typeof currentSession !== 'undefined' ? currentSession : null);
  const customer = () => (typeof currentCustomer !== 'undefined' ? currentCustomer : null);
  const signedIn = () => Boolean(session() && customer() && !cfg.demoMode && BASE);
  const verified = () => {
    const c = customer();
    return Boolean(c && ((c.accounts || []).some((a) => a.verification_status === 'verified') || (c.account && c.account.verification_status === 'verified')));
  };

  async function rpc(name, body = {}) {
    const response = await fetch(`${BASE}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { apikey: KEY, Authorization: `Bearer ${session().access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const text = await response.text();
    const data = text ? JSON.parse(text) : null;
    if (!response.ok) throw new Error((data && (data.message || data.msg)) || `Request failed (${response.status}).`);
    return data;
  }

  // "about 1 h 20 min"
  function waitText(minutes) {
    const m = Math.max(0, Math.round(minutes));
    if (m < 1) return 'less than a minute';
    const h = Math.floor(m / 60);
    const rest = m % 60;
    return `about ${h ? `${h} h ` : ''}${rest || !h ? `${rest} min` : ''}`.trim();
  }
  function hoursText(h) {
    if (!h) return '';
    const t = (v) => {
      const [hh, mm] = String(v).split(':').map(Number);
      const d = new Date(2000, 0, 1, hh, mm);
      return d.toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' });
    };
    const days = (h.days || []).slice().sort();
    const range = days.length && days.every((d, i) => i === 0 || d === days[i - 1] + 1)
      ? `${DAY[days[0]]}–${DAY[days[days.length - 1]]}` : days.map((d) => DAY[d]).join(', ');
    return `${range}, ${t(h.open)} – ${t(h.close)}`;
  }

  let offices = null;
  let state = { ticket: null, board: null };
  let chosen = '';
  let busy = false;
  let timer = null;

  // Offices from the database: [{ code, name, short_name, address, towns, hotline }]
  // (plain names from an older database are accepted too).
  function officeList() {
    return ((offices && offices.offices) || []).map((o) => (typeof o === 'string'
      ? { code: o, name: `${o} office`, short_name: `${o} office`, towns: [] } : o));
  }
  function officeInfo(code) { return officeList().find((o) => o.code === code) || null; }
  function officeName(code, board) {
    const o = officeInfo(code);
    return (o && (o.short_name || o.name)) || (board && board.office_name) || `${code} OMECO office`;
  }

  function stat(label, value, cls = '') {
    return el('div', { class: `queue-stat ${cls}`.trim() }, el('span', { text: label }), el('strong', { text: value }));
  }

  // ---------------------------------------------------------------- rendering
  function renderCard() {
    const card = $('queueCard');
    if (!card) return;
    if (!signedIn()) { card.classList.add('hidden'); return; }
    card.classList.remove('hidden');
    const head = el('div', { class: 'queue-head' },
      el('span', { class: 'queue-icon', 'aria-hidden': 'true', text: '#' }),
      el('div', {}, el('h3', { text: 'Pay at the office: get a number' }),
        el('p', { class: 'queue-sub', text: 'Get your number here and go to the office when it is almost your turn.' })));

    if (!verified()) {
      card.replaceChildren(head, el('p', { class: 'queue-note', text: 'Link your OMECO account first (Profile) to get a number.' }));
      return;
    }
    const { ticket, board } = state;
    if (ticket) { card.replaceChildren(head, ...ticketView(ticket, board).filter(Boolean)); return; }
    card.replaceChildren(head, ...pickerView(board).filter(Boolean));
  }

  function ticketView(t, b) {
    const parts = [];
    const nowServing = b && b.now_serving ? `#${b.now_serving}` : 'Not started';
    if (t.status === 'serving') {
      parts.push(el('div', { class: 'queue-ticket turn' },
        el('span', { class: 'queue-label', text: 'Your number' }),
        el('strong', { class: 'queue-number', text: `#${t.number}` }),
        el('p', { class: 'queue-turn', text: "It's your turn! Please go to the cashier now." }),
        el('small', { text: officeName(t.office, b) })));
      return parts;
    }
    if (t.status === 'served' || t.status === 'skipped') {
      parts.push(el('div', { class: `queue-ticket ${t.status}` },
        el('span', { class: 'queue-label', text: 'Your number today' }),
        el('strong', { class: 'queue-number', text: `#${t.number}` }),
        el('p', { class: 'queue-note', text: t.status === 'served'
          ? 'Done. Thank you for paying at the OMECO office.'
          : 'Your number was called but you were not there. Ask the cashier to put you back in line.' })));
      return parts;
    }
    // waiting
    const minutes = (t.ahead + 1) * Number((b && b.minutes_per_customer) || 4);
    parts.push(
      el('div', { class: 'queue-ticket' },
        el('span', { class: 'queue-label', text: 'Your number' }),
        el('strong', { class: 'queue-number', text: `#${t.number}` }),
        el('small', { text: officeName(t.office, b) })),
      el('div', { class: 'queue-stats' },
        stat('Now serving', nowServing, 'big'),
        stat('Ahead of you', String(t.ahead)),
        stat('Estimated wait', waitText(minutes)),
        stat('Numbers given today', String((b && b.numbers_given) || t.number))),
      el('p', { class: 'queue-note', text: t.ahead <= 10
        ? 'Your number is coming up soon. Please go to the office now.'
        : 'We will alert you when you are 10 numbers away and when it is your turn.' }),
      el('button', { type: 'button', class: 'secondary-btn queue-cancel', onclick: cancel }, 'Cancel my number'));
    return parts;
  }

  function pickerView(b) {
    const list = officeList();
    const mine = offices && offices.mine;
    const select = el('select', { class: 'queue-office', 'aria-label': 'OMECO payment office' },
      list.map((o) => {
        const label = `${o.short_name || o.name}${o.area ? ` (${o.area})` : ''}`;
        return new Option(o.code === mine ? `${label} – your office` : label, o.code);
      }));
    select.value = chosen;
    select.addEventListener('change', () => {
      chosen = select.value;
      try { localStorage.setItem(OFFICE_KEY, chosen); } catch { /* fine */ }
      void loadBoard();
    });
    const open = b ? b.open : offices && offices.open;
    const waiting = b ? Number(b.waiting) : 0;
    const take = el('button', { type: 'button', class: 'primary-btn queue-take', onclick: take_ }, 'Get a number');
    take.disabled = !open || busy;
    const office = officeInfo(chosen);
    const town = offices && offices.my_town;
    let hint = null;
    if (mine && chosen === mine && town) hint = `Your town, ${town}, pays at this office.`;
    else if (mine && chosen !== mine) hint = `This is not your assigned office. ${officeName(mine)} handles ${town || 'your town'}.`;
    else if (!mine) hint = 'Set your town in Profile so we can pick your office for you.';
    return [
      el('label', { class: 'queue-office-wrap' }, el('span', { text: 'Pay at' }), select),
      hint ? el('p', { class: `queue-office-hint ${mine && chosen !== mine ? 'warn' : ''}`.trim(), text: hint }) : null,
      office && office.address ? el('div', { class: 'queue-office-info' },
        office.description ? el('p', { class: 'queue-office-desc', text: office.description })
          : (office.towns && office.towns.length ? el('p', {}, el('strong', { text: 'Serves: ' }), office.towns.join(', ')) : null),
        el('p', {}, el('strong', { text: 'Address: ' }), office.address),
        office.hotline ? el('p', {}, el('strong', { text: 'Hotline: ' }), office.hotline) : null) : null,
      el('div', { class: 'queue-stats' },
        stat('Now serving', b && b.now_serving ? `#${b.now_serving}` : 'Not started', 'big'),
        stat('Numbers given today', String((b && b.numbers_given) || 0)),
        stat('Waiting now', String(waiting)),
        stat('If you get a number now', waitText((waiting + 1) * Number((b && b.minutes_per_customer) || 4)))),
      open ? null : el('p', { class: 'queue-closed', text: `The office is closed now. Office hours: ${hoursText((b && b.hours) || (offices && offices.hours))}` }),
      take,
      el('p', { class: 'queue-fine', text: 'One number per customer per day. Your number is only for today.' })];
  }

  function renderHomeChip() {
    const chip = $('queueHomeChip');
    if (!chip) return;
    const t = state.ticket;
    if (!signedIn() || !t || t.status === 'served' || t.status === 'skipped') { chip.classList.add('hidden'); return; }
    const b = state.board || {};
    chip.replaceChildren(
      el('span', { class: 'qh-num', text: `#${t.number}` }),
      el('span', { class: 'qh-text', text: t.status === 'serving'
        ? "It's your turn! Go to the cashier now."
        : `Now serving #${b.now_serving || 0} · ${t.ahead} ahead of you` }),
      el('span', { class: 'qh-go', 'aria-hidden': 'true', text: '›' }));
    chip.classList.toggle('turn', t.status === 'serving');
    chip.classList.remove('hidden');
  }

  function render() { renderCard(); renderHomeChip(); }

  // ---------------------------------------------------------------- data
  // Loaded on every refresh, so a changed office list or a changed town shows up
  // without reopening the app.
  async function loadOffices() {
    offices = await rpc('queue_offices');
    const codes = officeList().map((o) => o.code);
    if (codes.includes(chosen)) return;
    let saved = '';
    try { saved = localStorage.getItem(OFFICE_KEY) || ''; } catch { saved = ''; }
    // The office assigned to the customer's town comes first; a different office
    // is kept only if the customer picked it themselves.
    chosen = codes.includes(saved) ? saved : (codes.includes(offices.mine) ? offices.mine : codes[0] || '');
  }
  async function loadBoard() {
    if (!chosen) return;
    state.board = await rpc('queue_board', { p_office: chosen });
    render();
  }
  async function refresh() {
    if (!signedIn() || !verified()) { state = { ticket: null, board: null }; render(); return; }
    try {
      await loadOffices();
      const mine = await rpc('my_queue_ticket');
      state.ticket = mine.ticket || null;
      if (state.ticket) state.board = mine.board; else await loadBoard();
      render();
    } catch (error) {
      console.warn('Queue:', error.message);
    }
  }

  async function take_(event) {
    const button = event.currentTarget;
    if (busy || !chosen) return;
    busy = true;
    button.disabled = true;
    try {
      const mine = await rpc('take_queue_number', { p_office: chosen });
      state.ticket = mine.ticket;
      state.board = mine.board;
      render();
    } catch (error) {
      alertBox(error.message);
      await refresh();
    } finally {
      busy = false;
    }
  }

  async function cancel(event) {
    const button = event.currentTarget;
    if (button.dataset.confirm !== '1') {
      button.dataset.confirm = '1';
      button.textContent = 'Tap again to cancel your number';
      setTimeout(() => { if (button.isConnected) { button.dataset.confirm = ''; button.textContent = 'Cancel my number'; } }, 4000);
      return;
    }
    button.disabled = true;
    try {
      await rpc('cancel_queue_number');
      state.ticket = null;
      await refresh();
    } catch (error) {
      alertBox(error.message);
      button.disabled = false;
    }
  }

  function alertBox(message) {
    const card = $('queueCard');
    if (!card) return;
    card.querySelectorAll('.queue-error').forEach((n) => n.remove());
    card.append(el('p', { class: 'queue-error', role: 'alert', text: message }));
  }

  // ---------------------------------------------------------------- live updates
  const onQueueScreen = () => ['billsScreen', 'homeScreen'].some((id) => {
    const s = document.getElementById(id);
    return s && s.classList.contains('active');
  });
  function schedule() {
    clearInterval(timer);
    timer = setInterval(() => {
      if (document.visibilityState === 'visible' && onQueueScreen() && signedIn()) void refresh();
    }, POLL_MS);
  }

  document.addEventListener('omeco:data', () => void refresh());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void refresh(); });
  document.addEventListener('click', (event) => {
    const chip = event.target.closest('#queueHomeChip');
    if (chip && typeof setScreen === 'function') {
      setScreen('billsScreen');
      setTimeout(() => { const card = $('queueCard'); if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 250);
    }
  });
  schedule();
  void refresh();
  window.OMECO_QUEUE = { refresh, open: () => {
    if (typeof setScreen === 'function') setScreen('billsScreen');
    setTimeout(() => { const card = $('queueCard'); if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 250);
  } };
})();
