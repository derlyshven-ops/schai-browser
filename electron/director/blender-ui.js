'use strict';

const {spawn}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs/promises');

// A real Blender GUI with its own persistent preferences, separate from renders.
async function openBlender(executable,profile,scene=null) {
  if(!executable || !path.isAbsolute(executable))throw Error('Встроенный Blender не найден.');
  if(scene && (!path.isAbsolute(scene)||path.extname(scene).toLowerCase()!=='.blend'))throw Error('Укажите файл .blend.');
  const env={BLENDER_USER_RESOURCES:profile};
  for(const key of ['HOME','USER','USERPROFILE','USERNAME','TEMP','TMP','TMPDIR','LOCALAPPDATA','APPDATA','SystemRoot','WINDIR','LANG','HOMEDRIVE','HOMEPATH','PROGRAMDATA']) {
    if(process.env[key])env[key]=process.env[key];
  }
  env.PATH=process.platform==='win32'?path.join(env.SystemRoot,'System32')+';'+env.SystemRoot:'/usr/bin:/bin';
  await fs.mkdir(profile,{recursive:true,mode:0o700});
  await new Promise((resolve,reject)=>{
    const child=spawn(executable,['--offline-mode','--disable-autoexec',...(scene?[scene]:[])],
      {cwd:profile,env,stdio:'ignore',detached:true,windowsHide:false});
    const fail=()=>reject(Error('Blender завершился при запуске. Проверьте графический драйвер и доступ к приложению.'));
    child.once('error',fail);
    child.once('exit',fail);
    child.once('spawn',()=>{
      child.unref();
      setTimeout(()=>{child.off('exit',fail);resolve();},1200);
    });
  });
}
module.exports={openBlender};
