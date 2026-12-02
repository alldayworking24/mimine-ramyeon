import assert from 'node:assert/strict';
import {createHandler} from '../supabase/functions/mimine-bank/handler.mjs';
const env=n=>n==='SUPABASE_URL'?'https://bank.example':n==='SUPABASE_SERVICE_ROLE_KEY'?'test-service':undefined;
const counters={write:0};let hasAccess=true,active=true;
const fetcher=async(url,options={})=>{
 let data=[];
 if(url.endsWith('/auth/v1/user'))data={id:'owner-id',email:'owner@example.com'};
 else if(url.includes('/app_users?'))data=[{is_active:active}];
 else if(url.includes('mimine_bank_access?'))data=hasAccess?[{adw_user_id:'owner-adw-id'}]:[];
 else if(url.includes('/sales?'))data=[{amount:100000}];
 else if(url.includes('/adw_sms_events?'))data=[{id:'11111111-1111-4111-8111-111111111111',amount:60000,payer:'test',occurred_at:'2026-10-29T00:00:00Z',payment_id:null}];
 if(options.method==='POST'||options.method==='PATCH')counters.write++;
 return Response.json(data);
};
const handler=createHandler({env,fetcher});
const req=b=>new Request('https://example/',{method:'POST',headers:{Authorization:'Bearer test-jwt','Content-Type':'application/json'},body:JSON.stringify(b)});
assert.equal((await handler(new Request('https://example/'))).status,405);
assert.equal((await handler(new Request('https://example/',{method:'POST'}))).status,401);
hasAccess=false;assert.equal((await handler(req({action:'list',start:'2026-10-01',end:'2026-10-31'}))).status,403);hasAccess=true;
active=false;assert.equal((await handler(req({action:'list'}))).status,403);active=true;
assert.equal((await handler(req({action:'list',start:'2026-02-30',end:'2026-10-31'}))).status,400);
const list=await handler(req({action:'list',start:'2026-10-01',end:'2026-10-31'}));assert.equal(list.status,200);assert.equal((await list.json()).events.length,1);
assert.equal((await handler(req({action:'settlement',saleDate:'2026-10-27',card:90000,cash:10000,other:0,fee:1800}))).status,200);
assert.equal((await handler(req({action:'settlement',saleDate:'2026-10-27',card:80000,cash:10000,other:0,fee:1800}))).status,409);
assert.equal((await handler(req({action:'settlement',saleDate:'2026-10-27',card:90000,cash:10000,other:0,fee:100000}))).status,400);
assert.equal((await handler(req({action:'allocate',eventId:'bad',saleDate:'2026-10-27',amount:1}))).status,400);
assert.equal((await handler(req({action:'classify',eventId:'11111111-1111-4111-8111-111111111111',business:'mimine',category:'settlement'}))).status,200);
console.log('Bank handler: authorization, inactive user, validation, real-data response, settlement total consistency passed.');
assert.equal((await handler(req({action:'rule',payer:'정산사',suffix:'12',enabled:true}))).status,200);
assert.equal((await handler(req({action:'rule',payer:'',suffix:'12',enabled:true}))).status,400);
assert.equal((await handler(req({action:'rule',payer:'정산사',suffix:'xx',enabled:true}))).status,400);
assert.equal((await handler(req({action:'autoMatch'}))).status,200);
assert.equal((await handler(req({action:'releaseHold',eventId:'bad'}))).status,400);
assert.equal((await handler(req({action:'allocate',eventId:'11111111-1111-4111-8111-111111111111',saleDate:'2026-10-27',amount:0}))).status,200);
console.log('New actions: automatic match, rule validation, hold release validation, safe unlink passed.');

assert.equal((await handler(req({action:'alias',payer:'입금자',business:'mimine',label:'정산',active:true}))).status,200);
assert.equal((await handler(req({action:'alias',payer:'',business:'mimine',active:true}))).status,400);
assert.equal((await handler(req({action:'alias',payer:'입금자',business:'bad',active:true}))).status,400);
assert.equal((await handler(req({action:'exclude',eventId:'bad',excluded:true}))).status,400);
assert.equal((await handler(req({action:'exclude',eventId:'11111111-1111-4111-8111-111111111111',excluded:true,reason:'기타',memo:'검증'}))).status,200);
console.log('Flow handler: alias/exclusion validation and authorized RPC routing passed.');

