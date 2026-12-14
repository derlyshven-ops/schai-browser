'use strict';

// Codex emits JSONL. A completed turn is authoritative; a completed item can
// still be followed by more items or a failed turn. Never act on partial output.
function readCompletedTurn(stdout,onComplete) {
  let rest='',total=0,started=false,answer=false,lines=[];
  const stop=()=>stdout.removeListener('data',read);
  function read(chunk){
    total+=Buffer.byteLength(chunk);
    if(total>8*1024*1024)return stop();
    rest+=chunk;
    let end;
    while((end=rest.indexOf('\n'))>=0){
      const line=rest.slice(0,end).trim();
      rest=rest.slice(end+1);
      if(!line)continue;
      let event;
      try{event=JSON.parse(line);}catch{return stop();}
      if(!event || typeof event.type!=='string')return stop();
      lines.push(line);
      if(event.type==='turn.failed' || event.type==='error')return stop();
      if(event.type==='turn.started'){
        if(started)return stop();
        started=true;
      }
      if(started && event.type==='item.completed' && event.item?.type==='agent_message' &&
         event.item.phase!=='commentary' && typeof event.item.text==='string' && event.item.text.trim())answer=true;
      if(event.type==='turn.completed'){
        stop();
        if(started && answer)onComplete(lines.join('\n'));
        return;
      }
    }
  }
  stdout.setEncoding('utf8');
  stdout.on('data',read);
}
module.exports={readCompletedTurn};
