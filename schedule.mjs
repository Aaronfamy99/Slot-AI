export const days = ['sun','mon','tue','wed','thu','fri','sat'];
export function shift(day, amount) {
  const date = new Date(day+'T12:00Z');
  date.setUTCDate(date.getUTCDate()+amount);
  return date.toISOString().slice(0,10);
}
export function validDay(day) {
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)
    && Number.isFinite(Date.parse(day)) && shift(day,0) === day;
}
const minute = value => {
  if (value === '24:00') return 1440;
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return NaN;
  return Number(value.slice(0,2))*60+Number(value.slice(3));
};
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const named = value => typeof value === 'string' && value.trim().length > 0;
const rangesValid = hours => plain(hours) && Object.entries(hours).every(([day, ranges]) =>
  days.includes(day) && Array.isArray(ranges) && ranges.every(range =>
    Array.isArray(range) && range.length === 2 && minute(range[0]) < minute(range[1])));
const idsValid = entries => Array.isArray(entries) && entries.every(item => item &&
  typeof item.id === 'string' && /^[a-z0-9_-]+$/i.test(item.id) && named(item.name)) &&
  new Set(entries.map(item=>item.id)).size === entries.length;

export function createSchedule(config, store, clock=Date.now) {
  const missing = [];
  if (!named(config.name)) missing.push('name');
  let format;
  try {
    if (!named(config.timeZone)) throw Error();
    format = new Intl.DateTimeFormat('en-CA', {timeZone:config.timeZone, year:'numeric',
      month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
  } catch { missing.push('timeZone (IANA time zone)'); }
  if (!idsValid(config.services) || !config.services.length || !config.services.every(s =>
    Number.isInteger(s.durationMinutes) && s.durationMinutes > 0 && s.durationMinutes <= 1440 &&
    (s.price === undefined || named(s.price)))) missing.push('services (unique IDs, names, durations and optional price text)');
  if (!rangesValid(config.hours) || !Object.values(config.hours).some(ranges=>ranges.length))
    missing.push('hours (weekday keys and at least one opening interval)');
  if (config.staff !== undefined && (!idsValid(config.staff) || !config.staff.every(s =>
    (!s.hours || rangesValid(s.hours)) && (!s.services || (Array.isArray(s.services) &&
      s.services.every(id=>config.services?.some?.(service=>service?.id===id)))))))
    missing.push('staff (unique IDs, names, optional hours and service IDs)');
  if (config.faqs !== undefined && (!plain(config.faqs) || !Object.values(config.faqs).every(named))) missing.push('faqs (question and answer text)');
  const step = config.slotMinutes ?? 15;
  if (!Number.isInteger(step) || step < 5 || step > 120) missing.push('slotMinutes (5–120)');
  const configured = !missing.length;
  const partsAt = timestamp => {
    const p = Object.fromEntries(format.formatToParts(timestamp).map(p=>[p.type,p.value]));
    return {day:p.year+'-'+p.month+'-'+p.day, minute:Number(p.hour)*60+Number(p.minute)};
  };
  const today = () => format ? partsAt(clock()).day : new Date(clock()).toISOString().slice(0,10);
  const serviceList = configured ? config.services : [];
  const service = id => serviceList.find(item=>item.id===id);
  const staff = configured && config.staff?.length ? config.staff : [{id:'business'}];
  const daysCache = new Map();

  function startsAt(day, minutes) {
    // Build a wall-clock index so gaps and repeated times follow the business time zone.
    if (!daysCache.has(day)) {
      if (daysCache.size >= 14) daysCache.delete(daysCache.keys().next().value);
      const times = new Map();
      const midnight = Date.parse(day+'T00:00Z');
      // Offsets can change across daylight-saving transitions.
      const offsets = new Set();
      for (const hours of [-24,0,24,48]) {
        const stamp = midnight+hours*3600000;
        const p = partsAt(stamp);
        offsets.add(Date.parse(p.day+'T00:00Z')+p.minute*60000-stamp);
      }
      for (let min=0;min<1440;min++) {
        const stamps = [...offsets].map(offset=>midnight+min*60000-offset).filter(stamp=>{
          const p=partsAt(stamp);
          return p.day===day && p.minute===min;
        }).sort((a,b)=>a-b);
        if (stamps.length) times.set(min,stamps);
      }
      daysCache.set(day,times);
    }
    return daysCache.get(day).get(minutes) ?? [];
  }

  function slots({day, serviceId, after=0, staffId, except, ignoreBookings=false}={}) {
    const selected = service(serviceId);
    const current = today();
    if (!selected || !validDay(day) || day < current || day > shift(current,365) ||
        !Number.isInteger(after) || after < 0 || after >= 1440) return [];
    const weekday = days[new Date(day+'T12:00Z').getUTCDay()];
    const result = [];
    for (const member of staff) {
      if ((staffId && member.id!==staffId) || (member.services && !member.services.includes(serviceId))) continue;
      for (const [open,close] of config.hours[weekday] ?? []) {
        for (const [staffOpen,staffClose] of member.hours ? member.hours[weekday] ?? [] : [[open,close]]) {
          const startAt = Math.max(minute(open),minute(staffOpen));
          const closeAt = Math.min(minute(close),minute(staffClose));
          for (let min=startAt;min+selected.durationMinutes<=closeAt;min+=step) {
            if (min<after) continue;
            for (const start of startsAt(day,min)) {
              const end=start+selected.durationMinutes*60000;
              if (start <= clock() || (!ignoreBookings && store.occupied({staffId:member.id,start,end},except))) continue;
              // Keep each service inside a continuous local opening interval.
              const endWall=partsAt(end);
              if (!(endWall.day===day && endWall.minute===min+selected.durationMinutes) &&
                  !(closeAt===1440 && min+selected.durationMinutes===1440 &&
                    endWall.day===shift(day,1) && endWall.minute===0)) continue;
              result.push({id:serviceId+'/'+member.id+'/'+start,day,min,start,end,serviceId,
                service:selected.name,staffId:member.id,staff:member.name ?? '',
                time:new Intl.DateTimeFormat('en-US',{timeZone:config.timeZone,timeStyle:'short'}).format(start)});
            }
          }
        }
      }
    }
    return [...new Map(result.map(slot=>[slot.id,slot])).values()].sort((a,b)=>a.start-b.start || a.staffId.localeCompare(b.staffId));
  }
  return {slots,today,now:clock,service,configured,missing,
    business:{name:named(config.name)?config.name:'',timeZone:format?config.timeZone:'',
      services:serviceList,hours:configured?config.hours:{},staff:configured?config.staff??[]:[],
      faqs:plain(config.faqs)?config.faqs:{}}};
}

