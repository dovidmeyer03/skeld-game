#!/usr/bin/env node
/* Playtest invariants for index.html (client only).
   Run: node tests/playtest-invariants.js        (needs the `playwright` package and its Chromium)
   Serves index.html from a built-in static server, blocks every request to the live relay/AI worker, and runs
   multiplayer checks through an in-process fake relay (welcome/hello/joined/player_joined/player_left/room_closed,
   host->player events and snapshots, player->host events). Each check drives state through the game's own globals. */
'use strict';
const http=require('http'),fs=require('fs'),path=require('path');
const {chromium}=require('playwright');
const HTML=fs.readFileSync(path.join(__dirname,'..','index.html'));
let PORT=0,browser=null,fails=0,passes=0;
const ok=(name,cond,detail)=>{if(cond){passes++;console.log('  ok   '+name);}else{fails++;console.log('  FAIL '+name+(detail?'  '+detail:''));}};

async function page(w,h,opts={}){const ctx=await browser.newContext({viewport:{width:w,height:h},hasTouch:!!opts.touch,isMobile:!!opts.touch});const p=await ctx.newPage();
 p.on('pageerror',e=>{fails++;console.log('  FAIL page error: '+e.message);});
 await p.route(/workers\.dev/,r=>r.abort());
 if(opts.relay)await p.routeWebSocket(/workers\.dev\/room\/.*\/ws/,ws=>opts.relay(ws));else await p.routeWebSocket(/workers\.dev/,ws=>ws.close());
 await p.goto(`http://127.0.0.1:${PORT}/index.html`);await p.waitForFunction(()=>window.__K);return p;}

function fakeRelay(){const R={rooms:{},n:0};R.handler=ws=>{const code=decodeURIComponent(ws.url().split('/room/')[1].split('/')[0]);const room=R.rooms[code]||(R.rooms[code]={peers:[]});
 const me={id:'c'+(++R.n),ws,name:'',isHost:false,joined:false};room.peers.push(me);
 const list=()=>room.peers.filter(q=>q.joined).map(q=>({clientId:q.id,name:q.name,isHost:q.isHost}));const send=(q,o)=>{try{q.ws.send(JSON.stringify(o));}catch(_){}};
 send(me,{type:'welcome',clientId:me.id});
 ws.onMessage(s=>{let m;try{m=JSON.parse(s);}catch(_){return;}
  if(m.type==='hello'){me.name=m.name;if(m.role==='host'){me.isHost=true;room.tok=room.tok||'tok';}me.joined=true;send(me,{type:'joined',clientId:me.id,hostToken:me.isHost?room.tok:undefined,players:list(),isHost:me.isHost});
   for(const q of room.peers)if(q!==me&&q.joined)send(q,{type:'player_joined',players:list(),player:{clientId:me.id,name:me.name,isHost:me.isHost}});return;}
  if(m.type==='ping'){send(me,{type:'pong',time:Date.now()});return;}
  const out=Object.assign({},m,{from:me.id});delete out.to;
  if(me.isHost){for(const q of room.peers)if(q!==me&&q.joined&&(!m.to||m.to===q.id))send(q,out);}else{const h=room.peers.find(q=>q.joined&&q.isHost);if(h)send(h,out);}});
 ws.onClose(()=>{room.peers=room.peers.filter(q=>q!==me);if(!me.joined)return;me.joined=false;
  if(me.isHost)setTimeout(()=>{if(!room.peers.some(q=>q.joined&&q.isHost))for(const q of room.peers)if(q.joined)send(q,{type:'room_closed',reason:'host_left'});},5000);
  else for(const q of room.peers)if(q.joined)send(q,{type:'player_left',clientId:me.id,players:list()});});
 me.kill=()=>{try{ws.close();}catch(_){}};};return R;}
async function room(){const R=fakeRelay();const host=await page(1280,720,{relay:R.handler}),cl=await page(390,844,{relay:R.handler});
 await host.evaluate(()=>netConnect('host','TESTROOM','Hosty'));await host.waitForFunction(()=>NET.myId&&NET.ws);
 await cl.evaluate(()=>netConnect('player','TESTROOM','Cli'));await cl.waitForFunction(()=>NET.myId&&NET.players.length===2);await host.waitForFunction(()=>NET.players.length===2);
 return {R,host,cl,close:async()=>{await host.context().close();await cl.context().close();}};}

