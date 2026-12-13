'use strict';
const os = require('node:os');
const fs = require('node:fs/promises');
const path = require('node:path');
const run = require('node:util').promisify(require('node:child_process').execFile);
function ticks(){
  return os.cpus().reduce(([idle,sum],{times})=>[idle+times.idle,sum+Object.values(times).reduce((a,b)=>a+b,0)],[0,0]);
}
async function monitor(signal) {
  const [idle,total]=ticks();
  let rows;
  if (process.platform==='win32') ({rows}=await require('./windows-ui').stats(signal));
  else {
    const {stdout}=await run('/bin/ps',['-Ao','pid,pcpu,rss,comm'],{signal,maxBuffer:4e6,env:{LC_ALL:'C'}});
    const cores=Math.max(os.cpus().length,1);
    rows=stdout.split('\n').flatMap(line=>{
      const m=line.match(/^\s*(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/);
      return m?[{pid:+m[1],cpu:+(+m[2]/cores).toFixed(1),mb:Math.round(+m[3]/1024),name:path.basename(m[4])}]:[];
    });
    await require('node:timers/promises').setTimeout(400,null,{signal});
  }
  const [nextIdle,nextTotal]=ticks();
  const disk=await fs.statfs(os.homedir()).catch(()=>null);
  const gb=n=>+(n/1024**3).toFixed(1);
  return {cpu:Math.round(100*(1-(nextIdle-idle)/Math.max(1,nextTotal-total))),
    memoryGB:gb(os.totalmem()),freeGB:gb(os.freemem()),diskFreeGB:disk?gb(disk.bavail*disk.bsize):null,
    rows:rows.sort((a,b)=>b.cpu-a.cpu || b.mb-a.mb)};
}
async function report(query,signal) {
  const stats=await monitor(signal);
  const key=String(query||'').toLowerCase().trim().replace(/\.exe$/,'');
  const selected=stats.rows.filter(r=>r.name.toLowerCase().includes(key)||String(r.pid)===key);
  const rows=key?selected.slice(0,40):[...new Set([...selected.filter(r=>r.hung),...selected.slice(0,12),
    ...[...selected].sort((a,b)=>b.mb-a.mb).slice(0,8)])];
  const resourceReport=['CPU '+stats.cpu+'%, ОЗУ свободно '+stats.freeGB+' из '+stats.memoryGB+' ГБ, диск '+stats.diskFreeGB+' ГБ свободно',
    ...rows.map(r=>r.name+' PID '+r.pid+' · CPU '+r.cpu+'% · '+r.mb+' МБ'+(r.hung?' · не отвечает':''))].join('\n');
  return {...stats,rows,running:!!rows.length,query,resourceReport};
}
module.exports={monitor,report};
