// OMECOnnect staff console: Cashier queue (payment queue, database phase28).
//   Choose the office, then:
//     Next number  - finishes the current number and calls the next one
//     Not here     - skips the current number (customer did not come)
//     Call again   - rings the current number's phone again
//     Back in line - puts a skipped number back in line (customer arrived late)
//   Customers get phone alerts at 10 numbers away and when it is their turn.
//   Supervisors set the office hours. Cashier (billing) staff and supervisors
//   can use this screen; the database checks the role on every action.
(function () {
  'use strict';

  const cfg = window.OMECO_CONFIG || {};
  const BASE = String(cfg.supabaseUrl || '').replace(/\/+$/, '');
  const KEY = cfg.supabaseAnonKey || '';
  const ctx = () => window.adminCtx;
  const $ = (id) => document.getElementById(id);
  const el = (...args) => ctx().el(...args);
  const OFFICE_KEY = 'omeco.staff.queueOffice';
  const STATUS = {
    waiting: ['Waiting', 'pending'], serving: ['Now serving', 'approved'], served: ['Paid / done', 'neutral'],
    skipped: ['Not here (skipped)', 'danger'], cancelled: ['Cancelled', 'neutral']
  };
  const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']];

  async function rpc(name, args = {}) {
    const response = await fetch(`${BASE}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { apikey: KEY, Authorization: `Bearer ${ctx().token()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args)
    });
    const text = await response.text();
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch { data = text; } }
    if (!response.ok) throw new Error((data && (data.message || data.msg)) || `Request failed (${response.status}).`);
    return data;
  }

  let office = '';
  let offices = [];
  let board = null;
  let timer = null;
  let busy = false;
  const viewActive = () => { const v = $('queueView'); return v && v.classList.contains('active'); };
  const time = (v) => (v ? new Date(v).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' }) : '—');

  // ---------------------------------------------------------------- render
  function render() {
    const b = board || {};
    $('queueNowServing').textContent = b.now_serving ? `#${b.now_serving}` : '—';
    $('queueServingName').textContent = b.serving
      ? `${b.serving.name || 'Customer'} · called ${time(b.serving.called_at)}`
      : (b.waiting ? 'Press "Next number" to call the first customer.' : 'No one is waiting.');
    $('queueGiven').textContent = String(b.numbers_given || 0);
    $('queueWaiting').textContent = String(b.waiting || 0);
    $('queuePace').textContent = `${b.minutes_per_customer || 4} min`;
    $('queueOpenState').textContent = b.open ? 'Open now: customers can get numbers' : 'Closed now: customers cannot get numbers';
    $('queueOpenState').className = `queue-open-state ${b.open ? 'open' : 'closed'}`;
    $('queueNext').disabled = busy || !(b.waiting > 0 || b.serving);
    $('queueSkip').disabled = busy || !b.serving;
    $('queueAgain').disabled = busy || !b.serving;

    const rows = (b.tickets || []).slice().sort((x, y) => {
      const order = { serving: 0, waiting: 1, skipped: 2, served: 3, cancelled: 4 };
      return (order[x.status] - order[y.status]) || (x.number - y.number);
    });
    ctx().setRows('queueRows', 'queueEmpty', rows.map((t) => {
      const [label, kind] = STATUS[t.status] || [t.status, 'neutral'];
      let action = null;
      if (t.status === 'skipped') {
        action = el('button', { type: 'button', class: 'btn-sm' }, 'Back in line');
        action.addEventListener('click', () => void act('queue_return_skipped', { p_ticket_id: t.id }, `#${t.number} is back in line.`));
      }
      return el('tr', { class: t.status === 'serving' ? 'queue-row-serving' : '' },
        el('td', { class: 'mono queue-num-cell' }, `#${t.number}`),
        el('td', {}, el('strong', {}, t.name || '—'), t.account ? el('span', { class: 'cell-sub' }, t.account) : null),
        el('td', {}, time(t.created_at)),
        el('td', {}, ctx().badge(label, kind)),
        el('td', {}, action || el('span', { class: 'cell-sub' }, t.called_at ? `Called ${time(t.called_at)}` : '')));
    }), 'No numbers yet today for this office.');
    renderHours(b.hours);
  }

  function renderHours(h) {
    const form = $('queueHoursForm');
    if (!form || !h || form.dataset.loaded === '1') return;
    form.dataset.loaded = '1';
    $('queueOpen').value = h.open || '08:00';
    $('queueClose').value = h.close || '17:00';
    $('queueMinutes').value = h.minutes_per_customer || 4;
    $('queueDays').replaceChildren(...DAYS.map(([n, label]) => el('label', { class: 'queue-day' },
      el('input', { type: 'checkbox', value: String(n), ...((h.days || []).includes(n) ? { checked: 'checked' } : {}) }), label)));
  }

  // ---------------------------------------------------------------- data
  async function load() {
    if (!ctx() || !ctx().live()) return;
    try {
      if (!offices.length) {
        const info = await rpc('queue_offices');
        // [{ code, name, towns }] (plain names from an older database are accepted too)
        const list = (info.offices || []).map((o) => (typeof o === 'string' ? { code: o, name: `${o} office`, towns: [] } : o));
        offices = list.map((o) => o.code);
        let saved = '';
        try { saved = localStorage.getItem(OFFICE_KEY) || ''; } catch { saved = ''; }
        office = offices.includes(saved) ? saved : offices[0] || '';
        const select = $('queueOffice');
        select.replaceChildren(...list.map((o) => new Option(
          o.towns && o.towns.length ? `${o.name} – ${o.towns.join(', ')}` : o.name, o.code)));
        select.value = office;
      }
      if (!office) return;
      board = await rpc('queue_staff_board', { p_office: office });
      render();
    } catch (error) {
      ctx().toast(`Could not load the queue: ${error.message}`, 'error');
    }
  }

  async function act(name, args, done) {
    if (!ctx().needLive() || busy) return;
    busy = true;
    render();
    try {
      board = await rpc(name, args);
      if (done) ctx().toast(typeof done === 'function' ? done(board) : done, 'success');
    } catch (error) {
      ctx().toast(error.message, 'error');
    } finally {
      busy = false;
      render();
    }
  }

  async function show() {
    await load();
    clearInterval(timer);
    timer = setInterval(() => { if (viewActive() && document.visibilityState === 'visible' && !busy) void load(); }, 10000);
  }

  // ---------------------------------------------------------------- wiring
  $('queueOffice').addEventListener('change', (event) => {
    office = event.target.value;
    try { localStorage.setItem(OFFICE_KEY, office); } catch { /* fine */ }
    void load();
  });
  $('queueNext').addEventListener('click', () => void act('queue_call_next', { p_office: office },
    (b) => (b.now_serving && b.serving ? `Now serving #${b.now_serving}. The customer's phone was alerted.` : 'No one else is waiting.')));
  $('queueSkip').addEventListener('click', () => void act('queue_skip_current', { p_office: office },
    (b) => (b.serving ? `Skipped. Now serving #${b.now_serving}.` : 'Skipped. No one else is waiting.')));
  $('queueAgain').addEventListener('click', () => void act('queue_call_again', { p_office: office }, 'The customer was alerted again.'));
  $('queueHoursForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!ctx().needLive()) return;
    const days = [...$('queueDays').querySelectorAll('input:checked')].map((i) => Number(i.value));
    try {
      await rpc('set_queue_hours', {
        p_open: $('queueOpen').value, p_close: $('queueClose').value, p_days: days,
        p_minutes_per_customer: Number($('queueMinutes').value) || 4
      });
      ctx().toast('Office hours saved.', 'success');
      $('queueHoursForm').dataset.loaded = '';
      await load();
    } catch (error) {
      ctx().toast(error.message, 'error');
    }
  });

  if (window.adminViews) window.adminViews.queueView = show;
})();
