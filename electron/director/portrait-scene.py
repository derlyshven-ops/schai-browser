# SPDX-License-Identifier: GPL-3.0-or-later
"""Create a self-contained Blender 4.5 portrait from the private job directory."""
import math
import os
import struct

import bpy
import numpy as np


def read_geometry():
    with open("geometry.bin", "rb") as source:
        vertices, faces, count = struct.unpack("<HHH", source.read(6))
        if not (3 <= vertices <= 1500 and 1 <= faces <= 4000 and 48 <= count <= 240 and count % 24 == 0):
            raise ValueError("Invalid geometry size")
        uv = np.fromfile(source, "<f4", vertices * 2).reshape(vertices, 2)
        triangles = np.fromfile(source, "<u2", faces * 3).reshape(faces, 3)
        frames = np.fromfile(source, "<f4", count * vertices * 3).reshape(count, vertices, 3)
        if source.read(1) or triangles.max() >= vertices:
            raise ValueError("Invalid geometry data")
    for points in (uv, frames):
        if not np.isfinite(points).all() or np.abs(points).max() > 2048:
            raise ValueError("Invalid vertex")
    # Top-left image origin to bottom-left UV, camera looking along world +Y.
    uv /= 640
    uv[:, 1] = 1 - uv[:, 1]
    poses = np.empty_like(frames)
    poses[:, :, 0] = (frames[:, :, 0] - 320) / 160
    poses[:, :, 1] = frames[:, :, 2] / 160
    poses[:, :, 2] = (320 - frames[:, :, 1]) / 160
    return uv, triangles, poses


def add_object(name, data):
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def textured_mesh(name, points, faces, uv, image, lit):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, [], faces)
    if mesh.validate():
        raise ValueError("Invalid face topology")
    layer = mesh.uv_layers.new(name="Photo")
    for loop in mesh.loops:
        layer.data[loop.index].uv = uv[loop.vertex_index]
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    shader = nodes.get("Principled BSDF")
    texture = nodes.new("ShaderNodeTexImage")
    texture.location = (-600, 300)
    texture.image = image
    texture.extension = "EXTEND"
    nodes.active = texture
    links.new(texture.outputs["Color"], shader.inputs["Emission Color"])
    shader.inputs["Emission Strength"].default_value = 0.9 if lit else 1.0
    shader.inputs["Specular IOR Level"].default_value = 0
    if lit:
        links.new(texture.outputs["Color"], shader.inputs["Base Color"])
    else:
        # Keep the background independent of lighting changes on the face.
        shader.inputs["Base Color"].default_value = (0, 0, 0, 1)
    mesh.materials.append(material)
    return add_object(name, mesh)


def animate(face, poses):
    # Absolute shape keys keep every frame editable with a single timing curve.
    face.shape_key_add(name="Frame 001", from_mix=False)
    keys = face.data.shape_keys
    keys.use_relative = False
    for number, pose in enumerate(poses[1:], start=2):
        key = face.shape_key_add(name=f"Frame {number:03}", from_mix=False)
        key.data.foreach_set("co", pose.ravel())
        key.interpolation = "KEY_LINEAR"
    for index in (0, len(poses) - 1):
        keys.eval_time = keys.key_blocks[index].frame
        keys.keyframe_insert(data_path="eval_time", frame=index + 1)
    for point in keys.animation_data.action.fcurves[0].keyframe_points:
        point.interpolation = "LINEAR"


def build():
    uv, triangles, poses = read_geometry()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.frame_start, scene.frame_end = 1, len(poses)
    scene.view_settings.view_transform = "Standard"
    render = scene.render
    render.resolution_x = render.resolution_y = 640
    render.resolution_percentage = 100
    render.fps = 24
    render.fps_base = 1
    render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 4
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 0
    render.image_settings.file_format = "FFMPEG"
    render.ffmpeg.format = "MPEG4"
    render.ffmpeg.codec = "H264"
    render.ffmpeg.constant_rate_factor = "HIGH"
    render.filepath = "//portrait.mp4"

    image = bpy.data.images.load(os.path.abspath("portrait.jpg"))
    if tuple(image.size) != (640, 640):
        raise ValueError("Invalid portrait size")
    image.pack()
    image.filepath_raw = image.packed_files[0].filepath = "//portrait.jpg"
    face = textured_mesh("Face", poses[0].tolist(), triangles.tolist(), uv, image, True)
    # The studio extends the 852 MediaPipe faces with 32 eye and 18 mouth triangles.
    if len(uv) == 478 and len(triangles) == 902:
        mouth = bpy.data.materials.new("Mouth interior")
        mouth.diffuse_color = (0.044, 0.006, 0.009, 1)
        face.data.materials.append(mouth)
        for polygon in face.data.polygons[884:]:
            polygon.material_index = 1
    animate(face, poses)
    background = textured_mesh("Background", [(-2, 0, -2), (2, 0, -2), (2, 0, 2), (-2, 0, 2)],
                               [(0, 1, 2, 3)], [(0, 0), (1, 0), (1, 1), (0, 1)], image, False)
    background.location.y = 14
    camera = add_object("Camera", bpy.data.cameras.new("Camera"))
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 4
    camera.location.y = -18
    camera.rotation_euler.x = math.pi / 2
    scene.camera = camera
    lamp = add_object("Softbox", bpy.data.lights.new("Softbox", "AREA"))
    lamp.location = (-2, -9, 4)
    lamp.rotation_euler = (-lamp.location).to_track_quat("-Z", "Y").to_euler()
    lamp.data.energy = 110
    lamp.data.size = 6

    if os.path.isfile("audio.wav"):
        strip = scene.sequence_editor_create().strips.new_sound("Voice", os.path.abspath("audio.wav"), 1, 1)
        strip.sound.pack()
        strip.sound.filepath = "//audio.wav"
        if not strip.sound.packed_file:
            raise ValueError("Could not pack voice")
        render.ffmpeg.audio_codec = "AAC"
        render.ffmpeg.audio_channels = "MONO"

    face.select_set(True)
    bpy.context.view_layer.objects.active = face
    for area in bpy.data.screens["Layout"].areas:
        if area.type == "VIEW_3D":
            space = area.spaces.active
            space.camera = camera
            space.region_3d.view_perspective = "CAMERA"
            space.shading.type = "SOLID"
            space.shading.color_type = "TEXTURE"
            space.shading.light = "FLAT"
            space.overlay.show_overlays = False
    scene.frame_set(1)
    result = bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath("portrait.blend"),
                                         compress=False, relative_remap=False)
    if "FINISHED" not in result:
        raise RuntimeError("Could not save scene")


build()
