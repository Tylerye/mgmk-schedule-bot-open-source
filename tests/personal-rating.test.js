import test from 'node:test';
import assert from 'node:assert/strict';
import { personalFixture } from './helpers/personal-fixture.js';
import { enqueuePersonalUpdate, processPersonalInbox } from '../src/personal/inbox.js';
import { deliverUser, diagnosticText } from '../src/personal/delivery.js';

test('homework announcement respects pause and repairs only confirmed sends', async t => {
  const f = await personalFixture(); t.after(() => f.close());
  const now = Date.now(), campaign = 'updates-20261124-v14';
  await f.store.run('INSERT INTO users(user_id,paused) VALUES(100,1),(101,0),(102,0),(103,0)');
  const payload = { manual: true, text: '<b>ДЗ в расписании</b>\n\n📝 Домашнее задание' };
  for (const id of [100,101,102,103]) {
    const user = await f.store.user(id);
    await f.store.enqueue(user, 'alert', campaign, { due: now, payload });
    if (id !== 100) {
      await f.store.run("UPDATE jobs SET status='done' WHERE user_id=?", id);
      await f.store.enqueue(user, 'alert', 'theme-' + campaign, { due: now, payload: { manual: true } });
    }
  }
  for (const id of [101,103]) {
    await f.store.run("INSERT INTO operations(id,user_id,method,status,result,started_at) VALUES(?,?,'sendMessage','succeeded',?,?)",
      id + ':alert:' + campaign + ':1:0:receipt', id, JSON.stringify({ message_id: 42 }), now);
  }
  await f.store.run('UPDATE users SET epoch=epoch+1');
  const calls = [];
  const client = { async call(method, body) {
    calls.push([method, body.chat_id, body.message_id]);
    assert.equal(body.text, '<b>ДЗ в расписании</b>\n\n<tg-emoji emoji-id="5197713793202829678">📝</tg-emoji> Домашнее задание');
    if (body.chat_id === 103) throw Object.assign(Error('rejected'), { apiRejected:true, errorCode:400, description:'invalid custom emoji' });
    return { message_id: 111, entities: [{ type: 'custom_emoji', custom_emoji_id: '5197713793202829678' }] };
  } };
  for (const [offset,id] of [100,101,102,103].entries())
    await deliverUser(f.store, client, id, { now:new Date(now+offset*2000), mode:'saving' });
  assert.deepEqual(calls, [['editMessageText',101,42],['editMessageText',103,42]]);
  assert.equal((await f.store.first("SELECT status FROM jobs WHERE id=?", '100:alert:' + campaign)).status, 'cancelled');
  assert.equal((await f.store.first("SELECT status FROM jobs WHERE id=?", '102:alert:theme-' + campaign)).status, 'cancelled');
  assert.equal((await f.store.first("SELECT status FROM jobs WHERE id=?", '103:alert:theme-' + campaign)).status, 'failed');
  assert.deepEqual(JSON.parse((await f.store.first("SELECT result FROM operations WHERE id=?", '101:theme-' + campaign + ':v2')).result), { custom_emoji: true });
});

test('survey binds to its Telegram receipt and saves only one decision', async t => {
  const f = await personalFixture();
  t.after(() => f.close());
  const now = new Date();
  let updateId = 0;
  const tap = async (userId, messageId, choice) => {
    await enqueuePersonalUpdate(f.store, { userId, messageId, action: 'rating:' + choice, update_id: ++updateId, acknowledged: true });
    await processPersonalInbox(f.store, await f.store.first('SELECT * FROM inbox WHERE update_id=?', updateId), now);
  };
  for (const id of [100, 200]) {
    await f.store.run('INSERT INTO users(user_id) VALUES(?)', id);
    await f.store.run("INSERT INTO operations(id,user_id,method,status,result,started_at) VALUES(?,?,'sendMessage','succeeded',?,?)", id + ':alert:rating-20261120-v1:1:0:receipt', id, JSON.stringify({message_id:42}), now.getTime());
  }
  await tap(100, 99, '5');
  await tap(100, 42, '2');
  await tap(100, 42, '5');
  await tap(200, 42, 'later');
  assert.equal(await f.store.setting('rating-20261120-v1:100'), 2);
  assert.doesNotMatch(await diagnosticText(f.store, now, null, { showUpdateRating: true }), /Rating:/u);
  const calls = [];
  const client = { async call(method, body) { calls.push({ method, body }); return true; } };
  await deliverUser(f.store, client, 100, { now });
  await deliverUser(f.store, client, 200, { now: new Date(now.getTime() + 2000) });
  assert.deepEqual(calls.map(c => [c.method, c.body.message_id]), [['editMessageText', 42], ['deleteMessage', 42]]);
  assert.equal(calls[0].body.reply_markup.inline_keyboard.length, 1);
});

