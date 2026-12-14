import test from 'node:test';
import assert from 'node:assert/strict';
import {personalFixture,sampleSchedule,installSchedules} from './helpers/personal-fixture.js';
import {enqueuePersonalUpdate,processPersonalInbox,collectPersonalUpdate} from '../src/personal/inbox.js';
import {AUTHOR_USERNAME} from '../src/personal/view.js';
import {deliverUser} from '../src/personal/delivery.js';
test('settings, pagination and timetable buttons edit the pressed screen, including unchanged published schedules',async t=>{
 const f=await personalFixture();t.after(()=>f.close());const s=await sampleSchedule();await installSchedules(f.store,[s]);
 await f.store.run("INSERT INTO users(user_id,group_id) VALUES(100,'8СА')");
 const calls=[],screens=[],client={async call(method,body){calls.push({method,body});return true;}};
 let id=1,ms=Date.parse('2026-11-12T07:00:00+03:00');
 for(const action of ['settings','toggle:pin','groups:0','groups:1','tomorrow','today','preview:2026-11-12:full','menu','help','feedback','privacy']){
  const u={update_id:id++,userId:100,action,messageId:77,acknowledged:true};
  await enqueuePersonalUpdate(f.store,u);await processPersonalInbox(f.store,await f.store.first('SELECT * FROM inbox WHERE update_id=?',u.update_id),new Date(ms));
  ms+=2000;await deliverUser(f.store,client,100,{now:new Date(ms)});
  screens.push(calls.at(-1).body);
 }
 assert.equal(calls.length,9);assert.ok(calls.every(c=>c.method==='editMessageText'&&c.body.message_id===77));
 assert.match(screens[5].text,/МАТЕМАТИКА/);assert.match(screens[6].text,/МАТЕМАТИКА/);
 assert.equal((await f.store.user(100)).pin_message_id,null);
 for(const [index,action] of [[9,'feedback'],[10,'privacy']]){
  const update=collectPersonalUpdate({update_id:index,callback_query:{id:'click',data:`personal:${action}`,from:{id:100},message:{message_id:77,chat:{type:'private',id:100}}}});
  assert.equal(update.action,action);
  assert.ok(screens[index].text.includes(`@${AUTHOR_USERNAME}`));
  assert.equal(screens[index].reply_markup.inline_keyboard[0][0].url,`https://t.me/${AUTHOR_USERNAME}`);
  assert.equal(screens[index].reply_markup.inline_keyboard[1][0].callback_data,'personal:menu');
 }
 assert.match(screens[10].text,/Telegram, Cloudflare и GitHub работают за пределами Беларуси/u);
 assert.match(screens[10].text,/командой \/delete или в настройках профиля/u);
 assert.equal((await f.store.user(100)).group_id,'8СА');
});
test('automatic pin defaults on and can be disabled independently of pin announcements',async t=>{
 const f=await personalFixture();t.after(()=>f.close());await f.store.run('INSERT INTO users(user_id,pin_message_id) VALUES(100,88)');
 assert.equal((await f.store.user(100)).auto_pin,true);
 await enqueuePersonalUpdate(f.store,{update_id:1,userId:100,action:'toggle:auto_pin',messageId:77,acknowledged:true});
 await processPersonalInbox(f.store,await f.store.first('SELECT * FROM inbox WHERE update_id=1'));
 assert.equal((await f.store.user(100)).auto_pin,false);
 assert.equal((await f.store.user(100)).pin_message_id,null);
 assert.ok(await f.store.first("SELECT 1 FROM jobs WHERE kind='unpin'"));
});

