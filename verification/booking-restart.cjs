const {chromium}=require(process.env.QA_PLAYWRIGHT||'playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {once}=require('node:events');

(async()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'slotswitch-restart-'));
  let browser,child;
  try {
    const origin='http://127.0.0.1:4207';
    async function start(){
      child=spawn(process.execPath,['dist/server.mjs'],{env:{...process.env,PORT:'4207',
        SLOTSWITCH_CONFIG:'',SLOTSWITCH_DB_PATH:path.join(temp,'bookings.sqlite'),
        FREEMODEL_API_KEY:'',GEMINI_API_KEY:'',DEEPGRAM_API_KEY:''}});
      await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw Error('Server exited '+code);})]);
    }
    async function stop(){
      const exited=once(child,'exit');
      child.kill();await exited;child=null;
    }
    const count=async()=> (await (await fetch(origin+'/api/config')).json()).total;
    await start();
    assert.equal(await count(),0);
    browser=await chromium.launch({executablePath:process.env.QA_CHROME});
    const page=await browser.newPage();
    const button=name=>page.getByRole('button',{name,exact:true});
    const wait=(sel,value)=>page.waitForFunction(([s,v])=>document.querySelector(s)?.textContent.includes(v),[sel,value]);
    await page.goto(origin);await page.getByRole("link",{name:"Try SlotSwitch",exact:true}).first().click();await page.waitForURL("**/index.html");await page.locator('.slot').first().click();
    const proposedTime=await page.locator('.slot.selected .time').innerText();
    assert.equal(await count(),0);
    await button('Confirm booking').click();await wait('#owned','Booked');
    assert.equal(await count(),1);
    await stop();await start();assert.equal(await count(),1);
    await page.reload();
    const stranger=await browser.newPage();
    await stranger.goto(origin+"/index.html");
    await stranger.getByRole('button',{name:'My appointments'}).click();
    await stranger.waitForFunction(()=>document.querySelector('#feedback').textContent.includes('No upcoming'));
    await stranger.close();
    await button('My appointments').click();await wait('#owned',proposedTime);
    await page.locator('.slot').nth(2).click();
    const movedTime=await page.locator('.slot.selected .time').innerText();
    assert.notEqual(movedTime,proposedTime);
    await button('Confirm move').click();await wait('#owned','Rescheduled');
    await button('My appointments').click();await wait('#owned','Your appointment');await wait('#owned',movedTime);
    await button('Request cancellation').click();assert.equal(await count(),1);
    await button('Confirm cancellation').click();await wait('#owned','Cancelled');
    assert.equal(await count(),0);
    await page.locator('.slot').first().click();
    await button('Confirm booking').click();await wait('#owned','Booked');
    await button('My appointments').click();await wait('#owned','Your appointment');
    await button('New appointment').click();
    await page.locator('#appointment-name').fill('Project review');
    await button('Review appointment').click();
    await wait('#rows','Project review');
    await button('Confirm booking').click();
    await page.waitForFunction(()=>document.querySelector('#owned [role=status]')?.textContent.includes('Booked'));
    assert.equal(await count(),2);
    await button('New appointment').click();
    await page.locator('#next').click();
    await page.locator('.slot').first().click();
    await button('Add another appointment').click();
    await wait('#owned','Awaiting confirmation');
    await page.locator('.slot').nth(4).click();
    assert.equal(await count(),2);
    await button('Confirm all 2 appointments').click();
    await wait('#owned','Booked 2 appointments');
    const downloaded=page.waitForEvent('download');
    await button('Save to calendar').click();
    const file=await downloaded;
    const calendar=fs.readFileSync(await file.path(),'utf8');
    assert.equal(calendar.match(/BEGIN:VEVENT/g).length,2);
    await button('Evening').click();
    assert.match(await page.locator('.slot').first().innerText(),/PM/);
    for(const width of [390,1280]){
      await page.setViewportSize({width,height:820});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    await stop();await start();assert.equal(await count(),4);
    console.log('PASS Chromium clicks: book, restart, isolate browser, restore same booking, reschedule, cancel, create a second booking while managing one, restart');
  }finally{
    await browser?.close();
    if(child){const exited=once(child,'exit');child.kill();await exited;}
    fs.rmSync(temp,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error.message);process.exitCode=1;});

