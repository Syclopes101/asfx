// Dedicated paper ledger. Exactly one Node process per store. Atomic replacement commits
// the order and its wallet entry together; real-money use needs a transactional DB.
import {randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync,renameSync,mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {packs,journalCost,emailDigest,BillingError} from './billing-gateway.js';
const now=()=>new Date().toISOString();
const fail=(code,msg)=>{throw new BillingError(code,msg);};
export const publicOrder=o=>({ref:o.ref,sku:o.sku,name:o.name,amount:o.amount,currency:o.currency,credits:o.credits,mode:o.mode,status:o.status,created:o.created,finished:o.finished??null,...(o.url&&o.status==='pending'?{checkoutUrl:o.url}:{})});
export function openLedger(path) {
  let data={version:1,orders:[],entries:[]};
  try {data=JSON.parse(readFileSync(path,'utf8'));if(data?.version!==1||!Array.isArray(data.orders)||!Array.isArray(data.entries))throw new Error('invalid ledger');}
  catch(e){if(e.code!=='ENOENT')throw new Error('Billing ledger unavailable; restore a verified backup.');}
  // Mutate a copy and only publish in memory after persistence succeeds.
  function tx(fn){const next=structuredClone(data),result=fn(next);mkdirSync(dirname(path),{recursive:true});writeFileSync(path+'.tmp',JSON.stringify(next),{mode:0o600});renameSync(path+'.tmp',path);data=next;return result;}
  const find=ref=>data.orders.find(o=>o.ref===ref);
  function owned(ref,userId,mode){const o=find(ref);if(!o||o.userId!==userId||o.mode!==mode)fail(404,'Order not found in this wallet.');return o;}
  const relevant=(d,id,mode)=>d.entries.filter(e=>e.userId===id&&e.mode===mode);
  const balance=entries=>entries.reduce((n,e)=>n+e.delta,0);
  const unlocked=entries=>entries.some(e=>e.kind==='journal-pass');
  return {
    find,owned,
    create(user,mode,sku,clientKey){
      if(!['demo','paystack-test'].includes(mode))fail(503,'Billing is disabled.');
      const p=packs.find(x=>x.sku===sku);if(!p)fail(400,'Choose a listed credit pack.');
      if(typeof clientKey!=='string'||!/^[\w-]{12,80}$/.test(clientKey))fail(400,'A valid checkout request key is required.');
      const existing=data.orders.find(o=>o.userId===user.id&&o.mode===mode&&o.clientKey===clientKey);
      if(existing){if(existing.sku!==sku)fail(409,'Request key already used for another pack.');return {created:false,order:existing};}
      const order={...p,ref:'ASFX-'+randomUUID(),mode,userId:user.id,emailHash:emailDigest(user.email),clientKey,status:'pending',created:now()};
      return tx(d=>{d.orders.push(order);return {created:true,order};});
    },
    attachUrl(ref,url){return tx(d=>{const o=d.orders.find(x=>x.ref===ref);if(o.status==='pending')o.url=url;return o;});},
    settle(ref,mode,status,providerId=null){
      const orig=find(ref);if(!orig||orig.mode!==mode)fail(404,'Unknown order.');
      if(!['paid','cancelled','declined','pending'].includes(status))fail(400,'Unknown order outcome.');
      if(orig.status===status)return orig;
      if(orig.status!=='pending')fail(409,'Order is already final.');
      if(status==='paid'&&mode==='paystack-test'&&(!providerId||data.orders.some(o=>o.mode===mode&&o.providerId===providerId&&o.ref!==ref)))fail(409,'Verified transaction cannot be credited twice.');
      return tx(d=>{const o=d.orders.find(x=>x.ref===ref);o.status=status;o.finished=now();delete o.url;
        if(status==='paid'){if(providerId)o.providerId=providerId;d.entries.push({userId:o.userId,mode,ref,delta:o.credits,kind:'pack',at:o.finished});}
        return o;
      });
    },
    wallet(id,mode){const entries=relevant(data,id,mode);const orders=data.orders.filter(o=>o.userId===id&&o.mode===mode);return {mode,balance:balance(entries),journalPass:unlocked(entries),orderCount:orders.length,orders:orders.slice(-30).reverse().map(publicOrder),entries:entries.slice(-20).reverse().map(({ref,kind,delta,at})=>({ref,kind,delta,at}))};},
    unlockJournal(id,mode){const entries=relevant(data,id,mode);if(unlocked(entries))return false;if(balance(entries)<journalCost)fail(409,`This pass costs ${journalCost} test credits. Choose a credit pack first.`);
      return tx(d=>{d.entries.push({userId:id,mode,ref:'PASS-'+randomUUID(),kind:'journal-pass',delta:-journalCost,at:now()});return true;});},
  };
}
export function receiptText(o){if(o.status!=='paid')fail(409,'A receipt is only available for a completed test order.');return ['ASFX TERMINAL  /  TEST RECEIPT','No money collected. Not a tax invoice.','','Reference: '+o.ref,'Mode: '+o.mode,'Product: '+o.name,'Example total: ZAR '+(o.amount/100).toFixed(2),'Research credits issued: '+o.credits,'Completed (UTC): '+o.finished,'','Credits have no cash value and cannot be transferred or withdrawn.',''].join('\n');}
export function journalCsv(trades){const cell=v=>{if(v==null)return '';let s=String(v);if(typeof v!=='number'&&/^[\s]*[=+@-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};const keys=['createdAt','symbol','direction','entry','stop','exitPrice','pnlR','notes'];return '\uFEFF'+[keys,...trades.map(t=>keys.map(k=>t[k]))].map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';}
