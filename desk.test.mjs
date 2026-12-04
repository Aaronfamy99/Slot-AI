import {test} from 'node:test';
import assert from 'node:assert/strict';
import {memoryStore} from './store.js';
import {createSchedule} from './schedule.mjs';
import {createDesk,newSession} from './desk.mjs';

const day='2030-01-04';
function fixture(gemini={enabled:false},local) {
  const store=memoryStore();
  const schedule=createSchedule({name:'Test Desk',timeZone:'America/New_York',
    services:[{id:'service',name:'Consultation',durationMinutes:45,price:'$42'}],
    hours:{fri:[['17:00','19:00']]},staff:[{id:'worker',name:'Test worker',hours:{fri:[['17:00','18:30']]}}]
  },store,()=>Date.parse('2030-01-01T00:00Z'));
  const desk=createDesk(schedule,store,gemini,local);
  const search=s=>desk.command(s,{op:'search',day,serviceId:'service'});
  const choose=(s,slot)=>desk.command(s,{op:'select',id:slot.id});
  const confirm=(s,result)=>desk.command(s,{op:'confirm',id:result.pending.id});
  async function book(s,index=0){
    const {slots}=await search(s);
    return confirm(s,await choose(s,slots[index]));
  }
  return {desk,store,search,choose,confirm,book};
}
test('configuration controls duration and staff hours; FAQ preserves proposal; confirmation is idempotent',async()=>{
  const {desk,store,search,choose,confirm}=fixture();
  const s=newSession();
  const {slots}=await search(s);
  assert.deepEqual(slots.map(s=>s.time),['5:00 PM','5:15 PM','5:30 PM','5:45 PM']);
  const p=await choose(s,slots[0]);
  assert.equal((await desk.command(s,{op:'text',text:'How much is that?'})).reply,'$42');
  assert.equal((await desk.command(s,{op:'view'})).pending.id,p.pending.id);
  const [first,second]=await Promise.all([confirm(s,p),desk.command(s,{op:'text',text:'confirm',id:p.pending.id})]);
  assert.equal(first.outcome,'booked');
  assert.equal(second.outcome,undefined);
  assert.equal(store.count(),1);
  assert.equal((await desk.command(s,{op:'view'})).booking.ref,first.booking.ref);
});
test('competing sessions cannot steal an overlapping slot or destroy the losing original',async()=>{
  const {desk,book,search,choose,confirm,store}=fixture();
  const mover=newSession(),other=newSession();
  const initial=await book(mover);
  await desk.command(mover,{op:'manage'});
  const target=(await search(mover)).slots.at(-1);
  const move=await choose(mover,target);
  const competing=await choose(other,(await search(other)).slots.at(-1));
  const [winner,loser]=await Promise.all([confirm(other,competing),confirm(mover,move)]);
  assert.equal(winner.outcome,'booked');
  assert.equal(loser.outcome,'conflict');
  assert.equal(store.count(),2);
  assert.equal(store.mine(mover.owner)[0].start,initial.booking.start);
});
test('a corrected proposal supersedes the old one and unauthorized callers cannot view, move or cancel',async()=>{
  const {desk,store,book,search,choose,confirm}=fixture();
  const owner=newSession(),anon=newSession();
  const initial=await book(owner);
  for(const body of [{op:'view'},{op:'cancel'},{op:'text',text:'Move my appointment'},
    {op:'verify',ref:initial.booking.ref,token:'0'.repeat(64)}]){
    const result=await desk.command(anon,body);
    assert.equal(result.verified,null);
    assert.ok(!JSON.stringify(result).includes(initial.booking.ref));
    assert.equal(store.count(),1);
  }
  await desk.command(owner,{op:'manage'});
  const {slots}=await search(owner);
  const first=await choose(owner,slots[1]);
  const final=await choose(owner,slots[3]);
  assert.equal((await confirm(owner,first)).outcome,undefined);
  const moved=await confirm(owner,final);
  assert.equal(moved.booking.start,slots[3].start);
  assert.equal(moved.booking.ref,initial.booking.ref);
  assert.equal((await desk.command(anon,{op:'text',text:'Cancel my schedule'})).outcome,undefined);
  const canceled=await desk.command(owner,{op:'text',text:'Cancel my schedule'});
  assert.equal(canceled.outcome,'cancelled');
  assert.equal(store.count(),0);
});
test('an in-flight correction cannot confirm the old proposal; provider failure preserves manual recovery',async()=>{
  let fail;
  const gemini={enabled:true,interpret:()=>new Promise((_,reject)=>{fail=reject})};
  const {desk,search,choose,confirm,store}=fixture(gemini);
  const caller=newSession();
  const p=await choose(caller,(await search(caller)).slots[0]);
  const correction=desk.command(caller,{op:'text',text:'Could you make that later?'});
  assert.equal((await confirm(caller,p)).outcome,undefined);
  fail(new Error('Gemini quota reached.'));
  assert.equal((await correction).manual,true);
  assert.equal((await confirm(caller,p)).outcome,'booked');
  assert.equal(store.count(),1);
});


