'use strict';

// Run with: node scripts/test-portrait-export.js <absolute path to bundled Blender>
const assert = require('node:assert/strict');
const { ChildProcess, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { childEnvironment, validMp4 } = require('../electron/director/service');
const { createPortraitExporter } = require('../electron/director/portrait-export');

const blenderPath = process.argv[2];
const scriptPath = path.resolve(__dirname, '../electron/director/portrait-export.py');

function blender(dir, expression) {
  const result = spawnSync(blenderPath, [
    '--background', '--factory-startup', '--disable-autoexec', '--offline-mode', '--threads', '2',
    '--python-exit-code', '1', '--python-expr', expression,
  ], { cwd: dir, env: childEnvironment(dir), shell: false, windowsHide: true, timeout: 120000, encoding: 'utf8' });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stdout + result.stderr);
}

function tone(duration = 2) {
  const wav = Buffer.alloc(44 + duration * 24000 * 2);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(24000, 24);
  wav.writeUInt32LE(48000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  for (let i = 0; i < 24000; i++) wav.writeInt16LE(Math.round(15000 * Math.sin(i * 2 * Math.PI * 440 / 24000)), 44 + 2 * i);
  if (duration > 2) wav.copy(wav, wav.length - 48000, 44, 44 + 48000);
  return new Uint8Array(wav);
}

test('offline Blender portrait export', async t => {
  assert.ok(blenderPath && path.isAbsolute(blenderPath), 'Pass an absolute Blender executable path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portrait test-'));
  const jobs = path.join(root, 'jobs');
  fs.mkdirSync(jobs);
  t.mock.method(os, 'tmpdir', () => jobs);
  const clean = () => assert.deepEqual(fs.readdirSync(jobs), []);
  const api = createPortraitExporter({ blenderPath, scriptPath });
  t.after(async () => {
    await api.cancel();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  blender(root, `
import bpy, os
assert not bpy.app.online_access
scene = bpy.context.scene
scene.render.image_settings.file_format = "JPEG"
scene.view_settings.view_transform = "Standard"
for name, size, color in (("red", 640, (1,0,0,1)), ("blue", 640, (0,0,1,1)), ("wrong", 320, (0,0,0,1))):
    image = bpy.data.images.new(name, width=size, height=size)
    image.generated_color = color
    image.save_render(os.path.abspath(name + ".jpg"))
`);
  const read = name => new Uint8Array(fs.readFileSync(path.join(root, name + '.jpg')));
  const red = read('red'), blue = read('blue');
  const sendFrames = async (exporter = api, duration = 2) => {
    for (let index = 0; index < duration * 24; index++) {
      assert.equal(await exporter.frame({ index, jpeg: index < 24 ? red : blue }), true);
    }
  };

  await t.test('rejects bad duration, WAV, invalid JPEG, dimensions and out-of-order frames', async () => {
    for (const duration of [1, 2.5, 121, '2', NaN]) await assert.rejects(api.start({ duration }));
    const wrongRate = tone();
    wrongRate[24] = 0;
    for (const wav of ['file.wav', tone().slice(1), wrongRate]) await assert.rejects(api.start({ duration: 2, wav }));
    await assert.rejects(api.start({ duration: 3, wav: tone() }));
    await assert.rejects(api.finish());
    for (const jpeg of ['file.jpg', new Uint8Array(1024 * 1024 + 1), red.slice(0, -1), read('wrong')]) {
      await api.start({ duration: 2 });
      await assert.rejects(api.frame({ index: 0, jpeg }));
      clean();
    }
    await api.start({ duration: 2 });
    await assert.rejects(api.frame({ index: 1, jpeg: red }));
    clean();
    await api.start({ duration: 2 });
    await api.frame({ index: 0, jpeg: red });
    await assert.rejects(api.frame({ index: 0, jpeg: blue }));
    clean();
    await api.start({ duration: 2 });
    await assert.rejects(api.finish());
    clean();
    await api.start({ duration: 2 });
    await sendFrames();
    await assert.rejects(api.frame({ index: 48, jpeg: red }));
    clean();
  });

  await t.test('low space before or during a long export cancels and cleans the job', async t => {
    const stat = t.mock.method(fs.promises, 'statfs', async () => ({ bavail: 0, bsize: 4096 }));
    await assert.rejects(api.start({ duration: 120 }), /свободного места/);
    clean();
    stat.mock.mockImplementationOnce(async () => ({ bavail: 1024 * 1024, bsize: 4096 }));
    await api.start({ duration: 120 });
    await assert.rejects(api.frame({ index: 0, jpeg: red }), /свободного места/);
    clean();
  });

  await t.test('a Blender launch failure clears only its own job and hides local paths', async () => {
    const missing = createPortraitExporter({ blenderPath: path.join(root, 'missing.exe'), scriptPath });
    await api.start({ duration: 2 });
    await missing.start({ duration: 2 });
    await sendFrames(missing);
    await assert.rejects(missing.finish(), error => !error.message.includes(root));
    assert.equal(fs.readdirSync(jobs).length, 1);
    await api.frame({ index: 0, jpeg: red });
    await api.cancel();
    clean();
  });

  await t.test('one job at a time, cancellation during startup and encoding, idle and render timeouts', async t => {
    const start = api.start({ duration: 10 });
    await assert.rejects(api.start({ duration: 2 }));
    await Promise.all([assert.rejects(start, /отменён/), api.cancel()]);
    clean();
    await api.start({ duration: 2, wav: tone() });
    await sendFrames();
    // The final disk check is async. Wait until Blender actually starts before cancelling.
    const { promise: launched, resolve: notify } = Promise.withResolvers();
    const { spawn } = ChildProcess.prototype;
    t.mock.method(ChildProcess.prototype, 'spawn', function (options) {
      this.once('spawn', notify);
      return spawn.call(this, options);
    }, { times: 1 });
    const encoding = api.finish();
    await Promise.race([launched, encoding]);
    await Promise.all([assert.rejects(encoding, /отменён/), api.cancel()]);
    clean();
    assert.equal(await api.cancel(), true);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    await api.start({ duration: 2 });
    t.mock.timers.tick(10 * 60 * 1000);
    await assert.rejects(api.frame({ index: 0, jpeg: red }));
    await api.cancel();
    clean();
    await api.start({ duration: 2 });
    await sendFrames();
    const rendering = api.finish();
    t.mock.timers.tick(10 * 60 * 1000);
    await assert.rejects(rendering, /Превышено время/);
    clean();
    await api.start({ duration: 120 });
    t.mock.timers.tick(10 * 60 * 1000);
    await api.frame({ index: 0, jpeg: red });
    await api.cancel();
    clean();
  });

  await t.test('120 s narrated clip preserves 2880 frames and audio through the last second', async () => {
    const duration = 120;
    await api.start({ duration, wav: tone(duration) });
    await sendFrames(api, duration);
    const video = await api.finish();
    clean();
    fs.writeFileSync(path.join(root, 'long.mp4'), video);
    blender(root, `
import bpy, aud, os
scene = bpy.context.scene
scene.render.fps = 24
movie = scene.sequence_editor_create().strips.new_movie("Long", os.path.abspath("long.mp4"), 1, 1)
assert movie.frame_duration == 2880 and movie.fps == 24, (movie.frame_duration, movie.fps)
samples = aud.Sound.file(os.path.abspath("long.mp4")).data()
assert abs(len(samples) - 120*48000) < 3000, samples.shape
assert abs(samples[480000:528000]).max() < 0.01 and samples[-36000:-12000].max() > 0.2
`);
  });

  await t.test('renders both silent and narrated H.264 MP4 files', async () => {
    for (const audio of [false, true]) {
      assert.equal(await api.start({ duration: 2, wav: audio ? tone() : null }), true);
      await sendFrames();
      const video = await api.finish();
      assert.ok(video instanceof Uint8Array);
      const data = Buffer.from(video);
      assert.ok(validMp4(data));
      assert.ok(data.includes('avc1'));
      assert.equal(data.includes('mp4a'), audio);
      fs.writeFileSync(path.join(root, audio ? 'audio.mp4' : 'silent.mp4'), data);
      clean();
    }
    // Decode the generated movies with the bundled runtime, no system ffmpeg needed.
    blender(root, `
import bpy, aud, os
for name in ("silent.mp4", "audio.mp4"):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.resolution_x = scene.render.resolution_y = 640
    scene.render.resolution_percentage = 100
    scene.render.fps = 24
    scene.view_settings.view_transform = "Standard"
    movie = scene.sequence_editor_create().strips.new_movie("Test", os.path.abspath(name), 1, 1)
    assert movie.frame_duration == 48 and movie.fps == 24, (movie.frame_duration, movie.fps)
    assert movie.elements[0].orig_width == movie.elements[0].orig_height == 640
    for frame, channel in ((1, 0), (24, 0), (25, 2), (48, 2)):
        scene.frame_set(frame)
        scene.render.filepath = os.path.abspath(f"check-{name}-{frame}.png")
        bpy.ops.render.render(write_still=True)
        pixel = bpy.data.images.load(scene.render.filepath).pixels[:3]
        assert pixel[channel] > 0.7 and pixel[2-channel] < 0.05, (name, frame, pixel)
samples = aud.Sound.file(os.path.abspath("audio.mp4")).data()
assert 93000 <= len(samples) <= 99000, samples.shape
assert samples[12000:36000].max() > 0.2 and abs(samples[60000:84000]).max() < 0.01
`);
  });
});
