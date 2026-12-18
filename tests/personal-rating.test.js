import test from 'node:test';
import assert from 'node:assert/strict';
import { personalFixture } from './helpers/personal-fixture.js';
import { enqueuePersonalUpdate, processPersonalInbox } from '../src/personal/inbox.js';
import { deliverUser, diagnosticText } from '../src/personal/delivery.js';

test('Russian status reaches the owner only, without poll voters or profile lookups', async t => {
  const f = await personalFixture(['0008_account_privacy.sql']); t.after(() => f.close());
  const { relayPersonalUpdate } = await import('../cloudflare/personal-relay.js');
  const now = new Date(), ownerId = 100;
  await f.store.run("INSERT INTO privacy_accounts(user_id,consent_version,last_active_at) VALUES(100,2,?)",+now);
  for (let id=201; id<=221; id++) await f.store.setSetting('miniapp-v17:'+id,'no');
  const env = {PERSONAL_ENABLED:'true', PERSONAL_SHARED_SECRET:'fixture', ADMIN_USER_ID:ownerId,
    PERSONAL:{async fetch(_url, init) {
      const update = JSON.parse(init.body);
      await enqueuePersonalUpdate(f.store, update, +now);
      await processPersonalInbox(f.store, await f.store.first('SELECT * FROM inbox WHERE update_id=?', update.update_id), now, {ownerId});
      return new Response('{}');
    }}};
  const message = id => ({update_id:id,message:{from:{id},chat:{type:'private',id},text:'/status 2'}});
  assert.equal(await relayPersonalUpdate(env,message(101)),null);
  assert.ok((await relayPersonalUpdate(env,message(ownerId))).ok);
  const sent = [], methods = [];
  await deliverUser(f.store,{async call(method,body){methods.push(method);sent.push(body);return {message_id:42};}},ownerId,{now,ownerId});
  assert.equal(methods.includes('getChat'), false);
  assert.match(sent[0].text,/<b>Доставка вовремя<\/b>\nВ очереди сейчас: 0\nЖдут обновления карточки: никто/u);
  assert.match(sent[0].text,/Парсер PDF: ок/u);
  assert.match(sent[0].text,/Бюджет D1 · Personal/u);
  assert.match(sent[0].text,/Приложение: сегодня \d+/u);
  assert.doesNotMatch(sent[0].text,/Queue|Uncertain|Quota|\{"day"|Мини-приложение · Да|student|Нет 21/u);
  assert.equal(sent[0].chat_id, ownerId);
});

test('owner status separates live work, blocked users, future jobs and failed tasks', async t => {
  const f = await personalFixture(['0005_partial_queue_indexes.sql','0006_partial_diagnostics_indexes.sql']);
  t.after(() => f.close());
  const now = new Date('2026-12-18T14:00:00Z');
  f.store.quota = { written: 71000, background: 65000, source: 68000 };
  await f.store.run("INSERT INTO budgets VALUES('2026-12-18',5000,525173,50269)");
  await f.store.run("INSERT INTO users(user_id,blocked) VALUES(1,0),(2,1)");
  await f.store.setSetting('retention:progress-v2', { day:'2026-12-18', at:+now, scannedAt:+now, samples:[], used:2032, pressure:55, deferred:'budget' });
  for (const [id, user, status, kind, offset] of [
    ['live',1,'pending','card',-2000], ['future',1,'pending','reply',60000],
    ['blocked',2,'pending','card',-900000], ['card',1,'failed','card',-1000],
    ['reply',1,'failed','reply',-5000], ['second',2,'failed','reply',-4000],
  ]) await f.store.run("INSERT INTO jobs(id,user_id,epoch,kind,priority,due,status) VALUES(?,?,1,?,1,?,?)",id,user,kind,+now+offset,status);
  const text = await diagnosticText(f.store,now,null,{showUpdateRating:true, branded:true});
  assert.match(text,/<tg-emoji .*Доставка вовремя/u);
  assert.match(text,/В очереди сейчас: 1 · меньше минуты/u);
  assert.match(text,/Записи: 50 269 из 71 000 · 71%/u);
  assert.match(text,/До 03:00 Минска осталось записей: 20 731\nДо паузы фона по записям: 14 731/u);
  assert.match(text,/Очистка отложена по прогнозу расхода D1\nСтарые записи еще остаются · проходов подряд: 55/u);
  assert.match(text,/Не выполнено заданий: 3 · пользователей: 2\nКарточки: 1 · Ответы: 2/u);
  await f.store.run("UPDATE budgets SET rows_written=72000");
  assert.match(await diagnosticText(f.store,now),/Фон на паузе[\s\S]*осталось записей: 0/u);
});
