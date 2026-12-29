import { buildHead } from './head.js';

// MediaPipe landmark indices. Contours run left-to-right in the photograph.
// L/R controls are anatomical (the subject's left eye is on the viewer's right).
const oval = [10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,
  152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109];
const eyes = [
  { blink: 'blinkR', iris: 468, top: [33,246,161,160,159,158,157,173,133], bottom: [33,7,163,144,145,153,154,155,133] },
  { blink: 'blinkL', iris: 473, top: [362,398,384,385,386,387,388,466,263], bottom: [362,382,381,380,374,373,390,249,263] },
];
const lips = { top: [78,191,80,81,82,13,312,311,310,415,308], bottom: [78,95,88,178,87,14,317,402,318,324,308] };
const clamp = (x, min = 0, max = 1) => Math.max(min, Math.min(max, x));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = t => clamp(t) ** 2 * (3 - 2 * clamp(t));
const distance = (a, b) => Math.hypot(a.u - b.u, a.v - b.v);
const gaussian = (x, y) => Math.exp(-x*x - y*y);

const isNeutral = pose => Object.values(pose).every(value => value === 0);

function normalize(pose) {
  const value = (key, min = -1, max = 1) => Number.isFinite(pose[key]) ? clamp(pose[key], min, max) : 0;
  const angle = key => value(key, -18, 18) * Math.PI / 180;
  const blink = value('blink', 0);
  return {
    yaw: angle('yaw'), pitch: angle('pitch'), roll: angle('roll'),
    mouth: value('mouth', 0), smile: value('smile'), brow: value('brow'),
    lookX: value('lookX'), lookY: value('lookY'),
    blinkL: pose.blinkL == null ? blink : value('blinkL', 0),
    blinkR: pose.blinkR == null ? blink : value('blinkR', 0),
  };
}

function topology(vertices, edges) {
  // FACE_LANDMARKS_TESSELATION is a sequence of oriented triangle perimeters.
  const faces = [];
  for (let i = 0; i < edges.length; i += 3) {
    const a = edges[i], b = edges[i+1], c = edges[i+2];
    if (!c || a.end !== b.start || b.end !== c.start || c.end !== a.start ||
        !vertices[a.start] || !vertices[b.start] || !vertices[c.start]) {
      throw new Error('Invalid face tessellation');
    }
    faces.push([a.start, b.start, c.start]);
  }
  if (!faces.length) throw new Error('Empty face tessellation');
  return faces;
}

// Keep the first 852 triangles in MediaPipe order. Fill both eyes, then
// the inner lips (last 18 faces) with the opposite winding to the border.
// Fixed topology and source UVs let Blender animate only the vertex positions.
function editableTopology(surface) {
  const triangles = surface.slice();
  for (const { top, bottom, iris } of [...eyes, lips]) {
    for (let i = 0; i < top.length-1; i++) {
      const a = top[i], b = bottom[i], c = bottom[i+1], d = top[i+1];
      if (iris !== undefined) {
        triangles.push([a, iris, d], [b, c, iris]);
      } else {
        if (a !== b) triangles.push([a, b, c]);
        if (c !== d) triangles.push([a, c, d]);
      }
    }
  }
  return triangles;
}

// The preview slides texture under the lids. With a fixed Blender UV map,
// move the iris centre and four ring landmarks along the posed eye axes.
function poseIrises(vertices, pose) {
  for (const { top, bottom, iris, blink } of eyes) {
    const left = vertices[top[0]], right = vertices[top.at(-1)];
    const upper = vertices[top[4]], lower = vertices[bottom[4]];
    const t = pose[blink];
    for (let axis = 0; axis < 3; axis++) {
      const dx = .122 * pose.lookX * (right[axis] - left[axis]);
      const dy = .17 * pose.lookY * (lower[axis] - upper[axis]);
      const centre = vertices[iris][axis];
      const target = mix(centre + dx + dy, mix(upper[axis], lower[axis], .8), t);
      for (let i = iris+1; i <= iris+4; i++) vertices[i][axis] += target - centre;
      vertices[iris][axis] = target;
    }
  }
}

