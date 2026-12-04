export const schedulingTools = [
  ['business_info','Answer an owner-configured FAQ, price, hours, or business information question',
    {topic:{type:'STRING'}},['topic']],
  ['find_slots','Find real openings. Use an ISO local date and an optional earliest local minute, service ID, staff ID, or exact local minute.',
    {day:{type:'STRING'},serviceId:{type:'STRING'},staffId:{type:'STRING'},after:{type:'INTEGER'},before:{type:'INTEGER'},at:{type:'INTEGER'}},['day']],
  ['request_action','Select an offered slot, begin management verification, or request a cancellation proposal. This tool cannot commit.',
    {action:{type:'STRING',enum:['select','manage','cancel']},slotId:{type:'STRING'}},['action']]
].map(([name,description,properties,required])=>({name,description,parameters:{type:'OBJECT',properties,required}}));

export const schedulingInstruction='Route the caller request through one scheduling tool. Dates use business time zone. Resolve weekdays on or after today, use offered IDs for ordinal choices, interpret morning as before noon, and use the verified appointment service for moves. When multiple services exist, leave serviceId unset unless the caller requests one or already selected one. Route prices with topic price, hours with hours, and FAQs with the exact configured question. Never infer confirmation or invent facts.';

export function createGemini({key='',model='gemini-flash-latest'}={}) {
  let checkedUntil=0;
  async function* stream(text,instruction,signal,useTools=false) {
    if(!key)throw Error('Set GEMINI_API_KEY in .env and restart SlotSwitch.');
    let response;
    try {
      response=await fetch('https://generativelanguage.googleapis.com/v1beta/models/'+encodeURIComponent(model)+':streamGenerateContent?alt=sse',{
        method:'POST',signal:AbortSignal.any([signal,AbortSignal.timeout(25000)]),
        headers:{'content-type':'application/json','x-goog-api-key':key},
        body:JSON.stringify({systemInstruction:{parts:[{text:instruction}]},contents:[{role:'user',parts:[{text}]}],
          ...(useTools?{tools:[{functionDeclarations:schedulingTools}],toolConfig:{functionCallingConfig:{mode:'ANY'}}}:{})})
      });
    }catch{throw Error('Gemini text is unreachable. Check the server connection and retry.');}
    if(!response.ok){
      const details=await response.json().catch(()=>null);
      if(response.status===402||/free tier is not available|set up billing|billing (?:is )?(?:disabled|required)/i.test(details?.error?.message??''))
        throw Error('Gemini text needs billing on this Google AI project. Enable billing or use a key with generation access.');
      if(response.status===429)throw Error('Gemini text quota reached. Check Google AI Studio quota.');
      if(response.status===404)throw Error('Gemini text model unavailable. Check GEMINI_MODEL.');
      throw Error('Gemini text request failed (HTTP '+response.status+'). Check the API key and model access.');
    }
    let buffer='';
    for await(const chunk of response.body.pipeThrough(new TextDecoderStream())){
      buffer+=chunk;
      let next;
      while((next=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,next).trim();buffer=buffer.slice(next+1);
        if(!line.startsWith('data: '))continue;
        const event=JSON.parse(line.slice(6));
        if(event.error)throw Error('The Gemini text stream ended with a provider error.');
        yield* (event.candidates?.[0]?.content?.parts??[]).filter(part=>!part.thought);
      }
    }
  }
  return {
    enabled:Boolean(key),
    async check(signal){
      if(Date.now()<checkedUntil)return;
      for await(const part of stream('Reply with OK.','Return only OK.',signal)){
        if(part.text?.trim()){checkedUntil=Date.now()+5*60*1000;return;}
      }
      throw Error('Gemini text returned no response. Check model access.');
    },
    async interpret(text,context,signal){
        for await(const part of stream(JSON.stringify({context,caller:text}),schedulingInstruction,signal,true)){
        if(part.functionCall)return part.functionCall;
      }
    }
  };
}
