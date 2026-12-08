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
  await flag('capture-hint');
  await delay(200);
  const screenshot=await call('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(join(root,'hint.png'),Buffer.from(screenshot.data,'base64'));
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

  async function shown(className) {
    return evalValue('Boolean(document.querySelector(' + JSON.stringify(className) + '))');
  }
  async function capture(name) {
    await delay(180);
    const png=await call('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(join(root,name),Buffer.from(png.data,'base64'));
  }
  await flag('click-first');
  const originalCount=await evalValue("document.querySelectorAll('.codicon-diff-editor-next-change').length");
  if (originalCount!==1) throw Error('Expected exactly one native Next Change arrow');
  const extra=await shown('[aria-label*="Across Files"],[title*="Across Files"]');
  if(extra) throw Error('Extra Cross-File arrows are still in the toolbar');
  await clickNative();
  await flag('click-last');
  await clickNative();
  await flag('click-boundary');
  await clickNative();
  await capture('hint-native.png');
  await flag('click-confirm');
  await clickNative();
  await flag('click-restored');
  await clickNative();
  await capture('restored.png');
  ws.close();
})().catch(err=>{console.error(err);process.exit(1);});
