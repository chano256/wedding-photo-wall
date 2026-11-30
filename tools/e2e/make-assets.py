import os, random, subprocess
from PIL import Image, ImageDraw

# Work relative to this script so it can be run from anywhere.
os.chdir(os.path.dirname(os.path.abspath(__file__)))
os.makedirs('assets', exist_ok=True)
random.seed(7)

def noisy(w, h):
    img = Image.new('RGB', (w, h), (30, 60, 90))
    d = ImageDraw.Draw(img)
    for _ in range(400):
        x, y = random.randint(0, w), random.randint(0, h)
        r = random.randint(20, 300)
        d.ellipse([x, y, x + r, y + r], fill=tuple(random.randint(0, 255) for _ in range(3)))
    return img

# 1. big landscape photo with camera metadata (EXIF "Make") that must be stripped
img = noisy(4000, 3000)
exif = Image.Exif(); exif[0x010F] = 'TestCamMaker'; exif[0x0110] = 'TestCamModel'
img.save('assets/big.jpg', quality=95, exif=exif)

# 2. landscape pixels flagged "rotate 90 degrees" in EXIF: must come out PORTRAIT
img = noisy(3000, 2000)
exif = Image.Exif(); exif[0x0112] = 6
img.save('assets/portrait_exif.jpg', quality=90, exif=exif)

# 3. PNG with transparency
img = Image.new('RGBA', (1200, 800), (0, 0, 0, 0))
ImageDraw.Draw(img).ellipse([100, 100, 1000, 700], fill=(220, 40, 90, 255))
img.save('assets/transparent.png')

# 4. videos (H.264)
for name, secs in (('short', 3), ('long', 15)):
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=24',
                    '-t', str(secs), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
                    f'assets/{name}.mp4'], check=True)

# 4b. several tiny photos: preparing them takes milliseconds, so uploads start simultaneously
for i in range(4):
    img = Image.new('RGB', (320 + i * 10, 240), (40 * i, 120, 200 - 30 * i))
    ImageDraw.Draw(img).ellipse([40, 40, 200, 200], fill=(255, 255 - 40 * i, 60))
    img.save(f'assets/tiny{i}.jpg', quality=85)

# 5. junk
open('assets/notes.txt', 'w').write('just some notes')
open('assets/fake.mp4', 'w').write('<html>this is not a video</html>' * 50)
print('assets ready')
