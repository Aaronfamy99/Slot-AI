import {RTCPeerConnection} from 'werift';
import WebSocket from 'ws';

const endpoint='wss://api.deepgram.com/v1/listen?model=nova-3&language=en&encoding=linear16&sample_rate=16000&channels=1&smart_format=true&interim_results=true&vad_events=true&endpointing=650&utterance_end_ms=1500';

export function createStt({key='',url=endpoint}={}) {
  return {
    async connect(offer,signal) {
      if(!key)throw Error('Streaming speech needs DEEPGRAM_API_KEY on the server. Set it in .env and restart SlotSwitch.');
      const peer=new RTCPeerConnection({iceServers:[],iceUseIpv6:false});
      const socket=new WebSocket(url,{headers:{Authorization:'Token '+key},handshakeTimeout:7000});
      let channel,finished=[],muted=false,ended=false,timer,keepAlive,attached=false;
      let preRoll=[],tail=0,manualFinish,lastFinalEnd=0,sentSamples=0,cleanStart=null;
      const send=(event,text)=>{if(channel?.readyState==='open')channel.send(JSON.stringify({event,text}));};
      function flush(){
        if(socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify({type:'Finalize'}));
      }
      function sendAudio(pcm){
        sentSamples+=pcm.length/2;
        socket.send(pcm);
      }
      function forwardVoice(pcm){
        let squared=0,peak=0;
        for(let offset=0;offset<pcm.length;offset+=2){
          const sample=pcm.readInt16LE(offset);
          squared+=sample*sample;
          peak=Math.max(peak,Math.abs(sample));
        }
        const hasSignal=squared/(pcm.length/2)>18**2;
        if(hasSignal&&peak<1500){
          // Lift very quiet speech before transcription without boosting silence.
          const gain=Math.min(8,1500/peak);
          const boosted=Buffer.allocUnsafe(pcm.length);
          for(let offset=0;offset<pcm.length;offset+=2)
            boosted.writeInt16LE(Math.round(pcm.readInt16LE(offset)*gain),offset);
          pcm=boosted;
        }
        if(hasSignal){
          for(const frame of preRoll)sendAudio(frame);
          preRoll=[];
          tail=48;
        }
        if(tail>0){
          sendAudio(pcm);
          if(!hasSignal&&--tail===0)flush();
          return;
        }
        preRoll.push(pcm);
        if(preRoll.length>10)preRoll.shift();
      }
      function close(error){
        if(ended)return;
        ended=true;
        clearTimeout(timer);clearInterval(keepAlive);clearTimeout(manualFinish);
        if(error)send('error',error);
        if(socket.readyState===WebSocket.OPEN)socket.close();
        else if(socket.readyState===WebSocket.CONNECTING)socket.terminate();
        // Allow an error packet to leave SCTP before the peer is torn down.
        if(error&&channel?.readyState==='open')setTimeout(()=>void peer.close(),120);
        else void peer.close();
      }
      function finalize(){
        if(muted)return;
        const text=finished.join(' ').trim();
        finished=[];
        if(text){
          clearTimeout(manualFinish);manualFinish=undefined;
          send('final',text);
        }
      }
      socket.on('message',data=>{
        if(ended)return;
        let event;
        try{event=JSON.parse(data.toString());}catch{return;}
        if(event.type==='Error'){close('The streaming speech provider reported an error. Retry voice.');return;}
        if(muted)return;
        if(event.type==='SpeechStarted'&&(cleanStart===null||event.timestamp>=cleanStart))send('speech');
        if(event.type==='UtteranceEnd'&&(cleanStart===null||event.last_word_end>cleanStart))finalize();
        if(event.type==='Results'){
          const alt=event.channel?.alternatives?.[0];
          let text=alt?.transcript?.trim();
          if(cleanStart!==null){
            // Late results may straddle the playback boundary. Keep only words
            // whose audio starts after the cutoff.
            if(!Number.isFinite(event.start))return;
            if(event.start<cleanStart){
              text=alt?.words?.filter(word=>word.start>=cleanStart)
                .map(word=>word.punctuated_word??word.word).join(' ');
              if(!text)return;
            }
          }
          const end=typeof event.start==='number'&&typeof event.duration==='number'?event.start+event.duration:null;
          if(text&&(end===null||end>lastFinalEnd)){
            if(event.is_final){
              finished.push(text);
              if(end!==null)lastFinalEnd=end;
            }
            send('partial',[...finished,...(event.is_final?[]:[text])].join(' '));
          }
          if(event.speech_final||(event.from_finalize && !(cleanStart!==null&&event.start<cleanStart)))finalize();
        }
      });
      peer.onDataChannel.subscribe(remote=>{
        if(attached || remote.label!=='slotswitch-pcm'){remote.close();return;}
        attached=true;channel=remote;
        const ready=()=>{
          clearTimeout(timer);
          timer=setTimeout(()=>close('The voice session expired. Retry voice.'),30*60*1000);
          send('ready');
        };
        remote.stateChanged.subscribe(state=>{
          if(state==='open')ready();
          if(state==='closed')close();
        });
        if(remote.readyState==='open')ready();
        remote.onMessage.subscribe(frame=>{
          if(ended)return;
          if(typeof frame==='string'){
            if(frame==='clean-turn'){
              cleanStart=sentSamples/16000;
              finished=[];preRoll=[];tail=0;muted=false;
              clearTimeout(manualFinish);manualFinish=undefined;
              flush();
            }
            if(frame==='mute'||frame==='unmute'){
              muted=frame==='mute';finished=[];preRoll=[];tail=0;
              clearTimeout(manualFinish);manualFinish=undefined;
            }
            if(frame==='finish'&&!muted&&!manualFinish){
              for(const buffered of preRoll)sendAudio(buffered);
              preRoll=[];
              flush();
              manualFinish=setTimeout(()=>{
                manualFinish=undefined;
                if(finished.length)finalize();
                else send('unheard','No complete question was heard. Try again or choose Type instead.');
              },2500);
            }
            return;
          }
          const pcm=Buffer.from(frame);
          if(!muted && socket.readyState===WebSocket.OPEN && pcm.length===1280 && socket.bufferedAmount<128000)
            forwardVoice(pcm);
        });
      });
      peer.connectionStateChange.subscribe(state=>{
        if(['failed','closed','disconnected'].includes(state))close();
      });
      const abort=()=>close();
      signal.addEventListener('abort',abort,{once:true});
      try{
        await new Promise((resolve,reject)=>{
          socket.once('open',resolve);
          socket.once('unexpected-response',(_request,response)=>{
            response.resume();
            reject(Error([401,403].includes(response.statusCode)?
              'Deepgram refused the speech credentials. Check DEEPGRAM_API_KEY and streaming access.':
              response.statusCode===429?'Deepgram speech quota reached. Check the Deepgram project.':
              'Deepgram speech connection failed (HTTP '+response.statusCode+').'));
          });
          socket.on('error',()=>reject(Error('Could not connect to Deepgram streaming speech. Check the server network.')));
          socket.once('close',()=>reject(Error('The streaming speech connection closed.')));
        });
        if(signal.aborted)throw Error('Voice setup was cancelled.');
        sendAudio(Buffer.alloc(1280)); // Prime the decoder before idle keep-alive messages.
        keepAlive=setInterval(()=>{if(socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify({type:'KeepAlive'}));},4000);
        socket.on('close',()=>close('The speech connection dropped. Retry voice.'));
        socket.on('error',()=>close('The speech connection failed. Retry voice.'));
        await peer.setRemoteDescription(offer);
        await peer.setLocalDescription(await peer.createAnswer());
        if(signal.aborted)throw Error('Voice setup was cancelled.');
        timer=setTimeout(()=>close(),12000);
        return {type:'answer',sdp:peer.localDescription.sdp};
      }catch(error){close();throw error;}
      finally{signal.removeEventListener('abort',abort);}
    }
  };
}

