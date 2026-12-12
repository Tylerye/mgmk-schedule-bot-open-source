import test from 'node:test';
import assert from 'node:assert/strict';
import { personalFixture, sampleSchedule } from './helpers/personal-fixture.js';
import { beginDataset, fanoutBatch, finishDataset, stageSchedules } from '../src/personal/ingest.js';
import { deliverUser } from '../src/personal/delivery.js';
import { missingGroupText } from '../src/personal/missing-groups.js';

const now = Date.parse('2026-11-30T14:00:00+03:00');
const timetable = '2026-12-01';

async function publish(store, key, date, groups, generation, sourceId = 'test-source') {
  const schedules = await Promise.all(groups.map(group => sampleSchedule(group, date)));
  const id = key.repeat(64);
  await beginDataset(store, { id, date, generation, sourceId, observations: [],
    manifest: Object.fromEntries(schedules.map(s => [s.canonicalGroup, s.hash])) });
  await stageSchedules(store, id, schedules);
  assert.equal(await finishDataset(store, id, now), true);
  assert.equal(await finishDataset(store, id, now), false);
  for (let i = 0; i < 5 && await store.first("SELECT 1 FROM fanout WHERE status='pending'"); i++)
    await fanoutBatch(store, now);
  assert.equal(await store.first("SELECT 1 FROM fanout WHERE status='pending'"), null);
  return id;
}

test('daily PDF omission sends once, keeps the pin, and a correction edits the same Telegram message', async t => {
  const { store, close } = await personalFixture();
  t.after(close);
  await publish(store, 'a', '2026-11-30', ['22МД'], 1, '');
  await store.run("INSERT INTO users(user_id,group_id,pin_message_id,pin_date) VALUES(100,'22МД',55,'2026-11-30')");
  await store.run("INSERT INTO users(user_id,group_id,paused) VALUES(101,'22МД',1),(102,'44МД',0)");
  await store.run("INSERT INTO users(user_id,group_id,blocked) VALUES(103,'22МД',1)");
  const calls = [];
  const client = { async call(method, body) { calls.push({method, body}); return { message_id: 77 }; } };
  await publish(store, 'b', timetable, ['12ТМ'], 2);
  await deliverUser(store, client, 100, {now:new Date(now)});
  assert.deepEqual(calls.map(c => c.method), ['sendMessage']);
  assert.match(calls[0].body.text, /В PDF колледжа на 1 декабря нет расписания для группы 22МД.*Пары все еще могут быть\. Лучше уточни у куратора или старосты.*я обновлю это сообщение/su);
  assert.match(missingGroupText({group_id:'22МД',language:'en'}, timetable), /college’s timetable PDF for December 1 doesn’t list group 22МД.*You might still have classes.*group adviser or class representative.*I’ll update this message/su);
  assert.equal((await store.user(100)).pin_message_id, 55);
  assert.equal((await store.card(await store.user(100), timetable)).schedule, null);
  assert.equal(await store.first("SELECT 1 FROM jobs WHERE user_id<>100"), null);

  await publish(store, 'c', timetable, ['12ТМ'], 3);
  await deliverUser(store, client, 100, {now:new Date(now + 2000)});
  assert.equal(calls.length, 1);
  assert.equal((await store.first("SELECT COUNT(*) n FROM fanout WHERE group_id GLOB '!missing:*'")).n, 1);

  await publish(store, 'd', timetable, ['12ТМ','22МД'], 4);
  await deliverUser(store, client, 100, {now:new Date(now + 4000)});
  assert.deepEqual(calls.map(c => c.method), ['sendMessage', 'editMessageText']);
  assert.equal(calls[1].body.message_id, 77);
  assert.notEqual((await store.card(await store.user(100), timetable)).schedule, null);

  await store.run("UPDATE users SET pin_message_id=77,pin_date=? WHERE user_id=100", timetable);
  await publish(store, 'e', timetable, ['12ТМ'], 5);
  assert.equal((await store.first("SELECT COUNT(*) n FROM fanout WHERE group_id GLOB '!missing:*'")).n, 1);
  assert.equal((await store.user(100)).pin_message_id, 77);
});

test('weekly expectation uses the actual day and limits notice allocations to the UTC write budget', async t => {
  const { store, close } = await personalFixture();
  t.after(close);
  await store.setSetting('weekly:manifest', {effectiveFrom:'2026-11-01',groups:['22МД','21МД','44МД']});
  const day = {lessons:[[1,'Математика','1']],hours:[]};
  await store.setSetting('weekly:22МД', {days:{tuesday:day,wednesday:day,thursday:day,friday:day,sunday:day}});
  await store.setSetting('weekly:21МД', {days:{tuesday:day,wednesday:day,thursday:day,friday:day,sunday:day}});
  await store.setSetting('weekly:44МД', {days:{friday:day}});
  for (let id = 200; id < 212; id++) await store.run('INSERT INTO users(user_id,group_id) VALUES(?,?)', id, id % 2 ? '22МД' : '21МД');
  await store.run("INSERT INTO users(user_id,group_id) VALUES(300,'44МД')");
  const calls = [];
  const client = { async call(method, body) { calls.push([method, body.chat_id]); return {message_id:calls.length}; } };
  let time = now;
  for (const [index, date] of ['2026-12-06','2026-12-01','2026-12-02','2026-12-02','2026-12-03','2026-12-04'].entries()) {
    await publish(store, 'abcdef'[index], date, ['12ТМ'], 10 + index);
    for (let id = 200; id < 212; id++) {
      time += 1100;
      await deliverUser(store, client, id, {now:new Date(time)});
    }
    if (index === 2 || index === 3) assert.equal(calls.length, 24);
  }
  const rows = await store.all("SELECT date,COUNT(*) n FROM jobs WHERE json_extract(payload,'$.missingNotice.group') IN ('21МД','22МД') GROUP BY date ORDER BY date");
  assert.deepEqual(rows.map(({date,n}) => [date,n]), [['2026-12-01',12],['2026-12-02',12],['2026-12-03',4]]);
  assert.equal(calls.length, 28);
  assert.ok(calls.every(([method]) => method === 'sendMessage'));
  assert.equal((await store.first('SELECT COUNT(DISTINCT revision) n FROM jobs')).n, 28);
  assert.equal(await store.first('SELECT 1 FROM jobs WHERE user_id=300'), null);
});

test('reparsing an unchanged roster does not notify newly eligible users about omissions', async t => {
  const { store, close } = await personalFixture();
  t.after(close);
  await publish(store, 'a', '2026-11-30', ['22МД'], 1, '');
  await publish(store, 'b', timetable, ['12ТМ'], 2);
  await store.run("INSERT INTO users(user_id,group_id) VALUES(100,'22МД'),(101,'12ТМ')");
  await publish(store, 'c', timetable, ['12ТМ'], 3);
  assert.equal(await store.first("SELECT 1 FROM jobs"), null);
  await publish(store, 'd', timetable, ['13ТМ'], 4);
  assert.ok(await store.first("SELECT 1 FROM jobs WHERE user_id=100"));
});
