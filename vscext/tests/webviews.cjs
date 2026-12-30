// Run with node tests/webviews.cjs in vscext. Outputs only fixtures ignored by vsce.
const fs = require('fs');
const api =
  'const log=[];window.acquireVsCodeApi=()=>({postMessage:m=>{log.push(m);if(m.type==="ready")window.liveCheck?.()},getState:()=>null,setState:()=>{}});window.onerror=msg=>{document.body.textContent="ERROR "+msg;document.title="FAIL"};const feed=data=>window.dispatchEvent(new MessageEvent("message",{data}));function check(ok){if(!ok)throw Error("check failed "+JSON.stringify(log.slice(-3)))}';
function page(name, html, steps) {
  const css = (f) => '<link rel="stylesheet" href="../media/' + f + '.css">';
  const js = (f) => '<script src="../media/' + f + '.js"></script>';
  fs.writeFileSync(
    'tests/' + name + '.tmp.html',
    '<!doctype html><meta charset="utf-8">' +
      css('base') +
      css(name === 'dock' ? 'dock' : 'studio') +
      '<body>' +
      html +
      '<script>' +
      api +
      '</script>' +
      (name === 'live'
        ? '<script type="module">' + fs.readFileSync('media/live.js', 'utf8') + '</script>'
        : (name === 'dock' ? ['shared', 'dock'] : ['shared', 'now', 'studio']).map(js).join('')) +
      '<script>' +
      steps +
      '</script>',
  );
}

// Helpers in the page: buttons by their text, and nothing may stick out sideways.
const tools = [
  "const all=(q,r=document)=>[...r.querySelectorAll(q)],text=()=>document.querySelector('main').textContent",
  "const buttons=(r=document)=>all('button',r).map(b=>b.textContent),has=(t,r)=>buttons(r).includes(t),find=(t,r=document)=>all('button',r).find(b=>b.textContent==t),press=(t,r)=>find(t,r).click(),last=()=>log.at(-1)",
  "function fits(){const bad=all('body *').filter(e=>{if(!e.getClientRects().length||e.closest('.menu>div'))return false;const c=getComputedStyle(e);const scrolls=c.overflowY=='auto'||c.overflowX=='auto';if(scrolls&&e.scrollWidth>e.clientWidth+1&&!['INPUT','TEXTAREA','SELECT'].includes(e.tagName))return true;return e.getBoundingClientRect().right>innerWidth+1&&!e.closest('.cut')});check(document.documentElement.scrollWidth<=innerWidth+1);if(bad.length)throw Error('sticks out: '+bad[0].tagName+'.'+bad[0].className)}",
  // Hostile data: very long names, hundreds of files, domains and alerts.
  "const long='very-long-name-without-any-space-'.repeat(6),many=n=>Array.from({length:n},(_,i)=>i)",
  "const domain='registry.npmjs.org.'+'long-label-'.repeat(5)+'x.evil.example.com'",
  "const changes={total:600,files:many(500).map(i=>({kind:i%2?'added':'changed',path:'src/'+long+'/'+i+'.ts',runs:i==0}))}",
  "const alerts={when:'29.12.2026 14:00',kind:'session',items:many(60).map(i=>({path:long+i+'.exe',change:'added',entry:'file',reason:'Program or script that Windows can run.',detail:'',canDelete:true}))}",
  "const base={version:'1',theme:'atrament',sidebar:true,wide:false,features:['gui','install','attachShell','windowsSandboxAsk'],project:{name:'ridge',id:'r',path:'D:/r'},sessions:[],volumes:[],domains:[{name:'pypi.org'}],tokenStored:true,images:{state:'ok',built:'2026-12-30 10:00',missing:[]},provider:{id:'claude',name:'Claude Code',inImage:true,asks:true},providers:[{id:'claude',name:'Claude Code'},{id:'codex',name:'Codex'}],agentImage:{selected:'local',options:[{name:'local',built:true}]},windowsSandbox:{available:true,policy:'Ask',mode:'Headless',running:false,lockHeldBy:null,hasLog:true},changes:{total:0,files:[]}}",
  "const run={session:{mode:'normal',since:'14:20'},sessions:[{id:'r',name:'ridge',mode:'normal',provider:'Claude Code',image:'local',agent:'claude-r',mine:true}],net:{blocked:[{domain:'fonts.gstatic.com',count:4}],requests:[['pypi.org',6]]},web:{open:[3000],loopback:[5173],previewPort:3000},internetOpen:false}",
  "const other={id:'b',name:long,path:'D:/'+long,mode:'bypass',provider:'Codex',since:'09:05',agent:'claude-b',canOpen:true}",
  "const DIFF={status:'ok',more:3,lines:[{t:'@',s:'line 1'},{t:'-',a:1,s:'<img src=x onerror=alert(1)>'},{t:'+',b:1,s:long.repeat(4)}]}",
].join(';');

