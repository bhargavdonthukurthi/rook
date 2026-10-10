import { chromium } from '/home/bhargav/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
const directory='/home/bhargav/Documents/GitHub/rook/docs/migration/evidence';await fs.mkdir(directory,{recursive:true});
const browser=await chromium.launch({headless:true});const runs=[];
for(let i=0;i<10;i++){
 const context=await browser.newContext({viewport:{width:1440,height:900}});const page=await context.newPage();
 await page.addInitScript(()=>{
  window.__migrationMetrics={lcp:null,cls:0,firstFrame:null};
  window.addEventListener('flutter-first-frame',()=>{window.__migrationMetrics.firstFrame=performance.now()},{once:true});
  new PerformanceObserver(list=>{for(const e of list.getEntries())window.__migrationMetrics.lcp=e.startTime}).observe({type:'largest-contentful-paint',buffered:true});
  new PerformanceObserver(list=>{for(const e of list.getEntries())if(!e.hadRecentInput)window.__migrationMetrics.cls+=e.value}).observe({type:'layout-shift',buffered:true});
 });
 for(const mode of ['cold','warm']){
  if(mode==='cold')await page.goto('http://127.0.0.1:8091',{waitUntil:'load'});else await page.reload({waitUntil:'load'});
  await page.waitForFunction(()=>window.__migrationMetrics?.firstFrame!==null,{timeout:30000});
  await page.waitForTimeout(250);
  const metrics=await page.evaluate(()=>({title:document.title,userAgent:navigator.userAgent,...window.__migrationMetrics,navigation:performance.getEntriesByType('navigation')[0].toJSON(),resources:performance.getEntriesByType('resource').map(e=>({name:e.name,transferSize:e.transferSize,encodedBodySize:e.encodedBodySize,duration:e.duration})),jsHeapUsed:performance.memory?.usedJSHeapSize??null}));
  runs.push({run:i+1,mode,...metrics});
  if(i===0&&mode==='cold')await page.screenshot({path:directory+'/flutter-login.png'});
 }
 await context.close();
}
await fs.writeFile(directory+'/flutter-login-baseline.json',JSON.stringify({browser:browser.version(),os:{platform:os.platform(),arch:os.arch(),release:os.release(),cpu:os.cpus()[0]?.model},scenario:'Anonymous Flutter login, local uncompressed HTTP release build; unthrottled headless desktop; 10 fresh contexts with a reload each',viewport:{width:1440,height:900},limitations:['Flutter first-frame is not proof of business interaction readiness','Canvas LCP differs semantically from React DOM','No authenticated dataset or mutation journey measured','INP not measured because no interactions','JS heap excludes image/WASM/browser-process memory','API latency not measured; no backend login performed','Local HTTP server is not production CDN/compression/network'],runs},null,2)+'\n');
await browser.close();console.log('Recorded',runs.length,'anonymous cold/warm navigation samples; no React comparison or improvement claim.');
