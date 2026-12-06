// Test gateways only. No live environment, payout, transfer or recurring charge API.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const packs = Object.freeze([
  {sku:'field-25', name:'Field notes', credits:25, amount:2900, currency:'ZAR'},
  {sku:'desk-100', name:'Desk pack', credits:100, amount:9900, currency:'ZAR'},
  {sku:'studio-300', name:'Studio pack', credits:300, amount:24900, currency:'ZAR'},
].map(Object.freeze));
export const journalCost = 5;
export const emailDigest = email => createHash('sha256').update(String(email).trim().toLowerCase()).digest('hex');
export class BillingError extends Error { constructor(status,message){ super(message); this.status=status; } }
export function billingConfig(env = process.env) {
  const mode = env.BILLING_MODE || 'demo';
  if (mode === 'demo') return {mode, ready:true};
  const disabled = reason => ({mode:'disabled', ready:false, reason});
  if (mode === 'disabled') return disabled('Checkout is paused by the operator.');
  if (mode !== 'paystack-test') return disabled('Unsupported billing mode. Live billing is not available in this build.');
  const key=env.PAYSTACK_TEST_SECRET_KEY || '', webhook=env.PAYSTACK_TEST_WEBHOOK_SECRET || '';
  if (!/^sk_test_[A-Za-z0-9_-]+$/.test(key)) return disabled('A Paystack TEST secret key is required. Live keys are not accepted.');
  if (webhook && !/^whsec_\S+$/.test(webhook)) return disabled('Check the test webhook signing secret.');
  try {
    const u=new URL(env.PUBLIC_BASE_URL);
    if (u.protocol!=='https:' || u.username || u.password || u.pathname!=='/' || u.search || u.hash) throw new Error();
    return {mode,ready:true,key,webhook,origin:u.origin};
  } catch { return disabled('Configure a public HTTPS origin (no path) for the test checkout return.'); }
}
export function checkoutUrl(value) {
  try {const u=new URL(value); if(u.origin==='https://checkout.paystack.com' && !u.username && !u.password && u.pathname.length>1) return u.href;}catch{}
  throw new BillingError(502,'The test gateway returned an unexpected checkout destination.');
}
// No provider details or keys are logged, returned in errors or forwarded on redirects.
export function makeGateway(cfg, fetcher=fetch) {
  async function request(path,body) {
    if(cfg.mode!=='paystack-test'||!cfg.ready||!cfg.key.startsWith('sk_test_')) throw new BillingError(503,'Hosted test checkout is not configured.');
    let r,d;try {r=await fetcher('https://api.paystack.co'+path,{method:body?'POST':'GET',redirect:'error',headers:{Authorization:`Bearer ${cfg.key}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(7500)});d=await r.json();}catch{throw new BillingError(503,'The test gateway could not be reached. Check this order’s status before trying again.');}
    if(!r.ok||d?.status!==true||!d.data) throw new BillingError(502,'The test gateway did not confirm the request. Check the test dashboard and order reference.');
    return d.data;
  }
  return {
    async initialize(order,email) {
      const d=await request('/transaction/initialize',{email,amount:order.amount,currency:order.currency,reference:order.ref,callback_url:`${cfg.origin}/billing`,channels:['card']});
      if(d.reference!==order.ref) throw new BillingError(502,'Checkout reference did not match.');
      return checkoutUrl(d.authorization_url);
    },
    async verify(order) {
      const d=await request('/transaction/verify/'+encodeURIComponent(order.ref));
      if (d.domain!=='test'||d.reference!==order.ref||d.currency!==order.currency||d.amount!==order.amount||!d.customer?.email||emailDigest(d.customer.email)!==order.emailHash) throw new BillingError(409,'The verified transaction did not match this test order. No credits issued.');
      if(d.status==='success'){
        if(!Number.isSafeInteger(d.id)||d.id<=0) throw new BillingError(409,'Missing verified transaction ID.');
        return {status:'paid',providerId:String(d.id)};
      }
      // Reversals require a reconciliation workflow; never silently turn them into a credit.
      if(d.status==='reversed') throw new BillingError(409,'Reversal requires operator review in the test dashboard.');
      return {status:d.status==='failed'?'declined':d.status==='abandoned'?'cancelled':'pending'};
    },
  };
}
// With a dedicated signing secret configured, do not downgrade to the legacy header.
export function authenticWebhook(raw,headers,cfg,now=Math.floor(Date.now()/1000)) {
  if(cfg.mode!=='paystack-test'||!cfg.ready||!Buffer.isBuffer(raw))return false;
  const eq=(hex,mac)=>typeof hex==='string' && /^[a-f0-9]{128}$/.test(hex) && timingSafeEqual(mac,Buffer.from(hex,'hex'));
  if(!cfg.webhook) return eq(headers['x-paystack-signature'],createHmac('sha512',cfg.key).update(raw).digest());
  const header=headers['paystack-signature']; if(typeof header!=='string')return false;
  const parts=header.split(',').map(v=>v.trim()),times=parts.filter(v=>v.startsWith('t='));
  if(times.length!==1||!/^t=\d{1,12}$/.test(times[0]))return false;
  const t=times[0].slice(2); if(Math.abs(now-Number(t))>300)return false;
  const mac=createHmac('sha512',cfg.webhook).update(t+'.').update(raw).digest();
  return parts.some(v=>{const m=/^v1=whk_[A-Za-z0-9_-]+:([a-f0-9]{128})$/.exec(v);return !!m&&eq(m[1],mac);});
}
