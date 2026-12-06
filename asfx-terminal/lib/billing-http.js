import {billingConfig,makeGateway,authenticWebhook,packs,journalCost,BillingError} from './billing-gateway.js';
import {openLedger,publicOrder,receiptText,journalCsv} from './billing-ledger.js';

async function rawBody(req,limit=131072){const chunks=[];let n=0;for await(const c of req){n+=c.length;if(n>limit)throw new BillingError(413,'Request too large.');chunks.push(c);}return Buffer.concat(chunks);}
function parse(raw){try{const d=JSON.parse(raw.toString('utf8'));if(!d||typeof d!=='object'||Array.isArray(d))throw new Error();return d;}catch{throw new BillingError(400,'Expected a JSON object.');}}
const json=(res,code,data)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));};
const file=(res,type,name,text)=>{res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Content-Disposition':`attachment; filename="${name}"`,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(text);};
const notFound=()=>{throw new BillingError(404,'Not found.');};
export function makeBillingHandler({ledgerPath,getUser,getTrades,env=process.env,fetcher=fetch}){
  const cfg=billingConfig(env),gateway=makeGateway(cfg,fetcher);let ledger;
  const book=()=>ledger??=openLedger(ledgerPath);
  async function verify(o){if(o.status!=='pending')return o;const v=await gateway.verify(o);return book().settle(o.ref,cfg.mode,v.status,v.providerId);}
  return async (req,res,url)=>{
    try{
      const path=url.pathname.replace(/^\/api\/billing/,'');
      if(req.method==='GET'&&path==='/catalog')return json(res,200,{mode:cfg.mode,ready:cfg.ready,reason:cfg.reason,live:false,packs,journalCost});
      if(!cfg.ready)throw new BillingError(503,cfg.reason);
      if(req.method==='POST'&&path==='/webhooks/paystack'){
        if(cfg.mode!=='paystack-test')return notFound();
        const raw=await rawBody(req);if(!authenticWebhook(raw,req.headers,cfg))throw new BillingError(401,'Signature not accepted.');
        const event=parse(raw);if(event.event==='charge.success'){
          const o=book().find(event.data?.reference);
          if(o?.mode==='paystack-test'&&o.status==='pending'){
            const updated=await verify(o);if(updated.status==='pending')throw new BillingError(503,'Awaiting provider confirmation.');
          }
        }
        return json(res,200,{received:true});
      }
      const user=getUser(req);if(!user)throw new BillingError(401,'Sign in to open your private test wallet.');
      if(req.method==='GET'&&path==='/wallet')return json(res,200,book().wallet(user.id,cfg.mode));
      if(req.method==='POST'&&path==='/orders'){
        const b=parse(await rawBody(req,16384));
        // Only SKU and idempotency token are accepted. Server sets prices and credit quantities.
        if(Object.keys(b).some(k=>!['sku','clientKey'].includes(k)))throw new BillingError(400,'Only a pack and request key are accepted.');
        let {created,order}=book().create(user,cfg.mode,b.sku,b.clientKey);
        let note;
        if(created&&cfg.mode==='paystack-test'){
          try{const url=await gateway.initialize(order,user.email);order=book().attachUrl(order.ref,url);}catch(e){note='Test checkout was not confirmed. Check the order reference in the test dashboard before retrying.';}
        }
        return json(res,created?201:200,{order:publicOrder(order),note});
      }
      const m=path.match(/^\/orders\/(ASFX-[a-f0-9-]{36})\/(simulate|verify|receipt)$/);
      if(m){const o=book().owned(m[1],user.id,cfg.mode);
        if(req.method==='GET'&&m[2]==='receipt')return file(res,'text/plain',o.ref+'-TEST.txt',receiptText(o));
        if(req.method==='POST'&&m[2]==='simulate'&&cfg.mode==='demo'){
          const {outcome}=parse(await rawBody(req,1024));
          if(!['paid','declined','cancelled'].includes(outcome))throw new BillingError(400,'Choose a supported demo outcome.');
          return json(res,200,{order:publicOrder(book().settle(o.ref,'demo',outcome))});
        }
        if(req.method==='POST'&&m[2]==='verify'&&cfg.mode==='paystack-test')return json(res,200,{order:publicOrder(await verify(o))});
        return notFound();
      }
      if(req.method==='POST'&&path==='/journal-pass'){const granted=book().unlockJournal(user.id,cfg.mode);return json(res,200,{granted});}
      if(req.method==='GET'&&path==='/journal.csv'){
        if(!book().wallet(user.id,cfg.mode).journalPass)throw new BillingError(403,'Unlock the journal export pass first.');
        return file(res,'text/csv','ASFX-journal.csv',journalCsv(getTrades(user.id)));
      }
      return notFound();
    }catch(e){return json(res,e instanceof BillingError?e.status:503,{error:e instanceof BillingError?e.message:'Billing storage is unavailable. No success has been confirmed; check order history before retrying.'});}
  };
}