test('update rating is isolated from the previous survey and visible only in owner status', async t => {
  const f = await personalFixture(); t.after(() => f.close());
  const now = new Date();
  const id = 123;
  const campaign = 'rating-update-20261123-v1';
  await f.store.run('INSERT INTO users(user_id) VALUES(?)', id);
  await f.store.setSetting('rating-20261120-v1:123', 2);
  await f.store.run("INSERT INTO operations(id,user_id,method,status,result,started_at) VALUES(?,?,'sendMessage','succeeded',?,?)",
    id + ':alert:' + campaign + ':10:0:receipt', id, JSON.stringify({ message_id: 44 }), +now);
  for (const [updateId, messageId, stars] of [[1,43,1],[2,44,5],[3,44,3]]) {
    const update = { userId: id, messageId, action: 'rating:update-20261123:' + stars, update_id: updateId, acknowledged: true };
    await enqueuePersonalUpdate(f.store, update, +now);
    await processPersonalInbox(f.store, await f.store.first('SELECT * FROM inbox WHERE update_id=?', updateId), now);
  }
  assert.equal(await f.store.setting(campaign + ':123'), 5);
  assert.doesNotMatch(await diagnosticText(f.store, now), /Оценка обновления/u);
  assert.doesNotMatch(await diagnosticText(f.store, now, null, { showUpdateRating: true }), /Оценка обновления/u);
});

test('the update notice repairs paragraphs and never reopens a voted message', async t => {
  const f = await personalFixture(); t.after(() => f.close());
  const now = new Date();
  const campaign = 'rating-update-20261123-v1';
  const collapsed = '<b>Ребят, бот обновился</b>Переделал меню и добавил просмотр на неделюНажмите /start еще раз, чтобы открыть новое меню<b>Как вам обновление?</b>Поставьте от 1 до 5 звезд ниже';
  const keyboard = { inline_keyboard: [[{ text: '5 ⭐', callback_data: 'personal:rating:update-20261123:5' }]] };
  await f.store.run('INSERT INTO users(user_id) VALUES(100),(101),(102)');
  for (const id of [100,101,102]) {
    await f.store.enqueue(await f.store.user(id), 'alert', campaign, { due: +now, payload: { manual: true, text: collapsed, keyboard } });
  }
  await f.store.run("UPDATE jobs SET status='done' WHERE user_id<>100");
  for (const id of [101,102]) {
    await f.store.run("INSERT INTO operations(id,user_id,method,status,result,started_at) VALUES(?,?,'sendMessage','succeeded',?,?)",
      id + ':alert:' + campaign + ':1:0:receipt', id, JSON.stringify({message_id:42}), +now);
    await f.store.enqueue(await f.store.user(id), 'alert', 'format-' + campaign, { due: +now, payload: { manual: true } });
  }
  await f.store.setSetting(campaign + ':102', 5);
  const calls = [];
  const client = { async call(method, body) { calls.push([method, body]); return { message_id: 123 }; } };
  for (const [i,id] of [100,101,102].entries()) await deliverUser(f.store, client, id, { now: new Date(+now + 2000 * i) });
  assert.deepEqual(calls.map(([method, body]) => [method, body.chat_id, body.message_id]), [['sendMessage',100,undefined],['editMessageText',101,42]]);
  for (const [, body] of calls) {
    assert.equal(body.text.split('\n\n').length, 4);
    assert.match(body.text, /обновление\?<\/b>\nПоставьте/u);
    assert.deepEqual(body.reply_markup, keyboard);
  }
});