const VIEWS=[[360,740],[390,844],[430,932],[768,1024],[1280,720],[1920,1080],[844,390]];

async function hudLayout(){console.log('HUD top bar / action buttons (#3 #5 #8 #9)');for(const [w,h] of VIEWS){const p=await page(w,h);
 const bad=await p.evaluate(()=>{const out=[];const hit=(a,b)=>a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y;
  for(const ghost of [0,1])for(const sab of [null,'melt','o2'])for(const open of [0,1])for(const imp of [0,1]){__K.newGame({imp:!!imp});G.mode='play';G.tasksOpen=!!open;G.player.alive=!ghost;if(sab)startSab(sab);render();
   const H=UI.hud,R=[['bar',H.bar],['label',H.label],['banner',H.banner],['sub',H.sub],['tasks',H.tasks]].filter(q=>q[1]);const ic=UI.hits.filter(h=>h.y<SA.t+110&&h.x>W/2);
   for(let i=0;i<R.length;i++){for(const q of ic)if(hit(R[i][1],q))out.push([ghost,sab,open,R[i][0]+' under icon']);for(let j=i+1;j<R.length;j++)if(R[i][0]!=='bar'||R[j][0]!=='label')if(hit(R[i][1],R[j][1]))out.push([ghost,sab,open,R[i][0]+'x'+R[j][0]]);}
   for(const k in UI.slots){const s=UI.slots[k];if(s.x-s.r<SA.l||s.x+s.r>W-SA.r||s.y-s.r<SA.t||s.y+s.r>H-SA.b)out.push([k+' button off-screen']);}}
  return out;});ok(`${w}x${h}`,!bad.length,JSON.stringify(bad.slice(0,3)));await p.context().close();}}

async function meetingLayout(){console.log('Meeting layout (#6 #7 E H)');for(const [w,h] of VIEWS){const p=await page(w,h);
 const bad=await p.evaluate(()=>{__K.setCfg(Object.assign({},__K.CFG,{discTime:60,voteTime:300}));__K.newGame({imp:false});G.mode='play';callMeeting('button',G.player,null);const M=G.M;
  for(let i=0;i<20;i++)M.lines.push({who:1+(i%8),text:'Line '+i+' about who was where and why it matters'});M.shown=M.lines.length;const out=[];const hit=(a,b)=>a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y;
  for(const st of ['ai','mixed','fallback','quota'])for(const chat of [0,1])for(const ph of ['discuss','vote']){G.aiStatus=st;M.phase=ph;M.chatOpen=!!chat;M.sel=G.agents[G.agents.length-1].id;render();const L=M.layout,C=M.chatRect;
   const tiles=UI.hits.filter(h=>h.y>=L.grid.y-1&&h.y<L.grid.y+L.grid.h&&h.x>=L.grid.x-4);if(ph==='vote'&&tiles.length<G.agents.length)out.push('missing tile hits');
   if(C){for(const t of tiles)if(hit(t,C)){out.push('tile/confirm under chat');break;}if(C.y+C.h>L.foot.y+2)out.push('chat over footer');}
   const f=M.countFit;for(const ln of f.lines){ctx.font='800 '+f.fs+'px system-ui,sans-serif';if(ctx.measureText(ln).width>L.count.w-10)out.push('counter cut: '+ln);}
   if(f.lines.join(' · ')!==meetCountText(M,G.agents.filter(a=>a.alive).length,Object.keys(M.votes).length))out.push('counter text lost');}
  return [...new Set(out)];});ok(`${w}x${h}`,!bad.length,bad.join('; '));await p.context().close();}}

