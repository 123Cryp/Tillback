"use strict";
const $=(q,r=document)=>r.querySelector(q);
const esc=(v)=>String(v??"").replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const Q=new URLSearchParams(location.search);
const store={get(k){try{return localStorage.getItem("tillback:"+k)}catch{return null}},set(k,v){try{localStorage.setItem("tillback:"+k,v)}catch{}}};
const isAddr=(a)=>/^0x[0-9a-fA-F]{40}$/.test(a||"");
const same=(a,b)=>String(a).toLowerCase()===String(b).toLowerCase();
const ZERO="0x"+"0".repeat(40),HEX32=(x)=>"0x"+BigInt(x).toString(16).padStart(64,"0");
// A link may point the page at another chain only on the visitor's own machine, for local testing.
const local=/^http:\/\/127\.0\.0\.1:\d+$/.test(Q.get("rpc")||"")&&["127.0.0.1","localhost"].includes(location.hostname);
const NET={rpc:local?Q.get("rpc"):"https://rpc.testnet.arc.io",id:5042002,scan:"https://testnet.arcscan.app",gl:"https://rpc.testnet-chain.genlayer.com",glScan:"https://scan.testnet-chain.genlayer.com",node:"https://rpc.bradbury.genlayer.com",mailbox:"0x6Ee210B4c78D03cE422da56ccfA7f89e7bCfDc38"};
const STAGE=["None","Answering","Judging","AppealOpen","Replying","JudgingAppeal","RefundDue","Kept","Refunded","Expired"];
const WHAT={Answering:"Shop can answer",Judging:"With the court",AppealOpen:"Ruled, appeal open",Replying:"Other side can reply",JudgingAppeal:"Appeal with the court",RefundDue:"Refund ready to pay",Kept:"Shop keeps it",Refunded:"Refunded",Expired:"Refund expired"};
// Neutral about who won. Red is kept for errors.
const TONE={Answering:"info",Judging:"info",AppealOpen:"warn",Replying:"info",JudgingAppeal:"info",RefundDue:"warn",Kept:"ink3",Refunded:"ok",Expired:"ink3"};
const VERDICT=["","Refund owed","Refund not owed","Unclear"];
const REASON={DECIDED:"Decided by a policy sentence and an evidence sentence",DECIDED_WITHOUT_A_PAGE:"Decided, although one cited page could not be read",PAGE_NOT_READ:"A page cited by the losing side could not be read, so there is no normal ruling",POLICY_OR_EVIDENCE_UNCLEAR:"The policy can be read both ways, or what happened is not shown"};
const OPEN=["Answering","Judging","AppealOpen","Replying","JudgingAppeal","RefundDue"];

/* Chain access */
let queue=[],timer=null,rpcId=0;
async function post(url,body){const r=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw new Error("The network answered "+r.status);return r.json()}
class RpcError extends Error{constructor(e){super(e.message||"The network refused the call");this.code=e.code;this.data=typeof e.data==="string"?e.data:e.data?.data}}
function rpc(method,params=[]){return new Promise((ok,no)=>{queue.push({method,params,ok,no});timer??=setTimeout(flush,4)})}
async function flush(){
  const all=queue;queue=[];timer=null;
  const settle=(q,a)=>!a?q.no(new Error("The network gave no answer")):a.error?q.no(new RpcError(a.error)):q.ok(a.result);
  for(let i=0;i<all.length;i+=30){const part=all.slice(i,i+30);part.forEach((q)=>q.id=++rpcId);
    try{const out=await post(NET.rpc,part.map((q)=>({jsonrpc:"2.0",id:q.id,method:q.method,params:q.params})));if(!Array.isArray(out))throw 0;part.forEach((q)=>settle(q,out.find((a)=>a.id===q.id)))}
    catch{for(const q of part)await post(NET.rpc,{jsonrpc:"2.0",id:q.id,method:q.method,params:q.params}).then((a)=>settle(q,a),q.no)}}
}
async function read(kind,functionName,args=[],to=C[kind]){const data=CW.encodeFunctionData({abi:ABI[kind],functionName,args});return CW.decodeFunctionResult({abi:ABI[kind],functionName,data:await rpc("eth_call",[{to,data},"latest"])})}

/* The court's records live on the GenLayer node, which has its own call format. */
function glEncode(v,to=[]){const num=(n)=>{do{const b=Number(n&127n);n>>=7n;to.push(n?b|128:b)}while(n)};
  if(typeof v==="string"){const s=new TextEncoder().encode(v);num(BigInt(s.length)<<3n|4n);to.push(...s)}
  else if(typeof v==="number"||typeof v==="bigint")num(BigInt(v)<<3n|1n);
  else if(Array.isArray(v)){num(BigInt(v.length)<<3n|5n);v.forEach((x)=>glEncode(x,to))}
  else{const k=Object.keys(v).sort();num(BigInt(k.length)<<3n|6n);k.forEach((x)=>{const s=new TextEncoder().encode(x);num(BigInt(s.length));to.push(...s);glEncode(v[x],to)})}
  return to}
function glText(hex){const b=CW.hexToBytes(hex.startsWith("0x")?hex:"0x"+hex);let i=0,n=0n,s=0n;for(;;){const x=b[i++];n|=BigInt(x&127)<<s;s+=7n;if(x<128)break}if((n&7n)!==4n)throw new Error("Unexpected answer from the court");return new TextDecoder().decode(b.slice(i,i+Number(n>>3n)))}
// The method's name goes under an empty key, and an empty argument list is left out.
const glCall=(method,args)=>args.length?{"":method,args}:{"":method};
async function courtRead(method,args){
  const data=CW.toRlp([CW.bytesToHex(new Uint8Array(glEncode(glCall(method,args)))),"0x00"]);
  const a=await post(NET.node,{jsonrpc:"2.0",id:1,method:"gen_call",params:[{type:"read",to:C.court,from:ZERO,data,transaction_hash_variant:"latest-nonfinal"}]});
  if(a.error)throw new Error(a.error.message);const r=a.result;if(r?.status?.code)throw new Error(r.status.message);return glText(typeof r==="string"?r:r.data)}

/* Data. Addresses come only from the deployment file of this page. No link and no setting can replace a contract that
   gets an approval or money. */
const C={};
let S={status:"loading"},view="home",me=null,busy=false,pick=null;
const ask={text:"A guide is refunded in full within 14 days if the download does not work.\nNo refund is given because a buyer changed their mind.\nIn exceptional cases we may refund later.",days:5,reason:"broken",proof:true};
async function loadConfig(){try{const r=await fetch("deployment.json",{cache:"no-store"});if(r.ok)Object.assign(C,await r.json())}catch{}
  try{const r=await fetch("results/proof.json",{cache:"no-store"});if(r.ok)C.proof=await r.json()}catch{}}
