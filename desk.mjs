import {randomUUID} from 'node:crypto';
import {shift,validDay} from './schedule.mjs';
import {optionIndex,requestedSlot} from './booking-language.mjs';

const publicBooking = ({revision,...booking}) => booking;
const dateLabel=day=>new Date(day+'T12:00Z').toLocaleDateString('en-US',{timeZone:'UTC',weekday:'long',month:'long',day:'numeric'});
const line = slot => dateLabel(slot.day)+' at '+slot.time+(slot.staff?' with '+slot.staff:'')+' for '+slot.service;
const secretPattern = /[a-f0-9]{64}/i;
const directCancellation=/^cancel (?:the|my|this) (?:booking|appointment)(?:,? please)?$/i;
function confirmationFor(text,action){
  const words=text.toLowerCase().trim().replace(/[.!?]+$/,'').replace(/^yes[, ]+(?=\w)/,'');
  if(/^(yes|confirm|confirm it|go ahead|do it|that works)$/.test(words))return action??'any';
  if(/^confirm (?:all|both|the|my|these|all the|both the)? ?(?:bookings?|appointments?)?$/.test(words))return 'book';
  if(/^confirm (?:the )?(move|change|reschedule)$/.test(words))return 'move';
  if(/^confirm (?:the )?cancellation$/.test(words)||
      (action==='cancel'&&(directCancellation.test(words)||/^cancel it$/.test(words))))return 'cancel';
  return null;
}

export function newSession(owner=randomUUID()) {
  return {owner,held:[],offers:new Map(),pending:null,original:null,serviceId:null,sequence:0,last:null,controller:null,managementRequest:null};
}

