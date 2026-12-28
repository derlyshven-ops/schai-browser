# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (c) 2026 Schai; Blender Python renderer offered under GNU GPL v3 or later.
"""Original Schai Director mannequin, no external assets. Blender 4.x background:
blender -b -t 2 --python director-scene.py -- scenario.json preview.mp4 [scene.blend]
The JSON is treated as data, not Python code. No network access required.
"""
import bpy, json, math, sys, os
from mathutils import Vector
ARGS=sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
if len(ARGS) not in (2,3): raise SystemExit('Usage: blender -b -t 2 --python director-scene.py -- scenario.json preview.mp4 [scene.blend]')
with open(ARGS[0],encoding='utf-8') as f:
 raw=f.read(65537)
if len(raw)>65536:raise ValueError('Invalid scenario')
project=json.loads(raw,parse_constant=lambda _: (_ for _ in ()).throw(ValueError('Invalid number')))
LIMITS={'headYaw':(-65,65),'headPitch':(-35,35),'lookX':(-1,1),'lookY':(-1,1),'brow':(-1,1),'blink':(0,1),'smile':(-1,1),'leftArm':(0,110),'rightArm':(0,110),'bodyTurn':(-35,35)}
def num(v, lo, hi):return type(v) in (float,int) and math.isfinite(v) and lo<=v<=hi
def object_keys(v,k):return type(v) is dict and set(v)==set(k)
if not object_keys(project,('version','fps','duration','keys')) or type(project['version']) is not int or project['version']!=1 or type(project['fps']) is not int or project['fps']!=24 or not num(project['duration'],2,10):raise ValueError('Invalid scenario')
duration=float(project['duration']);keys=project['keys']
if type(keys) is not list or not 1<=len(keys)<=60:raise ValueError('Invalid scenario keys')
for k in keys:
 if not object_keys(k,('time','pose')) or not num(k['time'],0,duration) or not object_keys(k['pose'],LIMITS):raise ValueError('Invalid scenario key')
 for name,(lo,hi) in LIMITS.items():
  if not num(k['pose'][name],lo,hi):raise ValueError('Invalid pose field')
keys=sorted(keys,key=lambda k:k['time'])
if len({k['time'] for k in keys})!=len(keys):raise ValueError('Duplicate scenario key')
def pose_at(t):
 if t<=keys[0]['time']:return keys[0]['pose']
 if t>=keys[-1]['time']:return keys[-1]['pose']
 for a,b in zip(keys,keys[1:]):
  if a['time']<=t<=b['time']:
   u=(t-a['time'])/(b['time']-a['time']);return {n:a['pose'][n]*(1-u)+b['pose'][n]*u for n in LIMITS}
bpy.ops.wm.read_factory_settings(use_empty=True);scene=bpy.context.scene
COLORS={'skin':(.65,.72,.83,1),'body':(.10,.22,.38,1),'dark':(.025,.04,.07,1),'white':(.86,.92,.98,1),'accent':(.26,.67,.81,1),'ground':(.16,.19,.24,1)}
materials={}
for n,c in COLORS.items():
 m=bpy.data.materials.new(n);m.diffuse_color=c;materials[n]=m
def group(name,location=(0,0,0),parent=None):
 o=bpy.data.objects.new(name,None);scene.collection.objects.link(o);o.parent=parent;o.location=location;return o
def mesh(name,loc,scale,mat,parent=None):
 bpy.ops.mesh.primitive_uv_sphere_add(segments=20,ring_count=12);o=bpy.context.object;o.name=name;o.parent=parent;o.location=loc;o.scale=scale;o.data.materials.append(materials[mat]);
 for p in o.data.polygons:p.use_smooth=True
 return o
root=group('Body');head=group('Head',(0,0,2.34),root)
mesh('Torso',(0,0,1.43),(.38,.24,.52),'body',root);mesh('Pelvis',(0,0,.94),(.30,.21,.23),'body',root);mesh('Neck',(0,0,1.98),(.13,.13,.18),'skin',root)
for side in (-1,1):
 mesh('Thigh',(side*.15,0,.69),(.13,.14,.3),'body',root);mesh('Shin',(side*.15,0,.27),(.105,.11,.24),'body',root);mesh('Foot',(side*.15,-.075,.07),(.13,.20,.075),'dark',root)