// Extend the motion past the silhouette into the hair, ears and neck. Matching
// vertices on both sides of the contour keep the texture continuous. The last
// ring is pinned to the original image, which also fills the rest of the frame.
function surround(vertices, faces, center) {
  let previous = oval.map(i => vertices[i]);
  const rings = [];
  for (const [scale, weight] of [[1.13, .92], [1.42, .48], [1.86, 0]]) {
    const ring = oval.map(i => {
      const anchor = vertices[i];
      const p = {
        u: mix(center.u, anchor.u, scale), v: mix(center.v, anchor.v, scale),
        anchor, weight, d: 1e4,
      };
      rings.push(p);
      return p;
    });
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      faces.push([previous[i], previous[j], ring[i]], [ring[i], ring[j], previous[j]]);
    }
    previous = ring;
  }
  return rings;
}

// Compute expression weights once in a coordinate system aligned to the face.
// These local displacements happen before rotation, including jaw depth.
function prepareMuscles(v, cos, sin) {
  const lateral = (a, b) => (a.u - b.u)*cos + (a.v - b.v)*sin;
  const vertical = (a, b) => (a.v - b.v)*cos - (a.u - b.u)*sin;
  const width = distance(v[61], v[291]);
  const middle = { u: (v[13].u + v[14].u)/2, v: (v[13].v + v[14].v)/2 };
  if (width < 1) throw new Error('Invalid lip landmarks');
  for (const p of v) {
    const x = lateral(p, middle)/width, y = vertical(p, middle)/width;
    const corner = gaussian((x*x-.27)/.21, y/.35);
    const cheek = gaussian((Math.abs(x)-.76)/.45, (y+.4)/.47);
    p.smileX = width * x * (.16*corner + .05*cheek);
    p.smileY = -width * (.086*corner + .062*cheek + .02*gaussian(x/.4,y/.22));
    const jaw = smooth((y+.08)/.42) * gaussian(x/1.1, 0);
    const lip = gaussian(x/.42, y/.28);
    p.open = width * (.16*jaw + lip*mix(-.05, .164, smooth((y+.04)/.13)));
    p.retract = width * .047 * jaw;
    p.brow = p.blinkL = p.blinkR = 0;
  }
  // Adjacent upper and lower lip vertices may coincide on a closed mouth.
  // Explicitly assign the four lip loops, keeping lip thickness on opening.
  const loops = [
    [lips.top, lips.bottom],
    [[62,183,42,41,38,12,268,271,272,407,292], [62,96,89,179,86,15,316,403,319,325,292]],
    [[76,184,74,73,72,11,302,303,304,408,306], [76,77,90,180,85,16,315,404,320,307,306]],
    [[61,185,40,39,37,0,267,269,270,409,291], [61,146,91,181,84,17,314,405,321,375,291]],
  ];
  for (const [top, bottom] of loops) {
    top.forEach((id, i) => {
      const t = Math.sin(Math.PI * i / (top.length-1));
      v[id].open = width * mix(.047, -.049, t);
      v[bottom[i]].open = width * mix(.047, .209, t);
    });
  }

  const sockets = eyes.map(eye => {
    const a = v[eye.top[0]], b = v[eye.top.at(-1)];
    const w = distance(a,b);
    if (w < 1) throw new Error('Invalid eye landmarks');
    const upper = v[eye.top[4]], lower = v[eye.bottom[4]];
    const h = Math.max(0, vertical(lower, upper));
    const mid = { u: (a.u+b.u)/2, v: (a.v+b.v)/2 };
    for (const p of v) {
      const x = lateral(p,mid)/w, y = vertical(p,mid)/w;
      p.brow -= w * .175 * gaussian(x/.66, (y+.59)/.29);
      // Move neighbouring folds with the eyelid to avoid stretching the lashes.
      const delta = vertical(p, upper);
      const fromTop = vertical(p, lower) < -delta;
      const dy = fromTop ? delta : vertical(p, lower);
      p[eye.blink] = h * (fromTop ? .74 : -.26) * gaussian(x/.39, dy/(.27*w));
    }
    for (let i = 1; i < eye.top.length-1; i++) {
      const up = v[eye.top[i]], down = v[eye.bottom[i]];
      // The aperture itself is interpolated in 3D after posing.
      up[eye.blink] = down[eye.blink] = 0;
      up.brow = down.brow = 0;
    }
    // The iris moves independently of the surrounding folds.
    for (let i = eye.iris; i <= eye.iris+4; i++) v[i][eye.blink] = 0;
    return { ...eye, irisX: clamp(lateral(v[eye.iris], a)/w, .27, .73) };
  });
  return { sockets, originalGap: Math.max(0, vertical(v[14], v[13])) / width };
}

