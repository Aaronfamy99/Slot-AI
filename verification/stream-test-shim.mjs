const original=globalThis.fetch;
globalThis.fetch=async(url,options)=>{
  if(!String(url).startsWith('https://generativelanguage.googleapis.com/'))return original(url,options);
  const body=JSON.parse(options.body);
  if(!String(url).includes(':streamGenerateContent?alt=sse')||
    body.contents.some(c=>c.parts.some(p=>Object.keys(p).join()!=='text')))throw Error('Non-text Gemini request');
  console.log('verified Gemini text-only request');
  const text=body.contents[0].parts[0].text;
  const packet=part=>'data: '+JSON.stringify({candidates:[{content:{parts:[part]}}]})+'\n\n';
  if(text==='Reply with OK.')return new Response(packet({text:'OK'}));
  if(body.tools){
    await new Promise(resolve=>setTimeout(resolve,400));
    const r=JSON.parse(text);
    if(r.context.timeZone!=='America/New_York')throw Error('Wrong owner timezone');
    if(r.caller.includes('name'))return new Response(packet({functionCall:{name:'business_info',args:{topic:'name'}}}));
    const day=new Date(r.context.today+'T12:00Z'),sat=r.caller.includes('Saturday');
    day.setUTCDate(day.getUTCDate()+((sat?6:5)-day.getUTCDay()+7)%7);
    return new Response(packet({functionCall:{name:'find_slots',args:{day:day.toISOString().slice(0,10),...(sat?{before:720}:{after:1020})}}}));
  }
  const encoder=new TextEncoder();
  const cut=text.includes(', ')?text.indexOf(', ')+2:text.length;
  return new Response(new ReadableStream({async start(s){
    s.enqueue(encoder.encode(packet({text:text.slice(0,cut)})));
    await new Promise(r=>setTimeout(r,350));
    if(cut<text.length)s.enqueue(encoder.encode(packet({text:text.slice(cut)})));
    s.close();
  }}));
};

