import {shift,validDay,days} from './schedule.mjs';

const field=(type,description)=>({type,description});
const schema={
  type:'object',
  properties:{
    intent:{type:'string',enum:['find','select','faq','manage','cancel','clarify']},
    day:field('string','ISO date, three-letter weekday, today, tomorrow, or empty string'),
    after:field('integer','Earliest local minute (17:00 = 1020), or -1'),
    at:field('integer','Exact local minute, or -1'),
    serviceId:field('string','Known service ID or empty string'),
    staffId:field('string','Known staff ID or empty string'),
    option:field('integer','One-based offered option index, or 0'),
    topic:field('string','Configured FAQ question, hours, price, name, or empty string'),
    opener:{type:'string',enum:['direct','helpful','considerate']}
  },
  required:['intent','day','after','at','serviceId','staffId','option','topic','opener'],
  additionalProperties:false
};

function endpoint(base,path) {
  return new URL(base.replace(/\/+$/,'')+path);
}
async function service(base,path,label,signal,options={},timeout=4000) {
  let result;
  try {
    result=await fetch(endpoint(base,path),{...options,signal:AbortSignal.any([signal,AbortSignal.timeout(timeout)]),redirect:'error'});
  } catch {
    throw Error(label+' is unreachable. Start it or check its configured URL.');
  }
  if(!result.ok)throw Error(label+' returned HTTP '+result.status+'. Check its model and configuration.');
  return result;
}
const json=body=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});

function localDate(value,today){
  if(validDay(value))return value;
  if(typeof value!=='string')return;
  const normalized=value.toLowerCase();
  if(normalized==='today')return today;
  if(normalized==='tomorrow')return shift(today,1);
  const index=days.indexOf(normalized.slice(0,3));
  if(index>=0)return shift(today,(index-new Date(today+'T12:00Z').getUTCDay()+7)%7);
}
function requestedTime(text) {
  const match=/\b(after\s+)?(?:at\s+)?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)?/i.exec(text);
  if(!match || (!match[1]&&!match[2].includes(':')&&!match[3]&&!match[4]&&!/\bat\s/i.test(match[0])))return {};
  const hours=['','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve'];
  let hour=Number(match[2])||hours.indexOf(match[2].toLowerCase());
  if(match[2]==='0'||match[2]==='00')hour=0;
  if(hour<0||hour>23||(match[4]&&(!hour||hour>12)))return {};
  if(match[4])hour=hour%12+(/^p/i.test(match[4])?12:0);
  else if(hour>=1&&hour<=7)hour+=12;
  return {[match[1]?'after':'at']:hour*60+Number(match[3]||0)};
}
function groundDate(result,text,context){
  const day=text.match(/\b(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{4}-\d{2}-\d{2})\b/i)?.[0];
  if(!day||!/\b(find|book|appointment|reschedule|move|available|opening|after)\b/i.test(text)||
    /\b(cancel|price|cost|fee|how much|hours|when do you open)\b/i.test(text))return result;
  const lookup=items=>items.find(item=>text.toLowerCase().includes(item.name.toLowerCase()))?.id??'';
  // Bind explicit dates and times to the caller's words before consulting the calendar.
  return {intent:'find',day:day.toLowerCase(),after:-1,at:-1,...requestedTime(text.replace(day,'')),
    serviceId:lookup(context.services),staffId:lookup(context.staff),opener:result?.opener};
}
function convert(result,context){
  if(!result||typeof result!=='object')return;
  const opener=['helpful','considerate'].includes(result.opener)?result.opener:undefined;
  if(result.intent==='find'){
    const day=localDate(result.day,context.today);
    if(!day)return;
    const optional=value=>value===''||value===null?undefined:value;
    const time=value=>value===-1?undefined:value;
    return {name:'find_slots',args:{day,after:time(result.after),at:time(result.at),
      serviceId:optional(result.serviceId),staffId:optional(result.staffId)},opener};
  }
  if(result.intent==='faq')return {name:'business_info',args:{topic:result.topic},opener};
  if(result.intent==='select'){
    const slot=Number.isInteger(result.option)&&context.slots[result.option-1];
    if(slot)return {name:'request_action',args:{action:'select',slotId:slot.id},opener};
  }
  if(['manage','cancel'].includes(result.intent))
    return {name:'request_action',args:{action:result.intent},opener};
}