test('switching to Local discards an older provider reply and keeps the pending confirmation',async()=>{
  let finishGemini,localCalls=0;
  const gemini={enabled:true,interpret:()=>new Promise(resolve=>{finishGemini=resolve})};
  const local={enabled:true,interpret:async()=>{
    localCalls++;
    return {name:'business_info',args:{topic:'name'}};
  }};
  const {desk,search,choose,store}=fixture(gemini,local);
  const caller=newSession();
  const proposal=await choose(caller,(await search(caller)).slots[0]);
  const old=desk.command(caller,{op:'text',mode:'gemini',text:'Do you have parking?'});
  await desk.command(caller,{op:'interrupt'});
  const info=await desk.command(caller,{op:'text',mode:'local',text:'What is this business called?'});
  assert.equal(localCalls,1);
  assert.equal(info.reply,'Test Desk');
  assert.equal(info.pending.id,proposal.pending.id);
  finishGemini({name:'find_slots',args:{day}});
  assert.equal(await old,null);
  const confirm={op:'text',mode:'local',text:'Confirm',id:proposal.pending.id};
  assert.equal((await desk.command(caller,confirm)).outcome,'booked');
  assert.equal((await desk.command(caller,confirm)).outcome,undefined);
  assert.equal(store.count(),1);
});

test('spoken confirmations commit only the requested action and protect cancellation',async()=>{
  const {desk,store}=fixture();
  const session=newSession();
  const say=(text,id)=>desk.command(session,{op:'text',mode:'freemodel',text,id});
  const list=await say('Find an appointment Friday after five.');
  assert(list.slots.length>1);
  assert.match((await say('Confirm the booking.')).reply,/Choose an available time/);
  assert.equal(store.count(),0);
  const drafted=await say('Book the 5:15 PM slot.');
  assert.equal(drafted.pending.slot.time,'5:15 PM');
  const booked=await say('Confirm the booking.',drafted.pending.id);
  assert.equal(booked.outcome,'booked');
  assert.equal(store.count(),1);
  assert.equal((await say('Cancel the booking.')).outcome,'cancelled');
  assert.equal(store.count(),0);
  assert.equal((await say('Cancel the booking.')).outcome,undefined);
});
test('calendar dates, next opening and multiple appointments need no model calls',async()=>{
  const {desk,store}=fixture({enabled:true,interpret(){throw Error('Unexpected model request')}});
  const session=newSession();
  const say=(text,id)=>desk.command(session,{op:'text',text,id});
  const add=await say('Add a schedule on January 4th 2030 at 5 PM');
  assert.equal(add.pending.slot.day,day);
  assert.equal((await say('confirm',add.pending.id)).outcome,'booked');
  const next=await say('Find the next available appointment');
  assert.equal(next.pending.slot.time,'5:45 PM');
  await say('yes',next.pending.id);
  assert.equal((await say('cancel my schedule')).choices.length,2);
  assert.equal(store.count(),2);
  assert.equal((await say('the second one')).outcome,'cancelled');
  assert.equal(store.mine(session.owner)[0].time,'5:00 PM');
});

test('a specific cancellation must match the requested day and time',async()=>{
  const {desk,store,book}=fixture();
  const s=newSession();
  await book(s);
  const say=text=>desk.command(s,{op:'text',text});
  await say('Cancel my appointment Friday at 6 PM');
  await say('Do not cancel my appointment');
  assert.equal(store.count(),1);
  assert.equal((await say('Cancel my appointment Friday at 5 PM')).outcome,'cancelled');
});

test('one spoken confirmation commits the group once and a conflict saves none',async()=>{
  for(const compete of [false,true]){
    const {desk,store,book}=fixture();
    const session=newSession();
    const say=(text,id)=>desk.command(session,{op:'text',text,id});
    const draft=await say('Book Friday at 5 PM and 5:45 PM');
    assert.equal(draft.pending.items.length,2);
    assert.equal(store.count(),0);
    if(compete)await book(newSession(),3);
    const result=await say('Confirm both',draft.pending.id);
    assert.equal(result.outcome,compete?'conflict':'booked');
    await say('Confirm all',draft.pending.id);
    assert.equal(store.count(),compete?1:2);
  }
});

test('weekly requests use local dates and a single atomic confirmation',async()=>{
  const {desk,store}=fixture();
  const session=newSession();
  const group=await desk.command(session,{op:'text',text:'Book Friday at half past five PM weekly for three weeks'});
  assert.deepEqual(group.pending.items.map(s=>s.day),['2030-01-04','2030-01-11','2030-01-18']);
  assert.equal(group.pending.items[0].time,'5:30 PM');
  assert.equal(store.count(),0);
  await desk.command(session,{op:'text',text:'Confirm all',id:group.pending.id});
  assert.equal(store.count(),3);
  const other=newSession();
  const conflict=await desk.command(other,{op:'text',text:'Book Friday at 5:30 PM weekly for three weeks'});
  assert.equal(conflict.pending,null);
  assert.equal(store.count(),3);
});
