import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGroupSchedule } from '../src/schedule/parse.js';
import { parseAllGroupSchedules } from '../src/personal/parse.js';
import bells from '../config/bells.json' with { type: 'json' };
import { extractPdf } from '../src/pdf/extract.js';
import { formatScheduleMessage } from '../src/schedule/format.js';
import { renderPersonal } from '../src/personal/view.js';
import { monospacePdf } from './helpers/monospace-pdf.js';

const pdf = line => ({ source: { name: '12.11.2026.pdf' }, text: '12.11.2026', pages: [{ pageNumber: 1, rows: [
  'РАСПИСАНИЕ НА', 'ЧЕТВЕРГ 12.11.2026', '¦гр.¦ур¦Предмет¦Ауд¦Преподаватель¦',
  '¦8Са¦1¦МАТЕМАТИКА¦245¦Иванов А А¦', line, 'Зам. директора по УР________',
].map(line => ({ line })) }] });
const options = { targetGroup: '8Са', bells };

test('PDF to cards restores an aligned missing border and isolates two glued lessons in Personal', async () => {
  const row = (group, number, subject, room, teacher) =>
    `¦${group.padEnd(4)}¦${number.padEnd(2)}¦${subject.padEnd(12)}¦${room.padEnd(4)}¦${teacher.padEnd(12)}¦`;
  const first = row('8Са', '1', 'Алгебра', '110', 'Иванов А Б');
  const second = row('', '2', 'Физика', '237', 'Пример В Г');
  const continuation = row('', '', '', '', 'продолжение');
  const third = row('', '3', 'Химия', '308', 'Петров Б В');
  const extract = mid => extractPdf({ source: { name: '12.11.2026.pdf' }, bytes: monospacePdf([
    'РАСПИСАНИЕ 12.11.2026', '¦гр.¦ур¦Предмет¦Ауд¦Преподаватель¦', first, mid, continuation, third, 'Зам. директора',
  ]) });
  const good = await extract(second);
  const roomAt = second.indexOf('237');
  const restored = await extract([second.slice(0, roomAt - 1) + ' ', second.slice(roomAt)]);
  const main = parseGroupSchedule(restored, options);
  const personal = parseAllGroupSchedules(restored, options);
  assert.deepEqual(main, parseGroupSchedule(good, options));
  assert.equal(personal.publishable, true);
  assert.equal(personal.schedules[0].hash, parseAllGroupSchedules(good, options).schedules[0].hash);
  const variant = personal.schedules[0].lessons[1].variants[0];
  assert.deepEqual([variant.subject, variant.room, variant.teacher], ['Физика', '237', 'Пример В.Г. продолжение']);
  for (const card of [formatScheduleMessage(main), renderPersonal(personal.schedules[0], { language: 'ru' }, { mode: 'full' }).parts.join('\n')]) {
    for (const field of ['Физика', '237', 'Пример', 'продолжение']) assert.ok(card.includes(field), field);
  }
  const ambiguous = await extract(second.replace('¦237', '237 '));
  const preserved = parseAllGroupSchedules(ambiguous, options).schedules[0].lessons[1].variants[0];
  assert.equal(preserved.room, '');
  assert.match(preserved.subject, /237$/u);
  const glued = await extract(second + third);
  assert.throws(() => parseGroupSchedule(glued, options), /Malformed table/);
  const degraded = parseAllGroupSchedules(glued, options);
  assert.equal(degraded.publishable, true);
  assert.equal(degraded.schedules[0].degraded.reason, 'columns');
  assert.deepEqual(degraded.schedules[0].lessons.map(l => l.number), [1]);
});

test('both parsers preserve a merged text continuation without shifting room or teacher columns', () => {
  const input = pdf('¦¦¦Примечание: вся группа¦');
  const schedule = parseGroupSchedule(input, options);
  assert.deepEqual(schedule.lessons[0].subjectVariants, ['Примечание: вся группа']);
  assert.deepEqual(schedule.lessons[0].rooms, ['245']);
  assert.deepEqual(schedule.lessons[0].teachers, ['Иванов А.А.']);
  assert.equal(parseAllGroupSchedules(input, { bells }).publishable, true);
});

test('damaged numbered rows, missing borders and shifted columns never enter the Personal timeline', () => {
  for (const line of ['¦¦2¦МАТЕМАТИКА¦', '¦¦2¦МАТЕМАТИКА¦245¦', 'broken¦¦¦Примечание¦', '¦¦¦Примечание¦broken']) {
    assert.throws(() => parseGroupSchedule(pdf(line), options), /Malformed table/);
    const result = parseAllGroupSchedules(pdf(line), options);
    assert.equal(result.publishable, true);
    assert.deepEqual(result.schedules[0].degraded, { reason: 'columns', rows: [pdf(line).pages[0].rows[3].line, line] });
    assert.deepEqual(result.schedules[0].timeline.filter(event => event.type === 'lesson').map(l => l.number), [1]);
  }
});