export function createLocal({
  ollama='http://127.0.0.1:11434',model='qwen3:1.7b',
  whisper='http://127.0.0.1:8080',piper='http://127.0.0.1:5000'
}={}){
  async function checkText(signal){
    const response=await service(ollama,'/api/tags','Ollama',signal);
    const {models}=await response.json().catch(()=>({}));
    if(!Array.isArray(models))throw Error('Ollama did not return a model list. Check OLLAMA_BASE_URL.');
    if(!models.some(item=>[item.name,item.model].includes(model)))
      throw Error('Ollama model '+model+' is missing. Install it once with ollama pull '+model+' or update OLLAMA_MODEL.');
  }
  return {
    enabled:true,checkText,
    async check(signal){
      await checkText(signal);
      const speech=await Promise.allSettled([
        service(whisper,'/','whisper.cpp',signal),
        service(piper,'/info','Piper',signal)
      ]);
      const missing=speech.filter(result=>result.status==='rejected');
      if(missing.length)throw Error(missing.map(result=>result.reason.message).join(' ')+' Local typing is available.');
    },
    async transcribe(audio,mime,signal){
      const bytes=Buffer.from(audio,'base64');
      if(bytes.length<46||bytes.length>600000||bytes.toString('ascii',0,4)!=='RIFF'||
        bytes.toString('ascii',8,16)!=='WAVEfmt '||bytes.readUInt32LE(24)!==16000||
        bytes.readUInt16LE(20)!==1||bytes.readUInt16LE(22)!==1||bytes.readUInt16LE(34)!==16||
        bytes.toString('ascii',36,40)!=='data'||bytes.readUInt32LE(40)!==bytes.length-44)
        throw Error('Local voice expects a short 16 kHz mono PCM WAV recording.');
      const form=new FormData();
      form.set('file',new Blob([bytes],{type:mime}),'turn.wav');
      form.set('response_format','json');
      form.set('temperature','0');
      const response=await service(whisper,'/inference','whisper.cpp',signal,{method:'POST',body:form},30000);
      const {text}=await response.json().catch(()=>({}));
      if(typeof text!=='string')throw Error('whisper.cpp returned no usable transcript.');
      return text.trim().slice(0,1000);
    },
    async interpret(text,context,signal) {
      const compact={today:context.today,services:context.services.slice(0,10),staff:context.staff.slice(0,10),
        serviceId:context.serviceId,verified:Boolean(context.original),faq:context.faqQuestions.slice(0,10),
        offers:context.slots.slice(0,12).map(({time,staff,day})=>({time,staff,day}))};
      const result=await service(ollama,'/api/chat','Ollama',signal,json({
        model,stream:false,think:false,format:schema,keep_alive:'5m',options:{temperature:0,num_predict:220,num_ctx:3072},
        messages:[
          {role:'system',content:'You route appointment requests. Return only the schema. Find: day is a weekday (fri), ISO date, today or tomorrow; use -1 for unused minutes. After five for appointments means after 5 PM (1020), not an exact slot. Use at for exact times. Select an offered option by 1-based position. Use known IDs only, otherwise empty strings. Use manage if a caller needs to access an existing booking. Never confirm or invent facts. Example: Friday after five maps to intent find, day fri, after 1020 and at -1. Move to Friday at 7 pm maps to intent find, day fri, after -1 and at 1140. Choose an opener style: direct, helpful, considerate.'},
          {role:'user',content:JSON.stringify({context:compact,request:text.slice(0,700)})}
        ]
      }),45000).catch(async error=>{
        if(error.message.includes('HTTP 404'))await checkText(signal);
        throw error;
      });
      const data=await result.json().catch(()=>null);
      let parsed;
      try{parsed=JSON.parse(data?.message?.content);}catch{throw Error('Ollama returned an unreadable reply. Try a shorter request.');}
      return convert(groundDate(parsed,text,context),{...context,slots:context.slots.slice(0,12)});
    },
    phrase(text,opener) {
      if(opener==='helpful' && /^Available /.test(text))return 'Here’s what I found. '+text;
      if(opener==='considerate' && /^No openings/.test(text))return 'I checked for you. '+text;
      return text;
    },
    async synthesize(text,signal){
      const response=await service(piper,'/synthesize','Piper',signal,json({text:text.slice(0,420)}),20000);
      const wav=Buffer.from(await response.arrayBuffer());
      if(wav.length>4000000||wav.length<44||wav.toString('ascii',0,4)!=='RIFF'||wav.toString('ascii',8,12)!=='WAVE')
        throw Error('Piper returned an invalid WAV reply.');
      return wav;
    }
  };
}

