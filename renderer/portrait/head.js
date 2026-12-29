// The unobserved skull is an anatomical approximation. Coordinates in this
// template are relative to the temples, in units of 1/248 of the face width.
// Each row crosses one half of the head, from the forehead to under the jaw.
// The first row is supplied by the detected oval, the last closes at the back.
const sections = [
  [[0,-178,-136],[69,-169,-121],[118,-125,-80],[135,-67,-20],[127,0,15],
    [117,55,19],[99,107,-4],[73,136,-40],[44,155,-62],[0,165,-71]],
  [[0,-222,-95],[83,-203,-85],[130,-151,-51],[143,-80,9],[128,0,58],
    [114,57,58],[96,92,36],[72,110,6],[40,125,-13],[0,131,-18]],
  [[0,-249,5],[91,-217,5],[136,-156,18],[144,-83,65],[130,-9,96],
    [112,45,95],[91,74,81],[66,87,64],[36,94,48],[0,98,44]],
  [[0,-231,108],[77,-208,108],[121,-153,117],[125,-86,138],[115,-19,146],
    [99,28,139],[81,52,127],[57,63,115],[31,68,108],[0,71,105]],
  [[0,-185,179],[52,-168,181],[78,-135,189],[87,-90,197],[81,-40,198],
    [67,-2,188],[53,19,177],[38,31,168],[21,36,162],[0,38,161]],
  [[0,-81,227]],
];
const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const mix = (a,b,t) => a+(b-a)*t;
const blend = (a,b,t) => a.map((x,k) => mix(x,b[k],t));
const control = (pose,key,max = 1) => Number.isFinite(pose[key])
  ? clamp(pose[key], max === 1 ? 0 : -max, max) : 0;
function radians(pose,key,limit) {
  const angle = control(pose,key,limit);
  return (angle === -180 ? 180 : angle)*Math.PI/180;
}

function spline(points, t, mirror = false) {
  const i = Math.floor(t), u = t-i;
  const b = points[i];
  const a = i === 0 && mirror && points.length>1 ? [-points[1][0],points[1][1],points[1][2]] : points[Math.max(0,i-1)];
  const c = points[Math.min(i+1,points.length-1)], d = points[Math.min(i+2,points.length-1)];
  return b.map((v,k) => v + .5*u*((c[k]-a[k]) + u*((2*a[k]-5*v+4*c[k]-d[k]) +
    u*(3*(v-c[k])+d[k]-a[k]))));
}

// Preserve cross-sections of the outer rim, inner fold, concha and earlobe.
// Order follows the rectangular opening left in the temple, front edge first.
const earOutline = [
  [132,-23,13],[134,0,7],[130,28,12],[127,48,19],[126,58,28],
  [130,60,39],[136,54,48],[144,38,55],[151,16,63],[157,-7,71],
  [158,-26,69],[155,-40,61],[150,-45,48],[144,-44,35],[139,-40,24],[135,-34,17],
];

function addEar(side, root, add, stitch, cap, project, hasTexture) {
  const center = [132,10,29];
  const order = ring => side === 1 ? ring : ring.slice().reverse();
  let last = order(root);
  for (const [radius, offset, material] of [
    [1,-5,2],[1,0,1],[.87,5,3],[.76,1,1],[.65,-3,2],[.52,3,1],[.36,0,2],[.21,-6,4],
  ]) {
    const ring = earOutline.map(p => {
      const [x,y,z] = blend(center,p,radius);
      const u = 127+(z-7)*.35-clamp(y/55)*6;
      return add([side*(x+offset),y,z-offset*.42],project([side*u,y*.85,20]));
    });
    const next = order(ring);
    stitch(last,next,hasTexture && radius<1 ? 0 : material);
    last = next;
  }
  cap(last,add([side*125,10,33],project([side*132,9,20])),hasTexture ? 0 : 4);
}