function deform(vertices, rings, center, cos, sin, pose) {
  const cy = Math.cos(pose.yaw), sy = Math.sin(pose.yaw);
  const cp = Math.cos(pose.pitch), sp = Math.sin(pose.pitch);
  const cr = Math.cos(pose.roll), sr = Math.sin(pose.roll);
  for (const p of vertices) {
    const dx = pose.smile*p.smileX;
    const dy = pose.smile*p.smileY + pose.mouth*p.open + pose.brow*p.brow +
      pose.blinkL*p.blinkL + pose.blinkR*p.blinkR;
    const x = p.u - center.u + cos*dx - sin*dy;
    const y = p.v - center.v + sin*dx + cos*dy;
    const z = p.z - center.z + pose.mouth*p.retract;
    // MediaPipe uses weak perspective with negative Z toward the viewer.
    const rx = cy*x - sy*z, dz = sy*x + cy*z, ry = cp*y - sp*dz;
    p.d = sp*y + cp*dz;
    p.x = center.u + cr*rx - sr*ry;
    p.y = center.v + sr*rx + cr*ry;
  }
  // The two edges share a single 3D position at full closure, even if
  // corresponding landmarks on the source do not line up horizontally.
  for (const eye of eyes) {
    const t = pose[eye.blink];
    for (let i = 1; i < eye.top.length-1; i++) {
      const a = vertices[eye.top[i]], b = vertices[eye.bottom[i]];
      // Move the skin texture just past the wet inner rim on closure.
      const inset = (b.v - a.v)*.12*t;
      a.tv = a.v - inset;
      b.tv = b.v + inset;
      for (const axis of ['x','y','d']) {
        const target = mix(a[axis], b[axis], .8);
        a[axis] = mix(a[axis], target, t);
        b[axis] = mix(b[axis], target, t);
      }
    }
  }
  for (const p of rings) {
    p.x = p.u + (p.anchor.x - p.anchor.u)*p.weight;
    p.y = p.v + (p.anchor.y - p.anchor.v)*p.weight;
  }
}

// The lids slide over the source eyeball. Only the visible interval of the
// texture is sampled, so the iris disappears under the lid instead of squashing.
function drawEye(v, eye, pose, triangle) {
  const t = pose[eye.blink];
  if (t === 1) return;
  const at = (row, s) => {
    const pos = clamp(s)*(row.length-1);
    const a = v[row[Math.floor(pos)]], b = v[row[Math.ceil(pos)]];
    return { u: mix(a.u,b.u,pos%1), v: mix(a.v,b.v,pos%1) };
  };
  let previous;
  for (let i = 0; i < eye.top.length; i++) {
    const a = v[eye.top[i]], b = v[eye.bottom[i]];
    const s = i/(eye.top.length-1);
    const edge = s < eye.irisX ? s/eye.irisX : (1-s)/(1-eye.irisX);
    const offset = .122 * pose.lookX * smooth(edge*1.5);
    const up = at(eye.top, s - offset), down = at(eye.bottom, s - offset);
    const column = [0,.5,1].map(k => {
      const f = mix(k, .8, t);
      const sample = f - pose.lookY * .17 * 4*f*(1-f);
      return {
        x: mix(a.x,b.x,k), y: mix(a.y,b.y,k), d: mix(a.d,b.d,k),
        u: mix(up.u,down.u,sample), v: mix(up.v,down.v,sample),
      };
    });
    if (previous) connect(previous, column, triangle);
    previous = column;
  }
}

function connect(a, b, triangle, opening = 0) {
  for (let i = 0; i < a.length-1; i++) {
    triangle(a[i], b[i], b[i+1], opening);
    triangle(a[i], a[i+1], b[i+1], opening);
  }
}

