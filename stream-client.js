export async function openStt(signal,events,mode){
  if(!window.RTCPeerConnection)throw Error('This browser does not support WebRTC voice.');
  const peer=new RTCPeerConnection({iceServers:[]});
  const channel=peer.createDataChannel('slotswitch-pcm',{ordered:true,maxRetransmits:1});
  const ready=Promise.withResolvers();
  // Startup can fail before negotiation reaches the ready wait.
  ready.promise.catch(()=>{});
  let started=false,closed=false;
  const close=()=>{if(closed)return;closed=true;channel.close();peer.close();};
  const fail=message=>{
    if(closed)return;
    close();
    if(started)events.error(message);
    else ready.reject(Error(message));
  };
  const abort=()=>fail('Voice setup cancelled.');
  signal.addEventListener('abort',abort,{once:true});
  const timeout=setTimeout(()=>fail('Voice setup timed out. Retry voice.'),58000);
  channel.binaryType='arraybuffer';
  channel.onmessage=({data})=>{
    let message;
    try{message=JSON.parse(data);}catch{return;}
    if(message.event==='ready'){started=true;ready.resolve();}
    if(message.event==='error')fail(message.text);
    if(started&&!closed&&['speech','partial','final','unheard'].includes(message.event))events.receive(message);
  };
  channel.onclose=()=>fail('The streaming speech connection dropped. Retry voice.');
  peer.onconnectionstatechange=()=>{
    if(['failed','closed','disconnected'].includes(peer.connectionState))fail('WebRTC disconnected. Retry voice.');
  };
  try{
    await peer.setLocalDescription(await peer.createOffer());
    await new Promise(resolve=>{
      const complete=()=>{peer.removeEventListener('icecandidate',ice);signal.removeEventListener('abort',complete);clearTimeout(wait);resolve();};
      const ice=event=>{if(!event.candidate)complete();};
      const wait=setTimeout(complete,1800);
      peer.addEventListener('icecandidate',ice);
      signal.addEventListener('abort',complete,{once:true});
      if(peer.iceGatheringState==='complete')complete();
    });
    if(closed)await ready.promise;
    const response=await fetch('/api/voice/connect',{method:'POST',signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({type:'offer',sdp:peer.localDescription.sdp,mode})});
    const answer=await response.json().catch(()=>null);
    if(!response.ok||!answer)throw Error(answer?.error||'Could not reach the SlotSwitch voice backend.');
    await peer.setRemoteDescription(answer);
    await ready.promise;
    return {
      close,
      cleanTurn:()=>{if(channel.readyState==='open')channel.send('clean-turn');},
      finish:()=>{if(channel.readyState==='open')channel.send('finish');},
      mute:value=>{if(channel.readyState==='open')channel.send(value?'mute':'unmute');},
      send:frame=>{if(channel.readyState==='open'&&channel.bufferedAmount<16000)channel.send(frame.buffer);}
    };
  }catch(error){close();throw error;}
  finally{clearTimeout(timeout);signal.removeEventListener('abort',abort);}
}

