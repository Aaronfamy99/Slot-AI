import {schedulingTools,schedulingInstruction} from './gemini.mjs';

const endpoint='https://freemodel.in/v1/chat/completions';
export function createFreeModel({key='',model='deepseek-v4.1-flash'}={}){
  let checkedUntil=0;
  async function* stream(text,instruction,signal,useTools=false){
    if(!key)throw Error('Set FREEMODEL_API_KEY in .env and restart SlotSwitch.');
    let response;
    try{
      response=await fetch(endpoint,{
        method:'POST',signal:AbortSignal.any([signal,AbortSignal.timeout(45000)]),
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},
        body:JSON.stringify({model,stream:true,messages:[{role:'system',content:instruction},{role:'user',content:text}],
          ...(useTools?{tools:schedulingTools.map(tool=>({type:'function',function:tool})),tool_choice:'required'}:{})})
      });
    }catch{throw Error('FreeModel did not connect. Check the network and retry.');}
    if(!response.ok){
      await response.body?.cancel();
      if([401,403].includes(response.status))throw Error('FreeModel rejected the key or model access. Check FREEMODEL_API_KEY and FREEMODEL_MODEL.');
      if([402,429].includes(response.status))throw Error('FreeModel quota or rate limit reached. Check your FreeModel dashboard.');
      if(response.status===404)throw Error('FreeModel model unavailable. Check FREEMODEL_MODEL.');
      throw Error('FreeModel request failed (HTTP '+response.status+').');
    }
    let buffer='';
    for await(const chunk of response.body.pipeThrough(new TextDecoderStream())){
      buffer+=chunk;
      let next;
      while((next=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,next).trim();
        buffer=buffer.slice(next+1);
        if(!line.startsWith('data:'))continue;
        const data=line.slice(5).trim();
        if(data==='[DONE]')return;
        const event=JSON.parse(data);
        if(event.error)throw Error('FreeModel returned an error during its reply.');
        const delta=event.choices?.[0]?.delta;
        if(delta)yield delta;
      }
    }
  }
  return {
    enabled:Boolean(key),
    async check(signal){
      if(Date.now()<checkedUntil)return;
      for await(const delta of stream('Reply only OK.','Reply only OK.',signal)){
        if(delta.content?.trim()){checkedUntil=Date.now()+5*60*1000;return;}
      }
      throw Error('FreeModel returned no text. Check model access.');
    },
    async interpret(text,context,signal){
      const calls=new Map();
      for await(const delta of stream(JSON.stringify({context,caller:text}),schedulingInstruction,signal,true)){
        for(const item of delta.tool_calls??[]){
          const index=item.index??0;
          const call=calls.get(index)??{name:'',args:''};
          call.name+=item.function?.name??'';
          call.args+=item.function?.arguments??'';
          calls.set(index,call);
        }
      }
      for(const call of calls.values()){
        if(!schedulingTools.some(tool=>tool.name===call.name))continue;
        try{return {name:call.name,args:JSON.parse(call.args)};}catch{continue;}
      }
    }
  };
}

