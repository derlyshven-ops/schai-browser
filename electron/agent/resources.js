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
  return {cpu:nextTotal>total?Math.round(100*(1-(nextIdle-idle)/(nextTotal-total))):null,
    memoryGB:gb(os.totalmem()),freeGB:gb(os.freemem()),diskFreeGB:disk?gb(disk.bavail*disk.bsize):null,
    rows:rows.sort((a,b)=>b.cpu-a.cpu || b.mb-a.mb)};
}
async function report(query, signal, kind = 'system') {
  const name = String(query || '').trim();
  const key = name.toLowerCase().replace(/\.exe$/, '');
  if (kind !== 'system' && !key) throw new Error('Укажите имя приложения или PID.');
  const stats = await monitor(signal);
  const isPid = kind === 'process' && /^\d+$/.test(name);
  const rows = key
    ? stats.rows.filter(r => isPid ? String(r.pid) === name : r.name.toLowerCase() === key)
    : [...new Set([...stats.rows.filter(r => r.hung), ...stats.rows.slice(0, 12),
      ...[...stats.rows].sort((a, b) => b.mb - a.mb).slice(0, 8)])];
  const system = 'CPU системы ' + (stats.cpu == null ? 'не измерен' : stats.cpu + '%') +
    ', ОЗУ свободно ' + stats.freeGB + ' из ' + stats.memoryGB + ' ГБ' +
    (stats.diskFreeGB == null ? '' : ', диск ' + stats.diskFreeGB + ' ГБ свободно');
  const status = rows.length
    ? `«${name}» — найдено процессов: ${rows.length}.`
    : `«${name}» — в доступном снимке процессов совпадений нет. Установка приложения не проверялась.`;
  const resourceReport = [
    key ? status : system,
    ...rows.map(r => r.name + ' PID ' + r.pid + ' · CPU ' + r.cpu + '% · ' + r.mb + ' МБ' +
      (r.hung === true ? ' · окно не отвечает' : r.hung === false
        ? ' · признаков зависания окна не обнаружено' : ' · состояние окна не проверено')),
  ].join('\n');
  return { ...stats, rows, running: !!rows.length, query: name, resourceReport };
}
module.exports={monitor,report};