function drawMouth(v, pose, originalGap, triangle) {
  // Preserve visible teeth and lips in an already open source mouth.
  const opening = pose.mouth * .258;
  const amount = smooth(opening / (.022 + originalGap*2.5));
  let previous;
  for (let i = 0; i < lips.top.length; i++) {
    const s = i/(lips.top.length-1);
    const column = [lips.top[i], lips.bottom[i]].map((id,t) => ({ ...v[id], s, t }));
    if (previous) connect(previous, column, triangle, amount);
    previous = column;
  }
}

// A recessed oral cavity, soft tongue and a narrow shaded edge of the upper
// incisors. Blend out as the original texture becomes visible near closure.
function shadeMouth(pixels, i, s, t, amount) {
  const lateral = Math.abs(2*s-1);
  const light = (1-lateral*lateral) * (1 - .72*(2*t-1)**2);
  const tongue = smooth((t-.56-.23*lateral)*4.8);
  const incisors = 1 - .18 * Math.cos(10*Math.PI*lateral)**10;
  const teeth = smooth((.3-t-.18*lateral*lateral)*13) * smooth(t*9) * light * incisors;
  pixels[i] = mix(pixels[i], 29 + light * (20 + 64*tongue) + 158*teeth, amount);
  pixels[i+1] = mix(pixels[i+1], 8 + light * (6 + 26*tongue) + 160*teeth, amount);
  pixels[i+2] = mix(pixels[i+2], 11 + light * (9 + 31*tongue) + 145*teeth, amount);
}

// CPU rasterizer. Inverse barycentric sampling avoids seams from separately
// antialiasing clipped Canvas paths. The Z buffer handles overlapping triangles
// at the nose and jaw on a turned head, even with GPU rendering disabled.
function rasterizer(width, height, src, dst, depth) {
  function sample(i, u, v, light) {
    const x = clamp(u-.5, 0, width-1.00001), y = clamp(v-.5, 0, height-1.00001);
    const left = x|0, top = y|0, tx = x-left, ty = y-top;
    const a = (top*width+left)*4, b = a+width*4;
    for (let k = 0; k < 4; k++) {
      const channel = mix(mix(src[a+k], src[a+4+k], tx), mix(src[b+k], src[b+4+k], tx), ty);
      dst[i+k] = k === 3 ? channel : channel * light;
    }
  }
  return function triangle(a,b,c,opening = 0, color = null, shade = false) {
    const bx = b.x-a.x, by = b.y-a.y, cx = c.x-a.x, cy = c.y-a.y;
    const area = bx*cy - by*cx;
    // Only the closed head can safely cull rear-facing triangles.
    if (Math.abs(area) < 1e-6 || (shade && area>0)) return;
    const x0 = Math.max(0, Math.ceil(Math.min(a.x,b.x,c.x)-.5));
    const x1 = Math.min(width-1, Math.floor(Math.max(a.x,b.x,c.x)-.5));
    const y0 = Math.max(0, Math.ceil(Math.min(a.y,b.y,c.y)-.5));
    const y1 = Math.min(height-1, Math.floor(Math.max(a.y,b.y,c.y)-.5));
    const dB = cy/area, dC = -by/area;
    const va = a.tv ?? a.v, vb = b.tv ?? b.v, vc = c.tv ?? c.v;
    const ua = a.u, ub = b.u, uc = c.u;
    const za = a.d, zb = b.d, zc = c.d;
    const la = a.light, lb = b.light, lc = c.light;
    for (let y = y0; y <= y1; y++) {
      let wb = (x0+.5-a.x)*dB - (y+.5-a.y)*cx/area;
      let wc = (x0+.5-a.x)*dC + (y+.5-a.y)*bx/area;
      for (let x = x0; x <= x1; x++, wb += dB, wc += dC) {
        if (wb < -1e-7 || wc < -1e-7 || wb+wc > 1.0000001) continue;
        const wa = 1-wb-wc, j = y*width+x;
        const z = za*wa + zb*wb + zc*wc;
        if (z >= depth[j]) continue;
        depth[j] = z;
        const light = shade ? wa*la + wb*lb + wc*lc : 1;
        if (color) {
          dst[4*j] = color[0]*light;
          dst[4*j+1] = color[1]*light;
          dst[4*j+2] = color[2]*light;
          continue;
        }
        sample(4*j, ua*wa + ub*wb + uc*wc, va*wa + vb*wb + vc*wc, light);
        if (opening) shadeMouth(dst, 4*j, a.s*wa + b.s*wb + c.s*wc, a.t*wa + b.t*wb + c.t*wc, opening);
      }
    }
  };
}