export function createDesk(schedule,store,gemini,local,freemodel) {
  function view(session) {
    const proposal=session.pending;
    return {
      held:session.held,
      pending:proposal && {items:proposal.items,id:proposal.id,action:proposal.action,slot:proposal.slot,
        current:proposal.original && publicBooking(proposal.original)},
      verified:session.original && publicBooking(session.original),serviceId:session.serviceId
    };
  }
  const response = (session,reply,extra={}) => ({reply,...view(session),...extra});
  function search(session,args) {
    if (!schedule.configured) return response(session,'Schedule not configured.');
    if (!validDay(args.day) || (args.staffId !== undefined && !schedule.business.staff.some(s=>s.id===args.staffId))
      || ['at','after','before'].some(key=>args[key]!==undefined && (!Number.isInteger(args[key]) || args[key]<0 || args[key]>1439)))
      return response(session,'Choose a valid date, time, and staff member.');
    const id=args.serviceId ?? session.original?.serviceId ?? session.serviceId ??
      (schedule.business.services.length===1 ? schedule.business.services[0].id : null);
    if (!schedule.service(id)) {
      session.offers.clear();
      session.pending=null;
      return response(session,'Which service would you like? '+schedule.business.services.map(s=>s.name).join(', ')+'.',{slots:[],day:args.day});
    }
    session.managementRequest=null;
    session.serviceId=id;
    session.pending=null;
    const all=schedule.slots({...args,serviceId:id,except:session.original?.ref});
    let slots=all.filter(slot=>(args.at===undefined||slot.min===args.at)&&(args.before===undefined||slot.min<args.before));
    const title=args.title??(session.original?.title && id===session.original.serviceId?session.original.title:null);
    if(session.held.length)slots=slots.filter(slot=>!session.held.some(item=>
      item.staffId===slot.staffId&&item.start<slot.end&&slot.start<item.end));
    if(args.near!==undefined)slots.sort((a,b)=>Math.abs(a.min-args.near)-Math.abs(b.min-args.near)||a.start-b.start);
    if(title)slots=slots.map(slot=>({...slot,title,service:title}));
    session.offers=new Map(slots.map(slot=>[slot.id,slot]));
    return response(session,slots.length ? 'Available '+dateLabel(args.day)+': '+slots.slice(0,4).map(s=>s.time+(s.staff?' with '+s.staff:'')).join(', ')+
      (slots.length>4?'. More times are in the appointment book.':'.') : 'No openings match that request.',
      {slots,day:args.day,fullyBooked:!slots.length && schedule.slots({day:args.day,serviceId:id,after:args.after,staffId:args.staffId,ignoreBookings:true}).some(slot=>(args.at===undefined||slot.min===args.at)&&(args.before===undefined||slot.min<args.before))});
  }
  function propose(session,slot,action) {
    if (action!=='book' && !session.original) return response(session,'Say “my appointments” to choose a booking.',{manage:true});
    const existing=session.pending;
    if (existing?.action===action && existing.slot?.id===slot?.id && existing.slot?.title===slot?.title) return response(session,readback(existing));
    const items=action==='book'?[...session.held,slot]:undefined;
    if(items && session.held.some(other=>other.staffId===slot.staffId && other.start<slot.end && slot.start<other.end))
      return response(session,'That overlaps another selection. Choose a different time.');
    session.pending={id:randomUUID(),action,slot,items,original:session.original};
    return response(session,readback(session.pending),{day:slot?.day});
  }
  function addAnother(session,id){
    if(session.pending?.action!=='book'||session.pending.id!==id)return response(session,'Choose a time first.');
    session.held=session.pending.items;
    const slot=session.pending.slot;
    const options=search(session,{day:slot.day,serviceId:slot.serviceId});
    return {...options,reply:'Added to your selection. What else would you like to book?'};
  }
  function readback(proposal) {
    if(proposal.items?.length>1)return proposal.items.map(line).join('. ')+'. Say “confirm all” to book all '+proposal.items.length+'.';
    if (proposal.action==='cancel') return 'Cancel '+line(proposal.original)+'? Say “cancel the booking” to confirm.';
    return (proposal.action==='move'?'Move your appointment to ':'Book ')+line(proposal.slot)+'? Say “'+
      (proposal.action==='move'?'confirm the move':'confirm the booking')+'” to save.';
  }
  function confirm(session,id) {
    if (!id || id!==session.pending?.id) return response(session,'That proposal has already been handled or replaced.');
    const proposal=session.pending;
    const stillOffered=!proposal.slot || (proposal.items??[proposal.slot]).every(item=>
      schedule.slots({day:item.day,serviceId:item.serviceId,except:proposal.original?.ref}).some(slot=>slot.id===item.id));
    let result;
    try {result=stillOffered ? store.commit({...proposal,owner:session.owner}) : {status:'conflict'};}
    catch {return response(session,'The booking could not be saved. The proposal is still open. Try confirming again.');}
    session.pending=null;
    session.held=[];
    if (result.status==='conflict') {
      const alternatives=search(session,{day:proposal.slot.day,serviceId:proposal.slot.serviceId});
      if(proposal.items?.length>1)return {...alternatives,outcome:'conflict',reply:'A selected time is unavailable. None of the appointments were saved. Please select again.'};
      return {...alternatives,outcome:'conflict',reply:'That time was just taken. '+
        (proposal.original?'Your original appointment is still booked. ':'')+alternatives.reply};
    }
    if (result.status==='stale') {
      session.original=null;
      return response(session,'That booking changed in another session. Ask for your appointments again.',{manage:true});
    }
    const booking=publicBooking(result.booking);
    session.last={booking:result.booking,outcome:result.status};
    session.original=null;
    session.offers.clear();
    const available=search(session,{day:booking.day,serviceId:booking.serviceId});
    if(result.bookings)return response(session,'Booked '+result.bookings.length+' appointments. '+result.bookings.map(line).join('. '),
      {outcome:'booked',booking,bookings:result.bookings.map(publicBooking),day:booking.day,slots:available.slots});
    return response(session,result.status[0].toUpperCase()+result.status.slice(1)+'. '+line(booking)+'.',
      {outcome:result.status,booking,day:booking.day,slots:available.slots,fullyBooked:available.fullyBooked});
  }
  function info(session,topic) {
    const b=schedule.business;
    if (typeof topic !== 'string') return response(session,'That information is unavailable.');
    const key=topic.toLowerCase();
    if (key==='price') return response(session,schedule.service(session.pending?.slot?.serviceId ?? session.serviceId)?.price ??
      'A price for the selected service has not been provided.');
    if (key==='hours') return response(session,Object.entries(b.hours).filter(([,ranges])=>ranges.length)
      .map(([day,ranges])=>day.toUpperCase()+' '+ranges.map(x=>x.join('–')).join(', ')).join(' · ') || 'Business hours have not been provided.');
    if (key==='name' || key==='business') return response(session,b.name || 'The business name has not been provided.');
    return response(session,Object.entries(b.faqs).find(([question])=>question.toLowerCase()===key)?.[1] ??
      'That information is unavailable. Choose a time in the appointment book or use Manage booking.');
  }
  function select(session,id,name) {
    let slot=session.offers.get(id);
    const title=typeof name==='string'?name.trim().slice(0,80):'';
    if(slot&&title&&!session.original)slot={...slot,title,service:title};
    if (!slot) return response(session,'Choose a time currently offered in the appointment book.');
    return propose(session,slot,session.original?'move':'book');
  }
  function requestedOptions(session,args){
    if(args.clarify)return response(session,args.clarify);
    const result=search(session,args);
    if(args.at!==undefined && result.slots?.length===0 && session.serviceId && validDay(args.day)){
      const {at,...broader}=args;
      const alternatives=search(session,{...broader,near:at});
      if(alternatives.slots?.length)return {...alternatives,reply:'That time is unavailable. Here are the closest openings. '+alternatives.reply};
      return result;
    }
    if(result.slots?.length===1)
      return {...result,...select(session,result.slots[0].id)};
    return result;
  }
  function manage(session,action,target,choice,filter){
    session.held=[];
    const mine=store.mine(session.owner).filter(b=>b.start>schedule.now()&&(!filter||
      (b.day===filter.day&&(filter.at===undefined||filter.at===b.min))));
    if(filter&&!mine.length)return response(session,'No appointment in this browser matches that date and time.');
    session.pending=session.original=session.managementRequest=null;
    if(!mine.length)return response(session,'No upcoming appointments were booked in this browser.');
    if(choice&&!mine.some(b=>b.revision===choice.revision))return response(session,'That appointment changed. Ask for your appointments again.');
    if(!choice&&mine.length>1){
      session.managementRequest={action,target,mine};
      return response(session,(action==='cancel'?'Which appointment should I cancel? Your choice cancels it immediately. ':'Which appointment? ')+mine.slice(0,4).map((b,i)=>(i+1)+'. '+line(b)).join('. ')+'. Say the number or choose below.',{choices:mine.map(publicBooking)});
    }
    const booking=choice??mine[0];
    session.original=booking;
    session.serviceId=booking.serviceId;
    if(action==='cancel') {
      const proposal=propose(session,null,'cancel');
      return confirm(session,proposal.pending.id);
    }
    if(action==='move'&&target)return requestedOptions(session,target);
    const available=search(session,{day:booking.day,serviceId:booking.serviceId});
    return {...available,reply:'Your appointment is '+line(booking)+'. Say a new date and time to move it, or “cancel my appointment.”'};
  }
  function nextOpening(session){
    const serviceId=session.original?.serviceId??session.serviceId??schedule.business.services[0]?.id;
    for(let offset=0;offset<31;offset++){
      const day=shift(schedule.today(),offset);
      const slot=schedule.slots({day,serviceId}).find(candidate=>!session.held.some(item=>
        item.staffId===candidate.staffId&&item.start<candidate.end&&candidate.start<item.end));
      if(slot)return requestedOptions(session,{day,serviceId,at:slot.min,staffId:slot.staffId});
    }
    return response(session,'No openings in the next 31 days.');
  }
  async function command(session,body,connection) {
    const {op}=body;
    const provider=body.mode==='local'?local:body.mode==='freemodel'?freemodel:gemini;
    if (session.interpreting && (op==='confirm' || (op==='text' &&
        (confirmationFor(String(body.text),session.pending?.action)||directCancellation.test(String(body.text).trim().replace(/[.!?]+$/,''))))))
      return response(session,'A correction is being processed. Review the current proposal before confirming.');
    session.interpreting=false;
    const version=++session.sequence;
    session.controller?.abort();
    const controller=new AbortController();
    session.controller=controller;
    const signal=connection?AbortSignal.any([controller.signal,connection]):controller.signal;
    const stale=()=>session.sequence!==version||signal.aborted;
    if (op==='end') {
      Object.assign(session,newSession(session.owner),{sequence:version});
      return response(session,'');
    }
    if (op==='interrupt') {session.voiceReply=null;return response(session,'');}
    if (op==='view') {
      if (session.original && !store.isCurrent(session.original)) {
        session.pending=session.original=null;
        session.offers.clear();
      }
      const last=session.last;
      const receipt=last && (last.outcome==='cancelled' || store.isCurrent(last.booking)) ? last : null;
      return response(session,'',{booking:receipt && publicBooking(receipt.booking),
        outcome:receipt?.outcome,slots:[...session.offers.values()]});
    }
    if(op==='manage')return manage(session,'list');
    if(op==='chooseBooking'){
      const request=session.managementRequest;
      const item=request?.mine.find(b=>b.ref===body.ref);
      return item?manage(session,request.action,request.target,item):response(session,'Ask for your appointments again.');
    }
    if(['search','select'].includes(op))session.managementRequest=null;
    if(op==='discard'){
      session.pending=session.managementRequest=session.original=null;
      session.held=[];
      const options=search(session,{day:body.day,serviceId:session.serviceId});
      return {...options,reply:'Selection cleared. Your appointments are unchanged.'};
    }
    if(op==='another')return addAnother(session,body.id);
    if(op==='newBooking'){
      session.held=[];
      session.original=null;
      return search(session,body);
    }
    if (op==='search') return search(session,body);
    if (op==='select') return select(session,body.id,body.title);
    if (op==='confirm') return confirm(session,body.id);
    if (op==='cancel') return propose(session,null,'cancel');
    if (!['text','audio'].includes(op)) return response(session,'Unknown request.');
    const observed=session.pending?.id;
    let text=typeof body.text==='string'?body.text.trim().slice(0,1500):'';
    try {
      if (op==='audio') {
        session.interpreting=true;
        if (!['audio/wav'].includes(body.mime) ||
          typeof body.audio!=='string' || !/^[A-Za-z0-9+/]+=*$/.test(body.audio))
          return response(session,'The recording format is unsupported.',{manual:true});
        if(body.mode!=='local'||!local?.enabled)return response(session,'Use streaming transcription for cloud voice.',{manual:true});
        text=await local.transcribe(body.audio,body.mime,signal);
      }
      if (stale()) return null;
      if (!text || /^\[(?:silence|blank_audio|music|noise)\]$/i.test(text)) return response(session,'I didn’t hear a request. Try again.');
      if (secretPattern.test(text)) return response(session,'Please leave private codes out of the conversation.',{manage:true});
      let result;
      const normalized=text.toLowerCase().replace(/[?.!]+$/,'');
      const cancellation=/^(?:(?:please|can you|could you|would you|i (?:want|need) to|i'd like to) )*(?:please )?(?:cancel|delete)(?:\s|$)/i.test(normalized)&&!/^cancel (?:the )?(?:change|move|reschedule)\b/i.test(normalized);
      const moving=/\b(reschedule|move|change my appointment)\b/i.test(normalized);
      const offeredDay=[...session.offers.values()][0]?.day;
      const desired=requestedSlot(text,schedule,offeredDay);
      const spokenOffers=[...session.offers.keys()].slice(0,4);
      const ordinal=optionIndex(normalized,spokenOffers.length);
      const faq=Object.keys(schedule.business.faqs).find(q=>q.toLowerCase().replace(/[?.!]+$/,'')===normalized);
      const confirming=confirmationFor(text,session.pending?.action);
      const repeat=/\b(?:every week|weekly) for ([2-8]|two|three|four|five|six|seven|eight) weeks?\b/i.exec(normalized);
      const weeks=repeat&&(Number(repeat[1])||['','','two','three','four','five','six','seven','eight'].indexOf(repeat[1]));
      const parts=text.split(/(?:,\s*(?:and\s+)?(?=(?:a |an |book |schedule |add |tomorrow|today|\w+day|\d{1,2}[: ]))|\s+and\s+)(?=(?:(?:book|add|schedule)\s+)?[^,]{0,60}\b(?:at\s+\d|\d{1,2}(?::\d\d)?\s*[ap]\.?m))/i);
      if(/^(?:add|book|schedule|create) (?:an? |another )?appointment$/.test(normalized)&&!session.pending){
        session.original=null;
        session.held=[];
        const options=search(session,{day:offeredDay??schedule.today(),serviceId:session.serviceId});
        result={...options,reply:'Which appointment, day and time would you like? For example, a meeting tomorrow at 3 PM.'};
      }else if(/^(?:add|book|schedule) another(?: appointment| booking)?$/.test(normalized)){
        result=addAnother(session,body.id);
      }else if(/\b(?:weekly|every week)\b/.test(normalized)&&!moving&&!cancellation&&
        (!weeks||!validDay(desired?.day)||desired.at===undefined)){
        result=response(session,'Choose two to eight weeks and a start time. Try “Book Friday at 3 PM weekly for four weeks.”');
      }else if((weeks||parts.length>1)&&!moving&&!cancellation&&/\b(book|add|schedule|create)\b/i.test(text)){
        const draft={...session,original:null,pending:null,held:[],offers:new Map()};
        let day=offeredDay;
        const series=weeks?Array.from({length:weeks},(_,i)=>({...desired,day:shift(desired.day,i*7)})):parts;
        for(const part of series){
          const request=weeks?part:requestedSlot(/^(book|add|schedule|create)\b/i.test(part)?part:'Book '+part,schedule,day);
          if(request?.at===undefined){result=null;break;}
          result=requestedOptions(draft,request);
          if(!result.pending){result=null;break;}
          draft.held=draft.pending.items;
          day=request.day;
        }
        if(result){
          draft.held=draft.held.slice(0,-1);
          Object.assign(session,draft);
          result.held=session.held;
        }else{
          session.pending=null;
          session.held=[];
          result=response(session,'I could not match every time. Nothing was booked. Choose a different start time or date.');
        }
      }else if(/^(?:(?:add|create|book|schedule) )?(?:a )?new appointment$/.test(normalized)){
        session.held=[];
        session.original=null;
        const options=search(session,{day:offeredDay??schedule.today(),serviceId:session.serviceId});
        result={...options,reply:'What would you like to book, and for which day and time?'};
      }else if(confirming&&/^confirm (?:both|all)/.test(normalized)&&!(session.pending?.items?.length>1)){
        result=response(session,'Select at least two appointments before confirming a group.');
      }else if (confirming) {
        if(!session.pending){
          result=response(session,session.last?'That proposal has already been handled or replaced.':
            'Choose an available time first. Say the time you want or say “the first one.”');
        }else if(body.id!==observed||confirming!==session.pending.action){
          result=response(session,'Please confirm the action shown in the appointment proposal.');
        }else result=confirm(session,observed);
      } else if (/^(?:no|never mind|do not confirm|don[’']t (?:cancel|confirm)|keep (?:my|the) appointment|cancel (?:the )?(?:change|move|reschedule))$/.test(normalized)) {
        session.pending=null;
        session.held=[];
        session.managementRequest=session.original=null;
        result=response(session,'I left your appointments as they were.');
      } else if (faq || /price|how much|cost/.test(normalized)) result=info(session,faq??'price');
      else if (/hours|when.*open/.test(normalized)) result=info(session,'hours');
      else if(/^(?:show |list |read |what are |when is |what is |show me )?my (?:upcoming |next )?(?:appointments?|bookings?|schedule)$/.test(normalized)){
        result=manage(session,'list');
      } else if(cancellation){
        const direct=/^(?:(?:please|can you|could you|would you|i want to|i need to|i'd like to) )*(?:cancel|delete)(?: (?:my|the|this|a))? (?:schedule|booking|appointment|it)(?:,? please)?$/.test(normalized);
        const dated=/^(?:please )?cancel (?:my |the )?(?:appointment|booking|schedule) (?:on |for )?(?:today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|\d{4}-\d{2}-\d{2})(?: at \d{1,2}(?::[0-5]\d)?\s*(?:am|pm))?$/.test(normalized);
        if(dated&&desired?.day)result=manage(session,'cancel',null,null,desired);
        else if(!direct)result=response(session,'To cancel an appointment, say “cancel my appointment.”');
        else if(session.original)result=confirm(session,propose(session,null,'cancel').pending.id);
        else result=manage(session,'cancel');
      } else if(moving&&!session.original){
        result=manage(session,'move',desired);
      } else if(session.managementRequest&&!desired){
        const request=session.managementRequest;
        const number=/^(?:number |option )?([1-9]|one|two|three|four)$/.exec(normalized)?.[1];
        const index=number?(Number(number)||['','one','two','three','four'].indexOf(number))-1:optionIndex(normalized,Math.min(4,request.mine.length));
        const item=request.mine[index];
        result=item?manage(session,request.action,request.target,item):response(session,'Which appointment? Say first, second, or never mind.');
      } else if(/\b(?:next available|earliest|soonest|next opening)\b/.test(normalized)&&!desired){
        result=nextOpening(session);
      } else if(/\b(?:add|create|book|schedule)\b/.test(normalized)&&desired&&!moving){
        session.original=null;
        result=requestedOptions(session,desired);
      } else if(ordinal!==null){
        result=select(session,spokenOffers[ordinal]);
      } else if(desired){
        result=requestedOptions(session,desired);
      } else if(moving&&session.original){
        result=response(session,'What day and time would you like to move your appointment to?');
      } else if (!provider?.enabled) {
        result=response(session,'Try a date and time, or say “next available appointment.”',{manual:true});
      } else {
        session.interpreting=true;
        const call=await provider.interpret(text,{today:schedule.today(),timeZone:schedule.business.timeZone,
          services:schedule.business.services.map(({id,name})=>({id,name})),staff:schedule.business.staff.map(({id,name})=>({id,name})),
          serviceId:session.serviceId,original:session.original ? {serviceId:session.original.serviceId} : null,
          faqQuestions:Object.keys(schedule.business.faqs),slots:[...session.offers.values()].slice(0,12).map(({id,time,staff,day})=>({id,time,staff,day}))},signal);
        if (stale()) return null;
        const args=call?.args;
        if (args && typeof args==='object' && !Array.isArray(args)) {
          if (call.name==='find_slots') {
            result=requestedOptions(session,{day:args.day,after:args.after,before:args.before,at:args.at,staffId:args.staffId,serviceId:args.serviceId});
          }
          if (call.name==='business_info') result=info(session,args.topic);
          if (call.name==='request_action') {
            if (args.action==='select') result=select(session,args.slotId);
            if (args.action==='cancel') result=session.original?propose(session,null,'cancel'):manage(session,'list');
            if (args.action==='manage') result=manage(session,'list');
          }
        }
        result ??=response(session,'Choose a service and time, or ask a business question.');
        if(provider.phrase)result.reply=provider.phrase(result.reply,call?.opener);
      }
      return {...result,transcript:text};
    } catch(error) {
      if (stale()) return null;
      return response(session,error.message+' You can still ask for the next opening.',{manual:true,
        transcript:secretPattern.test(text)?undefined:text});
    } finally {
      if (session.sequence===version) session.interpreting=false;
    }
  }
  return {command};
}