async function worldChecks(){console.log('World: labels, respawn, movement, arrows (#1 #2 #4 A G K)');const p=await page(390,844);
 const r=await p.evaluate(()=>{const out={};
  // labels: random piles never produce overlapping drawn labels; markers sit above their label
  let overlap=0,markBad=0;for(let n=0;n<200;n++){const L=[];for(let i=0;i<8;i++)L.push({a:{id:i,name:['Red','Orange','Yellow','Purple','Pink','Lime','White','Cyan'][i],isPlayer:i===0},x:Math.random()*60,y:Math.random()*40,mark:i===3?'#f00':null,partner:i===5});
   const P=layoutNames(L,[],t=>t.length*6);for(let i=0;i<P.length;i++){for(let j=i+1;j<P.length;j++){const a=P[i].r,b=P[j].r;if(a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y&&!(P[i].e.a.isPlayer||P[j].e.a.isPlayer||P[i].e.mark||P[j].e.mark))overlap++;}
    if(P[i].e.mark){const m={x:P[i].e.x-10,y:P[i].top-28,w:20,h:28};if(m.y+m.h>P[i].r.y+0.01)markBad++;for(let j=0;j<P.length;j++){const b=P[j].r;if(j!==i&&m.x<b.x+b.w&&m.x+m.w>b.x&&m.y<b.y+b.h&&m.y+m.h>b.y)markBad++;}}}}
  out.labelOverlap=overlap;out.markerBad=markBad;
  // respawn ring: standable and spaced
  out.seats=[4,6,8,10].map(n=>{const S=seatSpots(n);let md=1e9;for(let i=0;i<n;i++)for(let j=i+1;j<n;j++)md=Math.min(md,dist(S[i].x,S[i].y,S[j].x,S[j].y));return S.every(q=>canStand(q.x,q.y,11))&&md>=SEAT_MIN;});
  // wedge: from the north respawn seat, steering due south gets past the bell
  const a={x:BELL.x,y:seatSpots(10)[0].y};for(let i=0;i<120;i++)slideStep(a,0,PSPD/60);out.wedge=Math.round(a.y-seatSpots(10)[0].y);
  return out;});
 ok('name labels never overlap (200 random piles)',r.labelOverlap===0,'overlaps '+r.labelOverlap);ok('alert marker sits above its label and clear of other labels',r.markerBad===0,'bad '+r.markerBad);
 ok('respawn seats standable and >= SEAT_MIN apart (4/6/8/10 players)',r.seats.every(Boolean),JSON.stringify(r.seats));ok('steering south from the respawn seat passes the bell',r.wedge>90,'moved '+r.wedge+' px');
 await p.context().close();
 // regression: player overlapping the Security camera desk at (340,520) holding left (real key events, ~1.5 s)
 {const q=await page(1280,720);await q.evaluate(()=>{__K.newGame({imp:false});G.mode='play';G.t=20;G.killCD=1e9;G.sabCD=1e9;for(const a of G.agents)if(!a.isPlayer){a.x=100;a.y=100;}G.player.x=340;G.player.y=520;});
  const ok0=await q.evaluate(()=>!canStand(340,520,11));await q.keyboard.down('a');await q.waitForTimeout(1500);await q.keyboard.up('a');
  const e=await q.evaluate(()=>({x:G.player.x,y:G.player.y,st:canStand(G.player.x,G.player.y,11),m:G.mode}));
  ok('desk wedge: from (340,520) holding left for 1.5 s the player moves and ends standable',ok0&&e.m==='play'&&e.st&&340-e.x>40,JSON.stringify(e));
  const em=await q.evaluate(()=>{let n=0,bad=0;for(let k=0;k<4000&&n<300;k++){const x=Math.random()*WW,y=Math.random()*WH;if(canStand(x,y,11)||![[0,12],[0,-12],[12,0],[-12,0]].some(d=>canStand(x+d[0],y+d[1],11)))continue;n++;const a={x,y},t=Math.random()*TAU;for(let i=0;i<90;i++)slideStep(a,Math.cos(t)*PSPD/60,Math.sin(t)*PSPD/60);if(!canStand(a.x,a.y,11))bad++;}return [n,bad];});
  ok('any start overlapping an obstacle steps out to a standable spot (300 random)',em[0]>=100&&em[1]===0,JSON.stringify(em));await q.context().close();}}