const pages=async(run)=>{const out=[];for(;;){const p=await run(BigInt(out.length),100n);out.push(...p);if(p.length<100||out.length>=1000)return out}};
async function loadCase(id){const [[c,stage,clause,statements],order]=await Promise.all([read("seat","getCase",[id]),read("checkout","order",[id])]);return {...c,id,stage:STAGE[stage],clause,statements,order}}
async function load(){
  if(!isAddr(C.seat)){S={status:"none"};return render()}
  try{
    const block=await rpc("eth_getBlockByNumber",["latest",false]),s={status:"ready",now:Number(block.timestamp),at:Date.now()};
    [s.dec,s.books,s.tillCount,s.payments]=await Promise.all([read("token","decimals",[],C.usdc).then(Number),read("seat","accounting"),read("factory","tillCount").then(Number),read("protocol","nonce").then(Number)]);
    const ids=await pages((o,n)=>read("seat","caseIds",[ZERO,o,n]));s.caseTotal=ids.length;
    const stages=await Promise.all(ids.map((id)=>read("seat","stage",[id]).then((x)=>STAGE[x])));
    // Pending cases always stay. Only finished ones are cut, and the page says so.
    const waiting=ids.filter((_,i)=>OPEN.includes(stages[i])),done=ids.filter((_,i)=>!OPEN.includes(stages[i])).slice(-60);
    s.cut=ids.length-waiting.length-done.length;s.cases=(await Promise.all([...waiting,...done].map(loadCase))).sort((a,b)=>Number(b.openedAt-a.openedAt));
    const start=Math.max(0,s.tillCount-40),addr=await Promise.all(Array.from({length:s.tillCount-start},(_,i)=>read("factory","tills",[BigInt(start+i)])));
    s.tills=await Promise.all([...new Set([...addr.reverse(),...s.cases.map((c)=>c.order.till)].map((a)=>CW.getAddress(a)))].map(loadTill));
    S=s;await loadMe();
  }catch(e){console.error(e);S={...S,status:S.status==="ready"?"ready":"error",error:e.message};toast("Could not read the network. "+e.message)}
  render();
}
async function loadTill(address){const [owner,name,live]=await Promise.all([read("factory","ownerOf",[address]),read("factory","nameOf",[address]),read("factory","liveVersion",[address]).then(Number)]);return {address,owner,name,live,policy:await read("factory","policy",[address,live])}}
async function payment(id){const [[to,amount,release,refundTo,withdrawn,refunded],order,stage]=await Promise.all([read("protocol","payments",[id]),read("checkout","order",[id]),read("seat","stage",[id])]);return {id,to,amount,release,refundTo,withdrawn,refunded,order,stage:STAGE[stage],till:await loadTill(to),policy:await read("factory","policy",[order.till,order.version])}}
async function loadMe(){
  S.me=null;if(!me||S.status!=="ready")return;
  const [gas,usdc,bonds,mine]=await Promise.all([rpc("eth_getBalance",[me.address,"latest"]).then(BigInt),read("token","balanceOf",[me.address],C.usdc),read("seat","returnable",[me.address]),read("checkout","ordersOfBuyer",[me.address,0n,30n])]);
  const own=S.tills.filter((t)=>same(t.owner,me.address)),sales=await Promise.all(own.map((t)=>read("checkout","ordersOfTill",[t.address,0n,40n])));
  const [allowPay,allowBond]=await Promise.all([C.checkout,C.seat].map((x)=>read("token","allowance",[me.address,x],C.usdc)));
  S.me={gas,usdc,bonds,allowPay,allowBond,own,mine:await Promise.all(mine.map(payment)),sales:await Promise.all(sales.flat().map(payment))};
}