export function createPortrait(canvas, source, points, connections) {
  const { width, height } = canvas;
  if (width !== source.width || height !== source.height || width < 2 || height < 2) {
    throw new Error('Portrait canvases must have matching dimensions');
  }
  if (points?.length !== 478 || !points.every(p => p && [p.x,p.y,p.z].every(Number.isFinite))) {
    throw new Error('Expected 478 face landmarks');
  }
  const v = points.map(p => ({ u: p.x*width, v: p.y*height, tv: p.y*height, z: p.z*width }));
  const center = {
    u: (v[234].u + v[454].u)/2, v: (v[234].v + v[454].v)/2,
    z: mix((v[234].z + v[454].z)/2, v[1].z, .31),
  };
  const angle = Math.atan2(v[263].v - v[33].v, v[263].u - v[33].u);
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const surface = topology(v, connections);
  const triangles = editableTopology(surface);
  const faces = surface.map(face => face.map(i => v[i]));
  const rings = surround(v, faces, center);
  const { sockets, originalGap } = prepareMuscles(v, cos, sin);
  const context = canvas.getContext('2d');
  let original = source.getContext('2d').getImageData(0, 0, width, height);
  let frame = context.createImageData(width,height);
  let depth = new Float32Array(width*height);
  let triangle = rasterizer(width,height,original.data,frame.data,depth);
  // Construct the extra topology only for the 360° view. Facial expressions
  // are evaluated in the camera plane before rotating the entire skull.
  let head;
  function posedHead(input) {
    if (!original) throw new Error('Portrait disposed');
    head ??= buildHead(v, triangles, oval, lips, width, height, original.data);
    const pose = normalize(input);
    pose.yaw = pose.pitch = pose.roll = 0;
    const press = clamp(Number.isFinite(input.press) ? input.press : 0);
    pose.mouth = mix(-clamp(originalGap/.258), 1, pose.mouth*(1-press));
    deform(v, [], center, cos, sin, pose);
    const face = v.map(p => [p.x, p.y, p.d + center.z]);
    poseIrises(face, pose);
    return head.pose(face, input);
  }
  return {
    headGeometry(input = {}) {
      const vertices = posedHead(input);
      return head.geometry(vertices);
    },
    drawHead(input = {}) {
      const vertices = posedHead(input);
      const pixels = frame.data;
      for (let i = 0; i < pixels.length; i += 4) {
        pixels[i] = 23;
        pixels[i+1] = 28;
        pixels[i+2] = 39;
        pixels[i+3] = 255;
      }
      depth.fill(Infinity);
      head.draw(vertices, triangle);
      context.putImageData(frame, 0, 0);
    },
    geometry(input = {}) {
      if (!original) throw new Error('Portrait disposed');
      const pose = normalize(input);
      let vertices;
      if (isNeutral(pose)) {
        vertices = v.map(p => [p.u, p.v, p.z]);
      } else {
        deform(v, [], center, cos, sin, pose);
        // Restore the source Z origin after rotation about the head pivot.
        vertices = v.map(p => [p.x, p.y, p.d + center.z]);
        poseIrises(vertices, pose);
      }
      return {
        vertices,
        uv: v.map(p => [p.u, p.v]),
        triangles: triangles.map(face => face.slice()),
      };
    },
    draw(input = {}) {
      if (!original) throw new Error('Portrait disposed');
      const pose = normalize(input);
      if (isNeutral(pose)) {
        context.putImageData(original, 0, 0);
        return;
      }
      frame.data.set(original.data);
      depth.fill(Infinity);
      deform(v, rings, center, cos, sin, pose);
      for (const [a,b,c] of faces) triangle(a,b,c);
      for (const eye of sockets) drawEye(v, eye, pose, triangle);
      drawMouth(v, pose, originalGap, triangle);
      context.putImageData(frame, 0, 0);
    },
    dispose() {
      head = original = frame = depth = triangle = null;
    },
  };
}