async function botChecks(){console.log('Bots: crisis duty, votes, ghost chat (C D F)');const p=await page(390,844);
 const r=await p.evaluate(()=>{const out={};
  out.melt=['idle','pad0','pad1'].map(sc=>{__K.newGame({imp:false});G.mode='play';G.t=30;const crew=G.agents.filter(a=>!a.imp&&!a.isPlayer);for(const a of crew.slice(2))a.alive=false;G.killCD=1e9;startSab('melt');const S=G.sab;
   for(let i=0;i<60*40&&G.sab&&G.mode==='play';i++){if(sc!=='idle'){const fp=S.pts[sc==='pad0'?0:1];G.player.x=fp.sx;G.player.y=fp.sy;S.playerHold=fp.idx;}updateCore(1/60);}return !G.sab&&G.mode==='play';});
  {__K.newGame({imp:true});G.mode='play';G.t=40;const P=G.player,A=G.agents;const R1=ROOMS.find(q=>/Med/.test(q.name)),R2=ROOMS.find(q=>/Bridge/.test(q.name));const z=snap(R1.x+R1.w/2,R1.y+R1.h/2);
   const v=A.find(a=>!a.imp&&!a.isPlayer);v.x=z.x;v.y=z.y;P.x=z.x;P.y=z.y;doKill(P,v,[]);const d=G.deaths[G.deaths.length-1];const bots=A.filter(a=>a.alive&&!a.imp&&!a.isPlayer).slice(0,3);for(const b of bots)b.snaps.push({t:d.t-1,seen:[[P.id,d.room]]});
   callMeeting('body',bots[0],G.bodies[0]);const M=G.M;M.phase='discuss';M.aiOn=true;playerSay('I was in '+R2.name+' the whole time');for(const b of bots.slice(1))chatClaims('I saw '+P.name+' in '+d.room+' right before',b);
   const inn=A.find(a=>a.alive&&!a.imp&&!a.isPlayer&&!bots.includes(a));for(const a of A)if(a.alive&&!a.human)a.aiVote=inn.id;out.votes=A.filter(a=>a.alive&&!a.human&&!a.imp).map(a=>botVote(a,M)===P.id);
   for(const a of A)if(a.alive&&!a.human)a.aiVote='skip';M.claims=[];M.alibi={};out.noEvidence=A.filter(a=>a.alive&&!a.human&&!a.imp&&!a.witness.length).every(a=>botVote(a,M)==='skip');}
  {let dups=0;for(let g=0;g<6;g++){__K.newGame({imp:false});G.mode='play';G.player.alive=false;for(const a of G.agents.slice(1,6))if(!a.imp)a.alive=false;callMeeting('button',G.agents.find(a=>a.alive),null);const M=G.M;M.phase='discuss';
   for(let i=0;i<60*150;i++){if(Math.random()<0.003)M.gbReplyT=0.01;ghostBotsTick(M,1/60);}const seen={};for(const l of M.lines)if(l.ghost){const k=l.who+'|'+l.text;if(seen[k])dups++;seen[k]=1;}}out.dups=dups;}
  return out;});
 ok('meltdown fixed with 2 crew bots (player idle / on pad 0 / on pad 1)',r.melt.every(Boolean),JSON.stringify(r.melt));ok('crew bots vote the killer placed at the scene despite AI votes for an innocent',r.votes.every(Boolean),JSON.stringify(r.votes));
 ok('no evidence: AI vote is kept',r.noEvidence);ok('no duplicate ghost line in a meeting',r.dups===0,'dups '+r.dups);await p.context().close();}

