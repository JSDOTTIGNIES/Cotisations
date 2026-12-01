import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.49.4';
const env=(k:string)=>Deno.env.get(k)||'';
const db=createClient(env('SUPABASE_URL'),env('SUPABASE_SERVICE_ROLE_KEY'));
const site='https://jsdottignies.github.io/Cotisations/';
const cors={'Access-Control-Allow-Origin':'https://jsdottignies.github.io','Access-Control-Allow-Headers':'authorization, apikey, x-client-info, content-type','Access-Control-Allow-Methods':'POST, OPTIONS'};
const out=(x:unknown,s=200)=>new Response(JSON.stringify(x),{status:s,headers:{...cors,'Content-Type':'application/json'}});
const must=(r:any)=>{if(r.error)throw Error(r.error.message);return r.data};
const clean=(v:any,n=100)=>String(v??'').trim().slice(0,n);
Deno.serve(async req=>{if(req.method==='OPTIONS')return new Response(null,{headers:cors});if(req.method!=='POST')return out({error:'Méthode invalide'},405);try{
const multipart=req.headers.get('content-type')?.includes('multipart/form-data');const f=multipart?await req.formData():null;const b=f?Object.fromEntries(f):await req.json();
if(b.action==='catalog'){const s=must(await db.from('cot_seasons').select('*').eq('active',true).maybeSingle());if(!s||s.deadline&&Date.now()>Date.parse(s.deadline))return out({teams:[],closed:true});const teams=must(await db.from('cot_teams').select('*').eq('season_id',s.id).order('name'));const players=teams.length?must(await db.from('cot_players').select('id,team_id,first_name,last_name').in('team_id',teams.map((t:any)=>t.id)).eq('approved',true).order('last_name')):[];return out({season:s.name,teams,players});}
if(b.action==='register'){
const team=must(await db.from('cot_teams').select('*,cot_seasons!inner(active,deadline)').eq('id',b.team).single());if(!team.cot_seasons.active||team.cot_seasons.deadline&&Date.now()>Date.parse(team.cot_seasons.deadline))throw Error('Inscriptions fermées');
const email=clean(b.email,250),parent_name=clean(b.parent),phone=clean(b.phone,40),birth=clean(b.birth,10);if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!parent_name||!phone||!/^\d{4}-\d{2}-\d{2}$/.test(birth)||Date.parse(birth)>Date.now())throw Error('Coordonnées invalides');
if(!['online','transfer'].includes(b.method))throw Error('Mode invalide');
let player=b.player;if(player==='new'){const first_name=clean(b.first),last_name=clean(b.last);if(!first_name||!last_name)throw Error('Nom obligatoire');player=must(await db.from('cot_players').insert({team_id:team.id,first_name,last_name,approved:false}).select('id').single()).id;}else{must(await db.from('cot_players').select('id').eq('id',player).eq('team_id',team.id).eq('approved',true).single());}
for(const k of ['photo','certificate']){const file=f?.get(k);if(file instanceof File&&file.size&&(file.size>5242880||!['image/jpeg','image/png','image/webp',...(k==='certificate'?['application/pdf']:[])].includes(file.type)))throw Error('Document invalide (5 Mo maximum)');}
const entry=must(await db.from('cot_entries').insert({player_id:player,birth,parent_name,email,phone,total_cents:team.price_cents,method:b.method,status:b.method==='transfer'?'transfer_pending':'pending'}).select('id,reference').single());
for(const k of ['photo','certificate']){const file=f?.get(k);if(file instanceof File&&file.size){const path=entry.id+'/'+k;must(await db.storage.from('cot-documents').upload(path,file,{contentType:file.type}));must(await db.from('cot_entries').update({[k]:path}).eq('id',entry.id));}}
if(b.method==='transfer')return out({reference:entry.reference,amount:team.price_cents,iban:env('COT_IBAN')});
const r=await fetch('https://api.mollie.com/v2/payments',{method:'POST',headers:{Authorization:'Bearer '+env('MOLLIE_API_KEY'),'Content-Type':'application/json','Idempotency-Key':entry.id},body:JSON.stringify({amount:{currency:'EUR',value:(team.price_cents/100).toFixed(2)},description:'Cotisation JS Dottignies '+entry.reference,redirectUrl:site+'?retour=1',webhookUrl:env('SUPABASE_URL')+'/functions/v1/cotisations-webhook?token='+encodeURIComponent(env('WEBHOOK_SECRET')),metadata:{cot_entry_id:entry.id},locale:'fr_BE',method:'bancontact'})});const p=await r.json();if(!r.ok||!p.id||!p._links?.checkout?.href){must(await db.from('cot_entries').update({status:'failed'}).eq('id',entry.id));throw Error('Paiement indisponible');}must(await db.from('cot_entries').update({mollie_payment_id:p.id}).eq('id',entry.id));return out({checkout:p._links.checkout.href});}
const token=req.headers.get('authorization')?.replace(/^Bearer /i,'')||'';const {data:{user}}=await db.auth.getUser(token);if(!user)return out({error:'Connexion requise'},401);const role=must(await db.from('admin_users').select('user_id').eq('user_id',user.id).maybeSingle());if(!role)return out({error:'Accès interdit'},403);
if(b.action==='admin_list'){const result:any={};for(const t of ['seasons','teams','players','entries'])result[t]=must(await db.from('cot_'+t).select('*'));return out(result);}
if(b.action==='season')must(await db.from('cot_seasons').insert({name:clean(b.name)}));
else if(b.action==='activate'){must(await db.from('cot_seasons').update({active:false}).eq('active',true));must(await db.from('cot_seasons').update({active:true,deadline:b.deadline||null}).eq('id',b.id));}
else if(b.action==='team')must(await db.from('cot_teams').insert({season_id:b.season,name:clean(b.name),price_cents:Number(b.price)}));
else if(b.action==='player')must(await db.from('cot_players').insert({team_id:b.team,first_name:clean(b.first),last_name:clean(b.last)}));
else if(b.action==='approve')must(await db.from('cot_players').update({approved:true}).eq('id',b.id));
else if(b.action==='paid')must(await db.from('cot_entries').update({status:'paid',paid_at:new Date().toISOString()}).eq('id',b.id).eq('status','transfer_pending'));
else if(b.action==='cancel')must(await db.from('cot_entries').update({status:'admin_cancelled'}).eq('id',b.id));
else if(b.action==='refund')must(await db.from('cot_entries').update({refunded_at:new Date().toISOString()}).eq('id',b.id).eq('status','admin_cancelled').not('paid_at','is',null));
else if(b.action==='document'){const e=must(await db.from('cot_entries').select('photo,certificate').eq('id',b.id).single());if(!['photo','certificate'].includes(b.kind)||!e[b.kind])throw Error('Document absent');return out(must(await db.storage.from('cot-documents').createSignedUrl(e[b.kind],60)));}
else return out({error:'Action inconnue'},400);return out({ok:true});
}catch(e){console.error(e);return out({error:'Opération impossible. Vérifiez les données ou contactez le club.'},400);}});