page(
  'dock',
  '<main id="root"></main>',
  [
    tools,
    "const set=x=>feed({type:'state',state:{...base,...x}})",
    "set({setup:[{id:'wslc',done:true},{id:'host',done:false,missing:['loopback']},{id:'git',done:true},{id:'images',done:false},{id:'key',done:false}],images:{state:'missing',built:'',missing:['claude-sandbox:local']},tokenStored:false})",
    "check(text().includes('Setup 2 of 5')&&!has('▶ Start session'));press('2Safe host settings');check(text().includes('Setup')&&has('Check again'));press('4Build the images');press('Build now');check(last().action=='rebuildImages')",
    "set({lastSession:{when:'yesterday',flagged:0},updateDue:'Updated 9 days ago'});press('▶ Start session');check(last().action=='start');press('Continue');check(last().action=='continue');press('Choose a conversation…');check(last().action=='resume');press('Update all');check(last().action=='updateImages')",
    "press('Bypass');check(last().action=='startBypass');press('Shell only');check(last().action=='shell');press('⚙');check(last().action=='settings')",
    "set({starting:true});check(find('Starting…').disabled&&!has('▶ Start session')&&!has('Bypass'))",
    "set({...run,changes:{total:9,files:many(9).map(i=>({kind:'changed',path:'f'+i}))}});check(all('.item[data-path]').length==5);press('Review 9 changes ↗');check(last().action=='look');all('.item[data-path]')[1].click();check(last().arg=='f1')",
    "press('Allow');check(last().action=='allowDomain'&&last().arg=='fonts.gstatic.com');press('Open in browser');check(last().action=='openBrowser'&&last().arg=='3000');check(buttons().filter(t=>t=='VS Code tab').length==2&&has('Close'));press('■ Stop');check(last().action=='stop')",
    "check(has('Shell')&&has('Root shell (internet)')&&has('Allow all sites…')&&!has('Show terminal'));set({...run,terminalIntegrated:true,features:['gui']});check(has('Show terminal')&&!has('Shell')&&!has('Root shell (internet)'))",
    "set({...run,internetOpen:true});press('Back to allowlist');check(last().action=='setInternet'&&last().arg=='allowlist')",
    "feed({type:'questions',state:{canInstall:true,install:{token:'t',packages:['curl'],reason:'<img src=bad>',expires:Date.now()+6e4}}});check(!document.querySelector('img')&&text().includes('Waiting for you'));press('Install');check(last().action=='installPkg'&&last().arg=='t')",
    "feed({type:'questions',state:{denied:true,win:{id:'w',reason:'tests',command:'ver',expires:Date.now()+6e4}}});press('Allow for this session');check(last().action=='allowWin'&&has('Allow Windows commands after all'));feed({type:'questions',state:{}})",
    "set({alerts:{...alerts,items:alerts.items.slice(0,2)}});check(text().includes('2 files to check'));press('Look ↗');check(last().action=='look'&&last().arg.endsWith('0.exe'));press('Delete');check(last().action=='alertDelete');press('Keep');check(last().action=='alertOk')",
    // A domain that the agent asks for.
    "const site=d=>feed({type:'questions',state:{site:{id:'s',token:'k',domains:d,reason:'<img src=x>',expires:Date.now()+6e4}}});set({...run});site(['pypi.org']);check(!document.querySelector('img')&&text().includes('Open this domain?')&&text().includes('Waiting for you'));press('This session');check(last().action=='siteSession'&&last().arg=='k');press('Always for this project');check(last().action=='siteAlways');press('No');check(last().action=='siteNo');site(many(10).map(i=>i+'.'+domain));fits();feed({type:'questions',state:{}})",
    // A proposed commit. Each button names the proposal that it was drawn for.
    "const cm={id:'c1',title:long,body:'<img src=x>\\n'+long.repeat(20),files:3,left:2,notes:0,opened:false};set({...run,commit:cm});check(!document.querySelector('img')&&text().includes('Commit to review')&&text().includes('2 other changes'));fits();press('Review');check(last().action=='reviewOpen'&&last().arg=='c1');press('Commit');check(last().action=='reviewCommit');set({commit:{...cm,opened:true,notes:2}});press('Send 2 notes');check(last().action=='reviewNotes');press('Dismiss');check(last().action=='reviewDismiss')",
    // While the page is on screen only the sessions are left.
    "set({...run,wide:true,alerts,changes,sessions:[...run.sessions,other]});check(all('.sess').length==2&&!has('■ Stop')&&!document.querySelector('[data-path]'));press('Open folder');check(last().action=='openOther');press('Stop');check(last().action=='stopOther'&&last().arg=='claude-b');fits()",
    "set({...run,project:{name:long,id:'r',path:long},alerts,changes,domains:many(100).map(i=>({name:'d'+i+'.org'})),net:{blocked:many(200).map(i=>({domain:i+'.'+domain,count:i})),requests:[]},web:{open:many(20).map(i=>3000+i),loopback:[]},sessions:[...run.sessions,...many(30).map(i=>({...other,agent:'a'+i}))]});check(all('.alert-item').length==4&&buttons().includes('+ 56 more')&&buttons().includes('+ 197 more')&&buttons().includes('+ 28 more'));check(document.querySelector('.tail').title.length>50);fits()",
    "press('+ 56 more');check(all('.alert-item').length==60);fits();set({problem:{title:'Launcher status failed',detail:long,settings:true},project:undefined});press('Retry');check(last().action=='refresh');fits();document.title='PASS'",
  ].join(';'),
);

