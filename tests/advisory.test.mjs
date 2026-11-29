// OMECO advisory format: the message must read like OMECO's official posts.
// Run: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(readFileSync(new URL('../frontend/shared/advisory-format.js', import.meta.url), 'utf8'), sandbox);
const A = sandbox.OMECO_ADVISORY;

test('scheduled interruption has DAHILAN, KAILAN, ORAS and the affected areas', () => {
  const { title, category, content } = A.build('scheduled', {
    reasonGroup: 'TRANSCO & OMECO ACTIVITIES',
    reasons: 'Correction of Hotspot at OMECO Switchyard, San Jose\n- Cleaning of Distribution Lines',
    areas: 'San Jose Recloser 4 - Sea Breeze\n\nMAGSAYSAY AREA',
    startsAt: '2026-11-29T06:00', endsAt: '2026-11-30T14:30'
  });
  assert.equal(title, 'SCHEDULED POWER INTERRUPTION');
  assert.equal(category, 'Power interruption');
  assert.match(content, /\| OMECO POWER UPDATE\nSCHEDULED POWER INTERRUPTION/);
  assert.match(content, /DAHILAN:\nTRANSCO & OMECO ACTIVITIES\n1\. Correction of Hotspot at OMECO Switchyard, San Jose\n2\. Cleaning of Distribution Lines/);
  assert.match(content, /KAILAN: NOVEMBER 29-30, 2026 \(Sunday-Monday\)/);
  assert.match(content, /ORAS: Mula 6:00 AM hanggang 2:30 PM/);
  assert.match(content, /MGA LUGAR NA APEKTADO:\n• San Jose Recloser 4 - Sea Breeze\n• MAGSAYSAY AREA/);
  assert.match(content, /ituring na buhay o may dumadaloy na kuryente/);
  assert.match(content, /#OMECOPowerInterruption #OMECO$/);
});

test('one-day interruption and months', () => {
  assert.equal(A.whenText(new Date('2026-12-01T09:00'), new Date('2026-12-01T17:00')), 'DECEMBER 1, 2026 (Tuesday)');
  assert.equal(A.whenText(new Date('2026-11-30T09:00'), new Date('2026-12-01T17:00')), 'NOVEMBER 30 - DECEMBER 1, 2026 (Monday-Tuesday)');
  assert.equal(A.clock(new Date('2026-12-01T00:05')), '12:05 AM');
});

test('unscheduled update says there is no restoration time yet when empty', () => {
  const { title, content } = A.build('update', { asOf: '2026-11-25T23:00', status: 'Tatlong (3) troubleshooting teams', troubles: 'Damaged insulator' });
  assert.equal(title, 'POWER INTERRUPTION UPDATE');
  assert.match(content, /^25 November 2026 \| OMECO POWER UPDATE as of 11:00 PM/);
  assert.match(content, /CURRENT STATUS: Tatlong \(3\) troubleshooting teams/);
  assert.match(content, /ESTIMATED TIME OF RESTORATION: Wala pa po/);
});

test('display: labels, lists and hashtags are recognised (never HTML)', () => {
  // A tiny document stand-in is enough for render().
  const make = (tag) => ({ tag, className: '', textContent: '', children: [], append(...n) { this.children.push(...n); } });
  const doc = { createElement: make, createTextNode: (t) => ({ tag: '#text', textContent: t }) };
  const box = A.render('1 Dec 2026 | OMECO POWER UPDATE\nSCHEDULED POWER INTERRUPTION\nKAILAN: DECEMBER 1\n1. One\n2. Two\n• Area <b>x</b>\n#OMECO', doc);
  const kinds = box.children.map((c) => c.className);
  assert.deepEqual(kinds, ['adv-head', 'adv-title', 'adv-field', 'adv-list ol', 'adv-list ul', 'adv-tags']);
  assert.equal(box.children[4].children[0].textContent, 'Area <b>x</b>'); // shown as text
});

test('affected areas table: TIME | FEEDER/RECLOSER | AFFECTED AREAS with a merged time', () => {
  const { content } = A.build('scheduled', {
    reasons: 'Cleaning of lines', startsAt: '2026-11-29T06:00', endsAt: '2026-11-29T14:30',
    rows: [
      { feeder: 'San Jose Recloser 3 to PCIC', areas: 'SAN JOSE - Brgy. 4, 5 | Public Market' },
      { feeder: 'Fil-Oil Recloser 28SJO4', areas: 'SAN JOSE - Brgy. Mabini, Mangarin\nMAGSAYSAY AREA' },
      { feeder: '', areas: '' }
    ]
  });
  assert.match(content, /MGA LUGAR NA APEKTADO:\nTIME \| FEEDER\/RECLOSER \| AFFECTED AREAS\n6:00 AM TO 2:30 PM \| San Jose Recloser 3 to PCIC \| SAN JOSE - Brgy\. 4, 5 \/ Public Market\n6:00 AM TO 2:30 PM \| Fil-Oil Recloser 28SJO4 \| SAN JOSE - Brgy\. Mabini, Mangarin \/\/ MAGSAYSAY AREA\n/);

  const make = (tag) => ({ tag, className: '', textContent: '', children: [], attrs: {},
    append(...n) { this.children.push(...n); }, setAttribute(k, v) { this.attrs[k] = v; } });
  const doc = { createElement: make, createTextNode: (t) => ({ tag: '#text', textContent: t }) };
  const box = A.render(content, doc);
  const wrap = box.children.find((c) => c.className === 'adv-table-wrap');
  assert.ok(wrap, 'a table is shown');
  const [thead, tbody] = wrap.children[0].children;
  assert.deepEqual(thead.children[0].children.map((th) => th.textContent), ['TIME', 'FEEDER/RECLOSER', 'AFFECTED AREAS']);
  const [row1, row2] = tbody.children;
  assert.equal(row1.children[0].attrs.rowspan, '2'); // one merged TIME cell
  assert.equal(row2.children.length, 2); // second row has no TIME cell
  const town = row2.children[1].children[0].children[0];
  assert.equal(town.tag, 'b');
  assert.equal(town.textContent, 'SAN JOSE');
  assert.equal(row2.children[1].children[1].children[0].textContent, 'MAGSAYSAY AREA');
});