test('V1.7 Mini App vote uses the delivered notice, counts once and stays in owner status', async t => {
  const f = await personalFixture(); t.after(() => f.close());
  const { miniAppCampaign } = await import('../src/personal/miniapp-poll.js');
  const { collectPersonalUpdate } = await import('../src/personal/update.js');
  const now = new Date(), id = 123;
  await f.store.run('INSERT INTO users(user_id) VALUES(?)', id);
  await f.store.enqueue(await f.store.user(id), 'alert', miniAppCampaign, {due:+now,payload:{manual:true}});
  const calls = [];
  const client = { async call(method, body) { calls.push([method,body]); return {message_id:44}; } };
  await deliverUser(f.store, client, id, {now});
  // A replay after a process interruption can see a different language.
  await f.store.run("UPDATE jobs SET status='pending' WHERE user_id=? AND kind='alert'", id);
  await f.store.run("UPDATE users SET language='en' WHERE user_id=?", id);
  await deliverUser(f.store, client, id, {now:new Date(+now+1500)});
  assert.equal(calls.length, 1);
  await f.store.run("UPDATE users SET language='ru' WHERE user_id=?", id);
  const [yes,no] = calls[0][1].reply_markup.inline_keyboard[0];
  for (const [update_id,message_id,button] of [[1,43,no],[2,44,yes],[3,44,no]]) {
    const update = collectPersonalUpdate({update_id,callback_query:{id:String(update_id),from:{id},message:{chat:{type:'private',id},message_id},data:button.callback_data}});
    await enqueuePersonalUpdate(f.store, update, +now);
    await processPersonalInbox(f.store, await f.store.first('SELECT * FROM inbox WHERE update_id=?', update_id), now);
  }
  await deliverUser(f.store, client, id, {now:new Date(+now+2000)});
  assert.equal(calls[1][0], 'editMessageText');
  assert.equal(calls[1][1].message_id, 44);
  assert.match(calls[1][1].text, /Твой голос · Да/u);
  assert.equal(await f.store.setting(miniAppCampaign + ':123'), 'yes');
  // The old poll stays recorded but no longer fills the owner's status.
  assert.doesNotMatch(await diagnosticText(f.store, now, null, {showUpdateRating:true}), /Мини-приложение|Да 1|123/u);
});

test('Mini App reminder is silent, skips late votes and records replies in the original poll', async t => {
  const f = await personalFixture(); t.after(() => f.close());
  const { miniAppCampaign, miniAppReminderCampaign } = await import('../src/personal/miniapp-poll.js');
  const now = new Date();
  await f.store.run('INSERT INTO users(user_id) VALUES(100),(101),(102)');
  for (const id of [100, 101, 102]) await f.store.enqueue(await f.store.user(id), 'alert', miniAppReminderCampaign,
    { due: +now, payload: { manual: true } });
  await f.store.setSetting(miniAppCampaign + ':101', 'yes');
  await enqueuePersonalUpdate(f.store, {update_id:1,userId:102,action:'miniapp:no',messageId:43}, +now);
  const calls = [];
  const client = { async call(method, body) { calls.push([method, body]); return {message_id:44}; } };
  for (const id of [101, 102, 100]) await deliverUser(f.store, client, id, {now});
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].disable_notification, true);
  assert.match(calls[0][1].text, /Короткое напоминание/u);
  assert.equal(calls[0][1].reply_markup.inline_keyboard[0][1].callback_data, 'personal:miniapp:no');
  assert.equal((await f.store.first("SELECT COUNT(*) n FROM jobs WHERE status='cancelled'")).n, 2);
  const vote = {update_id:2,userId:100,action:'miniapp:no',messageId:44};
  await enqueuePersonalUpdate(f.store, vote, +now);
  await processPersonalInbox(f.store, await f.store.first('SELECT * FROM inbox WHERE update_id=2'), now);
  await deliverUser(f.store, client, 100, {now:new Date(+now+2000)});
  assert.equal(await f.store.setting(miniAppCampaign + ':100'), 'no');
  assert.equal(calls[1][0], 'editMessageText');
  assert.equal(calls[1][1].message_id, 44);
  assert.match(calls[1][1].text, /Короткое напоминание.*Твой голос · Нет/su);
});

test('Russian status reaches the owner only, without poll voters or profile lookups', async t => {
  const f = await personalFixture(); t.after(() => f.close());
  const { relayPersonalUpdate } = await import('../cloudflare/personal-relay.js');
  const now = new Date(), ownerId = 100;
  for (let id=201; id<=221; id++) await f.store.setSetting('miniapp-v17:'+id,'no');
  const env = {PERSONAL_ENABLED:'true', PERSONAL_PUBLIC:'true', PERSONAL_SHARED_SECRET:'fixture', ADMIN_USER_ID:ownerId,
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
  assert.match(sent[0].text,/^Статус личной рассылки\nОчередь: \d+ · задержка \d+ с\nЖдут карточку: \d+ · задержка \d+ с\nДоставка: (вовремя|опаздывает)\n/u);
  assert.match(sent[0].text,/\nНеясные отправки: \d+ \(не знаю, дошло ли\)\nОшибки задач: \d+\nЛимит Telegram \(429\): \d+\nПарсер PDF: ок\n/u);
  assert.match(sent[0].text,/\nРежим: обычный\nПриложение: сегодня \d+/u);
  assert.doesNotMatch(sent[0].text,/Queue|Uncertain|Quota|\{"day"|Мини-приложение · Да|student|Нет 21/u);
  assert.equal(sent[0].chat_id, ownerId);
});
