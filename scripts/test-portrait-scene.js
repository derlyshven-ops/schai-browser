'use strict';

// node scripts/test-portrait-scene.js <absolute path to bundled Blender>
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createPortraitScene } = require('../electron/director/portrait-scene');
const { childEnvironment } = require('../electron/director/service');

const blenderPath = process.argv[2];
const scriptPath = path.resolve(__dirname, '../electron/director/portrait-scene.py');

function blender(dir, expression) {
  const result = spawnSync(blenderPath, [
    '--background', '--factory-startup', '--disable-autoexec', '--offline-mode', '--threads', '2',
    '--python-exit-code', '1', '--python-expr', expression,
  ], { cwd: dir, env: childEnvironment(dir), shell: false, windowsHide: true, timeout: 120000, encoding: 'utf8' });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stdout + result.stderr);
}

async function studioMesh(head = false) {
  // Exercise the actual studio topology with synthetic landmarks. No detection or WebGL.
  const { FaceLandmarker } = await import('../renderer/portrait/vendor/vision_bundle.mjs');
  const { createPortrait } = await import('../renderer/portrait/mesh.js');
  const canvas = { width: 640, height: 640, getContext: () => ({
    getImageData: () => ({ data: [] }), createImageData: () => ({ data: [] }),
  }) };
  const points = Array.from({ length: 478 }, (_, i) => ({
    x: (i % 22 + 1) / 23, y: (Math.floor(i / 22) + 1) / 23, z: (i % 4) / 100,
  }));
  const portrait = createPortrait(canvas, canvas, points, FaceLandmarker.FACE_LANDMARKS_TESSELATION);
  if (head) {
    const { vertices, ...geometry } = portrait.headGeometry();
    const frames = Array(48).fill(new Float32Array(vertices.flat()));
    frames[47] = new Float32Array(portrait.headGeometry({ yaw: 180, mouth: 1 }).vertices.flat());
    portrait.dispose();
    return { duration: 2, ...geometry, frames };
  }
  const { uv, triangles, vertices } = portrait.geometry();
  const last = portrait.geometry({ yaw: 10, blink: 1 }).vertices;
  portrait.dispose();
  const frames = Array(240).fill(vertices);
  frames[239] = last;
  return { duration: 10, uv, triangles, frames };
}