page(
  'studio',
  '<main id="studio"></main>',
  [
    tools,
    "const dock=m=>feed({dock:m}),set=x=>dock({type:'state',state:{...base,...x}}),sent=()=>last().dock,tab=t=>all('button.tab').find(b=>b.textContent.startsWith(t)).click(),body=()=>document.querySelector('.body')",
    "const S0={type:'state',name:'my-tools',recipe:{packages:['ffmpeg'],commands:''},project:'ridge',selected:'my-tools',names:['local','web','my-tools'],available:true,enabled:true,kits:" +
      JSON.stringify(require('../out/kits').KITS) +
      ",standard:{os:'Debian 13.8',agents:[{name:'Claude Code',version:'2.1.358'}],display:true,languages:[{name:'Perl',version:'5.40.1'}],tools:[{name:'git',version:'2.47.3'},{name:'<b>x',version:''}]},contents:{agents:[],languages:[{name:'Python',version:'3.12.16, 3.13.18'}],tools:[{name:'ffmpeg',version:'7.1.6'}],added:{packages:['ffmpeg'],programs:[]}}};feed(structuredClone(S0))",
    "check(log.some(x=>x.dock?.type=='ready')&&log.some(x=>x.action=='ready'))",
    // Now: running, with the diff of the first file.
    "set({...run,changes:{total:2,files:[{kind:'changed',path:'package.json',runs:true},{kind:'added',path:'src/new.ts'}]}});check(sent().action=='diff'&&sent().arg=='package.json');dock({type:'diff',path:'package.json',diff:DIFF});check(!document.querySelector('img')&&text().includes('<img src=x')&&text().includes('+ 3 more lines'));check(all('.col').length==3)",
    "press('Undo this file');check(sent().action=='undo'&&sent().arg=='package.json');press('Open in VS Code');check(sent().action=='openChange');press('Review all');check(sent().action=='reviewChanges');press('Commit…');check(sent().action=='openScm');press('Allow');check(sent().action=='allowDomain')",
    "all('.item[data-path]')[1].click();check(sent().action=='diff'&&sent().arg=='src/new.ts');dock({type:'diff',path:'package.json',diff:DIFF});check(!document.querySelector('.diff'))",
    "dock({type:'questions',state:{win:{id:'w',reason:'r',command:long,expires:Date.now()+6e4}}});tab('Network');check(has('Allow for this session'));dock({type:'questions',state:{}});tab('Now')",
    "set({...run,changes:{total:0,files:[]},commit:{id:'c',title:'Fix it',body:'',files:0,left:0,notes:0,opened:false}});check(text().includes('no changes any more')&&!has('Commit',body()));fits()",
    // Alerts, and a session that is not running.
    "set({alerts:{...alerts,items:alerts.items.slice(0,1)},lastSession:{when:'14:00',flagged:1}});dock({type:'diff',path:alerts.items[0].path,diff:DIFF});const bar=()=>document.querySelector('.view .bar');press('Delete file',bar());check(sent().action=='alertDelete');press('Keep',bar());check(sent().action=='alertOk');press('Open in VS Code',bar());check(sent().action=='alertShow'&&!has('Undo this file',bar()))",
    "set({lastSession:{when:'14:00',flagged:0}});check(all('.col').length==2);press('Continue');check(sent().action=='continue');const sel=n=>all('select').find(x=>x.getAttribute('aria-label')==n),pick=(n,v)=>{sel(n).value=v;sel(n).dispatchEvent(new Event('change'))};pick('Agent','codex');check(sent().action=='setProvider');pick('Commands','bypass');press('▶ Start session',body());check(sent().action=='startBypass');pick('Commands','ask');press('▶ Start session',body());check(sent().action=='start');pick('Windows Sandbox','Gui');check(sent().action=='setWsbMode')",
    // Network: the list is written at once; blocked hosts come from the session.
    "tab('Network');check(last().action=='network');const N={type:'network',project:'ridge',id:'r',domains:['github.com'],running:true,internet:false,templates:[{id:'m',name:'Maven',group:'Packages',domains:['m.org']},{id:'g',name:'Gradle',group:'Packages',domains:['m.org','g.org'],note:'needs GitHub'}]};set({...run});feed(N)",
    "const add=()=>document.querySelector('input.add'),enter=t=>{add().value=t;add().dispatchEvent(new Event('input'));add().dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))};enter('nope');check(text().includes('Not a domain: nope')&&last().action=='network')",
    "enter('https://user@Cdn.Example.com:443/a?b');check(last().action=='saveDomains'&&JSON.stringify(last().arg)==JSON.stringify({before:['github.com'],domains:['github.com','cdn.example.com']}));feed({...N,domains:last().arg.domains,saved:{ok:true,text:'Saved and applied.'}});check(text().includes('Saved and applied.')&&add().value=='')",
    "press('Remove');check(last().arg.domains.join()=='cdn.example.com');feed({...N,saved:{ok:true,text:'Saved.'}});press('Allow');check(sent().action=='allowDomain'&&sent().arg=='fonts.gstatic.com');press('Allow all sites…',body());check(last().action=='internet'&&last().arg===true)",
    "press('+ Gradle');check(last().arg.domains.join()=='github.com,m.org,g.org');feed({...N,domains:last().arg.domains,saved:{ok:true,text:''}});check(text().includes('needs GitHub')&&has('✓ Maven'));press('✓ Gradle');check(last().arg.domains.join()=='github.com,m.org')",
    "feed({...N,webTools:false});pick('Provider web search and fetch','1');check(last().action=='webTools'&&last().arg===true);feed({...N,webTools:true,webNote:{ok:true,text:'Saved.'}});check(sel('Provider web search and fetch').value=='1'&&!sel('Provider web search and fetch').disabled)",
    "const call={at:Date.parse('2026-12-30T14:22:05'),ms:8400,path:'/v1/messages',model:'claude-opus-5-6',status:200,sent:true,in:184000,cached:180000,out:2310};set({...run,api:{sum:{n:0,in:0,cached:0,out:0},rows:[]}});check(text().includes('none yet'))",
    "set({...run,api:{sum:{n:640,in:9200000,cached:8740000,out:81000},rows:[{...call,status:400,sent:false,error:long,in:undefined,cached:undefined,out:undefined},{...call,status:429,error:'rate_limit_error',in:undefined},{...call,model:long,removed:['web_search']},...many(97).map(()=>call)]}});check(text().includes('640 · 9.2M in (95% cached) · 81.0k out')&&text().includes('Refused very-long')&&text().includes('429 rate_limit_error')&&text().includes('184k')&&text().includes('8.4 s')&&has('+ 90 more'));fits()",
    "feed({...N,domains:many(300).map(i=>i+'.'+domain)});check(buttons().includes('+ 250 more'));fits()",
    "set({...run,domains:[{name:'pypi.org',note:'session'}]});feed({...N,domains:[]});check(text().includes('this session'));press('Close',body());check(sent().action=='closeDomain'&&sent().arg=='pypi.org')",
    // Image editor.
    "tab('Image');const up=()=>find('Update all');check(!up());feed({...structuredClone(S0),updated:{text:'Updated 8 days ago',due:true}});up().click();check(last().action=='updateAll'&&up().className=='primary')",
    "const kit=n=>all('.kit').find(b=>b.textContent.endsWith(n)),picked=()=>all('.chips:not(.fixed) .chip').map(c=>c.textContent.slice(0,-1)).join();kit('.NET').click();kit('Node.js').click();check(picked()=='ffmpeg,libicu76,nodejs,npm'&&document.querySelector('textarea').value.includes('dotnet-install')&&!document.querySelector('.unsaved').hidden);kit('.NET').click();all('.chip button')[2].click();check(kit('Node.js').ariaPressed=='false');all('.chip button')[1].click();check(text().includes('<b>x')&&!text().includes('Perl'))",
    "const type=t=>{const i=document.querySelector('.chips input');i.value=t;i.dispatchEvent(new Event('input'));i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))},notes=()=>document.querySelector('.notes').textContent;type('uv');check(last().action=='checkPackages');feed({type:'checked',items:[{name:'uv',status:'included',text:'uv is already in every image'}]});check(picked()=='ffmpeg'&&notes().includes('not added'))",
    "type('jqq');feed({type:'checked',items:[{name:'jqq',status:'missing',similar:['jq1']}]});check(document.querySelector('.chip.bad')&&notes().includes('Debian has no package jqq'));document.querySelector('.notes button').click();check(picked()=='ffmpeg,jq1');all('.chip button')[1].click()",
    "document.querySelector('.chips input').value='ff';feed({type:'found',query:'ff',items:[{name:'ffmpegfs',text:'<img src=x>',status:'ok'}]});check(!document.querySelector('img'));document.querySelector('.found button').click();check(picked()=='ffmpeg,ffmpegfs');set({...run});check(picked()=='ffmpeg,ffmpegfs');press('Build',document.querySelector('.view .bar'));check(last().action=='build'&&last().arg.packages.join()=='ffmpeg,ffmpegfs')",
    "const upd=()=>find('Update all');feed({...structuredClone(S0),updated:{text:'x',due:true}});feed({type:'build',started:Date.now(),lines:[long]});check(upd().disabled&&has('Cancel'));fits();feed({type:'error',action:'updateAll',text:'Cancelled'});check(!upd().disabled&&!document.querySelector('.spin'));feed({type:'buildRequest'});check(last().action=='buildSelected')",
    "feed({...structuredClone(S0),names:['local','my-tools',...many(50).map(i=>'image-'+i)],recipe:{packages:many(200).map(i=>'libvery-long-package-'+i+'-dev'),commands:long}});check(document.querySelector('.chips').clientHeight<=210);fits()",
    // Settings, with Windows tools.
    "set({volumes:[{kind:'config',name:long,removable:true},{kind:'venv',name:'v',removable:false}]});tab('Settings');check(log.some(x=>x.kind=='load'));const P={type:'settings',storage:'D:\\\\'+long,storageSize:23e9,data:'C:\\\\p',images:'C:\\\\i',token:true,provider:'claude',providers:[{id:'claude',name:'Claude Code',asks:true,tokenStored:true},{id:'codex',name:'Codex',asks:false,tokenStored:false}],options:{terminal:'windowsTerminal','dock.theme':'atrament','usage.enabled':true}};feed(P)",
    "pick('Program','1');check(last().kind=='provider'&&last().arg=='codex');pick('Sessions open in','1');check(last().arg.value=='integrated');press('Delete…');check(sent().action=='removeVolume'&&sent().arg=='config'&&text().includes('in use'));press('Rename…',body());check(sent().action=='rename');press('Test',document.querySelector('.project'));check(sent().action=='testWsb')",
    "feed({type:'tools',files:[{name:long+'.zip',size:500}],tools:[{id:'BurntSushi.ripgrep.MSVC',name:long,kind:'portable',version:'14.1'}],enabled:true})",
    "const q=document.querySelector('.search');q.value='node';q.dispatchEvent(new Event('input'));const pkg={name:'Node.js LTS',version:'24',id:'OpenJS.NodeJS.LTS'};feed({type:'results',items:[pkg],query:'node'});press('Select');check(last().kind=='info');feed({type:'info',item:{...pkg,publisher:'OpenJS',kind:'installer',license:'MIT',licenseUrl:'https://example.org/'}});check(text().includes('_installers'));press('Add');check(last().kind=='add');fits()",
    "feed({type:'show',page:'now',select:'b'});set({alerts,changes,net:undefined,sidebar:false,sessions:many(30).map(i=>({...other,agent:'a'+i}))});check(has('+ 52 more')&&has('+ 401 more')===false&&has('+ 400 more'));dock({type:'diff',path:alerts.items[0].path,diff:DIFF});fits();document.title='PASS'",
  ].join(';'),
);

page(
  'live',
  '<header>Sandbox <span id="mode"></span><button id="take">Take control</button></header><main id="screen"></main>',
  "delete window.VideoDecoder;window.liveCheck=()=>{feed({bytes:new TextEncoder().encode('RFB 003.008\\n').buffer});check(log.some(x=>x.type==='send'&&new TextDecoder().decode(x.data).startsWith('RFB 003.008')));check(log.some(x=>x.type=='ready'));check(document.querySelector('#mode').textContent=='View only');document.querySelector('#take').click();check(document.querySelector('#mode').textContent=='Interactive');feed({release:true});check(document.querySelector('#mode').textContent=='View only');document.title='PASS'}",
);
