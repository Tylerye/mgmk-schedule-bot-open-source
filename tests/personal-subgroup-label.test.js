import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseAllGroupSchedules } from '../src/personal/parse.js';
const bells=JSON.parse(await readFile(new URL('../config/bells.json',import.meta.url)));
const pdf=lines=>({source:{name:'16.11.26.pdf'},text:'16.11.26',pageCount:1,pages:[{pageNumber:1,rows:[
  'РАСПИСАНИЕ НА','ПОНЕДЕЛЬНИК 16.11.26','с учётом изменений 16.11.26г.',
  '¦гр.¦ур¦Предмет¦Ауд¦Преподаватель¦',...lines,'Зам. директора по УР________'
].map(line=>({line}))}]});
test('explicit subgroup labels continue the current group and preserve the label on each lesson',()=>{
  const r=parseAllGroupSchedules(pdf(['¦13ТМ¦1¦СТАНКИ¦132¦Иванов А А¦','¦¦2¦СТАНКИ¦132¦Иванов А А¦',
    '¦ п/г¦3¦ПРОГРАММИРОВАНИЕ¦204¦Петров Б Б¦','¦ п/г¦4¦ПРОГРАММИРОВАНИЕ¦204¦Петров Б Б¦',
    '¦12Д¦1¦ДВС¦223¦Сидоров В В¦']),{bells});
  assert.equal(r.publishable,true);assert.deepEqual(r.coverage,{discovered:2,parsed:2,dataRows:5,accountedRows:5});
  const group=r.schedules.find(s=>s.canonicalGroup==='13ТМ');
  assert.deepEqual(group.lessons.map(l=>l.number),[1,2,3,4]);
  for(const l of group.lessons.slice(2)){assert.equal(l.notes[0].text,'п/г');assert.equal(l.variants[0].room,'204');assert.equal(l.variants[0].teacher,'Петров Б.Б.');}
  assert.equal(r.schedules.find(s=>s.canonicalGroup==='12Д').lessons.length,1);
});
test('known lesson marks preserve notes and normalized group names still open new blocks', () => {
  const rows = [
    '¦101ТМ¦1¦ФИЗИКА¦101¦Иванов А А¦',
    '¦ ЛР ¦2¦ФИЗИКА¦101¦Иванов А А¦',
    '¦пз¦3¦МАТЕМАТИКА¦202¦Петров Б Б¦',
    '¦КП¦4¦МАТЕМАТИКА¦202¦Петров Б Б¦',
    '¦ ЛП ¦5¦ПРОГРАММИРОВАНИЕ¦122¦Иванов А А¦',
    '¦ ЛП ¦¦ПРОГРАММИРОВАНИЕ¦302¦Петров Б Б¦',
    '¦１０２-ТM¦1¦ИСТОРИЯ¦303¦Сидоров В В¦',
  ];
  const parsed = parseAllGroupSchedules(pdf(rows), { bells });
  assert.equal(parsed.publishable, true);
  assert.deepEqual(parsed.structuralErrors, []);
  assert.deepEqual(parsed.schedules.map(s => s.canonicalGroup), ['101ТМ', '102ТМ']);
  assert.deepEqual(parsed.schedules[0].lessons.map(l => l.notes.map(n => n.text)), [[], ['ЛР'], ['пз'], ['КП'], ['ЛП']]);
  assert.deepEqual(parsed.schedules[0].lessons[4].variants.map(v => v.room), ['122', '302']);
  assert.equal(parsed.schedules[1].lessons.length, 1);
  assert.equal(parseAllGroupSchedules(pdf([rows[1], rows[0]]), { bells }).publishable, false);
});

