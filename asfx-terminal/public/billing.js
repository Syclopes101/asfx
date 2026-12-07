// Dedicated billing desk; shares the terminal's session, not its chart refresh loop.
import { apiUrl } from './api-client.js';
const $=s=>document.querySelector(s), el=id=>document.getElementById(id);
const html=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>new Intl.NumberFormat('en-ZA',{style:'currency',currency:'ZAR',minimumFractionDigits:0,maximumFractionDigits:2}).format(n/100);
const displayTime=t=>new Date(t).toISOString().slice(0,16).replace('T',' ')+' UTC';
function readToken(){try{return localStorage.getItem('asfx_token')||'';}catch{return '';}}
let token=readToken(),user=null,catalog=null,wallet=null,review=null,nextAction=null,epoch=0,walletLoad=0,busy=false;
let callback=new URLSearchParams(location.search).get('reference');if(!/^ASFX-[a-f0-9-]{36}$/.test(callback||''))callback=null;
function saveToken(t){token=t;epoch++;try{if(t)localStorage.setItem('asfx_token',t);else localStorage.removeItem('asfx_token');}catch{}}
function message(id,text='',error=false){const n=el(id);n.textContent=text;n.classList.toggle('error',error);if(id==='notice')n.hidden=!text;}
async function request(path,body=undefined,download=false){
  const r=await fetch(apiUrl(path),{method:body===undefined?'GET':'POST',cache:'no-store',headers:{...(body!==undefined?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  if(!r.ok){let e={};try{e=await r.json();}catch{}const err=new Error(e.error||`Request failed (${r.status})`);err.status=r.status;throw err;}
  return download?r.blob():r.json();
}
async function saveFile(path,name){const blob=await request(path,undefined,true),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
const orderPath=(ref,action)=>`/api/billing/orders/${encodeURIComponent(ref)}/${action}`;
function renderWallet(){
  el('sessionBtn').textContent=user?'Account':'Sign in';el('balance').textContent=wallet?String(wallet.balance):'—';
  el('walletOwner').textContent=user?user.email:'Sign in to view your balance';el('passBtn').disabled=!catalog?.ready;
  el('passBtn').textContent=wallet?.journalPass?'Download journal CSV':`Unlock for ${catalog?.journalCost??5} credits`;el('passCost').textContent=wallet?.journalPass?'Unlocked':`${catalog?.journalCost??5} credits`;
  el('orderList').innerHTML=!wallet?`<p class="empty">${user?'No wallet data loaded. Use Refresh to try again.':'Sign in to see orders and download test receipts.'}</p>`:wallet.orders.length?wallet.orders.map(o=>`<div class="order-row"><div><strong>${html(o.name)}</strong> · ${html(money(o.amount))}<small>${html(displayTime(o.created))} · ${html(o.ref.slice(-8))}</small></div><div class="order-actions"><span class="order-status ${html(o.status)}">${o.status==='paid'?'Test paid':html(o.status)}</span>${o.status==='paid'?`<button class="quiet" data-receipt="${html(o.ref)}">Receipt ↓</button>`:o.status==='pending'?`<button class="quiet" data-resume="${html(o.ref)}">Review</button>`:''}</div></div>`).join(''):'<p class="empty">No test orders yet. Choose a pack above to start.</p>';
  el('entryList').innerHTML=!wallet?'Sign in to see credits in and out.':wallet.entries.length?wallet.entries.map(e=>`<div class="move-row"><span>${e.kind==='pack'?'Pack credited':'Journal pass unlocked'} · ${html(displayTime(e.at))}</span><b class="mono ${e.delta>0?'pos':''}">${e.delta>0?'+':''}${html(e.delta)}</b></div>`).join(''):'No wallet activity yet.';
}
async function refresh(){const generation=epoch,seq=++walletLoad;if(!user||!catalog?.ready){wallet=null;renderWallet();return;}
  const w=await request('/api/billing/wallet');if(generation!==epoch||seq!==walletLoad)return;wallet=w;renderWallet();}
function openDialog(id){const d=el(id);if(!d.open)d.showModal();}
document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>b.closest('dialog').close()));
function account(after=null){nextAction=after;el('billAuth').hidden=!!user;el('billLogout').hidden=!user;el('authHeading').textContent=user?'Your account':'Desk access';el('authHelp').textContent=user?user.email:'Use your market desk login, or register an account for the demo.';message('authMsg');openDialog('authDialog');if(!user)el('bEmail').focus();}
el('sessionBtn').onclick=()=>account();
el('billAuth').addEventListener('submit',async e=>{e.preventDefault();if(busy)return;busy=true;const reg=e.submitter?.id==='billRegister';message('authMsg','Please wait…');
  try{const r=await request('/api/auth/'+(reg?'register':'login'),{email:el('bEmail').value,password:el('bPass').value});saveToken(r.token);user=r.user;el('bPass').value='';el('authDialog').close();renderWallet();await refresh();const action=nextAction;nextAction=null;if(callback)await handleReturn();else if(action)action();}
  catch(e){if(el('authDialog').open)message('authMsg',e.message,true);else message('notice',e.message,true);}finally{busy=false;}});
el('billLogout').onclick=async()=>{try{await request('/api/auth/logout',{});saveToken('');user=null;wallet=null;review=null;nextAction=null;el('authDialog').close();renderWallet();message('notice','Signed out.');}catch(e){message('authMsg',e.message,true);}};
el('refreshWallet').onclick=async()=>{if(!user)return account();try{await refresh();message('notice','Wallet refreshed.');}catch(e){message('notice',e.message,true);}};
function renderCatalog(){el('modeChip').textContent=catalog.mode==='demo'?'Local simulator · no real charges':catalog.mode==='paystack-test'?'Paystack test checkout · no real charges':'Checkout disabled · no real charges';
  el('packGrid').innerHTML=catalog.packs.map((p,i)=>`<article class="pack"><h3>${html(p.name)}<span class="pack-tag">PACK / 0${i+1}</span></h3><div class="pack-amount">${html(p.credits)} <small>credits</small></div><div class="pack-price">${html(money(p.amount))} · example price</div><button data-sku="${html(p.sku)}" ${catalog.ready?'':'disabled'}>Review pack <span aria-hidden="true">→</span></button></article>`).join('');if(catalog.reason)message('notice',catalog.reason,true);renderWallet();}
function choose(sku){if(!user)return account(()=>choose(sku));const pack=catalog.packs.find(p=>p.sku===sku);if(!pack)return;review={pack,order:null,clientKey:crypto.randomUUID()};showReview();}
el('packGrid').addEventListener('click',e=>{const b=e.target.closest('[data-sku]');if(b)choose(b.dataset.sku);});
function showReview(note=''){
  const o=review.order,p=review.pack,mode=catalog.mode;const done=o&&o.status!=='pending';
  el('reviewTitle').textContent=!o?'Review your order':done?(o.status==='paid'?'Test credits issued':`Order ${o.status}`):mode==='demo'?'Simulate checkout':'Hosted test checkout';
  const details=`<dl class="review-dl"><dt>Credit pack</dt><dd>${html(p.name)}</dd><dt>Research credits</dt><dd>${html(p.credits)}</dd><dt>Example total</dt><dd>${html(money(p.amount))} ZAR</dd><dt>Real amount charged</dt><dd>R0</dd></dl>`;
  let actions='';
  if(!o) actions=`<p class="small">${mode==='demo'?'The simulator does not contact a payment provider or ask for card details.':'Continuing creates a Paystack test checkout using your account email, pack price and order reference. Use test details only.'}</p><button class="primary" data-act="create">Create test order</button>`;
  else if(done)actions=o.status==='paid'?'<p class="small">Your wallet has been credited. This test receipt is not a tax invoice.</p><button class="primary" data-act="receipt">Download test receipt</button>':'<p class="small">No credits were issued. You can choose another pack if you want to try again.</p><button data-act="close">Close</button>';
  else if(mode==='demo')actions='<button class="primary" data-act="paid">Simulate success</button><details class="qa"><summary>Other test outcomes</summary><button data-act="declined">Simulate decline</button><button data-act="cancelled">Cancel order</button></details>';
  else{let url=null;try{const u=new URL(o.checkoutUrl);if(u.origin==='https://checkout.paystack.com'&&!u.username&&!u.password)url=u.href;}catch{}actions=(url?`<a class="primary" href="${html(url)}" target="_blank" rel="noopener noreferrer">Open Paystack test checkout ↗</a>`:'<p class="small">No hosted link is available. Check the test dashboard for this reference.</p>')+'<p class="small">After returning, ASFX verifies the transaction on the server. Closing the checkout never adds credits.</p><button data-act="verify">Check gateway status</button>';}
  el('reviewBody').innerHTML=details+(o?`<p class="ref">Order ${html(o.ref)}</p>`:'')+actions;message('orderMsg',note);openDialog('orderDialog');
}
async function orderAction(act){if(act==='close'){el('orderDialog').close();return;}if(busy)return;busy=true;const current=review;const buttons=[...el('reviewBody').querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);message('orderMsg','Please wait…');
  try{if(act==='receipt'){await saveFile(orderPath(current.order.ref,'receipt'),current.order.ref+'-TEST.txt');message('orderMsg','Test receipt downloaded.');return;}
    let r;if(act==='create'){r=await request('/api/billing/orders',{sku:current.pack.sku,clientKey:current.clientKey});}
    else if(act==='verify'){r=await request(orderPath(current.order.ref,'verify'),{});}
    else if(['paid','cancelled','declined'].includes(act)){r=await request(orderPath(current.order.ref,'simulate'),{outcome:act});}else return;
    current.order=r.order;if(review===current&&el('orderDialog').open)showReview(r.note||'');await refresh();
  }catch(e){message('orderMsg',e.message,true);}finally{buttons.forEach(b=>b.disabled=false);busy=false;}}
el('reviewBody').addEventListener('click',e=>{const b=e.target.closest('[data-act]');if(b)orderAction(b.dataset.act);});
el('orderList').addEventListener('click',async e=>{const r=e.target.closest('[data-resume]'),b=e.target.closest('[data-receipt]');if(r){const o=wallet?.orders.find(x=>x.ref===r.dataset.resume);if(o){review={order:o,pack:o};showReview();}}if(b){try{await saveFile(orderPath(b.dataset.receipt,'receipt'),b.dataset.receipt+'-TEST.txt');message('notice','Test receipt downloaded.');}catch(e){message('notice',e.message,true);}}});
async function passAction(){if(!user)return account(passAction);try{await refresh();if(wallet.journalPass){await saveFile('/api/billing/journal.csv','ASFX-journal.csv');message('notice','Journal CSV downloaded.');return;}el('unlockExplain').textContent=`Spend ${catalog.journalCost} of your ${wallet.balance} test credits to enable CSV downloads in this wallet. No cash payment.`;el('confirmPass').disabled=wallet.balance<catalog.journalCost;message('unlockMsg',el('confirmPass').disabled?'Not enough test credits. Try a pack first.':'');openDialog('passDialog');}catch(e){message('notice',e.message,true);}}
el('passBtn').onclick=passAction;
el('confirmPass').onclick=async()=>{el('confirmPass').disabled=true;try{await request('/api/billing/journal-pass',{});el('passDialog').close();await refresh();message('notice','Export unlocked. Select Download journal CSV whenever you need it.');}catch(e){message('unlockMsg',e.message,true);}finally{el('confirmPass').disabled=false;}};
async function handleReturn(){if(!callback||catalog.mode!=='paystack-test')return;if(!user){message('notice','Sign in to the account that started this test checkout to verify the return.');return;}
  try{const {order}=await request(orderPath(callback,'verify'),{});await refresh();review={order,pack:order};showReview('Gateway status checked by the server.');history.replaceState(null,'','/billing');callback=null;}catch(e){message('notice',e.message,true);}}
window.addEventListener('storage',e=>{if(e.key==='asfx_token')location.reload();});
async function init(){catalog=await request('/api/billing/catalog');renderCatalog();if(token){try{user=await request('/api/auth/me');}catch(e){if(e.status===401)saveToken('');else throw e;}}await refresh();await handleReturn();}
init().catch(e=>{message('notice',`Billing unavailable: ${e.message}`,true);});
