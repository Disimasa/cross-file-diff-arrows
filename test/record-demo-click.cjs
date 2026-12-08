const fs=require('node:fs');
const {join}=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const root=process.env.CF_DIAG_ROOT;
async function until(get,label) {
  for(let i=0;i<200;i++){
    try {const value=await get(); if(value)return value;}catch{}
    await delay(200);
  }
  throw Error('Timed out: '+label);
}
(async()=>{
  const target=await until(async()=>{
    const tabs=await (await fetch('http://127.0.0.1:9222/json/list')).json();
    return tabs.find(t=>t.type==='page' && /workbench/.test(t.url));
  },'Electron workbench');
  const ws=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
  let n=0; const pending=new Map();
  ws.addEventListener('message',e=>{
    const data=JSON.parse(e.data); const cb=pending.get(data.id);
    if(cb){pending.delete(data.id); data.error?cb.reject(data.error):cb.resolve(data.result);}
  });
  const call=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++n;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));
  });
  const evalValue=async expression=>(await call('Runtime.evaluate',{expression,returnByValue:true})).result.value;
  const flag=name=>until(()=>fs.existsSync(join(root,name)),name);
  async function clickNative() {
    const pos=await until(()=>evalValue(`(() => {
      const match = [...document.querySelectorAll('.codicon-diff-editor-next-change,[aria-label^="Next Change"]')].find(el => el.getBoundingClientRect().width > 0);
      if (!match) return null;
      const r=match.getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`),'native Next Change arrow');
    await call('Input.dispatchMouseEvent',{type:'mouseMoved',...pos});
    await call('Input.dispatchMouseEvent',{type:'mousePressed',...pos,button:'left',clickCount:1});
    await call('Input.dispatchMouseEvent',{type:'mouseReleased',...pos,button:'left',clickCount:1});
  }

  async function capture(name) {
    await delay(130);
    const clip=await evalValue("({x:0,y:34,width:innerWidth,height:innerHeight-34,scale:1})");
    const png=await call('Page.captureScreenshot',{format:'png',clip});
    fs.writeFileSync(join(root,name),Buffer.from(png.data,'base64'));
  }

  await flag('stage-one');
  const nativeCount=await evalValue("document.querySelectorAll('.codicon-diff-editor-next-change').length");
  if(nativeCount!==1)throw Error('Expected one native Next Change arrow');
  const duplicate=await evalValue("Boolean(document.querySelector('[aria-label*=\"Across Files\"],[title*=\"Across Files\"]'))");
  if(duplicate)throw Error('Duplicate extension arrows');
  await capture('stage-1.png');
  await clickNative();
  await flag('stage-two');
  await capture('stage-2.png');
  await clickNative();
  await until(()=>evalValue('document.body.innerText.includes("Next file: b.ts") && document.body.innerText.includes("Click the down arrow again")'),'native preview appears');
  await capture('stage-3.png');
  await flag('boundary-verified');
  await clickNative();
  await flag('stage-four');
  await capture('stage-4.png');
  ws.close();
})().catch(err=>{console.error(err);process.exit(1);});
