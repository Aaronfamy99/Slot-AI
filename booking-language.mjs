import {shift,days,validDay} from './schedule.mjs';

const weekday=/\b(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{4}-\d{2}-\d{2})\b/i;
const numberWords=['','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve'];
const clock=/\b(after|before|at|from)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?::([0-5]\d))?(?:\s*(a\.?m\.?|p\.?m\.?))?\b|\b(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)\b/i;

function dateFrom(text,today){
  const months='january february march april may june july august september october november december'.split(' ');
  const cleaned=text.toLowerCase().replace(/(\d+)(?:st|nd|rd|th)\b/g,'$1').replace(/\b(\d{1,2}) (?:of )?([a-z]+)\b/g,(all,n,m)=>months.includes(m)?m+' '+n:all);
  const date=/\b([a-z]+) (\d{1,2})\b(?:,? (\d{4}))?/g;
  for(const [,month,d,y] of cleaned.matchAll(date)){
    const m=months.indexOf(month)+1;
    if(!m)continue;
    const suffix='-'+String(m).padStart(2,'0')+'-'+d.padStart(2,'0');
    const year=Number(today.slice(0,4));
    return (y??(year+Number(year+suffix<today)))+suffix;
  }
  const found=weekday.exec(text);
  if(!found)return;
  const value=found[0].toLowerCase();
  if(validDay(value))return value;
  if(value==='today')return today;
  if(value==='tomorrow')return shift(today,1);
  const index=days.indexOf(value.slice(0,3));
  if(index<0)return;
  const ahead=(index-new Date(today+'T12:00Z').getUTCDay()+7)%7;
  return shift(today,ahead||(/\bnext\s+$/i.test(text.slice(0,found.index))?7:0));
}
function timeFrom(text){
  const spoken=text.replace(/\b([ap])\s*\.?\s*m\b\.?/gi,'$1m');
  const match=clock.exec(spoken);
  if(!match){
    if(/\bmorning\b/i.test(text))return {before:720};
    if(/\bafternoon\b/i.test(text))return {after:720,before:1020};
    if(/\bevening\b/i.test(text))return {after:1020};
    return {};
  }
  const [,direction,firstHour,firstMinute,firstPeriod,secondHour,secondMinute,secondPeriod]=match;
  const value=firstHour??secondHour;
  const period=firstPeriod??secondPeriod;
  let hour=/^\d+$/.test(value)?Number(value):numberWords.indexOf(value.toLowerCase());
  if(hour<0||hour>23||(period&&(hour<1||hour>12)))return null;
  if(period)hour=hour%12+(/^p/i.test(period)?12:0);
  else if(hour>=1&&hour<=12){
    if(/\bmorning\b/i.test(text))hour%=12;
    else if(/\b(afternoon|evening)\b/i.test(text)||(direction==='after'&&hour<=7))hour=hour%12+12;
    else return null;
  }
  const minute=hour*60+Number(firstMinute??secondMinute??0);
  return {[direction==='after'||direction==='from'?'after':direction==='before'?'before':'at']:minute};
}

export function requestedSlot(text,schedule,offeredDay){
  text=text.replace(/\bnoon\b/gi,'12 PM')
    .replace(/\b(half|quarter) past (\d{1,2}|[a-z]+)\b/gi,(_,amount,hour)=>hour+(amount.toLowerCase()==='half'?':30':':15'))
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?=(?::\d\d| (?:fifteen|thirty|forty five))?\s*[ap]\.?m)/gi,word=>numberWords.indexOf(word.toLowerCase()))
    .replace(/\b(\d{1,2}) (fifteen|thirty|forty five)\b/gi,(_,h,m)=>h+':'+({'fifteen':15,'thirty':30,'forty five':45})[m.toLowerCase()]);
  const moving=/\b(reschedule|move|change)\b/i.test(text);
  const target=moving?(/\b(?:to|for)\s+(.+)$/i.exec(text)?.[1]??text):text;
  if(!moving&&!offeredDay&& !/\b(available|availability|opening|times|find|book|appointment|slot|schedule|add|cancel)\b/i.test(text))return null;
  const day=dateFrom(target,schedule.today())??(clock.test(target)?offeredDay:null);
  if(!day)return null;
  const times=timeFrom(target);
  if(!times)return {clarify:'What time did you mean? Please include AM or PM.'};
  const named=items=>items.find(item=>text.toLowerCase().includes(item.name.toLowerCase()))?.id;
  const services=schedule.business.services;
  let serviceId=named(services);
  let title;
  if(!moving && services.some(s=>s.id==='personal')){
    const task=/^(?:please )?(?:add|schedule|create|book)(?: me)? (?:a |an |my )?(?:schedule for |appointment for )?(.+?)\s+(?:on |for |at )?(?:today|tomorrow|\w+day|\d{4}-\d\d-\d\d|\w+ \d{1,2}\b|\d{1,2}(?:st|nd|rd|th)? \w+)/i.exec(text.trim());
    if(task && !/^(?:appointment|schedule|slot|time|the|available|me|it|this|the first|the last|\d.*)$/i.test(task[1])){
      title=task[1].trim().slice(0,80);
      serviceId??='personal';
    }
  }
  return {day,...times,title,serviceId,staffId:named(schedule.business.staff)};
}

export function optionIndex(text,count){
  const numbered=/^(?:option |number |slot )?([1-4]|one|two|three|four)$/.exec(text);
  if(numbered)return (Number(numbered[1])||numberWords.indexOf(numbered[1]))-1;
  const match=/^(?:i(?:'ll| will) take |(?:book|take|choose) )?(?:the )?(first|second|third|fourth|earlier|later|last)(?: one| option| slot)?$/i.exec(text);
  if(!match)return null;
  const option=match[1].toLowerCase();
  if(['last','later'].includes(option))return count-1;
  return Math.max(0,['first','second','third','fourth'].indexOf(option));
}