async function aiSayBudget(){console.log('AI say budget (cleanSay)');const p=await page(390,844);
 const r=await p.evaluate(()=>{const K=window.__K,M=K.AI_SAY_MAX,w='Thanks Red, love the outfit too! I saw Blue leave Med Lab right before the body was found, then Cyan came out of Records. ';
  const exact=w.repeat(4).slice(0,M).trim(),long=w.repeat(5),cut=K.cleanSay(long),ctl=K.cleanSay('a\u0007b\n\n c  ');
  return {M,exact:K.cleanSay(exact)===exact,cutLen:cut.length,cutEll:cut.endsWith('…'),cutWord:!/\S…$/.test(cut)||long.startsWith(cut.slice(0,-1)+' '),opening:cut.startsWith('Thanks Red, love the outfit too!'),ctl,c121:K.cleanSay('x'.repeat(121)).length};});
 ok('AI_SAY_MAX is 240 (relay SAY_MAX)',r.M===240,'AI_SAY_MAX='+r.M);
 ok('a say of exactly 240 chars passes through untouched',r.exact);
 ok('longer says are cut at a word boundary within 240 chars, with an ellipsis',r.cutLen<=240&&r.cutLen>200&&r.cutEll&&r.cutWord,JSON.stringify(r));
 ok('the opening answer to the addressee survives the cut',r.opening);
 ok('sanitizing unchanged (control chars and runs of spaces collapse)',r.ctl==='a b c',JSON.stringify(r.ctl));
 ok('a 121-char say is no longer cut (old cap was 120)',r.c121===121);
 const src=HTML.toString(),calls=[...src.matchAll(/\bcleanSay\(/g)].length,body=(src.match(/function cleanSay\(t\)\{[^\n]*/)||[''])[0];
 ok('cleanSay: one definition + one call site, no 120/118 literals left in it',calls===2&&!/\b(120|118|60)\b/.test(body)&&/AI_SAY_MAX/.test(body),'cleanSay( occurrences '+calls);
 const q=await p.evaluate(()=>{__K.newGame({imp:false});G.mode='play';G.t=30;callMeeting('button',G.player,null);const M=G.M;M.phase='discuss';const A=G.agents,bot=A.find(a=>a.alive&&!a.human&&!a.imp),o=A.filter(a=>a!==bot).map(a=>a.id);
  M.lines=[{who:o[0],text:bot.name+', nice outfit by the way.'},{who:o[1],text:bot.name+', why were you following me?'}];for(let k=0;k<34;k++)M.lines.push({who:o[k%5],text:'Line '+k+': I was doing tasks in Records and Navigation, then walked past Storage and the Reactor without seeing anything odd at all today.'});M.shown=M.lines.length;
  const s=aiBody(bot,M),j=JSON.parse(s);return {bytes:new TextEncoder().encode(s).length,c:j.chat.some(c=>/outfit/.test(c.text)),q:j.chat.some(c=>/following/.test(c.text)),newest:/^Line 33:/.test(j.chat[j.chat.length-1].text)};});
 ok('AI request: lines speaking to the bot survive the 30-line and 4000-byte chat cuts',q.c&&q.q&&q.newest&&q.bytes<=4000,JSON.stringify(q));
 await p.context().close();}

async function deathNotice(){console.log('Own death notice (B)');const p=await page(390,844);
 await p.evaluate(()=>{__K.newGame({imp:false});G.mode='play';G.t=20;const k=G.agents.find(a=>a.imp);doKill(k,G.player,[]);callMeeting('body',G.agents.find(a=>a.alive&&!a.imp),G.bodies[0]);});
 ok('meeting right after the kill keeps the death notice',await p.evaluate(()=>!!G.deathNote));await p.context().close();}

async function mpChecks(){console.log('Multiplayer (#10 #11 #13, ghost snapshots, round epoch)');
 {const {host,cl,close}=await room();await host.evaluate(()=>hostStart({forceImp:[2]}));await cl.waitForFunction(()=>G.mode==='play');await cl.waitForTimeout(300);
  await host.evaluate(()=>{const a=G.agents[1];const z=snap(STN.scan.x,STN.scan.y);a.x=z.x;a.y=z.y;});await cl.waitForTimeout(500);await cl.evaluate(()=>openMG(__K.MG_scan()));await cl.waitForTimeout(1200);
  const on=await host.evaluate(()=>G.agents[1].vis);await cl.evaluate(()=>closeMG());await cl.waitForTimeout(800);await host.evaluate(()=>{const a=G.agents[1];a.x=BELL.x;a.y=BELL.y+60;});await cl.waitForTimeout(1200);
  ok('scan halo on while scanning, off after closing and walking away',on==='scan'&&await host.evaluate(()=>G.agents[1].vis===null)&&await cl.evaluate(()=>G.player.vis===null));
  await host.evaluate(()=>{const a=G.agents[1];a.alive=false;a.role='guardian';a.abCD=0;sendPriv(a);const t=G.agents[3];t.x=a.x+30;t.y=a.y;t.path=[];t.wait=99;t.cur={x:t.x,y:t.y,dur:99};});await cl.waitForTimeout(1000);
  await cl.evaluate(()=>{computeTargets();doAbility();});ok('guardian cast: toast + burst for the client caster',await cl.evaluate(()=>!!G.toast&&G.fx.some(f=>f.type==='shieldon')&&/GUARD \d/.test(abilityState().label)));
  const sz=await host.evaluate(()=>{const v=G.agents[1];G.gch=[];for(let i=0;i<60;i++)gchPush(3,'x'.repeat(250)+i);callMeeting('button',G.agents[3],null);const M=G.M;for(let i=0;i<60;i++)M.lines.push({who:4+(i%4),text:'y'.repeat(260)+i,ghost:i%2===0});M.shown=M.lines.length;return JSON.stringify({type:'snapshot',data:filterSnap(buildSnap(),v)}).length;});
  ok('ghost viewer meeting snapshot fits the 16000-char send cap',sz<16000,'size '+sz);await close();}
 {const {R,host,cl,close}=await room();const st=()=>cl.evaluate(()=>G.mode==='lobby'&&G.busy?busyText():G.mode);
  await host.evaluate(()=>hostStart({forceImp:[2]}));await cl.waitForFunction(()=>G.mode==='play');await cl.waitForTimeout(300);
  R.rooms.TESTROOM.peers.find(q=>!q.isHost).kill();await cl.waitForTimeout(2500);ok('dropped mid-round: told a bot kept the seat',/disconnected/.test(await st()));
  await host.evaluate(()=>endGame(true,'test'));await cl.waitForTimeout(500);ok('round ends while waiting: lobby says the round has ended',/has ended/.test(await st()));
  R.rooms.TESTROOM.peers.find(q=>!q.isHost).kill();await cl.waitForTimeout(2500);ok('reconnect during the end screen: not "in progress"',/has ended/.test(await st()));
  R.rooms.TESTROOM.peers.find(q=>q.isHost).kill();await host.waitForTimeout(50);await host.evaluate(()=>hostToLobby());await host.waitForTimeout(3000);ok('host returns to lobby while reconnecting: players reach the lobby',await cl.evaluate(()=>G.mode==='lobby'&&!G.busy));await close();}
 {const {host,cl,close}=await room();await host.evaluate(()=>{hostStart();hostStart();});await cl.waitForFunction(()=>G.ep);ok('double START gives one round',await host.evaluate(()=>G.ep)===await cl.evaluate(()=>G.ep));
  await cl.waitForFunction(()=>G.mode==='play');await cl.evaluate(()=>{const o=clientRecv;let drop=true;window.clientRecv=function(m){if(drop&&m.data&&(m.data.k==='lobby'||(m.data.k==='start'&&!m.data.resync))){if(m.data.k==='start')drop=false;return;}return o(m);};});
  await host.evaluate(()=>hostToLobby());await host.waitForTimeout(300);await host.evaluate(()=>hostStart());await cl.waitForTimeout(2500);
  ok('client that missed a start resyncs the agent list (no misaligned names)',JSON.stringify(await host.evaluate(()=>G.agents.map(a=>a.name)))===JSON.stringify(await cl.evaluate(()=>G.agents.map(a=>a.name))));await close();}}

(async()=>{const srv=http.createServer((q,r)=>{if(q.url.split('?')[0]==='/index.html'){r.writeHead(200,{'content-type':'text/html'});r.end(HTML);}else{r.writeHead(404);r.end();}});await new Promise(res=>srv.listen(0,'127.0.0.1',res));PORT=srv.address().port;
 browser=await chromium.launch();
 try{for(const t of [hudLayout,meetingLayout,worldChecks,botChecks,aiSayBudget,deathNotice,mpChecks])await t();}finally{await browser.close();srv.close();}
 console.log(`\n${passes} passed, ${fails} failed`);process.exit(fails?1:0);})();