test('switching groups removes the old automatic pin even before the new group has a card', async t => {
 const f = await personalFixture(); t.after(() => f.close());
 await f.store.run("INSERT INTO catalog(id,payload) VALUES('8ТС','{\"id\":\"8ТС\"}')");
 await f.store.run("INSERT INTO users(user_id,group_id,pin_message_id,pin_date,support_seen) VALUES(100,'8СА',88,'2026-11-12',1)");
 const now = new Date('2026-11-12T07:00:00+03:00');
 const update = {update_id:1,userId:100,action:'group:8ТС',source:'miniapp'};
 await enqueuePersonalUpdate(f.store, update, +now);
 await processPersonalInbox(f.store, await f.store.first('SELECT * FROM inbox WHERE update_id=1'), now);
 assert.equal((await f.store.user(100)).group_id, '8ТС');
 assert.equal((await f.store.user(100)).pin_message_id, null);
 const pins = new Set([88, 99]);
 await f.store.run('UPDATE users SET epoch=epoch+1,pin_message_id=99 WHERE user_id=100');
 const calls = [];
 await deliverUser(f.store, {async call(method, body) {
   calls.push(method);
   if (method === 'unpinChatMessage') pins.delete(body.message_id);
   return true;
 }}, 100, {now});
 assert.deepEqual(calls, ['unpinChatMessage']);
 assert.deepEqual([...pins], [99]);
});

test('a new group gets a short note, then the timetable and its pin, and the menu last', async t => {
 const f = await personalFixture(); t.after(() => f.close());
 const schedule = await sampleSchedule(); await installSchedules(f.store, [schedule]);
 await f.store.run("INSERT OR IGNORE INTO catalog(id,payload) VALUES(?,?)", schedule.canonicalGroup, JSON.stringify({id:schedule.canonicalGroup}));
 await f.store.run("INSERT INTO users(user_id) VALUES(100)");
 const start = Date.parse('2026-11-12T07:00:00+03:00');
 await enqueuePersonalUpdate(f.store, {update_id:1,userId:100,action:'group:'+schedule.canonicalGroup,messageId:77,acknowledged:true}, start);
 await processPersonalInbox(f.store, await f.store.first('SELECT * FROM inbox WHERE update_id=1'), new Date(start));
 // In production a send slot or budget can postpone the card while the menu is already due.
 await f.store.run("UPDATE jobs SET due=due+3000 WHERE user_id=100 AND kind='card' AND status='pending'");
 const sent = [];
 const client = { async call(method, body) {
   sent.push({method, text: body.text ?? ''});
   return method === 'sendMessage' ? {message_id: 1000 + sent.length} : true;
 } };
 for (let step = 0; step < 60; step++) await deliverUser(f.store, client, 100, {now: new Date(start + step * 300)});
 const note = sent.findIndex(c => c.method === 'editMessageText' && /Сейчас пришлю расписание/u.test(c.text));
 const card = sent.findIndex(c => c.method === 'sendMessage' && /МАТЕМАТИКА/u.test(c.text));
 const pin = sent.findIndex(c => c.method === 'pinChatMessage');
 const menu = sent.findIndex(c => c.method === 'sendMessage' && /Привет! Это расписание МГМК/u.test(c.text));
 assert.ok(note === 0 && card > note && pin > card && menu > pin, JSON.stringify(sent.map(c => c.method + ':' + c.text.slice(0, 40))));
});