test('a numbered row with the room merged into the subject has the same fields in both parsers', () => {
  const input = pdf('¦¦3¦ИНФ-Е ТЕХН-ИИ 126¦Пример С С¦');
  const group = parseGroupSchedule(input, options).lessons[1];
  assert.deepEqual([group.subject, group.rooms, group.teachers], ['ИНФ-Е ТЕХН-ИИ 126', [], ['Пример С.С.']]);
  const personal = parseAllGroupSchedules(input, { bells });
  assert.equal(personal.publishable, true);
  const { subject, room, teacher } = personal.schedules[0].lessons[1].variants[0];
  assert.deepEqual([subject, room, teacher], [group.subject, '', group.teachers[0]]);
  // A room glued to a one-initial teacher is now accepted (see parser-combined-room-teacher.test.js).
  for (const endCell of ['126', '126Пример']) {
    const result = parseAllGroupSchedules(pdf(`¦¦3¦Физика¦${endCell}¦`), { bells });
    assert.equal(result.publishable, true);
    assert.equal(result.schedules[0].degraded.reason, 'columns');
  }
});

test('a numeric room merged with the teacher is restored in both parsers', () => {
  const input = pdf('¦¦3¦Физика¦2243Пример А Б¦');
  const group = parseGroupSchedule(input, options).lessons[1];
  assert.deepEqual([group.subject, group.rooms, group.teachers], ['Физика', ['2243'], ['Пример А.Б.']]);
  const personal = parseAllGroupSchedules(input, { bells });
  assert.equal(personal.publishable, true);
  const { subject, room, teacher } = personal.schedules[0].lessons[1].variants[0];
  assert.deepEqual([subject, room, teacher], ['Физика', '2243', 'Пример А.Б.']);
});

test('a known mark printed past the right border keeps the lesson in Main and Personal', () => {
  const marked = pdf('¦    ¦ 2¦ФИЗИКА¦237¦Пример В Г ¦ЛР');
  const main = parseGroupSchedule(marked, options);
  assert.deepEqual(main.lessons.map(l => [l.number, l.subject, l.rooms[0]]), [[1, 'МАТЕМАТИКА', '245'], [2, 'ФИЗИКА', '237']]);
  const personal = parseAllGroupSchedules(marked, options);
  assert.equal(personal.errors.length, 0);
  assert.equal(personal.schedules[0].degraded, undefined);
  const lesson = personal.schedules[0].lessons[1];
  assert.equal(lesson.variants[0].teacher, 'Пример В.Г.');
  assert.deepEqual(lesson.notes.map(n => n.text), ['ЛР']);
  // The same mark in the group column is not duplicated.
  const both = parseAllGroupSchedules(pdf('¦ ЛР ¦ 2¦ФИЗИКА¦237¦Пример В Г ¦лр'), options);
  assert.deepEqual(both.schedules[0].lessons[1].notes.map(n => n.text), ['ЛР']);
  // Any other text past the border, or a mark on an unnumbered row, still fails.
  for (const line of [
    '¦    ¦ 2¦ФИЗИКА¦237¦Пример В Г ¦237',
    '¦    ¦ 2¦ФИЗИКА¦237¦Пример В Г ¦ЛР 2',
    '¦    ¦  ¦вся группа¦¦¦ЛР',
    '¦    ¦00¦ФИЗИКА¦237¦Пример В Г ¦ЛР',
  ]) {
    assert.throws(() => parseGroupSchedule(pdf(line), options), /Malformed table/, line);
    assert.equal(parseAllGroupSchedules(pdf(line), options).schedules[0].degraded.reason, 'columns', line);
  }
});

test("Main merges adjacent subgroup numbers but rejects a duplicate or a disconnected repeat", () => {
  const valid = pdf("¦¦1¦ФИЗИКА¦210¦Петров Б Б¦");
  const lesson = parseGroupSchedule(valid, options).lessons[0];
  assert.deepEqual(lesson.subjectVariants, ["ФИЗИКА"]);
  assert.deepEqual(lesson.rooms, ["245","210"]);
  assert.deepEqual(lesson.teachers, ["Иванов А.А.", "Петров Б.Б."]);
  assert.throws(() => parseGroupSchedule(pdf("¦¦1¦МАТЕМАТИКА¦245¦Иванов А А¦"), options), /Duplicate/);
  valid.pages[0].rows.splice(4, 0, { line: "¦¦2¦ХИМИЯ¦211¦Тестов А Б¦" });
  assert.throws(() => parseGroupSchedule(valid, options), /Duplicate/);
});
