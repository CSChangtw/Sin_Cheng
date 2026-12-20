// 產生螢幕模擬圖與解說圖：node tools/shots.js（需 Playwright）
const {chromium}=require('playwright');const path=require('path');const {execFileSync}=require('child_process');
const root=path.resolve(__dirname,'..'),out=path.join(root,'assets/shots');
(async()=>{
 const b=await chromium.launch();
 const p=await b.newPage({viewport:{width:1400,height:1000},deviceScaleFactor:2});
 await p.goto('file://'+path.join(root,'tools/diagrams.html'));await p.waitForTimeout(1500);
 for(const id of ['d-arch','d-link','d-flow','d-phase'])await p.locator('#'+id).screenshot({path:`${out}/${id}.png`});
 await p.goto('file://'+path.join(root,'index.html'));await p.waitForTimeout(1500);
 const A=p.locator('#phA'),B=p.locator('#phB');
 const snap=async(loc,name)=>{await p.waitForTimeout(450);await loc.screenshot({path:`${out}/${name}.png`})};
 const scrollForm=(id,y)=>p.evaluate(([id,y])=>document.querySelector(id).scrollTop=y,[id,y]);
 await snap(A,'s-menu');
 await p.click('[data-open=qc]');await snap(A,'s-qc');
 await p.fill('#qc-ms','24');await scrollForm('#f-qc',260);await snap(A,'s-qcng');
 await p.click('#f-qc .sub');await p.waitForTimeout(600);await snap(B,'s-push');
 await p.click('[data-open=site]');await scrollForm('#f-site',0);await snap(A,'s-site');
 await p.click('label[for=sty3]');await p.evaluate(()=>{const f=document.querySelector('#f-site');f.scrollTop=document.querySelector('#st-adj').offsetTop-f.offsetTop-60});await snap(A,'s-adj');
 await p.click('label[for=sty1]');
 await p.click('#f-site .sub');await p.waitForTimeout(600);await snap(B,'s-sitepush');
 await p.click('[data-open=cmp]');await p.selectOption('#cm-own','品管課 黃建宏');await p.selectOption('#cm-st','處理中');
 await p.fill('#cm-act','12/20 派員至工地勘查，裂縫寬度約 0.2 mm，已鑽心取樣送驗。');await scrollForm('#f-cmp',0);await snap(A,'s-cmp');
 await b.close();
 execFileSync('python3',['-c',`
import glob,os
from PIL import Image
for f in glob.glob('${out}/[ds]-*.png'):
  im=Image.open(f).convert('RGB');w=1000 if os.path.basename(f).startswith('d-') else 540
  im=im.resize((w,round(im.height*w/im.width)),Image.LANCZOS);im.save(f[:-4]+'.webp',quality=80,method=6);os.remove(f)
`]);
})();
