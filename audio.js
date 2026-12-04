import {openStt} from './stream-client.js';

const rate=16000;
const frameSeconds=.04;

function wav(frames){
  const size=frames.reduce((total,frame)=>total+frame.byteLength,0);
  const output=new ArrayBuffer(44+size), view=new DataView(output);
  for(const [offset,label] of [[0,'RIFF'],[8,'WAVE'],[12,'fmt '],[36,'data']])
    for(let i=0;i<label.length;i++)view.setUint8(offset+i,label.charCodeAt(i));
  for(const [offset,value] of [[4,36+size],[16,16],[24,rate],[28,rate*2],[40,size]])
    view.setUint32(offset,value,true);
  for(const [offset,value] of [[20,1],[22,1],[32,2],[34,16]])view.setUint16(offset,value,true);
  let offset=44;
  for(const frame of frames)for(const sample of frame){view.setInt16(offset,sample,true);offset+=2;}
  return new Blob([output],{type:'audio/wav'});
}

export function voiceConsole(canvas, events) {
  const ctx=canvas.getContext('2d');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let input, context, analyser, samples, capture, animation, connect, epoch=0;
  let ready=false, muted=false, speaking=false, busy=false, utterance,playbackStart,resumeListening;
  let speech=[],streaming,queued=[],readDone=false;
  let local=false,recording=false,player,newSpeech=false;
  const log=(event,fields={})=>console.debug('[SlotSwitch voice]',event,fields);

  function animate() {
    animation=0;
    const {width,height}=canvas;
    const moving=ready&&!muted&&!document.hidden&&!reduced.matches;
    if(moving)analyser.getByteTimeDomainData(samples);
    ctx.clearRect(0,0,width,height);
    ctx.strokeStyle=moving?'#9fabff':'#c5c7bd';
    ctx.beginPath();
    for(let x=0;x<=width;x+=2){
      const value=moving?samples[Math.floor(x/Math.max(1,width)*(samples.length-1))]:128;
      const y=height/2+(value-128)/128*height*.48;
      if(x===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);
    }
    ctx.stroke();
    if(moving)animation=requestAnimationFrame(animate);
  }
  function refresh(){cancelAnimationFrame(animation);animate();}
  const observer=new ResizeObserver(()=>{
    canvas.width=Math.min(900,canvas.clientWidth);
    canvas.height=canvas.clientHeight;
    refresh();
  });
  observer.observe(canvas);
  let lead=[],voiced=0,silence=0;
  function discard(){resetPreview();speech=[];recording=false;lead=[];voiced=silence=0;}
  function quiet(){
    const paused=probe&&!player;
    endProbe(false);
    resetPreview();
    clearTimeout(playbackStart);
    clearTimeout(resumeListening);
    if(utterance){utterance.onstart=utterance.onend=utterance.onerror=null;utterance=null;speechSynthesis.cancel();}
    if(paused)speechSynthesis.resume();
    queued=[];readDone=false;
    if(player){player.onended=null;player.stop();player.disconnect();playerGain?.disconnect();player=playerGain=null;}
    speaking=false;
  }
  function listenAgain(token,delay=0){
    clearTimeout(resumeListening);
    const resume=()=>{
      if(token!==epoch||!ready)return;
      endProbe(false);
      
      resetPreview();
      speaking=false;
      if(!muted)streaming?.cleanTurn();
      else streaming?.mute(muted);
      events.status(muted?'Muted':'Listening');
      refresh();
    };
    if(delay)resumeListening=setTimeout(resume,delay);
    else resume();
  }
  function stop(){
    epoch++;
    connect?.abort();streaming?.close();streaming=null;
    ready=false;
    newSpeech=false;
    quiet();
    discard();
    if(capture){capture.port.onmessage=null;capture.onprocessorerror=null;capture.port.close();capture.disconnect();capture=null;}
    if(input){input.getTracks().forEach(track=>track.stop());log('microphone-released');input=null;}
    context?.close().catch(()=>{});
    context=null;
    busy=muted=false;
    refresh();
  }
  function fail(message,phase='call'){
    log('failed',{phase});stop();events.failed(message);
  }
  async function deliver(frames) {
    const token=epoch, blob=wav(frames);
    busy=true;
    events.status('Checking request');
    log('audio-upload',{mime:blob.type,sampleRate:rate,channels:1,bytes:blob.size});
    try {
      await events.recorded(blob,blob.type,token);
    } catch {
      if(token===epoch)fail('The voice request could not be completed.','upload');
    } finally {
      if(token===epoch){busy=false;if(!speaking)events.status(muted?'Muted':'Listening');}
    }
  }
  // Keep the start of a caller's sentence while checking for sustained speech
  // on the echo-cancelled microphone. Each capture frame covers 40 ms.
  let preview=[],activity=[],floor=10;
  function level(frame){
    let energy=0;
    for(const value of frame)energy+=value*value;
    return Math.sqrt(energy/frame.length);
  }
  function resetPreview(){
    checking=false;
    preview=[];
    activity=[];
  }
  let checking=false,replyWords=new Set(),playerGain,settleUntil=0;
  let replyText='',localChecked=false;
  function words(text){
    return text.toLowerCase().replace(/\b[ap]\.?\s*m\.?/g,'').match(/[a-z0-9]+/g)??[];
  }
  function overlapText(text){
    const tokens=words(text);
    if(!tokens.length)return '';
    const phrase=tokens.join(' ');
    if(replyText.includes(' '+phrase+' '))return '';
    // Require new language, while allowing words also used elsewhere in the reply.
    const novel=tokens.filter(word=>!replyWords.has(word));
    if(novel.length===0 && !tokens.some((word,i)=>i>0&&!replyText.includes(' '+tokens[i-1]+' '+word+' ')))return '';
    if(tokens.length===1 && !/^(stop|wait|no|hey|pause|actually|hold)$/.test(phrase))return '';
    if(tokens.length>2 && novel.length===1 && !/^(stop|wait|no|hey|pause|actually|hold)$/.test(tokens[0]))return '';
    return phrase;
  }
  function setReply(text){
    const tokens=words(text);
    replyWords=new Set(tokens);
    replyText=' '+tokens.join(' ')+' ';
    localChecked=false;
    probeCooldown=0;
  }
  const stopPhrase=text=>/^(?:stop|wait|pause|hold on|one moment|excuse me)(?: please)?$/i.test(text.trim().replace(/[.!?,]+$/,''));
  let probe=null, probeCooldown=0;
  function endProbe(resume){
    if(!probe)return;
    clearTimeout(probe.timer);
    probe=null;
    resetPreview();
    if(resume){
      if(playerGain)playerGain.gain.value=1;
      else speechSynthesis.resume();
      streaming?.mute(true);
      probeCooldown=performance.now()+1200;
    }
  }
  function verifyCaller(){
    if(probe||(!utterance&&!player)||performance.now()<probeCooldown)return;
    // A plausible transcript may still be imperfect speaker echo. Check the
    // microphone again after playback is quiet and the echo has decayed.
    if(playerGain)playerGain.gain.value=0;
    else speechSynthesis.pause();
    streaming?.mute(true);
    probe={after:performance.now()+220,frames:[],levels:[],timer:setTimeout(()=>endProbe(true),520)};
  }
  let allowInterruption=true;
  function monitorCaller(frame){
    if(!allowInterruption)return;
    if(probe){
      if(performance.now()<probe.after)return;
      const rms=level(frame);
      probe.frames.push(frame);
      probe.levels.push(rms);
      const recent=probe.levels.slice(-4);
      const voiced=recent.filter(value=>value>Math.max(42,floor*3.5));
      if(voiced.length>=3 && Math.max(...voiced)>Math.min(...voiced)*1.08){
        const clean=probe.frames.slice(-6);
        cleanInterrupt(clean);
      }
      return;
    }
    if(performance.now()<probeCooldown)return;
    if(checking&&!local){
      streaming.send(frame);
      return;
    }
    if(preview.length<150)preview.push(frame);
    if(!checking&&preview.length>12)preview.shift();
    if(checking){
      if(localChecked||preview.length<24)return;
      const token=epoch,source=player,clip=wav(preview);
      localChecked=true;
      events.checkSpeech(clip).then(text=>{
        if(token!==epoch||!allowInterruption||!source||player!==source||muted||!overlapText(text))return;
        verifyCaller();
      }).catch(()=>{});
      return;
    }
    if((!utterance&&!player)||(local&&localChecked))return;
    activity.push(level(frame));
    if(activity.length>6)activity.shift();
    const threshold=Math.max(30,floor*2.8);
    const active=activity.filter(value=>value>threshold);
    if(active.length<3||Math.max(...active)<Math.min(...active)*1.12)return;
    checking=true;
    if(!local){
      streaming.mute(false);
      for(const buffered of preview)streaming.send(buffered);
    }
  }
  function receive(samples) {
    if(!ready||muted||performance.now()<settleUntil)return;
    if(speaking){
      monitorCaller(samples);
      return;
    }
    const rms=level(samples);
    floor=Math.min(55,floor+(rms<floor?0.18:0.008)*(Math.min(rms,100)-floor));
    if(!local){
      streaming?.send(samples);
      return;
    }
    if(document.hidden||muted||speaking||busy)return;
    const loud=rms>Math.max(24,floor*2.6);
    if(!recording){
      lead.push(samples);
      if(lead.length>8)lead.shift();
      voiced=loud?voiced+1:0;
      if(voiced<3)return;
      recording=true;
      speech=lead;lead=[];
      events.status('Recording');
      return;
    }
    speech.push(samples);
    silence=loud?0:silence+1;
    if(silence>=20||speech.length*frameSeconds>=12)toggleTalk();
  }
  function onSpeech({event,text}){
    if(!ready||muted)return;
    if(speaking){
      if(!checking||!['partial','final'].includes(event)||!text||!overlapText(text))return;
      verifyCaller();
      return;
    }
    if(event==='unheard'){
      if(!busy)events.unheard(text);
      return;
    }
    if(event==='speech'){
      newSpeech=true;
      return;
    }
    if(event==='partial'){
      if(!busy||newSpeech)events.partial(text);
      return;
    }
    newSpeech=false;
    events.partial('');
    if(!text||stopPhrase(text))return;
    if(busy)interrupt();
    const token=epoch;
    busy=true;
    events.status('Checking request');
    Promise.resolve(events.transcribed(text,token)).catch(()=>{
      if(token===epoch)fail('The text provider could not complete the response.','text');
    }).finally(()=>{
      if(token===epoch){
        busy=false;
        if(!speaking)events.status(muted?'Muted':'Listening');
      }
    });
  }
  async function start(check,{pushToTalk=false,mode}={}){
    stop();
    local=pushToTalk;
    const token=epoch;
    if(!navigator.mediaDevices?.getUserMedia||!window.AudioContext||!window.AudioWorkletNode||(!local&&!window.speechSynthesis)){
      fail('Voice requires a supported browser and localhost or HTTPS.','browser');return;
    }
    let phase='audio-setup';
    try{
      context=new AudioContext({sampleRate:rate});
      const resumed=context.resume().then(()=>true,()=>false);
      phase='microphone';
      const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
      if(token!==epoch){stream.getTracks().forEach(track=>track.stop());return;}
      input=stream;
      const track=stream.getAudioTracks()[0];
      if(!track||track.readyState!=='live')throw new DOMException('No live audio track','NotFoundError');
      track.addEventListener('ended',()=>{if(input===stream)fail('Microphone disconnected.','microphone');},{once:true});
      log('microphone-open',{deviceSampleRate:track.getSettings().sampleRate??null,uploadSampleRate:rate});
      phase='audio-setup';
      if(!await resumed || context?.sampleRate!==rate)throw Error();
      if(token!==epoch)return;
      await context.audioWorklet.addModule('/capture-worklet.js');
      if(token!==epoch)return;
      capture=new AudioWorkletNode(context,'slotswitch-capture',{numberOfOutputs:0,channelCount:1});
      const firstFrame=Promise.withResolvers();
      capture.port.onmessage=event=>{
        if(input!==stream)return;
        firstFrame.resolve(true);
        receive(event.data);
      };
      capture.onprocessorerror=()=>{if(input===stream)fail('Microphone processing stopped.','capture');};
      analyser=context.createAnalyser();
      analyser.fftSize=1024;
      samples=new Uint8Array(analyser.fftSize);
      const source=context.createMediaStreamSource(input);
      source.connect(capture);
      source.connect(analyser);
      connect=new AbortController();
      const frameTimeout=setTimeout(()=>firstFrame.resolve(false),2000);
      connect.signal.addEventListener('abort',()=>firstFrame.resolve(false),{once:true});
      const capturing=await firstFrame.promise;
      clearTimeout(frameTimeout);
      if(token!==epoch)return;
      if(!capturing)throw Error();
      phase='provider';
      if(local)await check(connect.signal);
      else {
        events.connecting();
        const transport=await openStt(connect.signal,{receive:onSpeech,error:message=>{if(input===stream)fail(message,'stt');}},mode);
        if(token!==epoch){transport.close();return;}
        streaming=transport;
      }
      if(token!==epoch)return;
      ready=true;
      log('ready',{mime:'audio/wav',sampleRate:rate});
      events.status('Listening');
      refresh();
    }catch(error){
      if(token!==epoch)return;
      const micErrors={
        NotAllowedError:'Microphone access denied. Allow it in your browser and Windows settings.',
        NotFoundError:'No microphone detected. Connect a microphone and retry.',
        NotReadableError:'The microphone is unavailable. Check whether another app is using it.',
        AbortError:'Microphone startup was interrupted. Retry voice.'
      };
      fail(phase==='provider'?error.message:phase==='microphone'?
        micErrors[error.name]??'Microphone access failed. Check your audio device and retry.':
        'The browser could not initialize 16 kHz microphone capture.',phase);
    }
  }
  function cleanInterrupt(frames=[]){
    interrupt(false,true);
    settleUntil=performance.now()+120;
    newSpeech=false;
    if(local&&frames.length){
      speech=frames;
      recording=true;
    }else if(streaming){
      for(const frame of frames)streaming.send(frame);
    }
    events.partial('');
    streaming?.cleanTurn();
    const turn=epoch;
    setTimeout(()=>{
      if(turn===epoch&&ready&&!muted&&!busy)events.unheard('Reply stopped. Continue or repeat your request.');
    },120);
  }
  function interrupt(notify=true,keepMic=false){
    if(!ready)return;
    if(notify&&speaking){cleanInterrupt();return;}
    epoch++;
    quiet();
    discard();
    busy=false;
    if(notify)events.interrupted();
    if(keepMic){
      events.status('Listening');
      refresh();
    }else listenAgain(epoch);
  }
  function toggleTalk(){
    if(!ready||!local||muted||busy||speaking)return;
    if(!recording){
      recording=true;
      speech=[];
      events.status('Recording');
      return;
    }
    const frames=speech;
    discard();
    if(frames.length>=3)void deliver(frames);
    else events.status('Listening');
  }
  function finishQuestion(){
    if(!local&&ready&&!muted&&!busy&&!speaking){
      streaming?.finish();
      events.status('Transcribing');
    }
  }
  async function play(wavBytes,token,text){
    if(!ready||!local||muted||token!==epoch)return;
    const decoded=await context.decodeAudioData(wavBytes);
    if(!ready||muted||token!==epoch)return;
    quiet();
    setReply(text);
    const output=context.createBufferSource();
    output.buffer=decoded;
    const gain=context.createGain();
    output.connect(gain).connect(context.destination);
    playerGain=gain;
    output.onended=()=>{
      if(player!==output)return;
      resetPreview();
      player=playerGain=null;output.disconnect();gain.disconnect();listenAgain(token,300);
    };
    player=output;
    speaking=true;events.status('Speaking');refresh();
    output.start();
  }
  function nextPhrase(token){
    if(token!==epoch||utterance)return;
    const phrase=queued.shift();
    if(!phrase){
      if(readDone)listenAgain(token,300);
      return;
    }
    const spoken=new SpeechSynthesisUtterance(phrase);
    utterance=spoken;
    const voices=speechSynthesis.getVoices();
    const chosen=voices.find(v=>v.localService&&v.lang.startsWith('en'))||voices.find(v=>v.localService);
    if(chosen){spoken.voice=chosen;spoken.lang=chosen.lang;}else spoken.lang='en-US';
    const playbackFailed=()=>{
      if(utterance!==spoken)return;
      quiet();
      listenAgain(token);
      events.playbackFailed('Browser speech could not play. The reply is in the transcript.');
    };
    playbackStart=setTimeout(playbackFailed,6000);
    spoken.onstart=()=>{if(utterance===spoken){clearTimeout(playbackStart);log('playback-started');}};
    spoken.onend=()=>{
      if(utterance!==spoken)return;
      clearTimeout(playbackStart);
      endProbe(true);
      utterance=null;
      setTimeout(()=>nextPhrase(token),0);
    };
    spoken.onerror=playbackFailed;
    speaking=true;
    events.status('Speaking');refresh();
    speechSynthesis.speak(spoken);
  }
  function speakReply(text,token){
    if(token!==epoch||!ready||speaking||!text)return;
    quiet();
    setReply(text);
    const sentences=Intl.Segmenter?new Intl.Segmenter('en',{granularity:'sentence'}).segment(text):[{segment:text}];
    queued=Array.from(sentences,entry=>entry.segment.trim())
      .flatMap(sentence=>sentence.match(/.{1,160}(?=\s|$)|\S+/g)??[]).map(phrase=>phrase.trim()).filter(Boolean);
    readDone=true;
    speaking=true;
    streaming?.mute(true);
    nextPhrase(token);
  }
  function mute(){
    if(!ready)return muted;
    muted=!muted;
    input.getAudioTracks().forEach(track=>track.enabled=!muted);
    if(muted){endProbe(true);discard();}
    streaming?.mute(muted||speaking);
    if(!speaking&&!busy)events.status(muted?'Muted':'Listening');
    refresh();
    return muted;
  }
  function visibility(){
    if(document.hidden){const wasRecording=recording;discard();if(wasRecording&&ready)events.status('Listening');}
    refresh();
  }
  document.addEventListener('visibilitychange',visibility);
  reduced.addEventListener('change',refresh);
  window.addEventListener('pagehide',event=>{
    stop();
    if(!event.persisted){
      observer.disconnect();
      document.removeEventListener('visibilitychange',visibility);
      reduced.removeEventListener('change',refresh);
    }
  });
  function setInterruption(enabled){
    allowInterruption=enabled;
    if(!enabled&&speaking){
      endProbe(true);
      resetPreview();
      streaming?.mute(true);
    }
  }
  return {setInterruption,start,stop,speakReply,play,toggleTalk,finishQuestion,mute,interrupt,fail,
    token:()=>epoch,current:token=>token===epoch};
}



