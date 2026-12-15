# 撮った画像の左上を切り出して保存する（shots.ps1 から呼ぶ）
#   python crop.py 元の画像 保存先 幅 高さ
import sys
from PIL import Image

src, dst, w, h = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
im = Image.open(src)
im.crop((0, 0, min(w, im.width), min(h, im.height))).save(dst, optimize=True)
