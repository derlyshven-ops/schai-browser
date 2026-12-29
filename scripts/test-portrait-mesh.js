// Run with Electron --disable-gpu scripts/test-portrait-mesh.js.
// The bundled synthetic example and model run in a fresh, offline session.
'use strict';
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schai-portrait-test-'));
app.setPath('userData', root);
app.disableHardwareAcceleration();
// MediaPipe uploads the fixture to a WebGL texture even in CPU mode.
app.commandLine.appendSwitch('use-angle','swiftshader');

async function testPortrait() {
  const check = (value, message) => { if (!value) throw new Error(message); };
  const { FaceLandmarker } = await import('/vendor/vision_bundle.mjs');
  const { createPortrait } = await import('/mesh.js');
  const source = document.createElement('canvas');
  source.width = source.height = 640;
  const output = source.cloneNode();
  const image = new Image();
  image.src = '/example.png';
  await image.decode();
  source.getContext('2d').drawImage(image, 0, 0, 640, 640);
  const detector = await FaceLandmarker.createFromOptions({
    wasmLoaderPath: '/vendor/vision_wasm_internal.js',
    wasmBinaryPath: '/vendor/vision_wasm_internal.wasm',
  }, { baseOptions: { modelAssetPath: '/vendor/face_landmarker.task', delegate: 'CPU' }, runningMode: 'IMAGE' });
  const [points] = detector.detect(source).faceLandmarks;
  detector.close();
  check(points?.length === 478, 'Fixture must produce 478 landmarks');
  const edges = FaceLandmarker.FACE_LANDMARKS_TESSELATION;
  const ctx = output.getContext('2d', { willReadFrequently: true });
  const original = source.getContext('2d').getImageData(0,0,640,640).data;
  const pixels = () => ctx.getImageData(0,0,640,640).data;
  const same = (a,b) => a.every((v,i) => v === b[i]);
  // Put a green marker on a copy of the fixture to test projection directions.
  const marked = source.cloneNode();
  const paint = marked.getContext('2d');
  paint.drawImage(source,0,0);
  paint.fillStyle = '#00ff00';
  paint.fillRect(points[1].x*640-4,points[1].y*640-4,8,8);
  const marker = createPortrait(output, marked, points, edges);
  function locate(pose) {
    marker.draw(pose);
    const data = pixels();
    let x = 0, y = 0, count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] < 60 && data[i+1] > 220 && data[i+2] < 60) {
        x += (i/4)%640;
        y += Math.floor(i/(640*4));
        count++;
      }
    }
    check(count > 10, 'Missing nose marker');
    return { x:x/count, y:y/count };
  }
  const neutral = locate({});
  check(locate({yaw:18}).x > neutral.x+2 && locate({yaw:-18}).x < neutral.x-2, 'Yaw direction');
  check(locate({pitch:18}).y > neutral.y+2 && locate({pitch:-18}).y < neutral.y-2, 'Pitch direction');
  check(locate({roll:18}).x < neutral.x-2 && locate({roll:-18}).x > neutral.x+2, 'Roll direction');
  marker.dispose();
  const portrait = createPortrait(output, source, points, edges);
  portrait.draw();
  check(same(original,pixels()), 'Neutral pose differs from source');
  const mesh = portrait.geometry();
  const close = (a,b) => Math.abs(a-b) < 1e-7;
  const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  check(mesh.vertices.length === 478 && mesh.uv.length === 478 && mesh.triangles.length === 902,
    'Editable mesh must omit background rings');
  points.forEach(({x,y,z},i) => {
    check(equal(mesh.uv[i], [x*640,y*640]), 'Unexpected source UV');
    const xyz = mesh.vertices[i];
    check(xyz.length === 3 && close(xyz[0],x*640) && close(xyz[1],y*640) && close(xyz[2],z*640),
      'Neutral position lost original metric or depth');
  });
  const directed = new Set();
  mesh.triangles.forEach((face,i) => {
    check(Array.isArray(face) && face.length === 3 && new Set(face).size === 3, 'Malformed face');
    face.forEach((id,k) => {
      check(Number.isInteger(id) && id >= 0 && id < 478, 'Bad landmark index');
      if (i < 852) check(edges[3*i+k].start === id, 'Original MediaPipe order changed');
      const edge = id+':'+face[(k+1)%3];
      check(!directed.has(edge), 'Duplicate or incorrectly oriented edge '+edge);
      directed.add(edge);
    });
  });
  let boundary = 0;
  for (const edge of directed) if (!directed.has(edge.split(':').reverse().join(':'))) boundary++;
  check(boundary === 36, 'Expected only the exterior oval as mesh boundary');
  const turned = portrait.geometry({yaw:18, mouth:1, smile:.5, blink:1});
  check(equal(mesh.uv,turned.uv) && equal(mesh.triangles,turned.triangles), 'Topology or UV varies per frame');
  check(turned.vertices.every(xyz => xyz.every(Number.isFinite)), 'Non-finite posed coordinates');
  check(turned.vertices[1][0] > mesh.vertices[1][0] && !close(turned.vertices[234][2],mesh.vertices[234][2]),
    'Yaw did not rotate the mesh in 3D');
  for (const [up,down,iris] of [[159,145,468],[386,374,473]]) {
    check(turned.vertices[up].every((x,i) => close(x,turned.vertices[down][i]) && close(x,turned.vertices[iris][i])),
      'Eye did not close in 3D');
    check(portrait.geometry({lookX:1}).vertices[iris][0] > mesh.vertices[iris][0], 'Missing iris animation');
  }
  check(portrait.geometry({mouth:1}).vertices[14][1] > mesh.vertices[14][1], 'Missing lip animation');
  turned.triangles[0][0] = -1;
  check(equal(mesh,portrait.geometry()) && same(original,pixels()), 'Geometry mutated shared state or canvas');
  const changes = (pose, id, radius) => {
    portrait.draw(pose);
    const data = pixels();
    let total = 0;
    const x = Math.round(points[id].x*640), y = Math.round(points[id].y*640);
    for (let j = y-radius; j <= y+radius; j++) {
      for (let i = x-radius; i <= x+radius; i++) {
        const k = (j*640+i)*4;
        total += Math.abs(data[k]-original[k]);
      }
    }
    return total;
  };
  check(changes({blinkR:1},468,15) > 5000 && changes({blinkR:1},473,15) < 100, 'Right eyelid isolation');
  check(changes({blinkL:1},473,15) > 5000 && changes({blinkL:1},468,15) < 100, 'Left eyelid isolation');
  for (const [control, id] of Object.entries({ blink:468, mouth:14, smile:61, brow:105, lookX:473, lookY:468 })) {
    check(changes({[control]:1},id,15) > 500, 'Missing local motion for '+control);
  }
  const poses = [{}, {blink:1}, {smile:1}, {mouth:1}, {yaw:18}, {pitch:18}, {roll:18},
    {yaw:-15,pitch:-5,roll:-7,brow:.7,smile:.7,mouth:.6,lookX:1,lookY:.8}];
  const sheet = document.createElement('canvas');
  sheet.width = 1280;
  sheet.height = 1600;
  poses.forEach((pose,i) => {
    portrait.draw(pose);
    sheet.getContext('2d').drawImage(output, i%4*320, Math.floor(i/4)*320, 320,320);
    const data = pixels();
    check(same(original.subarray(0,16),data), 'Far background moved');
    check(data.every((v,k) => k%4 !== 3 || v === 255), 'Unexpected transparency');
  });
  const projected = pixels();
  const flat = createPortrait(output, source, points.map(p => ({...p,z:0})), edges);
  flat.draw(poses.at(-1));
  check(!same(projected,pixels()), 'Pose ignores landmark depth');
  flat.dispose();
  portrait.draw(poses.at(-1));
  check(same(projected,pixels()), 'Repeated pose is not deterministic');
  check(output.toDataURL().startsWith('data:image/png;base64,'), 'Synchronous export failed');
  const start = performance.now();
  for (let i=0; i<24; i++) portrait.draw({...poses.at(-1),yaw:i-12});
  const ms = (performance.now()-start)/24;
  portrait.draw({yaw:NaN});
  check(same(original,pixels()), 'Restoring neutral failed');
  const head = portrait.headGeometry();
  check(head.vertices.length > 478 && head.vertices.length <= 2400 &&
    head.triangles.length <= 5000 && head.uv.length === head.vertices.length, 'Head dimensions');
  check(head.palette.length > 1 && head.palette.length <= 16 &&
    head.palette.every(rgb => rgb.length === 3 && rgb.every(c => Number.isInteger(c) && c>=0 && c<=255)),
    'Invalid head palette');
  check(head.materialIndices.length === head.triangles.length && head.materialIndices.includes(0) &&
    head.materialIndices.some(Boolean) && head.materialIndices.every(m => Number.isInteger(m) && m>=0 && m<head.palette.length),
    'Invalid head materials');
  const sides = new Set();
  for (const face of head.triangles) {
    check(face.length===3 && new Set(face).size===3, 'Malformed head triangle');
    face.forEach((id,i) => {
      check(Number.isInteger(id) && id>=0 && id<head.vertices.length, 'Head landmark out of range');
      const side = id+':'+face[(i+1)%3];
      check(!sides.has(side), 'Duplicate directed head edge '+side);
      sides.add(side);
    });
  }
  for (const side of sides) check(sides.has(side.split(':').reverse().join(':')), 'Open head edge '+side);
  check(new Set(head.triangles.flat()).size === head.vertices.length &&
    head.vertices.length - sides.size/2 + head.triangles.length === 2, 'Incomplete head surface');
  const headAt = pose => portrait.headGeometry(pose).vertices;
  const profile = headAt({yaw:90}), back = headAt({yaw:180});
  check(profile[1][0]>500 && close(profile[1][0],320-head.vertices[1][2]) &&
    close(back[1][2],-head.vertices[1][2]), 'Yaw clamped or missing full rotation');
  check(close(headAt({pitch:90})[1][1],320-head.vertices[1][2]) &&
    close(headAt({roll:-180})[1][1],640-head.vertices[1][1]), 'Head pitch or roll clamped');
  const open = headAt({mouth:1}), closed = headAt({mouth:1,press:1,teeth:1});
  check(open[14][1]-open[13][1]>18 && equal(closed[14],closed[13]), 'Lip opening or contact missing');
  const widthAt = v => v[291][0]-v[61][0];
  const rounded = headAt({mouth:1,round:1}), wide = headAt({mouth:1,wide:1});
  check(widthAt(rounded)<widthAt(open)-10 && rounded[13][2]<open[13][2]-5 &&
    widthAt(wide)>widthAt(open)+10, 'Missing lip rounding, protrusion or widening');
  check(headAt({mouth:1,teeth:1})[13][1]<open[13][1], 'Upper teeth never exposed');
  check(headAt({lookX:1})[468][0] > head.vertices[468][0] &&
    close(headAt({blink:1})[159][1],headAt({blink:1})[145][1]), 'Head expression missing');
  const orbit = [{}, {yaw:45}, {yaw:90}, {yaw:135}, {yaw:180}, {yaw:-90}, {pitch:90}, {pitch:-90},
    {mouth:1}, {mouth:.65,round:1}, {mouth:.6,wide:1,teeth:1}, {yaw:-30,smile:.8,blink:1}];
  let drawTime = 0;
  orbit.forEach((pose,i) => {
    const posed = portrait.headGeometry(pose);
    check(equal(head.uv,posed.uv) && equal(head.palette,posed.palette) &&
      equal(head.triangles,posed.triangles) && equal(head.materialIndices,posed.materialIndices),
      'Head topology or materials drifted');
    check(posed.vertices.every(row => row.length===3 && row.every(x => Number.isFinite(x) && Math.abs(x)<=2048)),
      'Invalid head coordinates');
    const start = performance.now();
    portrait.drawHead(pose);
    drawTime += performance.now()-start;
    const data = pixels();
    check(same([23,28,39,255],data) && !same([23,28,39,255],data.subarray((320*640+320)*4)),
      'Head missing or wrong background');
    sheet.getContext('2d').drawImage(output,i%4*320,640+Math.floor(i/4)*320,320,320);
  });
  const headMs = drawTime/orbit.length;
  portrait.drawHead({yaw:180});
  const rear = pixels();
  portrait.drawHead({});
  check(!same(rear,pixels()), 'Back identical to face');
  portrait.drawHead({yaw:-180});
  check(same(rear,pixels()), 'Discontinuous rotation at 180 degrees');
  portrait.draw(poses.at(-1));
  check(same(projected,pixels()), 'Photo animation changed after head rendering');
  portrait.draw({});
  check(same(original,pixels()), 'Photo mode changed after head rendering');
  const snapshot = portrait.headGeometry();
  snapshot.triangles[0][0] = snapshot.palette[0][0] = snapshot.uv[0][0] = snapshot.materialIndices[0] = -1;
  check(equal(head,portrait.headGeometry()), 'Head export leaked mutable state');
  portrait.dispose();
  portrait.dispose();
  let rejected = false;
  try { portrait.draw({}); } catch { rejected = true; }
  check(rejected, 'Disposed renderer still drew a frame');
  for (const key of ['drawHead','headGeometry']) {
    let rejected = false;
    try { portrait[key](); } catch { rejected = true; }
    check(rejected, 'Disposed renderer accepted '+key);
  }
  return { ms, headMs, sheet: sheet.toDataURL('image/jpeg', .87) };
}

