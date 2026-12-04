const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url'),{spawn}=require('node:child_process');
const {once}=require('node:events');
const {WebSocketServer}=require('ws');
const {chromium}=require(process.env.QA_PLAYWRIGHT||'playwright');
(async()=>{
 let browser,ws;const kids=[];
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ss-webrtc-'));
 try{
  const owner=path.join(tmp,'business.json');
  fs.writeFileSync(owner,JSON.stringify({name:'Owner QA',timeZone:'America/New_York',services:[{id:'haircut',name:'Haircut',durationMinutes:30}],hours:{fri:[['17:30','18:30']],sat:[['09:00','10:00']]}}));
  ws=new WebSocketServer({port:0,host:'127.0.0.1'});
  await new Promise(r=>ws.once('listening',r));
  let frames=0,remote;
  ws.on('connection',socket=>{
   remote=socket;
   socket.on('message',(data,binary)=>{
    if(binary){assert.equal(data.length,1280);frames++;return;}
    if(JSON.parse(data).type==='Finalize' && heldQuestion){
     result(heldQuestion,true);
     heldQuestion='';
    }
   });
  });
  let heldQuestion='';
  const event=(type,body={})=>remote.send(JSON.stringify({type,...body}));
  let resultTime=0;
  const result=(text,isFinal=false)=>{
    resultTime=Math.max(resultTime+.5,frames*.04+.5);
    event('Results',{start:resultTime,duration:.4,is_final:isFinal,speech_final:isFinal,channel:{alternatives:[{transcript:text}]}});
  };
  async function start(port,extra={}){
   const child=spawn(process.execPath,['--import',pathToFileURL(path.resolve('verification/stream-test-shim.mjs')).href,'dist/server.mjs'],{env:{...process.env,PORT:String(port),SLOTSWITCH_DB_PATH:path.join(tmp,'voice-'+port+'.sqlite'),GEMINI_API_KEY:'test-shim',DEEPGRAM_API_KEY:'',...extra}});
   kids.push(child);let log='';child.stdout.on('data',d=>log+=d);
   await new Promise((ok,fail)=>{child.stdout.once('data',ok);child.once('exit',n=>fail(Error('server '+n)));});
   return {url:'http://127.0.0.1:'+port,log:()=>log};
  }
  const starter=await start(4203);
  const live=await start(4204,{SLOTSWITCH_CONFIG:owner,DEEPGRAM_API_KEY:'test-shim',DEEPGRAM_STT_URL:'ws://127.0.0.1:'+ws.address().port});
  browser=await chromium.launch({executablePath:process.env.QA_CHROME,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  const p=await browser.newPage();
  const button=name=>p.getByRole('button',{name,exact:true});
  const text=(selector,value)=>p.waitForFunction(([s,v])=>document.querySelector(s)?.textContent.includes(v),[selector,value],{timeout:15000});
  await p.addInitScript(()=>{
   const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
   window.tracks=[];navigator.mediaDevices.getUserMedia=async c=>{const m=await get(c);tracks.push(m.getAudioTracks()[0]);return m;};
   const Worklet=window.AudioWorkletNode;
   window.AudioWorkletNode=class extends Worklet {
     constructor(...args){super(...args);window.capturePort=this.port;}
   };
   window.spoken=[];window.completed=[];window.cancelled=0;window.paused=0;window.resumed=0;
   speechSynthesis.speak=utterance=>{
    spoken.push(utterance.text);utterance.onstart?.();
    setTimeout(()=>{if(utterance.onend){completed.push(utterance.text);utterance.onend();}},900);
   };
   speechSynthesis.pause=()=>{paused++;};
   speechSynthesis.resume=()=>{resumed++;};
   speechSynthesis.cancel=()=>{cancelled++;};
  });
  await p.goto(starter.url+"/index.html");await text('.zone','Asia/Kolkata');
  await text('#schedule-status','No bookings yet');
  await p.locator('.slot').first().click();
  await button('Start voice call').click();await text('#sub','DEEPGRAM_API_KEY');
  assert(await p.locator('#composer').isHidden());
  assert.equal(await p.evaluate(()=>tracks[0].readyState),'ended');
  await button('Type instead').click();assert(await p.locator('#composer').isVisible());
  assert(await button('Confirm booking').isVisible());
  console.log('PASS starter, empty storage, missing STT, explicit typing, preserved proposal');
  await p.goto(live.url+"/index.html");await text('.zone','America/New_York');assert(await p.locator('#profile-label').isHidden());
  await button('Start voice call').click();
  await p.getByRole('heading',{name:'Listening'}).waitFor({timeout:15000}).catch(async error=>{console.log(await p.locator('#sub').innerText());throw error;});
  for(let i=0;i<100&&frames===0;i++)await new Promise(r=>setTimeout(r,40));
  assert(frames>0,'WebRTC transmitted actual PCM frames');
  event('SpeechStarted');result('What appointments');
  await text('#partial','What appointments');
  heldQuestion='What appointments are available Friday after five?';
  await button('Send question').click();
  await p.getByRole('heading',{name:'Checking request'}).waitFor();
  result('delayed interim result');
  await p.waitForFunction(()=>spoken.length>0);await text('#date','Friday');await text('#rows','5:30');
  event('SpeechStarted');result('Available Friday at 5:30 PM',true);
  await p.getByRole('heading',{name:'Listening'}).waitFor();
  assert.equal(await p.evaluate(()=>cancelled),0);
  assert(await p.evaluate(()=>completed.some(phrase=>phrase.includes('5:45'))));
  async function say(question){
    await p.getByRole('heading',{name:'Listening'}).waitFor();
    event('SpeechStarted');result(question,true);
  }
  await p.evaluate(()=>tracks[0].enabled=false);
  const inject=continued=>p.evaluate(continued=>{
    const frame=Int16Array.from({length:640},(_,i)=>110*Math.sin(i*.08));
    for(let i=0;i<6;i++)capturePort.onmessage({data:frame.map(x=>i===2?0:x*(1+i/5))});
    for(let i=0;i<5;i++)capturePort.onmessage({data:continued?frame:new Int16Array(640)});
  },continued);
  await button('Replay reply').click();
  await inject(false);
  result('Available Friday at 5:30 PM',true);
  await p.getByRole('heading',{name:'Listening'}).waitFor();
  assert.equal(await p.evaluate(()=>paused),0);
  assert.equal(await p.evaluate(()=>cancelled),0);
  await p.getByRole('heading',{name:'Listening'}).waitFor();
  // A plausible mistranscription of speaker echo must not interrupt
  // playback or appear as caller text when the microphone goes quiet.
  await p.locator('#barge').uncheck();
  await button('Replay reply').click();
  await inject(true);
  result('An unrelated voice in the background',true);
  await p.getByRole('heading',{name:'Listening'}).waitFor();
  assert.equal(await p.evaluate(()=>paused+cancelled),0);
  await p.locator('#barge').check();
  const previousPause=await p.evaluate(()=>paused);
  const unchanged=await p.locator('#latest').innerText();
  await button('Replay reply').click();
  await inject(false);
  result('Actually, Saturday');
  await p.waitForFunction(n=>paused>n,previousPause);
  await p.getByRole('heading',{name:'Listening'}).waitFor();
  assert.equal(await p.evaluate(()=>cancelled),0);
  assert.equal(await p.locator('#latest').innerText(),unchanged);
  await button('Replay reply').click();
  await inject(true);
  const afterPause=await p.evaluate(()=>paused);
  result('Actually, Saturday');
  await p.waitForFunction(n=>paused>n,afterPause);
  await new Promise(resolve=>setTimeout(resolve,240));
  await inject(true);
  await p.waitForFunction(()=>cancelled===1);
  await text('#sub','Reply stopped');
  event('Results',{start:0,duration:.3,is_final:true,speech_final:true,channel:{alternatives:[{transcript:'Available Friday at five actually Saturday'}]}});
  await p.waitForFunction(()=>document.querySelector('#partial').textContent==='');
  // Provider delivers a result straddling the cutoff. The old words must
  // be removed before the new request reaches the desk.
  const starts=frames*.04+.5;
  event('Results',{start:0,duration:starts+.4,is_final:true,speech_final:true,
    channel:{alternatives:[{transcript:'Available Friday at five actually Saturday morning',
      words:[{word:'available',start:0},{word:'Friday',start:.1},
        {word:'Actually,',start:starts},{word:'Saturday',start:starts+.1},{word:'morning.',start:starts+.2}]}]}});
  resultTime=starts+.4;
  await p.evaluate(()=>tracks[0].enabled=true);
  await text('#date','Saturday');await text('#rows','9:00');
  assert.match(await p.locator('#latest').innerText(),/Actually, Saturday morning/);
  assert.doesNotMatch(await p.locator('#latest').innerText(),/Available Friday/);
  await p.waitForFunction(()=>spoken.some(x=>x.includes('9:00')));
  await say('Book the 9 AM slot.');
  await button('Confirm booking').waitFor();
  assert.equal((await (await fetch(live.url+'/api/config')).json()).total,0);
  await say('Confirm the booking.');
  await text('#owned','Booked');await p.waitForFunction(()=>spoken.some(x=>x.includes('Booked')));
  assert.equal((await (await fetch(live.url+'/api/config')).json()).total,1);
  await say('Could you reschedule my appointment to Friday at 5:30 PM?');
  await button('Confirm move').waitFor();
  assert.equal((await (await fetch(live.url+'/api/config')).json()).total,1);
  await say('Confirm.');
  await text('#owned','Rescheduled');
  await p.waitForFunction(()=>spoken.some(x=>x.includes('Rescheduled')));
  await say('Could you please cancel my appointment?');
  await text('#owned','Cancelled');
  await p.waitForFunction(()=>spoken.some(x=>x.includes('Cancelled')));
  await say('Confirm.');
  await text('#latest','already been handled');
  assert.equal((await (await fetch(live.url+'/api/config')).json()).total,0);
  assert(!live.log().includes('verified Gemini text-only request'));
  console.log('PASS echo-safe playback and spoken booking, reschedule and cancellation without a confirm click or text-model call');
  await p.getByRole('heading',{name:'Listening'}).waitFor();
  await p.evaluate(()=>tracks[0].enabled=false);
  const previous=await p.evaluate(()=>cancelled);
  const latest=await p.locator('#latest').innerText();
  await button('Replay reply').click();
  await inject(true);
  const beforeWait=await p.evaluate(()=>paused);
  result('Wait');
  await p.waitForFunction(n=>paused>n,beforeWait);
  await new Promise(resolve=>setTimeout(resolve,240));
  await inject(true);
  await p.waitForFunction(previous=>cancelled===previous+1,previous);
  result('Wait',true);
  await p.evaluate(()=>tracks[0].enabled=true);
  await p.getByRole('heading',{name:'Listening'}).waitFor();
  assert.equal(await p.locator('#latest').innerText(),latest);
  await say('What is the name of this business?');
  await text('#latest','Owner QA');
  remote.close();
  await text('#sub','speech connection dropped');
  assert.equal(await p.evaluate(()=>tracks[0].readyState),'ended');
  assert(await button('Retry voice').isVisible());
  await button('End call').click();
  await button('Start voice call').click();await p.getByRole('heading',{name:'Listening'}).waitFor();
  await button('End call').click();assert.deepEqual(await p.evaluate(()=>tracks.map(t=>t.readyState)),['ended','ended']);
  assert(live.log().includes('verified Gemini text-only request'));
  console.log('PASS owner hours, WebRTC PCM, manual transcript finalization, delayed interim, interruption, booking, second call. Providers and speech synthesis simulated.');
  await p.addInitScript(()=>{navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('Denied','NotAllowedError')}});
  await p.reload();await button('Start voice call').click();await text('#sub','access denied');
  assert(await button('Retry voice').isVisible());assert(await p.locator('#composer').isHidden());
  console.log('PASS mic denial');
 }finally{
  await browser?.close();
  await Promise.all(kids.filter(c=>c.exitCode===null&&c.signalCode===null).map(async c=>{
   const exited=once(c,'exit');c.kill();await exited;
  }));
  if(ws){for(const peer of ws.clients)peer.terminate();ws.close();}
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});