test('opening the menu from a timetable sends a separate message and leaves the pin untouched', async t => {
 const f = await personalFixture(); t.after(() => f.close());
 const schedule = await sampleSchedule(); await installSchedules(f.store, [schedule]);
 await f.store.run("INSERT INTO users(user_id,group_id,pin_message_id,pin_date) VALUES(100,?,88,?)", schedule.canonicalGroup, schedule.date);
 await f.store.run("INSERT INTO cards(user_id,group_id,date,parts) VALUES(100,?,?,?)",
   schedule.canonicalGroup, schedule.date, JSON.stringify([{id:88},{id:89}]));
 const now = new Date('2026-11-12T07:00:00+03:00');
 const calls = [];
 const client = { async call(method, body) {
   calls.push({method,body});
   return method === 'sendMessage' ? {message_id: 1000 + calls.length} : true;
 } };
 for (const [index, messageId] of [88,89,77].entries()) {
   await enqueuePersonalUpdate(f.store, {update_id:index+1,userId:100,action:'menu',messageId,acknowledged:true});
   await processPersonalInbox(f.store, await f.store.first('SELECT * FROM inbox WHERE update_id=?',index+1),
     new Date(+now+index*2000), {ownerId:100});
   await deliverUser(f.store,client,100,{now:new Date(+now+index*2000),ownerId:100});
 }
 assert.deepEqual(calls.map(({method,body})=>[method,body.message_id]), [
   ['sendMessage',undefined],['sendMessage',undefined],['editMessageText',77],
 ]);
 assert.equal((await f.store.user(100)).pin_message_id, 88);
 assert.deepEqual((await f.store.card({user_id:100,group_id:schedule.canonicalGroup},schedule.date)).parts.map(p=>p.id),[88,89]);
});

test('a second removal of a re-pinned card needs a fresh receipt, retries of the same job do not', async t => {
  const f = await personalFixture(); t.after(() => f.close());
  const { store } = f;
  await store.run("INSERT INTO users(user_id,pin_message_id) VALUES(100,99)");
  const calls = [], client = { async call(method, body) { calls.push([method, body.message_id]); return true; } };
  const remove = async ms => {
    await store.enqueue(await store.user(100), "unpin", "88", { due: ms, payload: { messageId: 88 } });
    await deliverUser(store, client, 100, { now: new Date(ms) });
  };
  await remove(10000);
  await store.run("UPDATE jobs SET status='pending' WHERE id='100:unpin:88'");
  await deliverUser(store, client, 100, { now: new Date(12000) });
  assert.equal(calls.length, 1);
  await remove(14000);
  assert.deepEqual(calls, [["unpinChatMessage", 88], ["unpinChatMessage", 88]]);
});

for (const [label, mode, epoch, paused, current, expected] of [
  ["epoch change", "normal", 2, 0, 99, [88]],
  ["saving mode", "saving", 1, 0, 99, [88]],
  ["paused after rotation", "normal", 2, 1, 99, [88]],
  ["current pin", "normal", 1, 0, 88, []],
  ["hard stop", "stopped", 1, 0, 99, []],
]) test("unpin protects the active message and finishes cleanup after " + label, async t => {
  const f = await personalFixture(); t.after(() => f.close());
  const { store } = f;
  await store.run("INSERT INTO users(user_id,pin_message_id) VALUES(100,?)", current);
  await store.enqueue(await store.user(100), "unpin", "88", { due: 0, payload: { messageId: 88 } });
  await store.run("UPDATE users SET epoch=?,paused=? WHERE user_id=100", epoch, paused);
  const removed = [];
  await deliverUser(store, { async call(method, body) { removed.push(body.message_id); return true; } },
    100, { now: new Date(12000), mode });
  assert.deepEqual(removed, expected);
  assert.equal((await store.first("SELECT status FROM jobs WHERE id='100:unpin:88'")).status,
    mode === "stopped" ? "pending" : current === 88 ? "cancelled" : "done");
});

test("enabling auto-pin again keeps outstanding cleanup for other cards", async t => {
  const f = await personalFixture(); t.after(() => f.close());
  const { store } = f;
  await store.run("INSERT INTO users(user_id) VALUES(100)");
  await store.setSetting("auto-pin:100", false);
  await store.enqueue(await store.user(100), "unpin", "88", { due: 0, payload: { messageId: 88 } });
  await enqueuePersonalUpdate(store, { update_id: 1, userId: 100, action: "toggle:auto_pin", messageId: 77, acknowledged: true });
  await processPersonalInbox(store, await store.first("SELECT * FROM inbox WHERE update_id=1"));
  assert.equal((await store.first("SELECT status FROM jobs WHERE id='100:unpin:88'")).status, "pending");
});