export function buildHead(points, surface, oval, lips, width, height, pixels) {
  const a = points[234], b = points[454];
  const cx = (a.u+b.u)/2, cy = (a.v+b.v)/2, cz = (a.z+b.z)/2;
  const angle = Math.atan2(b.v-a.v,b.u-a.u);
  const c = Math.cos(angle), s = Math.sin(angle);
  const scale = 248/Math.max(1,Math.hypot(b.u-a.u,b.v-a.v,b.z-a.z));
  const skew = Math.atan2(b.z-a.z, Math.hypot(b.u-a.u,b.v-a.v));
  const co = Math.cos(skew), si = Math.sin(skew);
  function local([u,v,z]) {
    const x = (u-cx)*c + (v-cy)*s;
    return [(x*co+(z-cz)*si)*scale, ((v-cy)*c-(u-cx)*s)*scale, ((z-cz)*co-x*si)*scale];
  }
  function project([x,y,z]) {
    const u = x*co-z*si;
    return [clamp(cx+(u*c-y*s)/scale,0,width-1), clamp(cy+(u*s+y*c)/scale,0,height-1)];
  }
  const face = points.map(p => local([p.u,p.v,p.z]));
  const sample = (x,y,z) => {
    const [u,v] = project([x,y,z]);
    const k = 4*(Math.round(u)+Math.round(v)*width);
    return [pixels[k] ?? 170,pixels[k+1] ?? 120,pixels[k+2] ?? 95];
  };
  function average(colors) {
    return colors[0].map((_,k) => colors.reduce((sum,p) => sum+p[k],0)/colors.length);
  }
  const skin = average([-1,1].flatMap(sign => [69,83,99].map(x => sample(sign*x,35,-46))));
  const hair = average([-57,-28,0,28,57].flatMap(x => [-197,-207,-190].map(y => sample(x,y,-99))));
  const shade = (color, strength) => color.map(v => Math.round(clamp(v*strength,0,255)));
  const palette = [[0,0,0],shade(skin,1),shade(skin,.84),shade(skin,1.09),shade(skin,.59),
    shade(hair,1),[171,149,137],[195,180,168],[44,12,16],[222,211,193],[126,51,57]];
  // Only the two iris centres are needed by the closed eye fans.
  const base = face.slice(0,469).concat([face[473]]);
  const uv = points.slice(0,469).concat(points[473]).map(p => [p.u,p.v]);
  // The oval follows the apparent silhouette and can include a sliver of
  // background at the jaw. Sample a few pixels inside the face instead.
  oval.forEach((id,i) => {
    const k = Math.min(i,36-i);
    if (k>=8) uv[id] = blend(uv[id],[cx,cy],k===8 ? .025 : k<=12 ? .055 : .017);
  });
  const triangles = surface.slice(0,-18).map(ids => ids.map(i => i === 473 ? 469 : i));
  const materialIndices = triangles.map(() => 0);
  function add(xyz, tex = [0,0]) {
    uv.push(tex);
    return base.push(xyz)-1;
  }
  function tri(a,b,c,material) {
    triangles.push([a,b,c]);
    materialIndices.push(material);
  }
  function stitch(prev,next,material) {
    for (let i=0; i<prev.length; i++) {
      const j = (i+1)%prev.length;
      const m = typeof material === 'function' ? material(i,j) : material;
      if (m === null) continue;
      tri(prev[i],prev[j],next[i],m);
      tri(next[i],prev[j],next[j],m);
    }
  }
  function cap(ring,id,material) {
    ring.forEach((v,i) => tri(v,ring[(i+1)%ring.length],id,material));
  }

  const half = i => Math.min(i,36-i);
  const tracks = oval.map((id,i) => [face[id], ...sections.map(section => {
    const [x,y,z] = spline(section,section.length === 1 ? 0 : half(i)/2,true);
    return [i>18 ? -x : x,y,z];
  })]);
  const hairUV = ([x,y,z]) => project([
    67*Math.sin(x/49 + z/43), -205+20*Math.cos((y+.37*z)/16), -96,
  ]);
  // Four interpolated rings per section. Reserve two patches for the ears
  // rather than attaching disconnected geometry over a solid skull.
  const rings = [oval];
  for (let r=1; r<24; r++) {
    const ring = tracks.map((track,i) => {
      const k = half(i);
      if (r>3 && r<8 && k>7 && k<10) return null;
      const xyz = spline(track,r/4);
      if (r>20) xyz[2] = mix(227,track[5][2],((24-r)/4)**2);
      const side = i>18 ? -1 : 1;
      // Carry the locally sampled hair over the scalp, reflecting a small
      // region above the forehead as the surface curves out of sight.
      if (r===8 && k>=4 && k<=7) return add(xyz,project([side*119,-172+10*(k-4),-36]));
      if (r===9 && k<=9) return add(xyz,project([side*11*k,-211,-69]));
      if ((r>=10 && k<=11) || r>=15) return add(xyz,hairUV(xyz));
      if (k===7 && r>=3) return add(xyz,project([side*133,-60,0]));
      if (k>=10 && r<=14) {
        const u = 81+15*Math.cos(.7*r+.23*i);
        const v = 63+23*Math.sin(.74*i+.19*r);
        return add(xyz,project([-u,v,-46]));
      }
      // Keep the photograph on the visible forehead and temples. Pull UVs
      // inward near the silhouette to avoid sampling the background.
      return add(xyz,project([xyz[0]*.95,xyz[1]*.95,xyz[2]]));
    });
    stitch(rings[r-1],ring,(i,j) => {
      const k = Math.min(half(i),half(j));
      if (r>3 && r<=8 && k>=7 && k<10) return null;
      if (r>=16 || (r>=9 && k<9) || (r<=8 && k<7)) return 0;
      if (r>=11 && k<11) return 0;
      if (r>=9 && k<10) return 5;
      if (r>1 && ((k>=10 && r<=9) || (k>=12 && r<=14))) return 0;
      return k>=11 ? 2 : 1;
    });
    rings.push(ring);
  }
  cap(rings.at(-1),add(sections.at(-1)[0],hairUV(sections.at(-1)[0])),0);
  for (const sign of [1,-1]) {
    const at = (r,i) => rings[r][sign===1 ? i : 36-i];
    const root = [];
    for (let i=7;i<=10;i++) root.push(at(3,i));
    for (let r=4;r<=8;r++) root.push(at(r,10));
    for (let i=9;i>=7;i--) root.push(at(8,i));
    for (let r=7;r>=4;r--) root.push(at(r,7));
    const visible = [-21,0,26].every(y => {
      const color = sample(sign*138,y,20);
      return Math.hypot(...color.map((v,k) => v-skin[k])) < 95;
    });
    addEar(sign,root,add,stitch,cap,project,visible);
  }

  // Four inner strips model the upper lip shadow, incisors, mouth and tongue.
  const columns = lips.top.map((id,i) => {
    const lower = lips.bottom[i];
    return id === lower ? Array(5).fill(id) : [id,add([]),add([]),add([]),lower];
  });
  const incisors = [];
  columns.slice(1).forEach((column,i) => {
    const prev = columns[i];
    [8,8,8,10].forEach((m,k) => {
      if (k===2 && i>=2 && i<=7) return;
      if (k===1 && i>=2 && i<=7) {
        // A narrow shaded seam between individual upper teeth.
        const left = add([]), right = add([]), front = i===4 || i===5;
        incisors.push({prev,column,left,right,front});
        tri(prev[1],prev[2],left,6);
        tri(prev[1],left,right,front ? 9 : 7);
        tri(prev[1],right,column[1],front ? 9 : 7);
        tri(column[1],right,column[2],6);
        tri(prev[2],prev[3],column[3],8);
        tri(prev[2],column[3],left,8);
        tri(left,column[3],right,8);
        tri(right,column[3],column[2],8);
        return;
      }
      if (prev[k] !== prev[k+1]) tri(prev[k],prev[k+1],column[k+1],m);
      if (column[k] !== column[k+1]) tri(prev[k],column[k+1],column[k],m);
    });
  });
  const middle = blend(face[13],face[14],.5);
  const span = Math.max(1,Math.abs(face[61][0]-face[291][0]));
  const weights = base.slice(0,468).map(([x,y]) =>
    Math.exp(-(((x-middle[0])/(span*.67))**4+((y-middle[1])/(span*.34))**2)));

  function pose(deformed,input) {
    const vertices = base.slice();
    const round = control(input,'round'), wide = control(input,'wide'), press = control(input,'press');
    const teeth = control(input,'teeth')*(1-press);
    for (let i=0; i<470; i++) {
      const p = local(deformed[i===469 ? 473 : i]);
      const w = weights[i] || 0;
      p[0] += (p[0]-middle[0])*w*(.23*wide-.39*round);
      p[1] -= (p[1]-middle[1])*w*.32*press;
      p[2] -= span*w*(.14*round-.028*wide-.038*press);
      vertices[i] = p;
    }
    // Carry the lower jaw into the underside of the chin. The stationary
    // hinge is behind the face, just below the earlobes.
    for (let i=11; i<=25; i++) {
      const anchor = oval[i];
      for (let r=1; r<9; r++) {
        const id = rings[r][i];
        vertices[id] = base[id].map((value,k) =>
          value + (vertices[anchor][k]-base[anchor][k])*(1-r/9)**2);
      }
    }
    columns.forEach(([up,edge,tooth,tongue,down],i) => {
      if (up === down) return;
      const a = vertices[up], b = vertices[down];
      const w = Math.sin(Math.PI*i/10);
      a[1] -= w*teeth*span*.045;
      b[1] += w*teeth*span*.02;
      const gap = Math.max(0,b[1]-a[1]);
      if (press === 1 || gap < .2) {
        for (let k=0; k<3; k++) a[k] = b[k] = (a[k]+b[k])/2;
      }
      const recess = (t,depth) => {
        const p = blend(a,b,t);
        p[2] += depth*w*span;
        return p;
      };
      vertices[edge] = recess(.06,.053);
      const exposure = mix(.4*(1-round),1,teeth);
      vertices[tooth] = recess(.06+Math.min(.63,.088*span/(gap+.01))*exposure*w,.069);
      vertices[tongue] = recess(.79,.095);
    });
    for (const {prev,column,left,right,front} of incisors) {
      const a = vertices[prev[2]], b = vertices[column[2]];
      vertices[left] = blend(a,b,.075);
      vertices[right] = blend(a,b,.925);
      const drop = Math.max(0,a[1]-vertices[prev[1]][1])*(front ? .2 : .11);
      vertices[left][1] += drop;
      vertices[right][1] += drop;
    }
    const yaw = radians(input,'yaw',180), pitch = radians(input,'pitch',90);
    const roll = radians(input,'roll',180);
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll), size = Math.min(width,height)/570;
    return vertices.map(([x,y,z]) => {
      const rx = cy*x-sy*(z-24), dz = sy*x+cy*(z-24), ry = cp*(y+36)-sp*dz;
      return [width/2+size*(cr*rx-sr*ry),height/2+size*(sr*rx+cr*ry),size*(sp*(y+36)+cp*dz)];
    });
  }

  function draw(vertices,triangle) {
    const v = vertices.map(([x,y,d],i) => ({x,y,d,u:uv[i][0],v:uv[i][1],nx:0,ny:0,nz:0}));
    for (const [i,j,k] of triangles) {
      const a = v[i], b = v[j], c = v[k];
      const bx=b.x-a.x, by=b.y-a.y, bz=b.d-a.d, cx=c.x-a.x, cy=c.y-a.y, cz=c.d-a.d;
      const nx=by*cz-bz*cy, ny=bz*cx-bx*cz, nz=bx*cy-by*cx;
      for (const p of [a,b,c]) {
        p.nx += nx;
        p.ny += ny;
        p.nz += nz;
      }
    }
    for (const p of v) {
      const normal = Math.hypot(p.nx,p.ny,p.nz) || 1;
      const light = (-.4*p.nx-.55*p.ny-.7*p.nz)/normal;
      p.light = .71+.42*Math.max(0,light);
    }
    triangles.forEach(([i,j,k],n) => {
      const m = materialIndices[n];
      triangle(v[i],v[j],v[k],0,m ? palette[m] : null, true);
    });
  }
  function geometry(vertices) {
    const copy = rows => rows.map(row => row.slice());
    return {vertices,uv:copy(uv),triangles:copy(triangles),materialIndices:materialIndices.slice(),palette:copy(palette)};
  }
  return {pose,geometry,draw};
}
