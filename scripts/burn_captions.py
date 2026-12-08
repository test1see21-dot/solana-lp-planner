"""Burn captions.json into the recorded webm → mp4 (≤ max seconds; speeds the video up slightly if needed).
Usage: python3 scripts/burn_captions.py <captions.json> <out.mp4> [max_seconds=178]"""
import json, sys, subprocess
cj, outp = sys.argv[1], sys.argv[2]
maxs = float(sys.argv[3]) if len(sys.argv) > 3 else 178
d = json.load(open(cj))
dur = float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', d['video']]).decode().strip())
speed = max(1.0, dur / maxs)
def ts(t):
    t = max(0, t) / speed
    return f"{int(t // 3600)}:{int(t % 3600 // 60):02d}:{t % 60:05.2f}"
caps = d['captions']
head = """[Script Info]
ScriptType: v4.00+
PlayResX: 1280
PlayResY: 720
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,DejaVu Sans,25,&H00FFFFFF,&H00FFFFFF,&H00000000,&H28000000,1,0,0,0,100,100,0,0,3,12,0,2,70,70,26,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
lines = []
for i, c in enumerate(caps):
    end = caps[i + 1]['start'] if i + 1 < len(caps) else dur
    text = c['text'].replace('\n', ' ').replace('{', '(').replace('}', ')')
    lines.append(f"Dialogue: 0,{ts(c['start'])},{ts(end - 0.05)},Cap,,0,0,0,,{text}")
open('/tmp/caps.ass', 'w').write(head + '\n'.join(lines) + '\n')
vf = f"setpts=PTS/{speed:.4f},ass=/tmp/caps.ass" if speed > 1 else "ass=/tmp/caps.ass"
subprocess.check_call(['ffmpeg', '-y', '-loglevel', 'error', '-i', d['video'], '-vf', vf, '-r', '30', '-c:v', 'libx264', '-preset', 'medium', '-crf', '24', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', outp])
print('ok', outp, 'source', round(dur, 1), 's, speed', round(speed, 3), '→', round(dur / speed, 1), 's')
