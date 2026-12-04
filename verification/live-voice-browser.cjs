const {chromium}=require(process.env.QA_PLAYWRIGHT||'playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
(async()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'ss-voice-fixture-'));
  let browser;
  try {
    const clip=fs.readFileSync(process.argv[2]);
    let offset=12, length;
    while(offset+8<=clip.length){
      length=clip.readUInt32LE(offset+4);
      if(clip.toString('ascii',offset,offset+4)==='data')break;
      offset+=8+length+(length%2);
    }
    const speech=Buffer.from(clip.subarray(offset+8,offset+8+length));
    const gain=Number(process.env.QA_GAIN??1);
    for(let i=0;i<speech.length;i+=2)speech.writeInt16LE(Math.round(speech.readInt16LE(i)*gain),i);
    const wav=Buffer.alloc(44+32000*48+speech.length);
    for(const [i,s] of [[0,'RIFF'],[8,'WAVE'],[12,'fmt '],[36,'data']])wav.write(s,i);
    for(const [i,n] of [[4,wav.length-8],[16,16],[24,16000],[28,32000],[40,wav.length-44]])wav.writeUInt32LE(n,i);
    for(const [i,n] of [[20,1],[22,1],[32,2],[34,16]])wav.writeUInt16LE(n,i);
    speech.copy(wav,44+32000*9);
    const file=path.join(temp,'voice.wav');fs.writeFileSync(file,wav);
    browser=await chromium.launch({executablePath:process.env.QA_CHROME,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-audio-capture='+file]});
    const page=await browser.newPage(), calls=[];
    await page.addInitScript(()=>{
      window.spoken=[];
      const real= speechSynthesis.speak.bind(speechSynthesis);
      speechSynthesis.speak=utterance=>{
        spoken.push({invoked:true});
        utterance.addEventListener('start',()=>spoken.push({started:true}));
        utterance.addEventListener('end',()=>spoken.push({ended:true}));
        utterance.addEventListener('error',event=>spoken.push({error:event.error}));
        real(utterance);
      };
    });
    page.on('response',async r=>{
      if(!r.url().includes('/api/'))return;
      const url=new URL(r.url());
      if(url.pathname==='/api/desk'){
        const {op,voice}=r.request().postDataJSON();
        if(!voice)return;
        calls.push(op);
      }
      if(url.pathname==='/api/voice/read')calls.push('read');
      if(!r.ok()){const value=await r.json().catch(()=>null);console.log(url.pathname,r.status,value?.error||'');}
    });
    await page.goto((process.env.QA_ORIGIN||'http://127.0.0.1:4186')+'/index.html');
    await page.locator('#mode').selectOption('freemodel');
    await page.getByRole('button',{name:'Start voice call'}).click();
    try{
      await page.waitForFunction(()=>document.querySelector('#latest')?.textContent.includes('Available'),{},{timeout:55000});
      await page.waitForFunction(()=>window.spoken.length>1,{},{timeout:8000}).catch(()=>{});
      assert.match(await page.locator('#date').innerText(),/Friday/);
      assert.deepEqual(calls,['text']);
      assert(await page.evaluate(()=>window.spoken.some(event=>event.started)));
      await page.getByRole('heading',{name:'Listening'}).waitFor({timeout:25000});
      assert(await page.evaluate(()=>window.spoken.filter(e=>e.invoked).length===
        window.spoken.filter(e=>e.ended).length));
      console.log({matchedTranscript:/haircut.*Friday/i.test(await page.locator('#latest').innerText()),
        slotReturned:true,events:await page.evaluate(()=>window.spoken),voiceRequests:calls});
    }catch(error){
      console.log({status:await page.locator('#status').innerText(),detail:await page.locator('#sub').innerText(),
        latest:await page.locator('#latest').innerText(),partialLength:(await page.locator('#partial').innerText()).length,
        voiceRequests:calls,playback:await page.evaluate(()=>window.spoken)});
      throw error;
    }
    await page.getByRole('button',{name:'End call'}).click();
  }finally{await browser?.close();fs.rmSync(temp,{recursive:true,force:true});}
})().catch(error=>{console.error(error.message);process.exitCode=1;});

