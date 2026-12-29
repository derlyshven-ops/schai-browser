# SPDX-License-Identifier: GPL-3.0-or-later
"""Encode the private job directory with Blender 4.5's video sequencer."""
import os
import sys

import bpy


def encode(duration, with_audio):
    if not 2 <= duration <= 120 or with_audio not in ("0", "1"):
        raise ValueError("Invalid export settings")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.frame_start = 1
    scene.frame_end = duration * 24
    # The canvas JPEGs already contain display-referred sRGB colors.
    scene.view_settings.view_transform = "Standard"
    render = scene.render
    render.resolution_x = render.resolution_y = 640
    render.resolution_percentage = 100
    render.fps = 24
    render.fps_base = 1.0
    render.use_sequencer = True
    render.image_settings.file_format = "FFMPEG"
    render.ffmpeg.format = "MPEG4"
    render.ffmpeg.codec = "H264"
    render.ffmpeg.constant_rate_factor = "HIGH"
    render.filepath = os.path.abspath("portrait.mp4")

    strips = scene.sequence_editor_create().strips
    images = strips.new_image("Portrait", os.path.abspath("0.jpg"), 1, 1)
    for index in range(1, scene.frame_end):
        images.elements.append(f"{index}.jpg")
    if with_audio == "1":
        strips.new_sound("Audio", os.path.abspath("audio.wav"), 2, 1)
        render.ffmpeg.audio_codec = "AAC"
        render.ffmpeg.audio_channels = "MONO"
        render.ffmpeg.audio_mixrate = 48000
        render.ffmpeg.audio_bitrate = 128
    else:
        render.ffmpeg.audio_codec = "NONE"
    if "FINISHED" not in bpy.ops.render.render(animation=True):
        raise RuntimeError("Export cancelled")


seconds, audio = sys.argv[sys.argv.index("--") + 1:]
encode(int(seconds), audio)
