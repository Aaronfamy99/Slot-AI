const $=id=>document.getElementById(id);
import {voiceConsole} from './audio.js';

const icons={
  mic:'<rect x="8" y="2" width="8" height="13" rx="4"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5m-4 0h8"/>',
  keyboard:'<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M5 9h2m2 0h2m2 0h2M5 12h2m2 0h2m-8 3h8"/>',
  calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 2v6m10-6v6M3 11h18"/>'
};
document.querySelectorAll('[data-icon]').forEach(el=>{
  el.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">'+icons[el.dataset.icon]+'</svg>';
});
const dateOf=d=>new Date(d+'T12:00Z');
const format=(d,options)=>dateOf(d).toLocaleDateString('en-US',{timeZone:'UTC',...options});
function shift(day,n){
  const d=dateOf(day);d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);
}
const node=(tag,text,cls)=>{
  const element=document.createElement(tag);
  element.textContent=text;
  if(cls)element.className=cls;
  return element;
};
const button=(text,action)=>{
  const b=node('button',text);b.type='button';b.onclick=action;return b;
};
let held=[],receipts=[];
let config,day,slots=[],pending=null,verified=null,booking=null,outcome='',choices=[];
let serial=0,active='',saving=false,started,clock,turns=0,total=0,fullyBooked=false;
let request,readinessCheck;
let turnBarrier=Promise.resolve();
let mode='gemini';
try{const saved=localStorage.getItem('slotswitch-mode');if(['local','freemodel'].includes(saved))mode=saved;}catch{}
$('mode').value=mode;
const modeName=()=>({local:'Local',freemodel:'FreeModel',gemini:'Gemini'})[mode];
const cloudConfigured=()=>Boolean(config?.[mode]);
const cloudKey=()=>mode==='freemodel'?'FREEMODEL_API_KEY':'GEMINI_API_KEY';
let voiceState='idle',lastReply='',lastVoiceQuestion='';
const safeCaller=value=>typeof value==='string'&&!/[a-f0-9]{64}/i.test(value)?value:'';
const audio=voiceConsole($('trace'),{
  connecting:()=>status('Connecting','Connecting to streaming transcription.'),
  status:value=>{
    voiceState='ready';controls();
    $('talk').hidden=mode!=='local'||value!=='Recording';
    $('send-voice').hidden=mode==='local'||!['Listening','Transcribing'].includes(value);
    $('send-voice').disabled=value==='Transcribing';
    $('talk').textContent=value==='Recording'?'Send recording':'Push to talk';
    status(value,value==='Recording'?'Pause to send automatically.':
      value==='Listening'?'Say one question, then pause. Your words will appear below.':
      value==='Speaking'?($('barge').checked?'Start speaking to interrupt the reply.':'Listening resumes after this reply.'):
      value==='Checking request'?'Speech received. Checking the appointment book.':
      value==='Transcribing'?'Finishing the transcript…':'');
    $('interrupt').hidden=!['Speaking','Checking request'].includes(value);
    if(value==='Speaking')$('repeat-voice').hidden=true;
  },
  failed:message=>{
    $('partial').textContent='';
    voiceState='error';controls();status('Voice unavailable',message);
    $('voice').focus();
  },
  interrupted:cancelTurn,
  partial:text=>{$('partial').textContent=safeCaller(text);},
  unheard:message=>{
    $('send-voice').disabled=false;
    status('Listening',message);
  },
  playbackFailed:message=>{$('sub').textContent=message;},
  async transcribed(text,token){
    lastVoiceQuestion=safeCaller(text);
    $('partial').textContent=lastVoiceQuestion;
    if(/^(?:please )?(?:end (?:the )?call|hang up|goodbye)[.!?]*$/i.test(text.trim())){
      $('partial').textContent='';
      exchange(text,'Call ended.');
      $('end').click();
      return;
    }
    if(lastReply&&/^(?:repeat(?: that)?|say that again|pardon)[.!?]*$/i.test(text.trim())){
      $('partial').textContent='';
      exchange(text,lastReply);
      audio.speakReply(lastReply,token);
      return;
    }
    const result=await send({op:'text',text,voice:true,id:pending?.id},{human:true});
    if(!audio.current(token))return;
    if($('partial').textContent===lastVoiceQuestion)$('partial').textContent='';
    if(result)await playReply(result,token);
  },
  async checkSpeech(blob){
    const bytes=new Uint8Array(await blob.arrayBuffer());
    let binary='';
    for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    const audio=btoa(binary);
    const result=await api({op:'detectSpeech',audio,mode:'local'});
    return result?.text??'';
  },
  async recorded(blob,mime,token){
    const words=new Uint8Array(await blob.arrayBuffer());
    if(!audio.current(token))return;
    let raw='';
    for(let i=0;i<words.length;i+=8192)raw+=String.fromCharCode(...words.subarray(i,i+8192));
    const result=await send({op:'audio',audio:btoa(raw),mime,id:pending?.id},{human:true,refresh:true});
    if(result&&audio.current(token))await playReply(result,token);
  }
});
async function playReply(result,token=audio.token()){
  if(active!=='voice'||!audio.current(token)||!result?.reply)return;
  if(result.manual&&mode==='local'){audio.fail(result.reply,'provider');return;}
  lastReply=result.reply;
  controls();
  if(mode!=='local'){audio.speakReply(lastReply,token);return;}
  if(!result.voiceReplyId)return;
  try{
    const response=await fetch('/api/voice/speak',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id:result.voiceReplyId}),signal:request?.signal});
    if(!response.ok){const data=await response.json().catch(()=>null);throw Error(data?.error||'Piper could not play this reply.');}
    await audio.play(await response.arrayBuffer(),token,result.reply);
  }catch(error){if(audio.current(token))audio.fail(error.message,'playback');}
}
async function voiceAction(body){
  if(active==='voice'&&voiceState==='ready'){
    audio.interrupt(false);
    const token=audio.token();
    const result=await send({...body,voice:true},{human:true,refresh:true});
    if(result)await playReply(result,token);
    return result;
  }
  return send(body,{refresh:true});
}
function status(title,details=''){
  $('status').textContent=title;
  $('line').textContent=modeName()+' · '+(title==='Ready to listen'?'Standby':title);
  $('sub').textContent=details;
}
function timerStart(){
  if(clock)return;
  started=Date.now();
  clock=setInterval(()=>{
    const elapsed=Math.floor((Date.now()-started)/1000);
    $('timer').textContent=String(Math.floor(elapsed/60)).padStart(2,'0')+':'+String(elapsed%60).padStart(2,'0');
  },1000);
}
function controls(){
  $('voice').hidden=(active==='voice'&&voiceState!=='error');
  $('voice-label').textContent=voiceState==='error'?'Retry voice':'Start voice call';
  $('type').hidden=active==='text';
  $('mute').hidden=active!=='voice'||voiceState!=='ready';
  $('end').hidden=!active;
  $('repeat-voice').hidden=active!=='voice'||voiceState!=='ready'||mode==='local'||!lastReply;
  $('composer').hidden=active!=='text';
  if(active!=='voice'||voiceState!=='ready')$('interrupt').hidden=$('talk').hidden=$('send-voice').hidden=true;
  $('mode').disabled=saving;
  document.querySelector('.console').classList.toggle('textmode',active==='text');
}
function cancelTurn(){
  $('partial').textContent='';
  serial++;request?.abort();
  turnBarrier=turnBarrier.then(()=>api({op:'interrupt'})).catch(()=>{});
}
async function checkProvider(path,signal){
  let response;
  try{response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},signal});}
  catch{throw Error('Could not connect to the SlotSwitch server. Check that it is running and retry.');}
  if(!response.ok){
    const result=await response.json().catch(()=>null);
    throw Error(result?.error || 'The selected provider could not connect.');
  }
}
async function checkLocalText(){
  readinessCheck?.abort();
  const check=new AbortController();
  readinessCheck=check;
  const expected=active;
  status('Checking Local','Checking Ollama and its configured model.');
  try{
    await checkProvider('/api/local/check',check.signal);
    if(!check.signal.aborted&&mode==='local'&&active===expected)
      status(active==='text'?'Typing':'Ready to listen',active==='text'?'Ollama is ready for your request.':'Ollama ready for typing. Start a call to check local speech tools.');
  }catch(error){
    if(!check.signal.aborted&&mode==='local'&&active===expected)
      status('Local unavailable',error.message);
  }
}
function typing(){
  const draft=safeCaller($('partial').textContent.trim());
  if(active==='voice'){audio.stop();cancelTurn();}
  active='text';voiceState='idle';timerStart();controls();
  if(mode==='local')void checkLocalText();
  else if(cloudConfigured())status('Typing','Type your request below.');
  else status('Manual mode','Set '+cloudKey()+' or select another provider.');
  if(draft&&!$('msg').value)$('msg').value=draft;
  $('msg').focus();
}
function exchange(caller,reply){
  if(!caller&&!reply)return;
  if($('latest').querySelector('.turn')){
    const container=$('earlier'),top=container.scrollTop;
    container.append(...$('latest').children);container.scrollTop=top;$('history').hidden=false;
  }
  $('latest').replaceChildren();
  for(const [label,value] of [['Caller',caller],['Receptionist',reply]]){
    if(!value)continue;
    const p=node('p','','turn');p.append(node('b',label),document.createTextNode(value));$('latest').append(p);
  }
  $('turncount').textContent=++turns+' '+(turns===1?'EXCHANGE':'EXCHANGES');
}
async function api(body,signal){
  const response=await fetch('/api/desk',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,mode}),signal});
  const result=await response.json();
  if(result.superseded)return null;
  if(!response.ok)throw Error(result.error||'Request failed.');
  return result;
}
async function send(body,{human=false,quiet=false,refresh=false}={}){
  const version=++serial;
  request?.abort();
  const controller=new AbortController();
  request=controller;
  try{
    await turnBarrier;
    if(version!==serial)return;
    const result=await api(body,controller.signal);
    if(!result||version!==serial)return;
    if(body.op==='newBooking'||body.op==='another'){
      $('appointment-editor').hidden=false;
      $('appointment-name').value='';
    }else if(result.pending||result.outcome||body.op==='manage'){
      $('appointment-editor').hidden=true;
    }
    held=result.held??[];
    pending=result.pending;verified=result.verified;total=result.total;
    if(result.day)day=result.day;
    if(result.serviceId)$('service').value=result.serviceId;
    if(result.day && !result.slots && result.booking)slots=[];
    if(result.slots){period='All';slots=result.slots;fullyBooked=!!result.fullyBooked}
    if(result.booking){
      receipts=result.bookings??[];
      booking=result.booking;
      outcome=result.outcome||outcome||'booked';
    }
    choices=result.choices??[];
    if(body.op==='text' && active==='text')status(result.manual?'Provider unavailable':'Typing',result.manual?result.reply:'');
    if(!quiet){
      $('feedback').textContent=result.reply;
      if(human || result.outcome)exchange(result.transcript,result.reply);
    }
    render();
    if(pending||result.slots)$('rows').scrollTop=0;
    if(refresh && !result.slots && result.outcome && result.outcome!=='conflict')
      await send({op:'search',day,serviceId:$('service').value},{quiet:true});
    return result;
  }catch(error){
    if(version!==serial||error.name==='AbortError')return;
    $('feedback').textContent=error.message;
    if(human)exchange(safeCaller(body.text),error.message);
    return {manual:true,reply:error.message};
  }
}
function describe(slot) {
  return slot.service+' · '+format(slot.day,{weekday:'short',month:'short',day:'numeric'})+' · '+slot.time+(slot.staff?' · '+slot.staff:'');
}
async function save(){
  if(saving||!pending)return;
  const id=pending.id;
  saving=true;
  render();
  await voiceAction({op:'confirm',id});
  saving=false;
  render();
  ($('owned').querySelector('[role=status]')||$('feedback')).focus();
}
function renderProposal(){
  const box=node('div','','decision');
  box.append(node('p',pending.action==='cancel'?'Cancel this appointment?':pending.action==='move'?'Review appointment change':'Confirm your appointment'));
  const comparison=node('div','','compare');
  for(const [label,slot] of [['Current',pending.current],['Proposed',pending.slot]]){
    if(!slot)continue;
    const cell=node('div',describe(slot));cell.prepend(node('small',label));
    comparison.append(cell);
  }
  const count=pending.items?.length??0;
  const confirm=button(saving?'Saving…':pending.action==='move'?'Confirm move':pending.action==='cancel'?'Confirm cancellation':count>1?'Confirm all '+count+' appointments':'Confirm booking',save);
  confirm.disabled=saving;
  box.append(comparison,confirm);
  if(pending.action==='book'){
    const another=button('Add another appointment',()=>voiceAction({op:'another',id:pending.id}));
    another.disabled=saving;
    box.append(another);
  }
  box.append(button('Discard selection',()=>voiceAction({op:'discard',day})));
  if(active==='voice')box.append(node('p','Say “'+
    (pending.action==='move'?'confirm the move':pending.action==='cancel'?'cancel the booking':'confirm the booking')+'”.'));
  return box;
}
let period='All';
function downloadCalendar(items){
  const stamp=value=>new Date(value).toISOString().replace(/[-:]/g,'').replace(/\.\d+Z/,'Z');
  const escape=value=>value.replace(/\\/g,'\\\\').replace(/\r\n?|\n/g,'\\n').replace(/[,;]/g,'\\$&');
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//SlotSwitch//Appointments//EN'];
  for(const item of items){
    lines.push('BEGIN:VEVENT','UID:'+item.ref+'@slotswitch','DTSTAMP:'+stamp(Date.now()),
      'DTSTART:'+stamp(item.start),'DTEND:'+stamp(item.end),'SUMMARY:'+escape(item.service),'END:VEVENT');
  }
  lines.push('END:VCALENDAR','');
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([lines.join('\r\n')],{type:'text/calendar;charset=utf-8'}));
  link.download='SlotSwitch.ics';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),3000);
}
function render(){
  $('jump').value=day;
  $('jump').min=config.today;
  $('new-booking').disabled=saving||!config.configured;
  $('earliest').disabled=saving;
  $('mode').disabled=saving;
  const focus=document.activeElement?.dataset.focus;
  $('date').textContent=format(day,{weekday:'long',month:'short',day:'numeric'});
  const base=shift(day,-((dateOf(day).getUTCDay()+6)%7));
  $('week').replaceChildren(...Array.from({length:7},(_,i)=>{
    const d=shift(base,i);
    const b=button('',()=>search(d));b.dataset.focus=d;
    b.append(node('small',format(d,{weekday:'short'})),document.createTextNode(String(Number(d.slice(-2)))));
    b.disabled=saving||d<config.today||d>shift(config.today,365);
    b.setAttribute('aria-label',format(d,{dateStyle:'full'}));
    b.setAttribute('aria-pressed',d===day);
    return b;
  }));
  $('prev').disabled=day<=config.today||saving;
  $('next').disabled=saving;
  $('service').disabled=!config.configured||saving;
  $('schedule-status').textContent=!config.configured?'Schedule not configured':total===0?'No bookings yet':'';
  const periods={All:slots,Morning:[],Afternoon:[],Evening:[]};
  for(const slot of slots)periods[slot.min<720?'Morning':slot.min<1020?'Afternoon':'Evening'].push(slot);
  if(!periods[period].length)period='All';
  const visible=periods[period];
  $('periods').replaceChildren();
  if(slots.length>4)for(const [label,items] of Object.entries(periods)){
    if(!items.length)continue;
    const tab=button(label,()=>{period=label;render();$('rows').scrollTop=0;});
    tab.setAttribute('aria-pressed',label===period);
    $('periods').append(tab);
  }
  $('count').textContent=config.configured?visible.length+' '+(visible.length===1?'opening':'openings'):'';
  const times=$('appointment-time');
  const chosen=times.value;
  times.replaceChildren(...slots.map(slot=>new Option(slot.time+(slot.staff?' · '+slot.staff:''),slot.id)));
  if(slots.some(slot=>slot.id===chosen))times.value=chosen;
  if(!slots.length)times.add(new Option('Choose another date',''));
  $('appointment-editor').querySelector('button').disabled=saving||!slots.length;
  $('rows').replaceChildren();
  if(!config.configured){
    $('rows').append(node('p',config.configurationError||('Configure '+config.missing.join(', ')+' in business.json. Restart the server to apply changes.'),'empty'));
  }else if(!slots.length && !pending){
    $('rows').append(node('p',!$('service').value?'Choose a service to see openings.':fullyBooked?'Fully booked for this service on this date.':'No openings for this service and date.','empty'));
  }
  if(pending)$('rows').append(renderProposal());
  for(const slot of visible){
    const selected=pending?.slot?.id===slot.id;
    const row=button('',()=>voiceAction({op:'select',id:slot.id}));
    row.dataset.focus=slot.id;
    row.className='slot'+(selected?' selected':'');
    row.disabled=saving;
    row.setAttribute('aria-pressed',selected);
    row.append(node('span',slot.time,'time'),node('span',slot.service+(slot.staff?' · '+slot.staff:''),'stylist'),node('span',selected?'✓':'+','pick'));
    $('rows').append(row);

  }
  const owned=$('owned');owned.replaceChildren();
  if(held.length){
    const tray=node('div','','decision');
    tray.append(node('p','Awaiting confirmation'));
    for(const item of held)tray.append(node('p',describe(item)));
    tray.append(button('Clear selection',()=>$('new-booking').click()));
    owned.append(tray);
  }
  choices.forEach((item,i)=>owned.append(button((i+1)+'. '+describe(item),()=>voiceAction({op:'chooseBooking',ref:item.ref}))));
  if(verified){
    const box=node('div','','decision');
    box.append(node('p','Your appointment · '+describe(verified)),button('Request cancellation',()=>voiceAction({op:'cancel'})));
    box.append(button('Save to calendar',()=>downloadCalendar([verified])));
    owned.append(box);
  }
  if(!held.length && !pending && !choices.length && booking && booking.ref!==verified?.ref){
    const box=node('div','','decision success');
    const summary=node('p',(outcome==='rescheduled'?'Rescheduled':outcome==='cancelled'?'Cancelled':'Booked')+' · '+describe(booking));
    if(receipts.length)summary.textContent='Booked '+receipts.length+' appointments · '+receipts.map(describe).join(' / ');
    summary.setAttribute('role','status');summary.tabIndex=-1;
    box.append(summary);
    if(outcome!=='cancelled')box.append(button('Save to calendar',()=>downloadCalendar(receipts.length?receipts:[booking])));
    owned.append(box);
  }
  if(focus)[...document.querySelectorAll('[data-focus]')].find(el=>el.dataset.focus===focus)?.focus();
}
function search(date){
  if(!config?.configured||saving)return;
  if(date<config.today)date=config.today;
  day=date;
  if(active==='voice' && !$('interrupt').hidden)audio.interrupt(false);
  return send({op:'search',day,serviceId:$('service').value},{quiet:true});
}
try{$('barge').checked=localStorage.getItem('slotswitch-barge')!=='off';}catch{}
audio.setInterruption($('barge').checked);
$('barge').onchange=()=>{
  audio.setInterruption($('barge').checked);
  try{localStorage.setItem('slotswitch-barge',$('barge').checked?'on':'off');}catch{}
};
$('interrupt').onclick=()=>audio.interrupt();
$('talk').onclick=()=>audio.toggleTalk();
$('send-voice').onclick=()=>audio.finishQuestion();
$('repeat-voice').onclick=()=>{if(lastReply)audio.speakReply(lastReply,audio.token());};
$('mode').onchange=()=>{
  if(saving){$('mode').value=mode;return;}
  mode=$('mode').value;
  try{localStorage.setItem('slotswitch-mode',mode);}catch{}
  readinessCheck?.abort();
  audio.stop();cancelTurn();
  if(active==='voice'){active='';clearInterval(clock);clock=null;$('timer').textContent='00:00';}
  voiceState='idle';controls();
  if(mode==='local')void checkLocalText();
  else status(active==='text'?'Typing':'Ready to listen',cloudConfigured()?'':'Set '+cloudKey()+' to use '+modeName()+'.');
};
$('voice').onclick=()=>{
  readinessCheck?.abort();
  lastReply=lastVoiceQuestion='';
  active='voice';voiceState='connecting';timerStart();controls();
  status('Connecting','Allow microphone access when your browser asks.');$('mute').textContent='Mute';
  const provider=mode;
  audio.start(signal=>{
    status('Connecting',provider==='local'?'Checking Ollama, whisper.cpp and Piper.':'Checking streaming transcription.');
    return checkProvider('/api/voice/check'+(provider==='local'?'?mode=local':''),signal);
  },{pushToTalk:provider==='local',mode:provider});
};
$('type').onclick=()=>typing();
$('mute').onclick=()=>{$('mute').textContent=audio.mute()?'Unmute':'Mute'};
$('end').onclick=()=>{
  if(saving)return;
  audio.stop();cancelTurn();readinessCheck?.abort();active='';voiceState='idle';
  clearInterval(clock);clock=null;
  $('timer').textContent='00:00';controls();status('Ready to listen');$('voice').focus();
};
$('composer').onsubmit=async event=>{
  event.preventDefault();
  if(saving)return;
  const text=$('msg').value.trim();
  if(!text)return;
  $('msg').value='';
  const confirming=pending && /^(?:yes|confirm|go ahead|do it|that works)\b/i.test(text);
  if(confirming){saving=true;render();}
  try {await send({op:'text',text,id:pending?.id},{human:true,refresh:true});}
  finally {if(confirming){saving=false;render();}}
};
$('manage').onclick=()=>voiceAction({op:'manage'});
$('service').onchange=()=>search(day);
$('appointment-editor').onsubmit=event=>{
  event.preventDefault();
  if(!saving&&$('appointment-time').value)voiceAction({op:'select',id:$('appointment-time').value,title:$('appointment-name').value});
};
$('new-booking').onclick=()=>voiceAction({op:'newBooking',day,serviceId:$('service').value||undefined});
$('earliest').onclick=()=>voiceAction({op:'text',text:'Next available appointment'});
$('jump').onchange=()=>{if($('jump').value)search($('jump').value);};
$('prev').onclick=()=>search(shift(day,-7));
$('next').onclick=()=>search(shift(day,7));
$('feedback').tabIndex=-1;
try{
  config=await (await fetch('/api/config')).json();
  day=config.initialDay??config.today;total=config.total;
  $('business').textContent=config.name||'Business setup';
  document.querySelector('.zone').textContent=config.timeZone||'Time zone required';
  $('profile-label').hidden=!config.starter;
  $('service').replaceChildren(...config.services.map(s=>{
    const option=node('option',s.name);option.value=s.id;return option;
  }));
  if(config.services.length>1&&!config.starter){
    const prompt=node('option','Choose service');prompt.value='';$('service').prepend(prompt);$('service').value='';
  }
  if(mode==='local')void checkLocalText();
  else status('Ready to listen',cloudConfigured()?'Book, move, or cancel an appointment.':'Set '+cloudKey()+' on the server.');
  const current=await send({op:'view'},{quiet:true});
  if(current?.pending?.slot)day=current.pending.slot.day;
  if(current?.booking && !current.pending)day=current.booking.day;
  if(!current?.pending)await search(current?.verified?.day??day);else render();
}catch{
  $('feedback').textContent='Could not load business settings. Check that the SlotSwitch server is running.';
}

