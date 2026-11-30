import test from 'node:test';
import assert from 'node:assert/strict';
import { personalFixture, sampleSchedule } from './helpers/personal-fixture.js';
import { beginDataset, fanoutBatch, finishDataset, stageSchedules } from '../src/personal/ingest.js';
import { deliverUser } from '../src/personal/delivery.js';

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
  assert.match(calls[0].body.text, /на 1 декабря нет группы 22МД/u);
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
  await store.setSetting('weekly:manifest', {effectiveFrom:'2026-11-01',groups:['22МД','44МД']});
  const day = {lessons:[[1,'Математика','1']],hours:[]};
  await store.setSetting('weekly:22МД', {days:{tuesday:day,wednesday:day,thursday:day,sunday:day}});
  await store.setSetting('weekly:44МД', {days:{friday:day}});
  for (let id = 200; id < 206; id++) await store.run("INSERT INTO users(user_id,group_id) VALUES(?,'22МД')", id);
  await store.run("INSERT INTO users(user_id,group_id) VALUES(300,'44МД')");
  for (const [index, date] of ['2026-12-06','2026-12-01','2026-12-02','2026-12-03'].entries())
    await publish(store, 'abcd'[index], date, ['12ТМ'], 10 + index);
  const rows = await store.all("SELECT date,COUNT(*) n FROM jobs WHERE json_extract(payload,'$.missingNotice.group')='22МД' GROUP BY date ORDER BY date");
  assert.deepEqual(rows.map(({date,n}) => [date,n]), [['2026-12-01',6],['2026-12-02',6]]);
  assert.equal(await store.first('SELECT 1 FROM jobs WHERE user_id=300'), null);
});