test('unknown group cells degrade only the current group and retain its unread rows', () => {
  const before = '¦100ТМ¦1¦ГЕОМЕТРИЯ¦202¦Петров Б Б¦';
  const first = '¦101ТМ¦1¦ФИЗИКА¦101¦Иванов А А¦';
  const continuation = '¦¦3¦ИСТОРИЯ¦303¦Сидоров В В¦';
  const after = '¦102ТМ¦1¦ИСТОРИЯ¦303¦Сидоров В В¦';
  const neighbors = parseAllGroupSchedules(pdf([before, after]), { bells }).schedules;
  for (const label of ['ЛПЗ', 'ТС', 'ABC', 'ЛP', '數', 'abc/def', 'ＡＢ', 'Ⅰ', 'Л Р', 'ЛРРР']) {
    const marked = `¦${label}¦2¦ИСТОРИЯ¦303¦Сидоров В В¦`;
    const result = parseAllGroupSchedules(pdf([before, first, marked, continuation, after]), { bells });
    assert.equal(result.publishable, true, label);
    assert.deepEqual(result.structuralErrors, []);
    assert.deepEqual(result.coverage, { discovered: 3, parsed: 3, dataRows: 5, accountedRows: 5 });
    const [left, affected, right] = result.schedules;
    assert.deepEqual([left.hash, right.hash], neighbors.map(group => group.hash));
    assert.equal(left.degraded, undefined);
    assert.equal(right.degraded, undefined);
    assert.deepEqual(affected.degraded, { reason: 'label', rows: [first, marked, continuation] });
    assert.deepEqual(affected.lessons.map(l => l.number), [1]);
    assert.match(affected.notes[0].text, /Сверь с PDF/u);
    assert.deepEqual(result.errors.map(({ id, errors }) => [id, errors[0].code, errors[0].page, errors[0].row]),
      [['101ТМ', 'label', 1, 7]]);
  }
});

test('unknown marks outside a group are structural, and digit-bearing cells are never assigned to a group', () => {
  const group = '¦101ТМ¦1¦ФИЗИКА¦101¦Иванов А А¦';
  const orphan = parseAllGroupSchedules(pdf(['¦ЛПЗ¦1¦ФИЗИКА¦101¦Иванов А А¦', group]), { bells });
  assert.equal(orphan.publishable, false);
  assert.deepEqual(orphan.structuralErrors.map(e => e.message), ['Unrecognized group column']);
  for (const label of ['З4ТМ', 'З４ТМ', 'З٤ТМ']) {
    const result = parseAllGroupSchedules(pdf([group, `¦${label}¦2¦ИСТОРИЯ¦303¦Сидоров В В¦`]), { bells });
    assert.equal(result.publishable, false, label);
    assert.deepEqual(result.structuralErrors.map(e => e.message), ['Unrecognized group column']);
    assert.deepEqual(result.schedules[0].rows.map(row => row.raw), [group]);
  }
});

test('group label failures count toward the existing publication threshold', () => {
  for (const broken of [3, 4]) {
    const rows = Array.from({ length: 21 }, (_, index) => [
      `¦${101 + index}ТМ¦1¦ФИЗИКА¦101¦Иванов А А¦`,
      ...(index < broken ? ['¦ЛПЗ¦2¦ФИЗИКА¦101¦Иванов А А¦'] : []),
    ]).flat();
    const result = parseAllGroupSchedules(pdf(rows), { bells });
    assert.equal(result.publishable, broken === 3);
    assert.deepEqual(result.structuralErrors, []);
    assert.equal(result.errors.length, broken);
  }
});
test('a subgroup outside a group or an unrecognized new group label blocks publication', () => {
  const orphan = parseAllGroupSchedules(pdf(['¦ п/г¦3¦ПРОГРАММИРОВАНИЕ¦204¦Петров Б Б¦']), { bells });
  assert.equal(orphan.publishable, false);
  assert.ok(orphan.structuralErrors.length);
  const first = '¦13ТМ¦1¦СТАНКИ¦132¦Иванов А А¦';
  const invalid = parseAllGroupSchedules(pdf([first, '¦З4ТМ¦1¦СТАНКИ¦132¦Иванов А А¦',
    '¦¦2¦ФИЗИКА¦244¦Петров Б Б¦', '¦35ТМ¦1¦ДВС¦223¦Сидоров В В¦']), { bells });
  assert.equal(invalid.publishable, false);
  assert.ok(invalid.structuralErrors.some(error => error.message === 'Unrecognized group column'));
  assert.deepEqual(invalid.errors, []);
  assert.deepEqual(invalid.schedules.map(s => s.canonicalGroup), ['13ТМ', '35ТМ']);
  assert.deepEqual(invalid.schedules[0].rows.map(row => row.raw), [first]);
});

test('punctuated group labels use the same canonical ID and preserve the original source label', () => {
  for (const label of ['34ТМ.', '34-ТМ', '34_ТМ', '34 ТМ']) {
    const result = parseAllGroupSchedules(pdf([`¦${label}¦1¦СТАНКИ¦132¦Иванов А А¦`]), { bells });
    assert.equal(result.publishable, true);
    assert.equal(result.schedules[0].canonicalGroup, '34ТМ');
    assert.equal(result.catalog[0].id, '34ТМ');
    assert.deepEqual(result.catalog[0].sourceLabels, [label]);
  }
});
