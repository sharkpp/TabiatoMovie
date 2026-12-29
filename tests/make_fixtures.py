import struct, zipfile, io, os
from PIL import Image
out = os.path.join(os.path.dirname(__file__), "fixtures")
os.makedirs(out, exist_ok=True)

gpx = """<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>test</name><trkseg>
<trkpt lat="35.0000" lon="135.7600"><ele>40</ele><time>2026-12-29T05:00:00Z</time></trkpt>
<trkpt lat="35.0050" lon="135.7650"><ele>55</ele><time>2026-12-29T05:10:00Z</time></trkpt>
<trkpt lat="35.0100" lon="135.7700"><ele>70</ele><time>2026-12-29T05:20:00Z</time></trkpt>
</trkseg></trk></gpx>"""
open(f"{out}/test.gpx","w").write(gpx)

kml = """<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
<Document><Placemark><gx:Track>
<when>2026-12-29T05:00:00Z</when><gx:coord>135.7600 35.0000 40</gx:coord>
<when>2026-12-29T05:10:00Z</when><gx:coord>135.7650 35.0050 55</gx:coord>
<when>2026-12-29T05:20:00Z</when><gx:coord>135.7700 35.0100 70</gx:coord>
</gx:Track></Placemark>
<Placemark><LineString><coordinates>135.7600,35.0000,40 135.7700,35.0100,70</coordinates></LineString></Placemark>
</Document></kml>"""
open(f"{out}/test.kml","w").write(kml)
with zipfile.ZipFile(f"{out}/test.kmz","w",zipfile.ZIP_DEFLATED) as z:
    z.writestr("doc.kml", kml)

# JPEG with EXIF: GPS 35.005, 135.765, DateTimeOriginal 2026:12:29 14:10:00
def build_exif():
    # TIFF little endian. Layout: header(8) IFD0, ExifIFD, GPSIFD, data area
    entries0 = []  # filled later with offsets
    # We'll assemble manually with known offsets.
    # header 8 bytes. IFD0: count2 + 2 entries*12 + next4 = 30 -> ends 38
    # ExifIFD at 38: count2 + 1 entry*12 + next4 = 18 -> ends 56
    # GPSIFD at 56: count2 + 5 entries*12 + next4 = 66 -> ends 122
    # data: datetime string 20 bytes at 122, lat rationals 24 at 142, lon rationals 24 at 166, alt rational 8 at 190
    b = bytearray()
    b += b"II" + struct.pack("<H",42) + struct.pack("<I",8)
    def ifd(entries):
        out = struct.pack("<H", len(entries))
        for tag,typ,count,val in entries:
            out += struct.pack("<HHI",tag,typ,count)
            if isinstance(val, bytes):
                out += val.ljust(4,b"\x00")[:4]
            else:
                out += struct.pack("<I",val)
        out += struct.pack("<I",0)
        return out
    b += ifd([(0x8769,4,1,38),(0x8825,4,1,56)])
    b += ifd([(0x9003,2,20,122)])
    b += ifd([(1,2,2,b"N\x00"),(2,5,3,142),(3,2,2,b"E\x00"),(4,5,3,166),(6,5,1,190)])
    assert len(b)==122, len(b)
    b += b"2026:12:29 14:10:00\x00"
    for num,den in [(35,1),(0,1),(1800,100)]:  # 35 + 0/60 + 18/3600 = 35.005
        b += struct.pack("<II",num,den)
    for num,den in [(135,1),(45,1),(5400,100)]:  # 135 + 45/60 + 54/3600 = 135.765
        b += struct.pack("<II",num,den)
    b += struct.pack("<II",55,1)
    return bytes(b)

img = Image.new("RGB",(320,240),(90,140,180))
buf = io.BytesIO(); img.save(buf,"JPEG")
jpeg = buf.getvalue()
exif = build_exif()
app1 = b"\xff\xe1" + struct.pack(">H", len(exif)+8) + b"Exif\x00\x00" + exif
open(f"{out}/photo-exif.jpg","wb").write(jpeg[:2] + app1 + jpeg[2:])
# photo without EXIF
img.save(f"{out}/photo-plain.jpg","JPEG")
print("fixtures:", os.listdir(out))
