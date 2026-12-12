#!/usr/bin/env python
# prepare-logo.py - 从手绘稿生成界面用的 logo 资源
#   1. 白底转透明（按明度反算 alpha）
#   2. 裁出上方圆形图形部分（去掉下方文字）
#   3. 出两套：深色线条版（浅色主题用）与白色线条版（深色主题用）
import sys
from PIL import Image

SRC = 'public/assets/logo-src.png'
MARK_RATIO = 0.57   # 图形部分占原图高度的比例（下方是 Oyuan 与副标题文字）
SIZES = [512, 256, 128, 64]

def to_alpha(img):
    img = img.convert('RGBA')
    w, h = img.size
    px = img.load()
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            lum = (r * 299 + g * 587 + b * 114) // 1000
            if lum > 200:
                px[x, y] = (r, g, b, 0)
            else:
                px[x, y] = (r, g, b, max(0, min(255, int(a * (255 - lum) / 255))))
    return img

def tint(img, rgb):
    """把非透明像素整体染色，保留 alpha"""
    w, h = img.size
    px = img.load()
    out = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    opx = out.load()
    for y in range(h):
        for x in range(w):
            _, _, _, a = px[x, y]
            if a:
                opx[x, y] = (rgb[0], rgb[1], rgb[2], a)
    return out

def square_pad(img, pad_ratio=0.04):
    side = max(img.size)
    pad = int(side * pad_ratio)
    cs = side + pad * 2
    canvas = Image.new('RGBA', (cs, cs), (0, 0, 0, 0))
    canvas.paste(img, ((cs - img.width) // 2, (cs - img.height) // 2), img)
    return canvas

def main():
    base = to_alpha(Image.open(SRC))
    # 只保留上方图形
    mark = base.crop((0, 0, base.width, int(base.height * MARK_RATIO)))
    bbox = mark.getbbox()
    if bbox:
        mark = mark.crop(bbox)
    mark = square_pad(mark)

    variants = {
        'mark-dark': mark,                       # 深色线条（浅色主题）
        'mark-light': tint(mark, (255, 255, 255))  # 白色线条（深色主题）
    }

    for name, im in variants.items():
        for s in SIZES:
            out = im.resize((s, s), Image.LANCZOS)
            path = 'public/assets/%s-%d.png' % (name, s)
            out.save(path)
            print('wrote', path, out.size)

if __name__ == '__main__':
    sys.exit(main())
