'use strict';
const {partsFor,summary}=require('../../renderer/chat-parts');

function cloudHistory(messages) {
  return messages.slice(-24).map(m=>({role:m.role,content:partsFor(m).map(summary)
    .filter(Boolean).join('\n')})).filter(m=>m.content);
}
function displayChat(chat){
  return {...chat,messages:chat.messages.map(m=>{
    const parts=partsFor(m).filter(p=>p.type!=='hidden');
    for(const [kind,url] of [['image',m.imageUrl],['audio',m.audioUrl],['video',m.videoUrl]]){
      if(typeof url==='string' && url && !m.content?.includes(url)) parts.push({type:'media',kind,url});
    }
    return {...m,content:'',parts};
  })};
}
module.exports={partsFor,cloudHistory,displayChat};
