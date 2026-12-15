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
  assert.match(sent[0].text,/^Статус личной рассылки\nДоставка: (вовремя|опаздывает)\nОчередь отправок: \d+ · (без задержки|меньше минуты|\d+ мин)\nЖдут обновления карточки: (никто|\d+ · дольше всех [^\n]+)\nФон: (ночь|день)[^\n]*\nПарсер PDF: ок\n/u);
  assert.match(sent[0].text,/\nЛимит Telegram \(429\): \d+\nD1 за сутки/u);
  assert.doesNotMatch(sent[0].text,/Неясные отправки|Ошибки задач/u);
  assert.match(sent[0].text,/\nРежим: обычный\nПриложение: сегодня \d+/u);
  assert.doesNotMatch(sent[0].text,/Queue|Uncertain|Quota|\{"day"|Мини-приложение · Да|student|Нет 21/u);
  assert.equal(sent[0].chat_id, ownerId);
});