mesh('Head shell',(0,0,0),(.34,.29,.40),'skin',head);mesh('Nose',(0,-.285,-.025),(.063,.075,.085),'skin',head)
eyes=[];pupils=[];brows=[];arms=[];mouth=[]
for side in (-1,1):
 mesh('Ear',(side*.338,0,0),(.065,.08,.12),'skin',head)
 eyes.append(mesh('Eye',(side*.128,-.248,.066),(.091,.059,.064),'white',head));pupils.append(mesh('Pupil',(side*.128,-.301,.066),(.033,.022,.035),'dark',head));brows.append(mesh('Brow',(side*.128,-.262,.165),(.10,.025,.021),'dark',head))
 arm=group('Arm L' if side==-1 else 'Arm R',(side*.4,0,1.77),root);arms.append(arm)
 mesh('Upper arm',(0,0,-.22),(.112,.12,.25),'body',arm);mesh('Forearm',(0,0,-.60),(.095,.105,.20),'skin',arm);mesh('Hand',(0,-.01,-.82),(.096,.073,.13),'skin',arm)
for i in range(9):mouth.append(mesh('Mouth segment',(0,-.274,-.155),(.021,.025,.019),'dark',head))
bpy.ops.mesh.primitive_plane_add(size=200,location=(0,0,-.025));bpy.context.object.name='Floor';bpy.context.object.data.materials.append(materials['ground'])
cam_data=bpy.data.cameras.new('Camera');cam=bpy.data.objects.new('Camera',cam_data);scene.collection.objects.link(cam);cam.location=(4.2,-7.6,3.0);cam.rotation_euler=(Vector((0,0,1.40))-cam.location).to_track_quat('-Z','Y').to_euler();cam.data.type='ORTHO';cam.data.ortho_scale=3.65;scene.camera=cam
# Same parameter mapping and linear interpolation as the browser preview.
def apply(p):
 root.rotation_euler.z=math.radians(p['bodyTurn']);head.rotation_euler=(math.radians(p['headPitch']),0,math.radians(p['headYaw']))
 for i,side in enumerate((-1,1)):
  eyes[i].scale.z=max(.007,.064*(1-p['blink']));pupils[i].scale.z=max(.002,.035*(1-p['blink']));pupils[i].location.x=side*.128+p['lookX']*.044;pupils[i].location.z=.066+p['lookY']*.025*(1-p['blink']);brows[i].location.z=.165+p['brow']*.045;brows[i].rotation_euler.y=side*p['brow']*.18
  arms[i].rotation_euler.y=math.radians(-side*p['leftArm' if side==-1 else 'rightArm'])
 for i,obj in enumerate(mouth):
  x=(i-4)*.021;obj.location=(x,-.274+(abs(x)*.15),-.155+p['smile']*.038*((i-4)/4)**2)
frames=round(duration*24);scene.frame_start=1;scene.frame_end=frames
for frame in range(1,frames+1):
 apply(pose_at((frame-1)/24));
 for obj in [root,head,*eyes,*pupils,*brows,*arms,*mouth]:
  for prop in ('location','rotation_euler','scale'):obj.keyframe_insert(data_path=prop,frame=frame)
scene.frame_set(1)
if sys.platform == 'win32':
 # Workbench needs a graphics context even in background mode. Use CPU rendering
 # on Windows, including remote sessions and PCs with no supported display driver.
 scene.render.engine = 'CYCLES'
 scene.cycles.device = 'CPU'
 scene.cycles.samples = 4
 scene.cycles.max_bounces = 0
 scene.cycles.use_denoising = False
 scene.cycles.use_adaptive_sampling = False
 scene.render.use_persistent_data = True
 for name, direction, strength in [('Key', (-3,-5,7), 4.0), ('Fill', (5,-2,3), 1.8), ('Rim', (1,4,4), 2.4)]:
  data = bpy.data.lights.new(name, 'SUN')
  data.energy = strength
  data.angle = 0.0
  data.use_shadow = name == 'Key'
  light = bpy.data.objects.new(name, data)
  scene.collection.objects.link(light)
  light.rotation_euler = Vector(direction).to_track_quat('Z','Y').to_euler()
else:
 scene.render.engine = 'BLENDER_WORKBENCH'
 shading = scene.display.shading
 shading.light = 'STUDIO'
 shading.color_type = 'MATERIAL'
 shading.show_shadows = shading.show_cavity = True
 shading.cavity_type = 'BOTH'
scene.render.resolution_x=640;scene.render.resolution_y=640;scene.render.resolution_percentage=100;scene.render.fps=24;scene.render.image_settings.file_format='FFMPEG';scene.render.ffmpeg.format='MPEG4';scene.render.ffmpeg.codec='H264';scene.render.ffmpeg.constant_rate_factor='MEDIUM';scene.render.filepath=os.path.abspath(ARGS[1]);scene.render.use_file_extension=True
if len(ARGS)==3:bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(ARGS[2]))
bpy.ops.render.render(animation=True)
