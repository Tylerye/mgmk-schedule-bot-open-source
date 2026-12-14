import test from 'node:test';
import assert from 'node:assert/strict';
import {pilotAllowed} from '../cloudflare/personal-relay.js';
import {renderPersonal,words,settingsKeyboard} from '../src/personal/view.js';
import {sampleSchedule} from './helpers/personal-fixture.js';
test('public access, accepts valid IDs',async()=>{
 assert.equal(pilotAllowed(0),false);
 assert.equal(pilotAllowed(22),true);
 assert.equal(pilotAllowed(-22),false);
});
test('header has a blank line and service copy avoids sentence-ending periods or pin announcement control',async()=>{
 const s=await sampleSchedule();const r=renderPersonal(s,{language:'ru'},{now:new Date('2026-11-12T07:00:00+03:00')});
 assert.match(r.parts[0],/ноября\n\n<b>/u);
 assert.ok(Object.values(words.ru).every(text=>!/[ёЁ]|\.(?:[ \n]|<\/|$)/u.test(text)));
 assert.ok(!settingsKeyboard({auto_pin:true}).inline_keyboard.flat().some(b=>b.callback_data==='personal:toggle:pin'));
});
