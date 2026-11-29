// Staff console: write announcements in the OMECO advisory format.
// Pick a format, fill in the parts (Dahilan, areas, ...); the title, category
// and message are written for you exactly like OMECO's official posts, and a
// live preview shows what customers will see. KAILAN / ORAS come from the
// "Outage starts / ends" fields. Staff can still edit the message by hand.
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const A = window.OMECO_ADVISORY;
  const form = $('announcementForm');
  if (!A || !form) return;

  // Rows of the affected areas table: { time, feeder, areas }.
  let rows = [];

  function drawRows() {
    const box = $('advRows');
    box.replaceChildren(...rows.map((row, i) => {
      const wrap = document.createElement('div');
      wrap.className = 'adv-row';
      const field = (label, tag, key, placeholder, extra = {}) => {
        const l = document.createElement('label');
        l.textContent = label;
        const input = document.createElement(tag);
        if (tag === 'textarea') input.rows = 3;
        input.value = row[key] || '';
        input.placeholder = placeholder;
        Object.assign(input, extra);
        input.addEventListener('input', () => { row[key] = input.value; write(); });
        l.append(input);
        return l;
      };
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'adv-row-remove';
      remove.setAttribute('aria-label', `Remove row ${i + 1}`);
      remove.textContent = '×';
      remove.addEventListener('click', () => { rows.splice(i, 1); drawRows(); write(); });
      wrap.append(
        field('Time (optional)', 'input', 'time', 'Same as outage time', { maxLength: 40 }),
        field('Feeder / Recloser', 'input', 'feeder', 'e.g. San Jose Recloser 3 to PCIC', { maxLength: 80 }),
        field('Affected areas', 'textarea', 'areas', 'SAN JOSE - Brgy. 4, 5, Portion of Brgy. 6, Public Market\nMAGSAYSAY AREA'),
        remove);
      return wrap;
    }));
  }

  const FIELDS = ['advGroup', 'advReasons', 'advIntro', 'advAsOf', 'advStatus', 'advTroubles', 'advEtr', 'advAreas', 'advSafety'];

  function showFields() {
    const kind = $('advKind').value;
    $('advFields').classList.toggle('hidden', !kind);
    $('advFields').querySelectorAll('[data-kinds]').forEach((node) => {
      node.classList.toggle('hidden', !node.dataset.kinds.split(' ').includes(kind));
    });
  }

  function write() {
    const kind = $('advKind').value;
    if (kind) {
      const result = A.build(kind, {
        reasonGroup: $('advGroup').value,
        reasons: $('advReasons').value,
        intro: $('advIntro').value,
        asOf: $('advAsOf').value,
        status: $('advStatus').value,
        troubles: $('advTroubles').value,
        etr: $('advEtr').value,
        areas: $('advAreas').value,
        rows,
        safety: $('advSafety').checked,
        startsAt: $('announcementStarts').value,
        endsAt: $('announcementEnds').value
      });
      $('announcementTitle').value = result.title;
      $('announcementContent').value = result.content;
      const category = $('announcementCategory');
      if ([...category.options].some((o) => o.value === result.category || o.text === result.category)) category.value = result.category;
    }
    preview();
  }

  function preview() {
    const box = $('advPreview');
    const text = $('announcementContent').value.trim();
    box.classList.toggle('hidden', !text);
    const title = document.createElement('p');
    title.className = 'adv-preview-label';
    title.textContent = 'Preview: what customers will see';
    box.replaceChildren(title, A.render(text));
  }

  $('advAddRow').addEventListener('click', () => {
    rows.push({ time: '', feeder: '', areas: '' });
    drawRows();
    const inputs = $('advRows').querySelectorAll('.adv-row:last-child input');
    if (inputs[1]) inputs[1].focus();
  });
  $('advKind').addEventListener('change', () => { showFields(); write(); });
  FIELDS.forEach((id) => $(id).addEventListener('input', write));
  $('advSafety').addEventListener('change', write);
  ['announcementStarts', 'announcementEnds'].forEach((id) => $(id).addEventListener('input', () => { if ($('advKind').value) write(); }));
  $('announcementContent').addEventListener('input', preview);
  form.addEventListener('reset', () => setTimeout(() => { rows = []; drawRows(); showFields(); preview(); }, 0));
  showFields();
})();
