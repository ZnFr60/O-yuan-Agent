#!/usr/bin/env python
# make-icon.py - 生成桌面壳用的 .ico（深色圆角底 + 白色 logo）
import sys
from PIL import Image, ImageDraw

SRC = 'public/assets/mark-light-512.png'
OUT = 'desktop/oyuan.ico'
SIZES = [16, 24, 32, 48, 64, 128, 256]

BG_TOP = (24, 34, 56)      # 深海军
BG_BOTTOM = (11, 16, 32)
GLOW = (34, 197, 94)       # 绿色点缀

def main():
    logo = Image.open(SRC).convert('RGBA')
    base = max(SIZES) * 4       # 先大后缩，边缘更干净
    canvas = Image.new('RGBA', (base, base), (0, 0, 0, 0))

    # 垂直渐变背景
    grad = Image.new('RGBA', (base, base))
    d = ImageDraw.Draw(grad)
    for y in range(base):
        t = y / (base - 1)
        r = int(BG_TOP[0] + (BG_BOTTOM[0] - BG_TOP[0]) * t)
        g = int(BG_TOP[1] + (BG_BOTTOM[1] - BG_TOP[1]) * t)
        b = int(BG_TOP[2] + (BG_BOTTOM[2] - BG_TOP[2]) * t)
        d.line([(0, y), (base, y)], fill=(r, g, b, 255))

    # 圆角遮罩（Windows 图标习惯：圆角方块）
    radius = int(base * 0.22)
    mask = Image.new('L', (base, base), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, base - 1, base - 1], radius=radius, fill=255)
    canvas.paste(grad, (0, 0), mask)

    # logo 居中，占 62%
    size = int(base * 0.62)
    lg = logo.resize((size, size), Image.LANCZOS)
    off = (base - size) // 2
    canvas.paste(lg, (off, off), lg)

    out = canvas.resize((256, 256), Image.LANCZOS)
    out.save(OUT, format='ICO', sizes=[(s, s) for s in SIZES])
    print('wrote', OUT, 'sizes', SIZES)

if __name__ == '__main__':
    sys.exit(main())
