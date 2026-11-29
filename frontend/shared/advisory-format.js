// OMECO advisory format (shared by the customer app and the staff console).
//
//   OMECO_ADVISORY.build(kind, fields) -> { title, category, content }
//     Writes the message the way OMECO posts it on its official pages, e.g.
//       29 November 2026 | OMECO POWER UPDATE
//       SCHEDULED POWER INTERRUPTION
//       DAHILAN: 1. ...   KAILAN: ...   ORAS: Mula ... hanggang ...
//       MGA LUGAR NA APEKTADO: ...   (safety reminder)   #OMECOPowerInterruption #OMECO
//
//   OMECO_ADVISORY.render(text) -> DOM node
//     Shows such a message nicely: header line, headline, bold "LABEL:" lines,
//     numbered and bulleted lists, hashtags. Built with textContent only, so
//     any text typed by staff is never treated as HTML.
(function (root) {
  'use strict';

  const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const cap = (s) => s.charAt(0) + s.slice(1).toLowerCase();

  const SAFETY = 'Para sa kaligtasan po ng bawat isa, mag-iingat pa rin po tayo at ituring na buhay o may dumadaloy na kuryente sa ating mga linya dahil maaaring ibalik ang serbisyo ng kuryente sa oras na matapos ang mga gawain na nakasaad nang wala ng ibang abisong ilalabas.';
  const THANKS = 'Maraming salamat po sa inyong pang-unawa at pakikiisa.';

  const lines = (text) => String(text || '').split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean);
  const toDate = (v) => (v ? new Date(v) : null);

  // "29 November 2026"
  function postDate(d = new Date()) {
    return `${d.getDate()} ${cap(MONTHS[d.getMonth()])} ${d.getFullYear()}`;
  }

  // "NOVEMBER 29-30, 2026 (Sunday-Monday)" / "DECEMBER 1, 2026 (Tuesday)"
  function whenText(start, end) {
    if (!start) return '';
    const e = end && end.toDateString() !== start.toDateString() ? end : null;
    const day = (d) => DAYS[d.getDay()];
    if (!e) return `${MONTHS[start.getMonth()]} ${start.getDate()}, ${start.getFullYear()} (${day(start)})`;
    const range = start.getMonth() === e.getMonth() && start.getFullYear() === e.getFullYear()
      ? `${MONTHS[start.getMonth()]} ${start.getDate()}-${e.getDate()}, ${e.getFullYear()}`
      : start.getFullYear() === e.getFullYear()
        ? `${MONTHS[start.getMonth()]} ${start.getDate()} - ${MONTHS[e.getMonth()]} ${e.getDate()}, ${e.getFullYear()}`
        : `${MONTHS[start.getMonth()]} ${start.getDate()}, ${start.getFullYear()} - ${MONTHS[e.getMonth()]} ${e.getDate()}, ${e.getFullYear()}`;
    return `${range} (${day(start)}-${day(e)})`;
  }

  // "6:00 AM"
  function clock(d) {
    let h = d.getHours();
    const m = String(d.getMinutes()).padStart(2, '0');
    const ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${h}:${m} ${ap}`;
  }

  // Affected areas: a TIME | FEEDER/RECLOSER | AFFECTED AREAS table when rows are
  // given (like OMECO's posted tables), otherwise a bulleted list. In a table
  // cell, " // " starts a new line (e.g. a second town).
  const cell = (v) => String(v || '').replace(/\s*\|\s*/g, ' / ').replace(/\s*\r?\n\s*/g, ' // ').trim();
  function areaBlock(label, f, start, end) {
    const rows = (Array.isArray(f.rows) ? f.rows : []).filter((r) => r && (String(r.feeder || '').trim() || String(r.areas || '').trim()));
    const out = [];
    if (rows.length) {
      const defaultTime = start ? `${clock(start)}${end ? ` TO ${clock(end)}` : ''}` : '';
      out.push(`${label}:`, 'TIME | FEEDER/RECLOSER | AFFECTED AREAS');
      rows.forEach((r) => out.push(`${cell(r.time) || defaultTime || '—'} | ${cell(r.feeder) || '—'} | ${cell(r.areas) || '—'}`));
      out.push('');
      return out;
    }
    const areas = lines(f.areas);
    if (areas.length) {
      out.push(`${label}:`);
      areas.forEach((a) => out.push(`• ${a}`));
      out.push('');
    }
    return out;
  }

  const KINDS = {
    scheduled: { title: 'SCHEDULED POWER INTERRUPTION', category: 'Power interruption', header: 'OMECO POWER UPDATE' },
    update: { title: 'POWER INTERRUPTION UPDATE', category: 'Power interruption', header: 'OMECO POWER UPDATE' },
    maintenance: { title: 'OMECO MAINTENANCE ACTIVITY', category: 'Scheduled maintenance', header: 'OMECO MAINTENANCE ACTIVITY' }
  };

  function build(kind, f = {}) {
    const k = KINDS[kind];
    if (!k) return null;
    const start = toDate(f.startsAt);
    const end = toDate(f.endsAt);
    const out = [`${postDate()} | ${k.header}`];

    if (kind === 'scheduled') {
      out.push(k.title, '');
      const reasons = lines(f.reasons);
      if (reasons.length) {
        out.push('DAHILAN:');
        if (f.reasonGroup) out.push(String(f.reasonGroup).trim().toUpperCase());
        reasons.forEach((r, i) => out.push(`${i + 1}. ${r}`));
        out.push('');
      }
      if (start) out.push(`KAILAN: ${whenText(start, end)}`);
      if (start) out.push(`ORAS: Mula ${clock(start)}${end ? ` hanggang ${clock(end)}` : ''}`);
      if (start) out.push('');
      out.push(...areaBlock('MGA LUGAR NA APEKTADO', f, start, end));
      if (f.safety !== false) out.push(SAFETY, '');
      out.push('#OMECOPowerInterruption #OMECO');
    } else if (kind === 'update') {
      const asOf = toDate(f.asOf) || new Date();
      out[0] = `${postDate(asOf)} | ${k.header} as of ${clock(asOf)}`;
      out.push(k.title, '');
      if (f.status) out.push(`CURRENT STATUS: ${String(f.status).trim()}`, '');
      const troubles = lines(f.troubles);
      if (troubles.length) {
        out.push('MGA NATUKOY NA LINE TROUBLE:');
        troubles.forEach((t) => out.push(`• ${t}`));
        out.push('');
      }
      out.push(...areaBlock('MGA LUGAR NA APEKTADO', f, start, end));
      out.push(`ESTIMATED TIME OF RESTORATION: ${String(f.etr || '').trim() || 'Wala pa po habang nagpapatuloy ang assessment at repair works.'}`, '');
      out.push('Magbibigay po kami ng karagdagang updates as soon as available.', THANKS, '');
      out.push('#OMECOPowerInterruption #OMECO');
    } else {
      out.push('');
      if (f.intro) out.push(String(f.intro).trim(), '');
      const acts = lines(f.reasons);
      if (acts.length) {
        out.push('MGA GAWAIN:');
        acts.forEach((a, i) => out.push(`${i + 1}. ${a}`));
        out.push('');
      }
      out.push(...areaBlock('MGA LUGAR', f, start, end));
      if (start) out.push(`KAILAN: ${whenText(start, end)}`, `ORAS: Mula ${clock(start)}${end ? ` hanggang ${clock(end)}` : ''}`, '');
      out.push('Ingat po sa ating mga bayani ng pailaw.', '', '#OMECO');
    }
    return { title: k.title, category: k.category, content: out.join('\n').replace(/\n{3,}/g, '\n\n').trim() };
  }

  // ---------------------------------------------------------------- display
  const LABEL = /^([A-ZÑ][A-ZÑ0-9 .&'()/-]{2,60}):\s*(.*)$/;
  const BULLET = /^\s*(?:[-*•▪◦]\s+)(.+)$/;
  const NUMBER = /^\s*(\d{1,2})[.)]\s+(.+)$/;
  const isShout = (l) => l.length >= 6 && l.length <= 80 && l === l.toUpperCase() && /[A-Z]/.test(l) && !l.includes(':');

  const ROW = (l) => l.split(/\s+\|\s+/);
  const isRow = (l) => / \| /.test(l) && ROW(l).length >= 2;

  // One area cell: " // " = new line; a leading town in capitals is bold
  // ("SAN JOSE - Brgy. 4, 5" -> **SAN JOSE** - Brgy. 4, 5).
  function areaCell(td, value, make, doc) {
    value.split(/\s*\/\/\s*/).filter(Boolean).forEach((part) => {
      const line = make('span', 'adv-cell-line');
      const m = part.match(/^([A-ZÑ][A-ZÑ .'-]{1,40}?)(\s+[-–—]\s+(.*))?$/);
      if (m && m[1] === m[1].toUpperCase() && /[A-Z]{3}/.test(m[1])) {
        line.append(make('b', 'adv-town', m[1].trim()));
        if (m[3]) line.append(doc.createTextNode(` – ${m[3]}`));
      } else {
        line.textContent = part;
      }
      td.append(line);
    });
  }

  function table(rows, make, doc) {
    const header = rows[0].length >= 2 && rows[0].every((c) => c === c.toUpperCase()) ? rows.shift() : null;
    const wrap = make('div', 'adv-table-wrap');
    const t = make('table', 'adv-table');
    if (header) {
      const thead = make('thead');
      const tr = make('tr');
      header.forEach((h) => tr.append(make('th', '', h)));
      thead.append(tr);
      t.append(thead);
    }
    const tbody = make('tbody');
    const three = (header && header.length === 3) || rows.every((r) => r.length === 3);
    rows.forEach((r, i) => {
      const tr = make('tr');
      if (three) {
        // TIME: one merged cell for consecutive rows with the same time.
        const time = r[0];
        if (i === 0 || rows[i - 1][0] !== time) {
          let span = 1;
          while (rows[i + span] && rows[i + span][0] === time) span += 1;
          const td = make('td', 'adv-time', time);
          if (span > 1) td.setAttribute('rowspan', String(span));
          tr.append(td);
        }
        const feeder = make('td', 'adv-feeder', r[1] || '');
        feeder.setAttribute('data-time', time);
        tr.append(feeder);
        const areas = make('td', 'adv-areas');
        areaCell(areas, r.slice(2).join(' | '), make, doc);
        tr.append(areas);
      } else {
        r.forEach((c) => tr.append(make('td', '', c)));
      }
      tbody.append(tr);
    });
    t.append(tbody);
    wrap.append(t);
    return wrap;
  }

  function render(text, doc = root.document) {
    const box = doc.createElement('div');
    box.className = 'advisory';
    let list = null;
    let listType = '';
    const make = (tag, cls, txt) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (txt !== undefined) n.textContent = txt; return n; };
    const endList = () => { list = null; listType = ''; };
    const addItem = (type, txt) => {
      if (!list || listType !== type) { list = make(type, `adv-list ${type}`); listType = type; box.append(list); }
      list.append(make('li', '', txt));
    };

    const all = String(text || '').split(/\r?\n/).map((l) => l.trim());
    for (let index = 0; index < all.length; index += 1) {
      const line = all[index];
      if (!line) { endList(); continue; }
      let m;
      if (index === 0 && line.includes(' | ') && !isRow(all[1] || '')) { endList(); box.append(make('p', 'adv-head', line)); continue; }
      if (index > 0 && isRow(line)) {
        endList();
        const rows = [];
        while (index < all.length && isRow(all[index])) { rows.push(ROW(all[index])); index += 1; }
        index -= 1;
        box.append(table(rows, make, doc));
        continue;
      }
      if (/^(#\S+\s*)+$/.test(line)) { endList(); box.append(make('p', 'adv-tags', line)); continue; }
      if ((m = line.match(NUMBER))) { addItem('ol', m[2]); continue; }
      if ((m = line.match(BULLET))) { addItem('ul', m[1]); continue; }
      endList();
      if ((m = line.match(LABEL))) {
        const p = make('p', 'adv-field');
        p.append(make('b', 'adv-label', `${m[1]}:`));
        if (m[2]) p.append(doc.createTextNode(` ${m[2]}`));
        box.append(p);
        continue;
      }
      if (isShout(line)) { box.append(make('p', 'adv-title', line)); continue; }
      box.append(make('p', 'adv-text', line));
    }
    return box;
  }

  root.OMECO_ADVISORY = { build, render, whenText, clock, KINDS };
})(typeof window !== 'undefined' ? window : globalThis);