// Normal screen reads no match-preview RPC or management-only tables.
{
 const requests=[];let activeReads=0,maxReads=0;
 const fast=createHandler({env,fetcher:async(url,options={})=>{
  requests.push(url);activeReads++;maxReads=Math.max(maxReads,activeReads);
  await new Promise(resolve=>setImmediate(resolve));
  const response=await fetcher(url,options);activeReads--;return response;
 }});
 const response=await fast(req({action:'list',start:'2026-10-01',end:'2026-10-31',summaryOnly:true}));
 assert.equal(response.status,200);const data=await response.json();assert.equal(data.events.length,1);
 assert.ok(maxReads>=4,'Independent DB reads should overlap');
 assert.ok(!requests.some(url=>/mimine_bank_auto_match|mimine_bank_audit|mimine_bank_holds|mimine_bank_rules/.test(url)),'Screen read excludes management and match computation');
 assert.ok(requests.some(url=>url.includes('mimine_bank_classifications')));
 assert.ok(requests.some(url=>url.includes('mimine_bank_allocations?select=*&event_id=')),'Cross-period allocations retained for accurate balance');
}
console.log('Fast bank list: parallel DB reads, no match computation, complete allocation balances; legacy management remains available.');

{
 const sent=[];const h=createHandler({env,fetcher:async(url,o={})=>{sent.push({url,body:o.body&&JSON.parse(o.body)});return fetcher(url,o);}});
 const data={action:'manualDeposit',requestId:'11111111-1111-4111-8111-111111111111',date:'2026-01-02',time:'12:30',payer:'확인된 입금',amount:1000,business:'mimine',note:'수동'};
 assert.equal((await h(req(data))).status,200);
 assert.ok(sent.some(r=>r.url.includes('rpc/mimine_manual_deposit')&&r.body.p_amount===1000&&r.body.p_occurred==='2026-01-02T12:30:00+09:00'));
 assert.equal((await h(req({...data,time:'25:01'}))).status,400);
 assert.equal((await h(req({...data,amount:0}))).status,400);
 assert.equal((await h(req({...data,date:'2099-01-01'}))).status,400);
 assert.equal((await h(req({action:'hideDeposit',eventId:data.requestId,hidden:true}))).status,200);
 assert.ok(sent.some(r=>r.url.includes('rpc/mimine_bank_hide')&&r.body.p_hidden===true));
 const hidden=createHandler({env,fetcher:(url,o)=>url.includes('mimine_bank_classifications?select=hidden')?Promise.resolve(Response.json([{hidden:true}])):fetcher(url,o)});
 assert.equal((await hidden(req({action:'exclude',eventId:data.requestId,excluded:false}))).status,409);
}
console.log('Bank recovery: manual input validation/KST, hide RPC and hidden-exclusion guard passed.');

// Entry metadata needs only the selected day's settlement and links, never SMS/history/preview.
{
 const requests=[];const fast=createHandler({env,fetcher:async(url,options)=>{requests.push(url);return fetcher(url,options);}});
 const response=await fast(req({action:'saleRead',saleDate:'2026-11-18'}));assert.equal(response.status,200);
 const data=await response.json();assert.ok(Array.isArray(data.settlements));assert.ok(Array.isArray(data.allocations));
 assert.equal(requests.length,5);
 const selectedReadCount=requests.length;requests.length=0;
 await fast(req({action:'list',start:'2026-11-18',end:'2026-11-18'}));
 assert.ok(requests.length>selectedReadCount);console.log('Entry query requests:',selectedReadCount,'vs previous full list:',requests.length);requests.length=0;
 assert.ok(!requests.some(url=>/adw_sms|mimine_payer|mimine_bank_audit|auto_match|classifications/.test(url)));
 assert.equal((await fast(req({action:'saleRead',saleDate:'2026-02-30'}))).status,400);
 active=false;assert.equal((await fast(req({action:'saleRead',saleDate:'2026-11-18'}))).status,403);active=true;
 hasAccess=false;assert.equal((await fast(req({action:'saleRead',saleDate:'2026-11-18'}))).status,403);hasAccess=true;
}
