'use strict';

// Keep examples and serialized UI cards out of legacy tool detection.
// aligned() preserves UTF-16 offsets for streaming.
function protectAnswer(text){
  const parts=[];
  let fence='';
  let token='\uE000';
  while(text.includes(token))token+='\uE000';
  const masked=text.split('\n').map(line=>{
    const mark=line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if(fence){
      if(mark && mark[1].startsWith(fence) && !mark[2].trim())fence='';
    }else if(mark && !/^\s*(?:tool_call|tool)\s*$/i.test(mark[2]))fence=mark[1];
    else if(!/^\s*__(?:SCHAI_[A-Z_0-9]+|SSHCMD|DATACHART|SKILLCHART|SKILLPLAN|SKILLS|BRIEFING|ACTCHIP)__:/.test(line))return line;
    return token+parts.push(line)+'\uE001';
  }).join('\n');
  const pattern=new RegExp(token+'(\\d+)\\uE001','g');
  return {masked,restore:value=>value.replace(pattern,(_,n)=>parts[n-1]),
    aligned:()=>masked.replace(pattern,(_,n)=>' '.repeat(parts[n-1].length))};
}
module.exports={protectAnswer};