test('editable offline Blender portrait scene', async t => {
  assert.ok(blenderPath && path.isAbsolute(blenderPath), 'Pass an absolute Blender executable path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scene test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const jobs = path.join(root, 'jobs');
  fs.mkdirSync(jobs);
  t.mock.method(os, 'tmpdir', () => jobs);
  const clean = () => assert.deepEqual(fs.readdirSync(jobs), []);
  blender(root, `
import bpy, os, wave, numpy as np
assert not bpy.app.online_access
scene = bpy.context.scene
scene.render.image_settings.file_format = "JPEG"
scene.view_settings.view_transform = "Standard"
image = bpy.data.images.new("Test", width=640, height=640)
pixels = np.ones((640, 640, 4), np.float32)
pixels[:, :320] = (1, 0, 0, 1)
pixels[:, 320:] = (0, 0, 1, 1)
image.pixels.foreach_set(pixels.ravel())
image.save_render(os.path.abspath("test.jpg"))
with wave.open("test.wav", "wb") as wav:
    wav.setparams((1, 2, 24000, 0, "NONE", "NONE"))
    wav.writeframes((np.sin(np.arange(48000) * 0.1) * 12000).astype("<i2").tobytes())
`);
  const read = file => {
    const bytes = fs.readFileSync(path.join(root, file));
    fs.unlinkSync(path.join(root, file));
    return bytes;
  };
  const jpeg = read('test.jpg'), wav = read('test.wav');
  const uv = [[80, 240], [80, 400], [240, 400], [240, 240]];
  const triangles = [[0, 1, 2], [0, 2, 3]];
  const frames = Array.from({ length: 48 }, (_, i) => uv.map(([u, v]) => [u + 320 * i / 47, v, -i]));
  const payload = { duration: 2, jpeg, wav, uv, triangles, frames };
  const create = (data, options) => createPortraitScene({ blenderPath, scriptPath, ...options }, data);

  await t.test('rejects invalid media, topology, coordinates and limits', async () => {
    for (const input of [
      { duration: 2.5 }, { duration: 121 }, { jpeg: 'path' }, { wav: wav.slice(1) }, { uv: Array(2401) },
      { triangles: Array(5001) }, { triangles: [[0, 1, 4]] }, { triangles: [[1, 0, 1]] },
      { triangles: [[1, 0, 2], [2, 1, 0]] }, { triangles: [[0.5, 1, 2]] },
      { uv: [[0, 0], [Infinity, 0], ...uv.slice(2)] }, { frames: frames.slice(1) },
      { frames: Array(48).fill([[0, 0, 3000], ...frames[0].slice(1)]) },
      { frames: Array(48).fill([[NaN, 1, 2], ...frames[0].slice(1)]) },
      { frames: Array(48).fill(uv) }, { frames: Array(48).fill(new Float32Array(11)) },
      { frames: Array(48).fill(new Float32Array(12).fill(Infinity)) },
      { frames: Array(48).fill(new Float32Array(12).fill(-2049)) },
      { palette: [[1, 2, 3]] }, { materialIndices: [0, 0] },
      { palette: [], materialIndices: [0, 0] },
      { palette: Array(17).fill([0, 0, 0]), materialIndices: [0, 0] },
      { palette: [[0, 0, 256]], materialIndices: [0, 0] },
      { palette: [[0, 0, 0]], materialIndices: [0] },
      { palette: [[0, 0, 0]], materialIndices: [0, 1] },
      { palette: [[0, 0, 0]], materialIndices: [0.5, 0] },
    ]) await assert.rejects(create({ ...payload, ...input }), /Неверные данные/);
    clean();
  });

  await t.test('insufficient working disk space cleans the private directory', async t => {
    t.mock.method(fs.promises, 'statfs', async () => ({ bavail: 1, bsize: 4096 }));
    await assert.rejects(create(payload), /свободного места/);
    clean();
  });

  await t.test('abort and launch failure remove all job files', async () => {
    await assert.rejects(create(payload, { signal: AbortSignal.abort() }), /отменено/);
    const controller = new AbortController();
    const pending = create(payload, { signal: controller.signal });
    setTimeout(() => controller.abort(), 25);
    await assert.rejects(pending, /отменено/);
    clean();
    await assert.rejects(create(payload, { blenderPath: path.join(root, 'missing.exe') }), /не создал/);
    clean();
  });

  await t.test('render timeout waits for Blender to exit before cleanup', async t => {
    const schedule = setTimeout;
    t.mock.method(global, 'setTimeout', (callback, delay, ...args) =>
      schedule(callback, delay === 3 * 60 * 1000 ? 1 : delay, ...args));
    await assert.rejects(create(payload), /Превышено время/);
    clean();
  });

  await t.test('reopens packed scene after cleanup and renders the animated texture and background', async () => {
    const bytes = await create(payload);
    assert.ok(bytes instanceof Uint8Array);
    clean();
    fs.writeFileSync(path.join(root, 'reopened.blend'), bytes);
    blender(root, `
import bpy, os, numpy as np
bpy.ops.wm.open_mainfile(filepath=os.path.abspath("reopened.blend"), load_ui=True, use_scripts=False)
scene = bpy.context.scene
assert scene.camera.data.type == "ORTHO" and scene.camera.data.ortho_scale == 4
assert bpy.data.objects["Softbox"].type == "LIGHT"
view = next(a.spaces.active for a in bpy.data.screens["Layout"].areas if a.type == "VIEW_3D")
assert view.camera == scene.camera and view.region_3d.view_perspective == "CAMERA"
assert view.shading.color_type == "TEXTURE"
assert scene.render.fps == 24 and scene.frame_start == 1 and scene.frame_end == 48
assert scene.render.resolution_x == scene.render.resolution_y == 640
face, background = bpy.data.objects["Face"], bpy.data.objects["Background"]
assert bpy.context.view_layer.objects.active == face
assert len(face.data.shape_keys.key_blocks) == 48
assert len(face.data.polygons) == 2 and len(background.data.polygons) == 1
assert tuple(face.data.uv_layers.active.data[0].uv) == (0.125, 0.625)
assert bpy.data.images["portrait.jpg"].packed_file
sound = scene.sequence_editor.strips["Voice"].sound
assert sound.packed_file and sound.filepath == "//audio.wav"
import aud
bpy.ops.sound.mixdown(filepath=os.path.abspath("mix.wav"), container="WAV", codec="PCM", format="S16")
samples = aud.Sound.file(os.path.abspath("mix.wav")).data()
assert 96000 <= len(samples) <= 98000 and samples.max() > 0.2, (samples.shape, samples.max())
for i in (0, 17, 47):
    scene.frame_set(i + 1)
    evaluated = face.evaluated_get(bpy.context.evaluated_depsgraph_get())
    xyz = evaluated.data.vertices[0].co
    assert np.allclose(xyz, ((80 + 320*i/47 - 320)/160, -i/160, 0.5), atol=1e-5), xyz
scene.render.image_settings.file_format = "PNG"
scene.render.resolution_percentage = 25
scene.render.filepath = os.path.abspath("check.png")
bpy.ops.render.render(write_still=True)
pixels = np.array(bpy.data.images.load(scene.render.filepath).pixels[:]).reshape(160, 160, 4)
assert pixels[80, 120, 0] > 0.7 and pixels[80, 120, 2] < 0.05, pixels[80, 120]
assert pixels[80, 150, 2] > 0.7 and pixels[80, 150, 0] < 0.05, pixels[80, 150]
background.hide_render = True
background.hide_set(True)
assert background.hide_get() and not face.hide_get()
`);
  });

  await t.test('120 s head scene packs sound and supports editable 2400-vertex poses and colors', async () => {
    const uv = [], triangles = [], materialIndices = [];
    const vertices = new Float32Array(2400 * 3);
    for (let y = 0; y < 40; y++) {
      for (let x = 0; x < 60; x++) {
        const i = y * 60 + x;
        uv.push([80 + x, 240 + y]);
        vertices.set([160 + 320*x/59, 160 + 320*y/39, -x], i * 3);
        if (x < 59 && y < 39) {
          triangles.push([i, i+60, i+61], [i, i+61, i+1]);
          materialIndices.push(x < 30 ? 0 : 1, x < 30 ? 0 : 1);
        }
      }
    }
    const frames = Array(2880).fill(vertices);
    for (const i of [1440, 2879]) {
      frames[i] = vertices.slice();
      frames[i].set([320, 480, i === 1440 ? 160 : -160]);
    }
    const voice = Buffer.concat([wav.subarray(0, 44), ...Array(60).fill(wav.subarray(44))]);
    voice.writeUInt32LE(voice.length - 8, 4);
    voice.writeUInt32LE(voice.length - 44, 40);
    const bytes = await create({ duration: 120, uv, triangles, materialIndices, frames, jpeg,
      wav: voice, palette: [[0, 0, 0], [32, 192, 96]] });
    clean();
    assert.ok(bytes.byteLength > 80 * 1024 * 1024);
    fs.writeFileSync(path.join(root, 'head.blend'), bytes);
    blender(root, `
import bpy, os, numpy as np
bpy.ops.wm.open_mainfile(filepath=os.path.abspath("head.blend"), load_ui=True, use_scripts=False)
scene = bpy.context.scene
face = bpy.data.objects["Face"]
assert len(face.data.vertices) == 2400 and len(face.data.polygons) == 4602
assert len(face.data.materials) == 2 and all(p.use_smooth for p in face.data.polygons)
assert face.data.polygons[0].material_index == 0 and face.data.polygons[-1].material_index == 1
assert "Background" not in bpy.data.objects and bpy.data.images["portrait.jpg"].packed_file
assert scene.sequence_editor.strips["Voice"].sound.packed_file
assert scene.sequence_editor.strips["Voice"].frame_duration == 2880
assert not bpy.data.texts and scene.frame_end == 2880 and scene.render.fps == 24
view = next(a.spaces.active for a in bpy.data.screens["Layout"].areas if a.type == "VIEW_3D")
assert view.shading.background_type == "WORLD" and view.shading.color_type == "TEXTURE"
assert view.region_3d.view_perspective == "CAMERA" and not view.lock_camera
keys = face.data.shape_keys
assert len(keys.key_blocks) == 2880 and not keys.use_relative and not keys.animation_data.drivers
for frame, xyz in ((1441, (0,1,-1)), (2880, (0,-1,-1)), (1, (-1,0,1))):
    scene.frame_set(frame)
    evaluated = face.evaluated_get(bpy.context.evaluated_depsgraph_get())
    assert np.allclose(evaluated.data.vertices[0].co, xyz, atol=0.001), evaluated.data.vertices[0].co
scene.render.image_settings.file_format = "PNG"
scene.render.resolution_percentage = 25
scene.render.filepath = os.path.abspath("head.png")
bpy.ops.render.render(write_still=True)
pixels = np.array(bpy.data.images.load(scene.render.filepath).pixels[:]).reshape(160, 160, 4)
assert np.allclose(pixels[80,20,:3] * 255, (23,28,39), atol=2), pixels[80,20]
assert pixels[80,60,0] > 0.7 and pixels[80,60,2] < 0.05, pixels[80,60]
assert np.allclose(pixels[80,100,:3] * 255, (32,192,96), atol=10), pixels[80,100]
`);
  });

  await t.test('studio head opens with the original topology and a baked half-turn', async () => {
    const studio = await studioMesh(true);
    const bytes = await create({ jpeg, ...studio });
    clean();
    fs.writeFileSync(path.join(root, 'turn.blend'), bytes);
    const [x, y, z] = studio.frames.at(-1).subarray(3, 6);
    blender(root, `
import bpy, os, numpy as np
bpy.ops.wm.open_mainfile(filepath=os.path.abspath("turn.blend"), use_scripts=False)
face = bpy.data.objects["Face"]
assert len(face.data.vertices) == ${studio.uv.length} and len(face.data.polygons) == ${studio.triangles.length}
assert len(face.data.materials) == ${studio.palette.length} and len(face.data.materials) > 1
bpy.context.scene.frame_set(48)
evaluated = face.evaluated_get(bpy.context.evaluated_depsgraph_get())
xyz = evaluated.data.vertices[1].co
assert np.allclose(xyz, ((${x} - 320)/160, ${z}/160, (320 - ${y})/160), atol=0.001), xyz
`);
  });

  await t.test('10 s silent studio topology retains mouth surfaces and all shape keys', async () => {
    const bytes = await create({ jpeg, ...await studioMesh() });
    clean();
    fs.writeFileSync(path.join(root, 'studio.blend'), bytes);
    blender(root, `
import bpy, os
bpy.ops.wm.open_mainfile(filepath=os.path.abspath("studio.blend"), use_scripts=False)
scene = bpy.context.scene
assert scene.frame_end == 240 and not bpy.data.sounds
mesh = bpy.data.objects["Face"].data
assert len(mesh.vertices) == 478 and len(mesh.polygons) == 902
assert [p.material_index for p in mesh.polygons] == [0]*884 + [1]*18
assert len(mesh.shape_keys.key_blocks) == 240
scene.frame_set(240)
assert abs(mesh.shape_keys.eval_time - mesh.shape_keys.key_blocks[-1].frame) < 0.001
`);
  });
});
