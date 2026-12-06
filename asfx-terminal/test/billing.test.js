import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createServer} from 'node:http';import {createHmac} from 'node:crypto';
import {billingConfig,makeGateway,authenticWebhook,emailDigest,checkoutUrl} from '../lib/billing-gateway.js';
import {openLedger,journalCsv} from '../lib/billing-ledger.js';
import {makeBillingHandler} from '../lib/billing-http.js';
const env={BILLING_MODE:'paystack-test',PAYSTACK_TEST_SECRET_KEY:'sk_test_offline_fixture',PAYSTACK_TEST_WEBHOOK_SECRET:'whsec_offline_fixture',PUBLIC_BASE_URL:'https://staging.example'};
const alice={id:'user-a',email:'test-a@example.invalid'},bob={id:'user-b',email:'test-b@example.invalid'};
const hash=(secret,msg)=>createHmac('sha512',secret).update(msg).digest('hex');
const json=d=>new Response(JSON.stringify(d),{status:200,headers:{'Content-Type':'application/json'}});
function pathFor(t){const dir=mkdtempSync(join(tmpdir(),'asfx-billing-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return join(dir,'ledger.json');}
async function fixture(t,config={},fetcher=async()=>{throw new Error('No external network in tests');}){
  const path=pathFor(t);const handler=makeBillingHandler({ledgerPath:path,env:config,fetcher,getUser:req=>({'Bearer a':alice,'Bearer b':bob})[req.headers.authorization],getTrades:id=>[{symbol:id==='user-a'?'XAUUSD':'USDJPY',entry:100,pnlR:2}]});
  const s=createServer((req,res)=>handler(req,res,new URL(req.url,'http://asfx.test')));await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>{s.closeAllConnections();return new Promise(r=>s.close(r));});
  const url=`http://127.0.0.1:${s.address().port}/api/billing`;
  async function req(route,body,user='a',headers={}){const r=await fetch(url+route,{method:body===undefined?'GET':'POST',headers:{...(user?{Authorization:'Bearer '+user}:{}),'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:r.headers.get('content-type')?.includes('application/json')?await r.json():await r.text()};}
  return {req,path};
}
const pack=(key='example-client-key-01')=>({sku:'field-25',clientKey:key});
test('demo requires no key; unknown mode, live key and insecure return origins disable hosted checkout',()=>{
  assert.equal(billingConfig({}).mode,'demo');assert.equal(billingConfig(env).mode,'paystack-test');
  for(const cfg of [{BILLING_MODE:'live'},{...env,PAYSTACK_TEST_SECRET_KEY:'sk_live_not-a-real-key'},{...env,PUBLIC_BASE_URL:'http://staging.example'},{...env,PUBLIC_BASE_URL:'https://staging.example/other'}])assert.equal(billingConfig(cfg).ready,false);
  assert.throws(()=>checkoutUrl('https://example.com/checkout'));
});
test('wallet is private; catalogue pricing is set by the server; creation retries reuse one order',async t=>{
  const {req}=await fixture(t);assert.equal((await req('/catalog',undefined,null)).data.live,false);assert.equal((await req('/wallet',undefined,null)).status,401);
  assert.equal((await req('/orders',{...pack(),amount:1})).status,400);
  const a=await req('/orders',pack()),b=await req('/orders',pack());assert.equal(a.status,201);assert.equal(b.status,200);assert.equal(a.data.order.ref,b.data.order.ref);assert.equal(a.data.order.amount,2900);assert.equal((await req('/wallet')).data.orderCount,1);
  assert.equal((await req('/orders/'+a.data.order.ref+'/simulate',{outcome:'paid'},'b')).status,404);
});
test('demo purchase and export pass are idempotent and durable; receipts and CSV belong to the account',async t=>{
  const {req,path}=await fixture(t);assert.equal((await req('/journal-pass',{})).status,409);assert.equal((await req('/journal.csv')).status,403);
  const ref=(await req('/orders',pack())).data.order.ref;const route='/orders/'+ref;await Promise.all([req(route+'/simulate',{outcome:'paid'}),req(route+'/simulate',{outcome:'paid'})]);assert.equal((await req('/wallet')).data.balance,25);
  assert.match((await req(route+'/receipt')).data,/Not a tax invoice/);assert.equal((await req(route+'/receipt',undefined,'b')).status,404);
  await Promise.all([req('/journal-pass',{}),req('/journal-pass',{})]);assert.equal(openLedger(path).wallet(alice.id,'demo').balance,20);assert.equal(openLedger(path).wallet(alice.id,'paystack-test').balance,0);
  assert.match((await req('/journal.csv')).data,/XAUUSD/);assert.equal((await req('/wallet',undefined,'b')).data.orders.length,0);assert.equal((await req('/journal.csv',undefined,'b')).status,403);
});
test('decline and cancellation never add credits and cannot be flipped by a later demo success',async t=>{const {req}=await fixture(t);for(const outcome of ['declined','cancelled']){const ref=(await req('/orders',pack('unique-test-'+outcome))).data.order.ref;const base='/orders/'+ref;await req(base+'/simulate',{outcome});assert.equal((await req(base+'/simulate',{outcome:'paid'})).status,409);assert.equal((await req(base+'/receipt')).status,409);}assert.equal((await req('/wallet')).data.balance,0);});
test('test redirect, server verification and repeated signed webhooks fulfill one time, without provider credentials leaving the backend',async t=>{
  let init,verified=0;const fetcher=async(url,opts)=>{assert.equal(opts.headers.Authorization,'Bearer '+env.PAYSTACK_TEST_SECRET_KEY);if(url.endsWith('/initialize')){init=JSON.parse(opts.body);return json({status:true,data:{authorization_url:'https://checkout.paystack.com/offline',reference:init.reference}});}verified++;return json({status:true,data:{id:7001,domain:'test',reference:init.reference,currency:'ZAR',amount:2900,customer:{email:alice.email},status:'success'}});};
  const {req}=await fixture(t,env,fetcher);const order=(await req('/orders',pack())).data.order;assert.equal(init.currency,'ZAR');assert.equal(init.callback_url,'https://staging.example/billing');assert.equal(order.checkoutUrl,'https://checkout.paystack.com/offline');assert.equal((await req('/orders/'+order.ref+'/simulate',{outcome:'paid'})).status,404);
  const e={event:'charge.success',data:{reference:order.ref}},stamp=Math.floor(Date.now()/1000),signature=hash(env.PAYSTACK_TEST_WEBHOOK_SECRET,stamp+'.'+JSON.stringify(e));const headers={'paystack-signature':`t=${stamp},v1=whk_example:${signature}`};
  assert.equal((await req('/webhooks/paystack',e,null)).status,401);assert.equal((await req('/wallet')).data.balance,0);
  await Promise.all([req('/webhooks/paystack',e,null,headers),req('/orders/'+order.ref+'/verify',{})]);assert.equal((await req('/webhooks/paystack',e,null,headers)).status,200);assert.ok(verified>=1);const w=(await req('/wallet')).data;assert.equal(w.balance,25);assert.equal(w.entries.length,1);assert.ok(!JSON.stringify(w).includes('sk_test_'));
});
test('provider success must match stored mode, amount, currency, order, customer and transaction ID',async()=>{
  const cfg=billingConfig(env),order={ref:'ASFX-sample',emailHash:emailDigest(alice.email),amount:2900,currency:'ZAR'};const good={reference:order.ref,domain:'test',currency:'ZAR',amount:2900,customer:{email:alice.email},status:'success',id:456};
  for(const patch of [{domain:'live'},{currency:'USD'},{amount:2901},{reference:'other'},{customer:{email:bob.email}},{id:null}]){const g=makeGateway(cfg,async()=>json({status:true,data:{...good,...patch}}));await assert.rejects(g.verify(order));}
  const pending=makeGateway(cfg,async()=>json({status:true,data:{...good,status:'processing'}}));assert.equal((await pending.verify(order)).status,'pending');
});
test('webhook signing respects timestamp tolerance, raw bytes and the selected signature scheme',()=>{const raw=Buffer.from('{"event": "ping"}'),cfg=billingConfig(env);const legacy={'x-paystack-signature':hash(cfg.key,raw)},modern={'paystack-signature':'t=100,v1=whk_rotate:'+hash(cfg.webhook,'100.'+raw.toString())};assert.equal(authenticWebhook(raw,modern,cfg,100),true);assert.equal(authenticWebhook(raw,modern,cfg,410),false);assert.equal(authenticWebhook(Buffer.from('{}'),modern,cfg,100),false);assert.equal(authenticWebhook(raw,legacy,cfg,100),false);assert.equal(authenticWebhook(raw,legacy,{...cfg,webhook:''},100),true);});
test('unavailable provider never falls back to demo credit; damaged ledger is not silently reset',async t=>{const {req,path}=await fixture(t,env);const {order,note}=(await req('/orders',pack())).data;assert.equal(order.status,'pending');assert.ok(note);assert.equal((await req('/wallet')).data.balance,0);writeFileSync(path,'broken');assert.throws(()=>openLedger(path));assert.match(journalCsv([{notes:'=not-a-formula'}]),/"'=not-a-formula"/);});
