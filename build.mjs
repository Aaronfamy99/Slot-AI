import {copyFile,mkdir,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';

const sources=['server.mjs','business-config.mjs','stream-stt.mjs','stream-client.js','starter-business.json','schedule.mjs','desk.mjs','booking-language.mjs','gemini.mjs','freemodel.mjs','local.mjs','store.js','app.js','audio.js','capture-worklet.js','index.html','index1.html','landing.js','style.css','favicon.ico','package.json','package-lock.json'];
for(const file of sources.filter(file=>/\.m?js$/.test(file))) {
  execFileSync(process.execPath,['--check',file],{stdio:'inherit'});
}
await mkdir('dist',{recursive:true});
await Promise.all(sources.map(file=>copyFile(file,'dist/'+file)));
await copyFile('business.json','dist/business.json').catch(async error=>{
  if(error.code!=='ENOENT')throw error;
  await rm('dist/business.json',{force:true});
});
console.log('Built dist/. Start with node --env-file-if-exists=.env dist/server.mjs');