/* Formatting */
const now=()=>S.now+Math.floor((Date.now()-S.at)/1000);
const amount=(x,dec=S.dec??6)=>(Number(x)/10**dec).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:dec>6?4:2});
const exact=(x,dec=S.dec??6)=>{const t=BigInt(x).toString().padStart(dec+1,"0"),cut=t.length-dec,f=t.slice(cut).replace(/0+$/,"");return t.slice(0,cut)+(f&&"."+f)};
const units=(t,dec=S.dec)=>{const m=/^(\d+)(?:\.(\d+))?$/.exec(t.trim());if(!m||(m[2]||"").length>dec)throw new Error(`Enter an amount like 10 or 2.5, with at most ${dec} decimals`);return BigInt(m[1]+(m[2]||"").padEnd(dec,"0"))};
const span=(s)=>{s=Math.max(0,Math.round(Number(s)));return s<90?s+" s":s<5400?Math.round(s/60)+" min":s<172800?Math.round(s/360)/10+" h":Math.round(s/8640)/10+" days"};
const ago=(t)=>{const d=now()-Number(t);return d<60?"just now":span(d)+" ago"};
const until=(t)=>{const d=Number(t)-now();return d>0?"in "+span(d):"now"};
const day=(t)=>new Date(Number(t)*1000).toLocaleString("en-GB",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});
const short=(a)=>esc(a.slice(0,6))+"…"+esc(a.slice(-4));
const link=(a,kind="address",base=NET.scan)=>`<a href="${base}/${kind}/${esc(a)}" target="_blank" rel="noopener">${short(a)}</a>`;
const chip=(text,tone)=>`<span class="chip" style="--dot:var(--${tone})">${esc(text)}</span>`;
const icon=(p,c="")=>`<svg ${c?`class="${c}"`:""} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">${p}</svg>`;
const mark={yes:icon('<path d="m5 12.500 4.500 4.500L19 7.500"/>',"ok"),no:icon('<path d="m6 6 12 12M18 6 6 18"/>',"ink2"),ask:icon('<circle cx="12" cy="12" r="9"/><path d="M9.500 9.500a2.500 2.500 0 1 1 3.500 2.300c-.8.4-1 .8-1 1.700M12 16.500v.3"/>',"warn")};
const arrow=icon('<path d="m9 5 7 7-7 7"/>');
const tillOf=(a)=>S.tills?.find((t)=>same(t.address,a));
const nameOf=(a)=>tillOf(a)?.name||"Shop";
const median=(a)=>{if(!a.length)return null;const s=[...a].sort((x,y)=>x-y),m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2};
/* When the outcome was fixed, computed from the same facts as the contract. */
const decidedIn=(c)=>c.ruledAt>0n?Number(c.ruledAt-c.openedAt):null;
const webLinks=(t)=>t?t.split("\n").map((l)=>{const [u,n]=l.split("#");return /^https:\/\//.test(u)?`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u.replace("https://",""))}</a>${n?` (saved page ${esc(n)})`:""}`:""}).join("<br>"):"";

/* Views */
const art=`<svg class="art" viewBox="0 0 240 200" role="img" aria-label="A till drawer slides open and one coin returns"><path d="M52 34h116l14 58H38z" fill="var(--tint)" stroke="var(--sig)" stroke-width="3" stroke-linejoin="round"/><rect x="66" y="46" width="88" height="20" rx="3" fill="var(--sig)"/><g fill="var(--sig)">${[0,1,2,3,4].map((i)=>`<rect x="${64+i*19}" y="74" width="13" height="8" rx="2" opacity=".55"/>`).join("")}</g><rect x="24" y="92" width="172" height="78" rx="6" fill="var(--card)" stroke="var(--sig)" stroke-width="3"/><g class="drawer"><path d="M58 108h152v44H58z" fill="var(--sig)"/><path d="M70 118h26v24H70zM103 118h26v24h-26zM136 118h26v24h-26z" fill="var(--bg)" opacity=".28"/><rect x="180" y="122" width="18" height="16" rx="3" fill="var(--bg)"/></g><g class="coin"><circle cx="149" cy="126" r="17" fill="var(--card)" stroke="var(--sig)" stroke-width="3"/><path d="M155 119a8 8 0 1 0 0 14M149 114v4M149 134v4" fill="none" stroke="var(--sig)" stroke-width="2.500"/></g><path d="M18 178h188" stroke="var(--sig)" stroke-width="3" stroke-linecap="round"/></svg>`;
const DAYS=[1,5,20,60];
function checker(){
  return `<section id="check"><div class="card"><h2>Check a refund policy</h2><p class="say">Paste any policy, say what happened, and see which rules decide it.</p>
  <label for="ptext">Refund policy<textarea id="ptext" maxlength="4000" rows="3">${esc(ask.text)}</textarea></label>
  <div class="pick" role="group" aria-label="What happened">${Object.entries(PolicyCheck.REASONS).map(([k,r])=>`<button data-reason="${k}" aria-pressed="${k===ask.reason}">${r.label}</button>`).join("")}</div>
  <div class="pick" role="group" aria-label="Days since the purchase">${DAYS.map((d)=>`<button data-days="${d}" aria-pressed="${d===ask.days}">${d} ${d===1?"day":"days"} ago</button>`).join("")}<button data-proof aria-pressed="${ask.proof}">A public page shows it</button></div>
  <div class="verdict" id="verdict" aria-live="polite">${checkResult()}</div></div></section>`}
function checkResult(){
  const r=PolicyCheck.check(ask.text,ask);if(r.verdict==="empty")return'<p class="muted">Paste a policy to start.</p>';
  const head={yes:["ok","The rules point to a refund"],no:["ink","The rules point against a refund"],ask:["warn","The wording leaves this open"]}[r.verdict];
  return `<p><b class="${head[0]}">${head[1]}</b></p><ul class="rules">${r.rows.map((x)=>`<li>${mark[x.state]}<span>${esc(x.text)}${x.quote?` <span class="muted">"${esc(x.quote)}"</span>`:""}</span></li>`).join("")}</ul>${r.vague.length?`<p class="small" style="margin-top:8px"><b class="warn">Ambiguous wording</b> ${r.vague.slice(0,4).map((v)=>`"${esc(v.word)}"`).join(", ")}. Validators may read it either way, and then the shop's published default applies.</p>`:""}<p class="small muted" style="margin-top:8px">A reading aid that runs in this page. In a real case, validators on GenLayer apply the policy.</p>`}
function caseCard(c){
  const next={Answering:["Time to answer ends",c.answerEnd],Judging:["Without a ruling the default applies",c.deadline],AppealOpen:["Appeal ends",null],Replying:["Time to reply ends",c.replyEnd],JudgingAppeal:["Without a second ruling the first one stands",c.deadline2]}[c.stage];
  const t=c.verdict?VERDICT[c.verdict2||c.verdict]:"No ruling yet";
  return `<article class="card item" style="--edge:var(--${TONE[c.stage]})"><div class="between"><h3>${esc(nameOf(c.order.till))}</h3>${chip(WHAT[c.stage],TONE[c.stage])}</div><p style="font-size:19px;font-weight:600;margin-top:4px">${amount(c.order.amount)} USDC</p><p class="small muted">${esc(t)} · opened ${ago(c.openedAt)}${next&&next[1]?` · ${next[0]} ${until(next[1])}`:""}</p><div class="row" style="margin-top:10px"><button class="btn" data-case="${c.id}">Follow this case</button></div></article>`}
function stats(list){const d=list.map(decidedIn).filter((x)=>x!==null),n=(...s)=>list.filter((c)=>s.includes(c.stage)).length;return {claims:list.length,refunded:n("Refunded","RefundDue"),kept:n("Kept","Expired"),open:list.length-n("Refunded","RefundDue","Kept","Expired"),median:median(d),buyers:new Set(list.map((c)=>c.order.buyer)).size}}
const strip=(cells)=>`<section class="card stats">${cells.map(([l,v,s,c=""])=>`<div><span>${l}</span><b>${v}</b><em class="${c||"muted"}">${s}</em></div>`).join("")}</section>`;
const NAMES={"savePage":"Evidence page saved in the court","owed.pay":"Buyer pays","owed.claim":"Buyer claims a refund","owed.decide1":"Court rules: refund owed","owed.dispatch1":"Final ruling leaves GenLayer","owed.deliver1":"Ruling delivered on Arc","owed.refund":"Refund paid to the buyer","unfounded.claim":"Unfounded claim opened","unfounded.decide1":"Court rules: not owed","unfounded.deliver1":"Ruling delivered on Arc","unfounded.withdraw":"Shop takes out its payment","silent.claim":"Claim against a silent shop","silent.decide1":"Court rules without an answer","silent.refund":"Refund paid to the buyer","late.claim":"Late claim refused in code","doubleRefund":"Refund after a withdrawal refused"};
function proof(){
  const p=C.proof;if(!p?.steps||!same(p.seat||ZERO,C.seat||""))return `<section><h2>Live proof</h2><div class="card"><p class="muted">The live proof has not run yet. Its transactions on both chains will be listed here.</p></div></section>`;
  const rows=Object.entries(NAMES).filter(([k])=>p.steps[k]?.tx).map(([k,t])=>{const s=p.steps[k];return `<li><span>${t}</span><span>${link(s.tx,"tx",s.chain==="arc"?NET.scan:NET.glScan)} <span class="muted small">${s.chain==="arc"?"Arc":"GenLayer"}</span></span></li>`});
  return `<section><h2>Live proof</h2><div class="card"><p class="small muted" style="margin-bottom:10px">${p.finishedAt?"Every scenario ended as expected.":"The proof is still running."} The shop is a demonstration shop; the transactions are real testnet transactions.</p><ul class="feed">${rows.join("")}</ul></div></section>`}
function feed(){
  const items=[];S.cases.forEach((c)=>{const n=esc(nameOf(c.order.till));items.push([c.openedAt,`Claim opened at ${n}`,c.id]);if(c.ruledAt>0n)items.push([c.ruledAt,`${VERDICT[c.verdict]} at ${n}`,c.id]);if(c.appealedAt>0n)items.push([c.appealedAt,`Appeal at ${n}`,c.id])});
  items.sort((a,b)=>Number(b[0]-a[0]));const [held,back,lost,,ok]=S.books;
  return `<section><h2>Live contract activity</h2><div class="card">${items.length?`<ul class="feed">${items.slice(0,6).map(([t,x,id])=>`<li><a href="#" data-case="${id}">${x}</a><time>${ago(t)}</time></li>`).join("")}</ul>`:'<p class="muted">No claims yet. Check a policy above to see how a case is decided.</p>'}<p class="small" style="border-top:1px solid var(--line);padding-top:10px;margin-top:4px"><b class="${ok?"ok":"bad"}">${ok?"Balanced":"Out of balance"}</b> <span class="muted">Appeal bonds: ${amount(held)} held, ${amount(back)} to return, ${amount(lost)} forfeited · arbiter ${link(C.seat)}</span></p></div></section>`}
const roles=()=>`<section><h2>Pick your side</h2><div class="grid3">${[["buy","Buyer","Pay a shop, follow it, claim a refund",'<path d="M6 11h20l-2 16H8zM11 11V8a5 5 0 0 1 10 0v3"/>'],["shop","Shop","Open a till with your own policy",'<path d="M4 18h24v9H4zM8 18V7h16v11M13 22.500h6"/><circle cx="16" cy="12.500" r="2.500"/>'],["cases","Observer","Follow a ruling across both chains",'<path d="M16 5v22M9 27h14M6 9h20M6 9l-3 8h6zM26 9l-3 8h6z"/>']].map(([g,a,b,p])=>`<button class="card role" data-go="${g}"><i><svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.800" stroke-linejoin="round">${p}</svg></i><span><b>${a}</b><small>${b}</small></span>${arrow}</button>`).join("")}</div></section>`;
const how=()=>`<section class="card"><details${innerWidth>=1024?" open":""}><summary>How it works</summary><div class="grid2 steps" style="margin-top:12px">${[["The shop writes its policy","It stands on chain. Every payment is bound to the version that was live when it was made."],["The payment waits","Circle's Refund Protocol locks the USDC. The arbiter is a contract and not a person."],["A claim is judged","Code checks window, amount and order. GenLayer validators apply the wording and must quote it."],["The money follows","A final ruling crosses to Arc and the refund goes to the buyer. If it is unclear, the published default applies."]].map(([a,b],i)=>`<div class="step"><b>${i+1}</b><h3>${a}</h3><p class="small muted">${b}</p></div>`).join("")}</div></details></section>`;
const needWallet=(t)=>`<div class="card stack"><p>${t}</p><div><button class="btn main" data-wallet>Connect a wallet</button></div><p class="small muted">Test network only. Test USDC has no value.</p></div>`;
function tillCard(t){const s=stats(S.cases.filter((c)=>same(c.order.till,t.address)));
  return `<article class="card item"><div class="between"><h3>${esc(t.name)}</h3>${chip(t.policy.refundByDefault?"Unclear: refund":"Unclear: shop keeps",t.policy.refundByDefault?"ok":"ink3")}</div><p style="font-size:19px;font-weight:600;margin-top:4px">${s.claims} ${s.claims===1?"claim":"claims"}</p><p class="small muted">${s.refunded} refunded · ${s.kept} kept · median ruling ${s.median===null?"none yet":span(s.median)}</p><div class="row" style="margin-top:10px"><button class="btn" data-till="${t.address}">Policy and payment</button></div></article>`}
function payCard(p,side){
  const n=now(),claimEnd=p.order.paidAt+BigInt(p.policy.claimWindow),canClaim=side==="buyer"&&p.stage==="None"&&!p.refunded&&!p.withdrawn&&n<Number(claimEnd),open=OPEN.includes(p.stage);
  const free=side==="shop"&&!p.refunded&&!p.withdrawn&&n>=Number(p.release)&&!open;
  const [text,tone]=p.refunded?["Refunded","ok"]:p.withdrawn?["Taken out","ink3"]:open?[WHAT[p.stage],TONE[p.stage]]:n<Number(p.release)?["Locked","info"]:["Released","ok"];
  return `<article class="card item" style="--edge:var(--${tone})"><div class="between"><h3>${esc(side==="buyer"?p.till.name:p.order.ref)}</h3>${chip(text,tone)}</div><p style="font-size:19px;font-weight:600;margin-top:4px">${amount(p.amount)} USDC</p><p class="small muted">${side==="buyer"?"Order "+esc(p.order.ref):"Buyer "+link(p.order.buyer)} · paid ${ago(p.order.paidAt)} · ${n<Number(p.release)?"released "+until(p.release):"release time passed"}${canClaim?" · claim within "+span(Number(claimEnd)-n):""}</p><div class="row" style="margin-top:10px">${canClaim?`<button class="btn main" data-claim="${p.id}">Claim a refund</button>`:""}${p.stage!=="None"?`<button class="btn" data-case="${p.id}">Follow this case</button>`:""}${free?`<button class="btn main" data-withdraw="${p.id}">Take out</button>`:""}${side==="shop"&&!p.refunded&&!p.withdrawn?`<button class="btn" data-refund="${p.id}">Refund</button>`:""}</div></article>`}
const empty=(t)=>`<div class="card"><p class="muted">${t}</p></div>`;
const VIEWS={
  home(){const s=stats(S.cases||[]),live=S.status==="ready";
    return `<section class="hero"><div>${chip(live?"Live on Arc Testnet":S.status==="none"?"Not deployed yet":"Reading the chain",live?"ok":"warn")}<h1 style="margin-top:10px">Refunds decided by the shop's own policy</h1></div>${art}<p class="lede">USDC payments stay locked in Circle's Refund Protocol. If a buyer claims, validators read the policy, and nobody in the middle can take the money.</p><div class="row cta"><button class="btn main" data-scroll="check">Check a policy</button><button class="btn" data-go="cases">See the rulings</button></div></section>${checker()}
    ${live?strip([["Payments",S.payments,"in the protocol","info"],["Claims",S.caseTotal,s.open+" open",s.open?"warn":"ok"],["Refunded",s.refunded,s.kept+" kept by shops","muted"],["Median ruling",s.median===null?"none yet":span(s.median),"from claim to Arc","muted"]])+feed():""}${roles()}${how()}${proof()}${live&&S.cases.length?`<section><h2>Latest cases</h2><div class="grid2">${S.cases.slice(0,4).map(caseCard).join("")}</div></section>`:""}`},
  buy(){
    const m=S.me;return `<section><h1>Buyer</h1></section><section><h2>My payments</h2>${!me?needWallet("Connect to see your payments and to claim a refund."):!m?empty("Reading your payments"):m.mine.length?`<div class="grid2">${m.mine.map((p)=>payCard(p,"buyer")).join("")}</div>`:empty("No payments from this wallet yet. Choose a shop below.")}${bonds()}</section><section><h2>Shops</h2>${S.tills.length?`<div class="grid2">${S.tills.map(tillCard).join("")}</div>`:empty("No shop has opened a till yet.")}</section>`},
  shop(){
    const m=S.me;if(!me)return `<section><h1>Shop</h1></section><section>${needWallet("Connect to open a till with your own refund policy, or to run the one you have.")}</section>`;
    if(!m)return `<section>${empty("Reading your tills")}</section>`;
    const open=S.cases.filter((c)=>c.stage==="Answering"&&m.own.some((t)=>same(t.address,c.order.till)));
    return `<section class="between"><h1>Shop</h1><button class="btn main" id="newTill">Open a till</button></section>${open.length?`<section><h2>Waiting for your answer</h2><div class="grid2">${open.map(caseCard).join("")}</div></section>`:""}${m.own.map((t)=>{const s=stats(S.cases.filter((c)=>same(c.order.till,t.address))),mine=m.sales.filter((p)=>same(p.to,t.address));return `<section><div class="between"><h2>${esc(t.name)}</h2><button class="btn" data-publish="${t.address}">New policy version</button></div><div style="height:12px"></div>${strip([["Claims",s.claims,s.buyers+" different buyers"],["Refunded",s.refunded,"by ruling or by you"],["Kept",s.kept,"after a claim"],["Median ruling",s.median===null?"none yet":span(s.median),"from claim to Arc"]])}<div style="height:12px"></div>${mine.length?`<div class="grid2">${mine.map((p)=>payCard(p,"shop")).join("")}</div>`:empty("No payments yet. Share the address of this page with a buyer.")}</section>`}).join("")||`<section>${empty("This wallet has no till. Opening one costs only gas.")}</section>`}${bonds()}`},
  cases(){const list=pick?S.cases.filter((c)=>same(c.order.till,pick)):S.cases;return `<section><h1>Cases</h1></section><section>${list.length?`<div class="grid2">${list.map(caseCard).join("")}</div>${S.cut?`<p class="small muted" style="margin-top:12px">${S.cut} older finished cases are not shown. Open cases are always shown.</p>`:""}`:empty("No claims yet.")}</section>`},
};
const bonds=()=>S.me?.bonds?`<div class="card between" style="margin-top:12px"><p>${amount(S.me.bonds)} USDC of appeal bonds belong to you.</p><button class="btn main" id="collect">Collect</button></div>`:"";
function render(){
  document.querySelectorAll("nav button").forEach((b)=>b.dataset.go===view?b.setAttribute("aria-current","page"):b.removeAttribute("aria-current"));
  $("#wallet").textContent=me?me.address.slice(0,6)+"…"+me.address.slice(-4):"Connect";
  $("#addresses").innerHTML=isAddr(C.seat)?`Arbiter ${link(C.seat)}, Refund Protocol ${link(C.protocol)}, court ${link(C.court,"address",NET.glScan)}.`:"";
  const wait=S.status==="loading"?"Reading the chain":S.status==="none"?"The contracts are not deployed yet. The policy check on the home page works without them.":S.status==="error"?"The network did not answer.":"";
  $("#view").innerHTML=view!=="home"&&wait?`<section>${empty(wait)}${S.status==="error"?'<button class="btn" id="retry" style="margin-top:12px">Try again</button>':""}</section>`:VIEWS[view]();
}

/* Dialogs */
const D=$("#dialog");
function show(html){D.innerHTML=html;if(!D.open)D.showModal()}
const closeBtn=`<button class="btn" data-close>Close</button>`;
function toast(t){const d=document.createElement("div");d.textContent=t;$("#toast").replaceChildren(d);setTimeout(()=>d.remove(),5000)}
const policyView=(p,v)=>`<blockquote style="white-space:pre-line">${esc(p.text)}</blockquote><dl class="kv" style="margin:12px 0"><div><dt>Money is locked for</dt><dd>${span(p.lock)}</dd></div><div><dt>Claims accepted for</dt><dd>${span(p.claimWindow)}</dd></div><div><dt>If a ruling is unclear or missing</dt><dd>${p.refundByDefault?"The buyer is refunded":"The shop keeps the money"}</dd></div><div><dt>Evidence pages allowed on</dt><dd>${p.hosts?esc(p.hosts.replaceAll(",",", ")):"no host, links are not accepted"}</dd></div></dl><p class="small muted">Policy version ${v}. Your payment stays bound to this version even if the shop changes it later. Only full refunds exist, because the protocol has no partial ones.</p>`;
function tillDialog(address){const t=tillOf(address);show(`<h2>${esc(t.name)}</h2>${policyView(t.policy,t.live)}<div class="grid2" style="margin-top:14px"><label>Amount in USDC<input id="amt" inputmode="decimal" value="1"></label><label>Order reference<input id="ref" maxlength="64" value="ORDER-${Date.now().toString(36).toUpperCase()}"></label></div><p class="small muted" style="margin-bottom:12px">You pay this amount and gas in test USDC. No fee. Between 0.10 and 200 USDC. The money can go only to the shop's till or back to you.</p><div class="row"><button class="btn main" data-pay="${t.address}">Pay</button>${closeBtn}</div>`)}
function claimDialog(id){const p=S.me.mine.find((x)=>x.id===BigInt(id)),parts=PolicyCheck.split(p.policy.text).filter((s)=>s.length>=8).map((s)=>s.slice(0,300));
  show(`<h2>Claim ${amount(p.amount)} USDC</h2><p class="small muted" style="margin-bottom:12px">One claim per payment. The shop then has ${span(p.policy.answerWindow)} to answer.</p><label>Which sentence of the policy does your claim rest on?<select id="clause">${parts.map((s)=>`<option value="${esc(s)}">${esc(s.length>90?s.slice(0,90)+"…":s)}</option>`).join("")}</select></label><label>What happened?<textarea id="reason" maxlength="1000"></textarea></label>${linksField(p.policy.hosts)}<p class="small muted" style="margin-bottom:12px">Your text and links become public. Your own words are no proof for your side; a public page or the shop's words are. Costs only gas.</p><div class="row"><button class="btn main" data-sendclaim="${p.id}">Open the claim</button>${closeBtn}</div>`)}
const linksField=(hosts)=>hosts?`<label>Public pages, one link per line, at most 3<textarea id="links" spellcheck="false" autocapitalize="off" placeholder="https://${esc(hosts.split(",")[0])}/page"></textarea></label><p class="small muted" style="margin-bottom:12px">Allowed hosts: ${esc(hosts.replaceAll(",",", "))}. A page that disappears counts for nobody. If the court saved it before (its save_page function), add # and the number of the saved page.</p>`:"";
function sayDialog(id,kind){const c=S.cases.find((x)=>x.id===BigInt(id)),t={answer:["Answer the claim","Your answer is final and public. If you agree with the buyer, you can refund the payment instead."],appeal:["Appeal the ruling","One appeal per case. The bond comes back if the result changes, if the second ruling is unclear, or if none arrives in time. Otherwise it is lost and nobody receives it."],reply:["Reply to the appeal","Your reply is final and public."]}[kind];
  loadTill(c.order.till).then(async()=>{const p=await read("factory","policy",[c.order.till,c.order.version]);const bond=kind==="appeal"?await read("seat","bondFor",[c.order.amount]):0n;show(`<h2>${t[0]}</h2><p class="small muted" style="margin-bottom:12px">${t[1]}</p><label>Your statement<textarea id="reason" maxlength="1000"></textarea></label>${linksField(p.hosts)}<div class="row"><button class="btn main" data-send="${kind}" data-id="${id}">${kind==="appeal"?`Appeal with a bond of ${exact(bond)} USDC`:"Send"}</button>${closeBtn}</div>`)}).catch((e)=>toast(reason(e)))}
/* The two-chain tracker. Each line is read from a chain, or it says that it is still open. */
async function findMessage(id,round){
  if(local||!C.outbox)return null;
  const call=async(method,params)=>{const a=await post(NET.gl,{jsonrpc:"2.0",id:1,method,params});if(a.error)throw new Error(a.error.message);return a.result};
  const topic=CW.encodeEventTopics({abi:ABI.glMailbox,eventName:"Dispatch"})[0],pad=(a)=>"0x"+a.slice(2).toLowerCase().padStart(64,"0");
  let to=Number(await call("eth_blockNumber",[]));const from=Number(C.outboxBlock||0);
  for(let n=0;to>=from&&n<40;n++,to-=9000){
    const logs=await call("eth_getLogs",[{address:NET.mailbox,topics:[topic,pad(C.outbox),HEX32(NET.id),pad(C.seat)],fromBlock:"0x"+Math.max(from,to-8999).toString(16),toBlock:"0x"+to.toString(16)}]);
    for(const l of logs){const {args}=CW.decodeEventLog({abi:ABI.glMailbox,data:l.data,topics:l.topics}),body=args.message.slice(2+77*2),payload=body.slice(-256),source="0x"+body.slice(64+24,128);
      if(same(source,C.court)&&BigInt("0x"+payload.slice(0,64))===id&&BigInt("0x"+payload.slice(64,128))===BigInt(round))return {tx:l.transactionHash,id:CW.keccak256(args.message)}}}
  return null}
async function trackerOf(c,round){
  const ruling=local?null:await courtRead("get_ruling",[c.id,round]).then((t)=>t?JSON.parse(t):null,()=>null),done=round===1?c.verdict:c.verdict2;
  const msg=ruling?await findMessage(c.id,round).catch(()=>null):null,there=done>0||(msg&&await read("mailbox","delivered",[msg.id]).catch(()=>false));
  const paid=c.stage==="Refunded",rows=[
    ["Ruling on GenLayer",!!ruling||done>0,ruling?VERDICT[{OWED:1,NOT_OWED:2,UNCLEAR:3}[ruling.verdict]]:done?"see the result below":"validators have not ruled yet"],
    ["Final, message sent",!!msg||there,msg?link(msg.tx,"tx",NET.glScan):there?"":"about half an hour after the ruling"],
    ["Signed by the Hyperlane validator",there,there?"checked by the arbiter's own security module":"usually within a minute"],
    ["Delivered on Arc",there,done?day(round===1?c.ruledAt:c.ruledAt2):""],
    ["Money moved",paid||c.stage==="Kept",paid?"refunded to the buyer":c.stage==="Kept"?"nothing to refund, the shop may take it out":c.stage==="RefundDue"?"ready, anyone can trigger it":"after the appeal window"]];
  return {ruling,html:`<ol class="track">${rows.map(([t,ok,note],i)=>`<li class="${ok?"done":i===0||rows[i-1][1]?"now":""}"><span>${t}${note?`<br><span class="small muted">${note}</span>`:""}</span></li>`).join("")}</ol>`}}
async function caseDialog(key){
  let c;try{c=S.cases.find((x)=>x.id===BigInt(key))||await loadCase(BigInt(key))}catch(e){return toast(reason(e))}
  const round=c.appealedAt>0n?2:1,p=await read("factory","policy",[c.order.till,c.order.version]),mine=me&&same(me.address,c.order.buyer),shop=me&&S.tills.some((t)=>same(t.address,c.order.till)&&same(t.owner,me.address));
  const shopLost=c.verdict===1||(c.verdict===3&&p.refundByDefault),loser=c.stage==="AppealOpen"&&(shopLost?shop:mine),replier=c.stage==="Replying"&&(same(c.appellant,c.order.buyer)?shop:mine);
  const buttons=[c.stage==="Answering"&&shop&&["answer","Answer"],loser&&["appeal","Appeal"],replier&&["reply","Reply"]].filter(Boolean).map(([k,t])=>`<button class="btn main" data-say="${k}" data-id="${c.id}">${t}</button>`).join("");
  const draw=(t)=>`<h2>${esc(nameOf(c.order.till))}, ${amount(c.order.amount)} USDC</h2><p>${chip(WHAT[c.stage],TONE[c.stage])}</p><div id="tracker">${t}</div>${[1,2].filter((r)=>r===1?c.verdict:c.verdict2).map((r)=>`<p style="margin-top:8px"><b>${r===1?"Ruling":"Appeal"}: ${VERDICT[r===1?c.verdict:c.verdict2]}</b></p>`).join("")}${c.lateVerdict?`<p class="small muted">A ruling (${VERDICT[c.lateVerdict].toLowerCase()}) arrived after the deadline. It moved no money.</p>`:""}<div id="quotes"></div>
    <dl style="margin:12px 0"><div><dt>Policy sentence the buyer relies on</dt><dd>${esc(c.clause)}</dd></div>${["Claim","Answer","Appeal","Reply"].map((n,i)=>c.statements[i].text?`<div><dt>${n}</dt><dd style="white-space:pre-line">${esc(c.statements[i].text)}</dd>${c.statements[i].links?`<dd class="small">${webLinks(c.statements[i].links)}</dd>`:""}</div>`:"").join("")}<div><dt>Order</dt><dd>${esc(c.order.ref)}, paid ${day(c.order.paidAt)} under policy version ${c.order.version}</dd></div></dl><details><summary>The policy of this payment</summary>${policyView(p,c.order.version)}</details><div class="row" style="margin-top:12px">${buttons}${c.stage==="RefundDue"?`<button class="btn main" data-execute="${c.id}">Pay the refund</button>`:""}${c.appellant!==ZERO&&!c.bondSettled&&["RefundDue","Kept","Refunded","Expired"].includes(c.stage)?`<button class="btn" data-settle="${c.id}">Settle the bond</button>`:""}${closeBtn}</div>`;
  show(draw('<p class="muted small" style="margin:14px 0">Reading both chains</p>'));
  const t=await trackerOf(c,round);if(!D.open||!$("#tracker",D))return;$("#tracker").innerHTML=t.html;
  const r=t.ruling;if(r)$("#quotes").innerHTML=`<p class="small muted" style="margin-top:8px">${esc(REASON[r.reason]||r.reason)}</p>${r.policy_quote?`<blockquote><span class="small muted">Policy</span><br>${esc(r.policy_quote)}</blockquote><blockquote><span class="small muted">Evidence</span><br>${esc(r.evidence_quote)}</blockquote>`:""}`}
function policyForm(t){const p=t?.policy,h=(s)=>Number(s)/3600;
  show(`<h2>${t?"New policy version":"Open a till"}</h2><p class="small muted" style="margin-bottom:12px">${t?"It counts for later payments only. Old versions stay on chain.":"Your till receives the payments. Its lock is set in the same transaction."} Plain English letters, digits and signs only.</p>${t?"":'<label>Shop name<input id="fname" maxlength="40"></label>'}<label>Refund policy<textarea id="ftext" maxlength="4000" rows="6">${esc(p?.text||"")}</textarea></label><div class="grid2"><label>Lock in hours (1 to 2160)<input id="flock" inputmode="decimal" value="${p?h(p.lock):336}"></label><label>Claims accepted for, in hours<input id="fclaim" inputmode="decimal" value="${p?h(p.claimWindow):312}"></label><label>Your time to answer, in hours (0.25 to 168)<input id="fanswer" inputmode="decimal" value="${p?h(p.answerWindow):48}"></label><label>If a ruling is unclear or missing<select id="fdef"><option value="0"${p?.refundByDefault?"":" selected"}>I keep the money</option><option value="1"${p?.refundByDefault?" selected":""}>The buyer is refunded</option></select></label></div><label>Evidence hosts, separated by commas<input id="fhosts" spellcheck="false" autocapitalize="off" value="${esc(p?.hosts||"")}" placeholder="status.example.com"></label><p class="small muted" style="margin-bottom:12px">Buyers see all of this before they pay. Costs only gas.</p><div class="row"><button class="btn main" data-savepolicy="${t?t.address:""}">${t?"Publish":"Open the till"}</button>${closeBtn}</div>`)}
const ascii=(s)=>s.replace(/[\u2018\u2019]/g,"'").replace(/[\u201c\u201d]/g,'"').replace(/[\u2013\u2014]/g,"-").replace(/\u00a0/g," ").replace(/\r/g,"").trim();
function plainText(id,min=1){const s=ascii($("#"+id).value);if(s.length<min)throw new Error("This text is too short");if(!/^[\x20-\x7e\n]*$/.test(s))throw new Error("Use only plain English letters, digits and signs");return s}
const linkText=()=>$("#links")?ascii($("#links").value).split(/\n+/).map((x)=>x.trim()).filter(Boolean).join("\n"):"";
function walletDialog(){
  show(me?`<h2>Wallet</h2><dl><div><dt>Address</dt><dd class="small">${me.address}</dd></div><div><dt>Balance</dt><dd>${S.me?amount(S.me.usdc)+" USDC, also used for gas":"unknown"}</dd></div>${S.me&&(S.me.allowPay||S.me.allowBond)?`<div><dt>Open approvals</dt><dd>${exact(S.me.allowPay)} USDC for payments, ${exact(S.me.allowBond)} USDC for bonds</dd></div>`:""}</dl><div class="row" style="margin-top:14px"><button class="btn" data-copy="${me.address}">Copy address</button>${S.me?.allowPay?'<button class="btn" data-revoke="checkout">Remove payment approval</button>':""}${S.me?.allowBond?'<button class="btn" data-revoke="seat">Remove bond approval</button>':""}<a class="btn" href="https://faucet.circle.com" target="_blank" rel="noopener">Get test USDC</a><button class="btn" id="disconnect">Disconnect</button>${closeBtn}</div>`
  :`<h2>Connect</h2><div class="stack"><button class="btn main" id="injected">Browser wallet</button><button class="btn" id="session">New test wallet in this page</button><p class="small muted">A test wallet is forgotten when the page closes. It needs test USDC for gas.</p><details><summary>Use a test key</summary><label>Private key of a wallet without real money<input id="key" type="password" autocomplete="off"></label><button class="btn" id="useKey">Use this key</button></details>${closeBtn}</div>`)}

/* Transactions */
const ERR={NotBuyer:"only the buyer of this payment can claim.",WrongOrder:"the order reference does not match the payment.",ClaimTooLate:"the time to claim is over.",AlreadyClaimed:"this payment already had its claim.",AlreadyRefunded:"the payment was already refunded.",AlreadyWithdrawn:"the shop already took this payment out, so it cannot be refunded from the protocol.",ClauseNotInPolicy:"that sentence is not in the policy of this payment.",BadText:"a text is empty, too long, or uses other signs than plain English ones.",BadHost:"a host is not valid. Use names like docs.example.org.",BadLink:"a link is not valid or not on an allowed host.",WrongStage:"the case is in another stage now.",NotAllowed:"this wallet may not do that.",BondNotPaid:"the bond did not arrive.",PolicyChanged:"the shop published a new policy. Read it before you pay.",OrderAlreadyPaid:"you already paid this order reference.",BadAmount:"pay between 0.10 and 200 USDC.",PaymentDisputed:"this payment has an open case.",PaymentIsStillLocked:"the payment is still locked.",BadLock:"the lock must be 1 hour to 90 days.",BadClaimWindow:"claims need at least 30 minutes and must end 10 minutes before the release.",BadAnswerWindow:"the time to answer must be 15 minutes to 7 days.",OnlyShop:"only the shop can do that.",PaymentNotRecorded:"the payment did not arrive in the protocol."};
function reason(e){
  let x=e,data=null;for(let i=0;x&&i<5;i++){if(typeof x.data==="string"&&x.data.length>=10)data=x.data;else if(typeof x.data?.data==="string")data=x.data.data;x=x.cause||x.data?.originalError}
  if(data){for(const k of Object.keys(ABI))try{const d=CW.decodeErrorResult({abi:ABI[k],data});return "The contract refused: "+(ERR[d.errorName]||(d.errorName==="Error"?d.args[0]:d.errorName))}catch{}}
  return e.shortMessage||e.message||"Something went wrong"}
const STAGES=["Signature","Submitted","Accepted","Finalized"];
function track(name,at,note="",fail=false,extra=""){show(`<h2>${esc(name)}</h2><ol class="track">${STAGES.map((s,i)=>`<li class="${i<at?"done":i===at?(fail?"fail now":"now"):""}">${s}</li>`).join("")}</ol><p class="${fail?"bad":"muted"} small" style="margin-bottom:14px">${esc(note)}</p><div class="row">${extra}${closeBtn}</div>`)}
async function transact(name,kind,functionName,args,to=C[kind]){
  if(!me){walletDialog();return false}
  if(busy){toast("Another transaction is still running");return false}const mine=busy={};let stage=0;
  try{
    track(name,0,"Checking the call before you sign");
    const data=CW.encodeFunctionData({abi:ABI[kind],functionName,args}),tx={from:me.address,to,data};
    if(!me.key){const id=Number(await me.provider.request({method:"eth_chainId"}));if(id!==NET.id){track(name,0,"Your wallet is on another network.",true,`<button class="btn main" id="switch">Switch network</button>`);return false}}
    // Gas is paid from the same USDC balance, so an empty wallet is noticed before the contract is asked.
    const [price,balance]=(await Promise.all([rpc("eth_gasPrice"),rpc("eth_getBalance",[me.address,"latest"])])).map(BigInt);
    const faucet='<a class="btn main" href="https://faucet.circle.com" target="_blank" rel="noopener">Get test USDC</a>';
    if(!balance){track(name,0,"This wallet has no USDC. On Arc it also pays the gas.",true,faucet);return false}
    await rpc("eth_call",[tx,"latest"]);
    const floor=25000000000n,fee=price*2n>floor?price*2n:floor,limit=BigInt(await rpc("eth_estimateGas",[tx]))*13n/10n,cost=limit*fee;
    if(balance<cost){track(name,0,`Not enough USDC for gas. This needs up to ${amount(cost,18)} and the wallet holds ${amount(balance,18)}.`,true,faucet);return false}
    track(name,0,me.key?"Signing with the key in this page":"Confirm in your wallet");
    let hash;const hex=(n)=>"0x"+n.toString(16);
    if(me.key){const nonce=Number(await rpc("eth_getTransactionCount",[me.address,"latest"]));hash=await rpc("eth_sendRawTransaction",[await me.key.signTransaction({chainId:NET.id,type:"eip1559",to,data,nonce,gas:limit,maxFeePerGas:fee,maxPriorityFeePerGas:1000000000n})])}
    else hash=await me.provider.request({method:"eth_sendTransaction",params:[{...tx,gas:hex(limit),maxFeePerGas:hex(fee),maxPriorityFeePerGas:hex(1000000000n)}]});
    stage=1;const see=`<a class="btn" href="${NET.scan}/tx/${hash}" target="_blank" rel="noopener">View transaction</a>`;track(name,1,"Waiting for a block",false,see);
    let receipt=null;for(let i=0;i<90&&!receipt;i++){await new Promise((r)=>setTimeout(r,local?100:1500));receipt=await rpc("eth_getTransactionReceipt",[hash])}
    if(!receipt){track(name,1,"No block has it yet. It may still go through; check the transaction before you try again.",true,see);return false}
    if(receipt.status!=="0x1"){track(name,2,"The contract refused the transaction. Nothing was moved, only gas was spent.",true,see);return false}
    track(name,4,"Final. A block on Arc is final as soon as it exists.",false,see);
    toast(name+": done");busy=false;await load();return true;
  }catch(e){const no=e.code===4001||/reject|denied/i.test(e.message||"");track(name,stage,no?"You cancelled in the wallet. Nothing was sent.":reason(e),true);return false}
  finally{if(busy===mine)busy=false}
}
/* Approves exactly what is needed and never more. */
async function approve(kind,need){const have=await read("token","allowance",[me.address,C[kind]],C.usdc);return have===need||transact(`Allow ${exact(need)} USDC`,"token","approve",[C[kind],need],C.usdc)}
async function connectInjected(){
  const p=window.ethereum;if(!p)return toast("No browser wallet found. A test wallet in this page works too.");
  try{const [a]=await p.request({method:"eth_requestAccounts"});me={address:CW.getAddress(a),provider:p};p.on?.("accountsChanged",(x)=>{me=x[0]?{address:CW.getAddress(x[0]),provider:p}:null;after()});D.close();after()}catch(e){toast(e.code===4001?"You cancelled in the wallet":e.message)}
}
async function switchNet(){const p=me?.provider,id="0x"+NET.id.toString(16);try{await p.request({method:"wallet_switchEthereumChain",params:[{chainId:id}]})}catch(e){if(e.code!==4902)return toast(e.message);await p.request({method:"wallet_addEthereumChain",params:[{chainId:id,chainName:"Arc Testnet",nativeCurrency:{name:"USDC",symbol:"USDC",decimals:18},rpcUrls:[NET.rpc],blockExplorerUrls:[NET.scan]}]})}D.close();toast("Network switched. Try again.")}
function useKey(k){try{const key=CW.privateKeyToAccount(k.startsWith("0x")?k:"0x"+k);me={address:key.address,key};D.close();after()}catch{toast("That is not a private key")}}
async function after(){render();await loadMe().catch((e)=>toast(e.message));render()}
let confirmBox=(name,text,then)=>{show(`<h2>${esc(name)}</h2><p style="margin-bottom:14px">${esc(text)}</p><div class="row"><button class="btn main" id="yes">${esc(name)}</button>${closeBtn}</div>`);$("#yes").onclick=then};
const ACT={
  pay(till){const a=units($("#amt").value),ref=plainText("ref"),t=tillOf(till);if(a<100000n||a>200000000n)throw new Error("Pay between 0.10 and 200 USDC");if(S.me&&S.me.usdc<a)throw new Error(`The wallet holds ${exact(S.me.usdc)} USDC`);if(!me)return walletDialog();
    confirmBox("Pay",`You pay ${exact(a)} USDC to ${t.name} under policy version ${t.live}. It stays locked for ${span(t.policy.lock)}, and you can claim for ${span(t.policy.claimWindow)}. Two signatures: one allows exactly this amount, one pays. Plus gas in test USDC.`,async()=>{if(await approve("checkout",a))await transact("Pay","checkout","pay",[t.address,t.live,a,ref])})},
  claim(id){const p=S.me.mine.find((x)=>x.id===BigInt(id));return transact("Open the claim","seat","openClaim",[p.id,p.order.ref,$("#clause").value,plainText("reason"),linkText()])},
  async say(kind,id){const text=plainText("reason"),links=linkText();if(kind==="appeal"){const c=S.cases.find((x)=>x.id===BigInt(id)),bond=await read("seat","bondFor",[c.order.amount]);if(!(await approve("seat",bond)))return;return transact("Appeal","seat","appeal",[BigInt(id),text,links])}return transact(kind==="answer"?"Answer":"Reply","seat",kind,[BigInt(id),text,links])},
  withdraw(id){const p=S.me.sales.find((x)=>x.id===BigInt(id));confirmBox("Take out",`${exact(p.amount)} USDC go from your till to ${me.address}. After that, this payment cannot be refunded through the protocol.`,()=>transact("Take out","till","withdraw",[[p.id],me.address],p.to))},
  refund(id){const p=S.me.sales.find((x)=>x.id===BigInt(id));confirmBox("Refund",`The full ${exact(p.amount)} USDC go back to the buyer. This cannot be undone.`,()=>transact("Refund","till","refund",[p.id],p.to))},
  policy(address){const sec=(id)=>{const n=Number($("#"+id).value);if(!(n>0&&n<=2160))throw new Error("Enter the times in hours");return Math.round(n*3600)};
    const p={text:plainText("ftext",40),hosts:ascii($("#fhosts").value).toLowerCase().replace(/\s/g,""),lock:sec("flock"),claimWindow:sec("fclaim"),answerWindow:sec("fanswer"),refundByDefault:$("#fdef").value==="1",since:0n},name=address?"":plainText("fname",2);
    confirmBox(address?"Publish":"Open the till","This version is public and permanent. It costs only gas.",()=>address?transact("Publish","factory","publish",[address,p]):transact("Open the till","factory","openTill",[name,p]))},
};

/* Events */
document.addEventListener("click",async(ev)=>{
  const t=ev.target.closest("button,a");if(!t)return;const d=t.dataset;
  try{
    if(d.close!==undefined)return D.close();
    if(d.go){view=d.go;pick=null;D.open&&D.close();render();return scrollTo(0,0)}
    if(d.scroll)return $("#"+d.scroll)?.scrollIntoView({behavior:"smooth",block:"start"});
    if(d.reason||d.days||d.proof!==undefined){if(d.reason)ask.reason=d.reason;else if(d.days)ask.days=Number(d.days);else ask.proof=!ask.proof;
      if(d.proof!==undefined)t.setAttribute("aria-pressed",ask.proof);else t.parentNode.querySelectorAll(d.reason?"[data-reason]":"[data-days]").forEach((b)=>b.setAttribute("aria-pressed",b===t));$("#verdict").innerHTML=checkResult();return}
    if(d.wallet!==undefined)return walletDialog();
    if(d.case){ev.preventDefault();return await caseDialog(d.case)}
    if(d.till)return tillDialog(d.till);
    if(d.pay)return ACT.pay(d.pay);
    if(d.claim)return claimDialog(d.claim);
    if(d.sendclaim)return await ACT.claim(d.sendclaim);
    if(d.say)return sayDialog(d.id,d.say);
    if(d.send)return await ACT.say(d.send,d.id);
    if(d.execute)return await transact("Pay the refund","seat","execute",[BigInt(d.execute)]);
    if(d.settle)return await transact("Settle the bond","seat","settleBond",[BigInt(d.settle)]);
    if(d.withdraw)return ACT.withdraw(d.withdraw);
    if(d.refund)return ACT.refund(d.refund);
    if(d.publish)return policyForm(tillOf(d.publish));
    if(d.savepolicy!==undefined)return ACT.policy(d.savepolicy);
    if(d.revoke)return await transact("Remove approval","token","approve",[C[d.revoke],0n],C.usdc);
    if(d.copy){try{await navigator.clipboard.writeText(d.copy);toast("Copied")}catch{toast("Copy is blocked here")}return}
    const id={theme(){const n=document.documentElement.dataset.theme==="dark"?"light":"dark";document.documentElement.dataset.theme=n;store.set("theme",n)},wallet:walletDialog,retry:()=>{S={status:"loading"};render();load()},injected:connectInjected,switch:switchNet,newTill:()=>policyForm(null),
      collect:()=>transact("Collect","seat","collect",[me.address]),session:()=>useKey(CW.generatePrivateKey()),useKey:()=>useKey($("#key").value.trim()),disconnect(){me=null;D.close();after()}}[t.id];
    if(id)await id();
  }catch(e){toast(reason(e))}
});
document.addEventListener("input",(e)=>{if(e.target.id==="ptext"){ask.text=e.target.value;$("#verdict").innerHTML=checkResult()}});
document.documentElement.dataset.theme=store.get("theme")||(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");
render();loadConfig().then(load);
setInterval(()=>{if(!busy&&!D.open&&!document.hidden&&!["INPUT","TEXTAREA","SELECT"].includes(document.activeElement?.tagName)&&S.status==="ready")load()},60000);
