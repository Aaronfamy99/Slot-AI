import {readFile} from 'node:fs/promises';

const starterPath=new URL('./starter-business.json',import.meta.url);
const ownerPath=new URL('./business.json',import.meta.url);

async function readConfig(path) {
  return JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,''));
}
function legacyPlaceholder(config) {
  return config?.name==='' && config.timeZone==='' &&
    Array.isArray(config.services) && !config.services.length &&
    config.hours && !Object.keys(config.hours).length &&
    Array.isArray(config.staff) && !config.staff.length &&
    config.faqs && !Object.keys(config.faqs).length &&
    config.slotMinutes===15 && Object.keys(config).length===7;
}
export async function loadBusiness(override) {
  let config;
  try {
    config=await readConfig(override||ownerPath);
  }catch(error){
    if(!override&&error.code==='ENOENT')return {config:await readConfig(starterPath),starter:true};
    return {config:{},error:error instanceof SyntaxError?'Business configuration contains invalid JSON.':
      'Business configuration could not be read. Check the business.json path or SLOTSWITCH_CONFIG.'};
  }
  if(!override&&legacyPlaceholder(config))return {config:await readConfig(starterPath),starter:true};
  if(!config||typeof config!=='object'||Array.isArray(config))
    return {config:{},error:'Business configuration must be a JSON object.'};
  return {config,starter:false};
}