async function run() {
  const ses = session.fromPartition('portrait-test');
  const directory = path.resolve(__dirname,'../renderer/portrait');
  const assets = {
    '/head.js':'text/javascript', '/mesh.js':'text/javascript', '/example.png':'image/png', '/vendor/vision_bundle.mjs':'text/javascript',
    '/vendor/vision_wasm_internal.js':'text/javascript', '/vendor/vision_wasm_internal.wasm':'application/wasm',
    '/vendor/face_landmarker.task':'application/octet-stream',
  };
  await ses.protocol.handle('https', request => {
    const url = new URL(request.url);
    const headers = { 'content-type': assets[url.pathname] || 'text/html' };
    if (url.origin !== 'https://portrait.invalid') throw new Error('External origin');
    if (url.pathname === '/') return new Response('<!DOCTYPE html><title>Portrait fixture</title>',{headers});
    if (!Object.hasOwn(assets,url.pathname)) return new Response('',{status:404});
    return new Response(fs.readFileSync(path.join(directory,url.pathname)),{headers});
  });
  ses.webRequest.onBeforeRequest({urls:['http://*/*','ws://*/*','wss://*/*']},(request,complete)=>complete({cancel:true}));
  const window = new BrowserWindow({ show:false, webPreferences: { session:ses, sandbox:true, nodeIntegration:false } });
  await window.loadURL('https://portrait.invalid/');
  const {ms,headMs,sheet} = await window.webContents.executeJavaScript('('+testPortrait.toString()+')().catch(e=>{throw Error(e.stack)})');
  console.log('Portrait mesh passed, mean frame '+ms.toFixed(1)+' ms, head '+headMs.toFixed(1)+' ms/frame');
  if (process.argv.includes('--preview')) console.log(sheet);
  window.destroy();
}

app.whenReady().then(run).then(()=>app.exit(0), error=>{ console.error(error); app.exit(1); });
app.on('will-quit',()=>{fs.rmSync(root,{recursive:true,force:true});});
