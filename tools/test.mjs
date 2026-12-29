// Phase 0 verification: parsers, sample render, MP4/WebM export, layout shots.
// Usage: node tools/test.mjs [shots]
import puppeteer from "puppeteer-core";
import { execSync, execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "tests", "out");
fs.mkdirSync(outDir, { recursive: true });
const chrome = execSync("find ~/workspace/shot-tool/chrome-headless-shell -name chrome-headless-shell -type f | head -1").toString().trim();
const server = spawn("python3", ["-m", "http.server", "8793"], { cwd: root, stdio: "ignore" });
await new Promise(r => setTimeout(r, 900));
let failures = 0;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
  if (!ok) failures++;
};
try {
  const proxy = process.env.https_proxy ? new URL(process.env.https_proxy) : null;
  const args = ["--no-sandbox", "--disable-gpu"];
  if (proxy) args.push(`--proxy-server=${proxy.protocol}//${proxy.host}`,
    "--proxy-bypass-list=127.0.0.1;localhost");
  const browser = await puppeteer.launch({ executablePath: chrome, args });
  const page = await browser.newPage();
  if (proxy && proxy.username) {
    await page.authenticate({ username: decodeURIComponent(proxy.username),
      password: decodeURIComponent(proxy.password) });
  }
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  // The VM headless Chrome cannot authenticate to the egress proxy, so tile
  // requests are served from a curl-fetched local cache (real GSI tiles,
  // with the same Access-Control-Allow-Origin: * the server sends).
  const tileDir = path.join(outDir, "tiles");
  fs.mkdirSync(tileDir, { recursive: true });
  await page.setRequestInterception(true);
  page.on("request", async (req) => {
    const url = req.url();
    if (!url.includes("cyberjapandata.gsi.go.jp")) { req.continue(); return; }
    const name = url.replace(/[^a-zA-Z0-9]+/g, "_");
    const file = path.join(tileDir, name);
    try {
      if (!fs.existsSync(file)) {
        await new Promise((res, rej) =>
          execFile("curl", ["-sS", "--max-time", "20", "-o", file, url],
            (e) => e ? rej(e) : res()));
      }
      req.respond({ status: 200,
        contentType: url.endsWith(".jpg") ? "image/jpeg" : "image/png",
        headers: { "Access-Control-Allow-Origin": "*" },
        body: fs.readFileSync(file) });
    } catch (e) { req.abort(); }
  });
  await page.setViewport({ width: 1600, height: 1000, deviceScaleFactor: 1.2 });
  await page.goto("http://127.0.0.1:8793/index.html", { waitUntil: "networkidle0", timeout: 30000 });

  // --- parsers ---
  const fx = n => fs.readFileSync(path.join(root, "tests", "fixtures", n));
  const parsed = await page.evaluate(async (gpx, kml, kmzB64, jpgB64) => {
    const T = window.__tabiato;
    const g = T.parseGPX(gpx, "test.gpx");
    const k = T.parseKML(kml, "test.kml");
    const kmzBuf = Uint8Array.from(atob(kmzB64), c => c.charCodeAt(0)).buffer;
    const z = await T.parseKMZ(kmzBuf, "test.kmz");
    const jpgBuf = Uint8Array.from(atob(jpgB64), c => c.charCodeAt(0)).buffer;
    const ex = T.parseEXIF(jpgBuf);
    return {
      gpxPts: g.points.length, gpxDist: Math.round(g.dist), gpxTime: !!g.t0,
      kmlSegs: k.segments.length, kmlPts: k.points.length, kmlTime: !!k.t0,
      kmzPts: z.points.length,
      exifLat: ex && ex.lat, exifLon: ex && ex.lon, exifTime: ex && ex.time,
    };
  }, fx("test.gpx").toString(), fx("test.kml").toString(),
     fx("test.kmz").toString("base64"), fx("photo-exif.jpg").toString("base64"));
  console.log("parsed:", JSON.stringify(parsed));
  check("GPX parse", parsed.gpxPts === 3 && parsed.gpxDist > 1000 && parsed.gpxTime);
  check("KML parse (gx:Track + LineString)", parsed.kmlSegs === 2 && parsed.kmlTime);
  check("KMZ parse", parsed.kmzPts === parsed.kmlPts);
  check("EXIF GPS", Math.abs(parsed.exifLat - 35.005) < 1e-6 && Math.abs(parsed.exifLon - 135.765) < 1e-6,
    `${parsed.exifLat},${parsed.exifLon}`);
  check("EXIF time", !!parsed.exifTime, parsed.exifTime && new Date(parsed.exifTime).toISOString());

  // --- sample load + render + tile fetch ---
  await page.evaluate(() => window.__tabiato.loadSample());
  await new Promise(r => setTimeout(r, 2500)); // tiles
  const sample = await page.evaluate(() => {
    const T = window.__tabiato;
    T.state.progress = 0.45;
    return {
      tracks: T.state.tracks.length, photos: T.state.photos.length,
      dist: Math.round(T.state.journey.totalDist),
      triggers: T.state.photoTriggers.size,
      cur: T.journeyAt(0.45),
    };
  });
  console.log("sample:", JSON.stringify({ ...sample, cur: undefined }));
  check("sample journey", sample.tracks === 1 && sample.photos === 6 && sample.dist > 5000);
  check("photo triggers", sample.triggers >= 4, `${sample.triggers}/6`);
  await page.evaluate(() => { document.querySelector("#scrub").value = 450; document.querySelector("#scrub").dispatchEvent(new Event("input")); });
  await new Promise(r => setTimeout(r, 600));

  // --- export MP4 (short, small) ---
  const mp4 = await page.evaluate(async () => {
    const T = window.__tabiato;
    Object.assign(T.settings, { duration: 3, outW: 640, outH: 360, fps: 30, format: "mp4" });
    T.computePhotoTriggers();
    const pre = await T.prefetchTiles(null);
    const blob = await T.exportMP4(() => {});
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { size: blob.size, type: blob.type, b64: btoa(bin), pre };
  });
  fs.writeFileSync(path.join(outDir, "sample.mp4"), Buffer.from(mp4.b64, "base64"));
  console.log("mp4:", mp4.size, "bytes, tiles:", JSON.stringify(mp4.pre));
  check("MP4 export size", mp4.size > 20000);
  check("tile prefetch", mp4.pre.total > 0 && mp4.pre.failed === 0, JSON.stringify(mp4.pre));

  // --- export WebM ---
  const webm = await page.evaluate(async () => {
    const T = window.__tabiato;
    Object.assign(T.settings, { duration: 2, outW: 640, outH: 360, fps: 30, format: "webm" });
    T.computePhotoTriggers();
    const blob = await T.exportWebM(() => {});
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { size: blob.size, type: blob.type, b64: btoa(bin) };
  });
  fs.writeFileSync(path.join(outDir, "sample.webm"), Buffer.from(webm.b64, "base64"));
  console.log("webm:", webm.size, "bytes");
  check("WebM export size", webm.size > 10000);

  // --- file upload flow (GPX + EXIF photo + plain photo) ---
  const input = await page.$("#trackInput");
  await input.uploadFile(path.join(root, "tests", "fixtures", "test.gpx"));
  const pinput = await page.$("#photoInput");
  await pinput.uploadFile(path.join(root, "tests", "fixtures", "photo-exif.jpg"),
    path.join(root, "tests", "fixtures", "photo-plain.jpg"));
  await new Promise(r => setTimeout(r, 800));
  const up = await page.evaluate(() => {
    const T = window.__tabiato;
    return { tracks: T.state.tracks.length, photos: T.state.photos.length,
      withPos: T.state.photos.filter(p => p.lat != null).length,
      warn: document.querySelector("#photoWarn").textContent };
  });
  console.log("upload:", JSON.stringify(up));
  check("upload GPX+photos", up.tracks === 2 && up.photos === 8 && up.withPos === 7);
  check("no-position photo warned", up.warn.includes("位置なし"));

  // --- extensionless files are sniffed by content ---
  fs.copyFileSync(path.join(root, "tests", "fixtures", "test.gpx"), path.join(outDir, "noext-track"));
  fs.copyFileSync(path.join(root, "tests", "fixtures", "test.kmz"), path.join(outDir, "noext-kmz"));
  await input.uploadFile(path.join(outDir, "noext-track"), path.join(outDir, "noext-kmz"));
  await new Promise(r => setTimeout(r, 800));
  const sniff = await page.evaluate(() => ({
    tracks: window.__tabiato.state.tracks.length,
    accept: document.querySelector("#trackInput").accept,
  }));
  console.log("sniff:", JSON.stringify(sniff));
  check("extensionless GPX/KMZ sniffed", sniff.tracks === 4);
  check("track input not filtered by accept", sniff.accept === "*/*");

  // --- 9:16 + heading-up + map-none render/export ---
  const vert = await page.evaluate(async () => {
    const T = window.__tabiato;
    Object.assign(T.settings, { duration: 2, outW: 360, outH: 640, fps: 30,
      format: "mp4", heading: "heading", mapType: "none", aspect: "9:16" });
    T.computePhotoTriggers();
    const blob = await T.exportMP4(() => {});
    Object.assign(T.settings, { heading: "north", mapType: "dark", aspect: "16:9" });
    return { size: blob.size };
  });
  console.log("vertical mp4:", vert.size);
  check("9:16 heading-up map-none MP4", vert.size > 10000);

  // restore defaults for shots
  await page.evaluate(() => {
    const T = window.__tabiato;
    Object.assign(T.settings, { duration: 30, outW: 1920, outH: 1080, fps: 30, format: "mp4" });
    T.computePhotoTriggers();
    T.state.progress = 0.45;
    document.querySelector("#scrub").value = 450;
    document.querySelector("#scrub").dispatchEvent(new Event("input"));
  });
  await new Promise(r => setTimeout(r, 800));

  // --- camera: whole fit, auto zoom bounds, smooth heading, tilt ---
  const cam = await page.evaluate(async () => {
    const T = window.__tabiato;
    T.loadSample();
    const fit = T.fitZoom(960, 540);
    Object.assign(T.settings, { camera: "whole", zoom: 14.5, autoZoom: false, heading: "north", pitch: 0 });
    const whole = T.cameraFor(0.5, 960, 540);
    Object.assign(T.settings, { camera: "follow", autoZoom: true, zoom: 14.5 });
    let zmin = 99, zmax = -99;
    for (let k = 0; k <= 20; k++) {
      const z = T.cameraFor(k / 20, 960, 540).zoom;
      zmin = Math.min(zmin, z); zmax = Math.max(zmax, z);
    }
    Object.assign(T.settings, { autoZoom: false, heading: "smooth" });
    const hs = [0, 0.25, 0.5, 0.75, 1].map(p => T.smoothHeading(p));
    Object.assign(T.settings, { heading: "north", pitch: 42, duration: 2, outW: 640, outH: 360, fps: 30, format: "mp4" });
    T.computePhotoTriggers();
    const blob = await T.exportMP4(() => {});
    Object.assign(T.settings, { pitch: 0, duration: 30, outW: 1920, outH: 1080, camera: "follow" });
    return { fit, wholeZoom: whole.zoom, zmin, zmax, hs, tiltSize: blob.size };
  });
  console.log("camera:", JSON.stringify(cam));
  check("whole fit zoom sane", cam.fit > 11.5 && cam.fit < 15, `fit=${cam.fit.toFixed(2)}`);
  check("auto zoom bounded around slider", cam.zmin >= 13.1 && cam.zmax <= 15.9,
    `${cam.zmin.toFixed(2)}..${cam.zmax.toFixed(2)}`);
  check("smooth heading finite", cam.hs.every(Number.isFinite));
  check("tilt MP4 export", cam.tiltSize > 10000);

  // --- v0.3.0: XMP GPS, photo in/out/align, default tab ---
  const v3 = await page.evaluate(async () => {
    const T = window.__tabiato;
    // XMPにだけGPSがあるJPEGを組み立てる
    const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="35,0.300N" exif:GPSLongitude="135,45.900E"/></rdf:RDF></x:xmpmeta>`;
    const payload = new TextEncoder().encode("http://ns.adobe.com/xap/1.0/\0" + xmp);
    const seg = new Uint8Array(4 + payload.length);
    seg.set([0xFF, 0xE1, (payload.length + 2) >> 8, (payload.length + 2) & 255]);
    seg.set(payload, 4);
    const jpg = new Uint8Array(2 + seg.length + 2);
    jpg.set([0xFF, 0xD8]); jpg.set(seg, 2); jpg.set([0xFF, 0xD9], 2 + seg.length);
    const parsed = T.parseEXIF(jpg.buffer);
    Object.assign(T.settings, { photoIn: "zoomPin", photoOut: "shrinkPin",
      photoAlign: "pin", photoStyle: "large", pitch: 42, duration: 2,
      outW: 640, outH: 360, fps: 30, format: "mp4", camera: "follow" });
    T.loadSample(); T.computePhotoTriggers();
    const blob = await T.exportMP4(() => {});
    Object.assign(T.settings, { pitch: 0, duration: 30, outW: 1920, outH: 1080 });
    return { lat: parsed && parsed.lat, lon: parsed && parsed.lon,
      size: blob.size, mtab: document.body.dataset.mtab,
      zoomMax: document.querySelector("#zoomRange").max,
      photoAccept: document.querySelector("#photoInput").accept };
  });
  console.log("v3:", JSON.stringify(v3));
  check("XMP GPS parsed", Math.abs(v3.lat - 35.005) < 1e-6 && Math.abs(v3.lon - 135.765) < 1e-6);
  check("photo pin in/out + tilt export", v3.size > 10000);
  check("default tab is files", v3.mtab === "files");
  check("zoom slider extended", Number(v3.zoomMax) >= 18);
  check("photo input not photo-picker filtered", v3.photoAccept === "*/*");

  // --- zip archive import (EXIF survives inside zip) ---
  const zipRes = await page.evaluate(async () => {
    const T = window.__tabiato;
    const before = { tracks: T.state.tracks.length, photos: T.state.photos.length };
    const buf = await (await fetch("tests/fixtures/photos.zip")).arrayBuffer();
    await T.addFiles([new File([buf], "photos.zip", { type: "application/zip" })]);
    const added = T.state.photos[T.state.photos.length - 1];
    return { dt: T.state.tracks.length - before.tracks,
      dp: T.state.photos.length - before.photos,
      lat: added && added.lat, lon: added && added.lon };
  });
  console.log("zip:", JSON.stringify(zipRes));
  check("zip import track+photo with EXIF GPS",
    zipRes.dt === 1 && zipRes.dp === 1 && Math.abs(zipRes.lat - 35.005) < 1e-6);


  // --- v0.3.4: OffsetTimeOriginal sign, EXIF-time + XMP GPS ---
  const v34 = await page.evaluate(() => {
    const T = window.__tabiato;
    // 最小TIFF: IFD0 -> ExifIFD(DateTimeOriginal + OffsetTimeOriginal)
    const buildExifJpeg = (dto, off, extraSeg) => {
      const tiff = new Uint8Array(83);
      const dv = new DataView(tiff.buffer);
      tiff.set([0x49, 0x49]); dv.setUint16(2, 42, true); dv.setUint32(4, 8, true);
      dv.setUint16(8, 1, true);                       // IFD0: 1 entry
      dv.setUint16(10, 0x8769, true); dv.setUint16(12, 4, true);
      dv.setUint32(14, 1, true); dv.setUint32(18, 26, true); // ExifIFD at 26
      dv.setUint16(26, 2, true);                      // ExifIFD: 2 entries
      dv.setUint16(28, 0x9003, true); dv.setUint16(30, 2, true);
      dv.setUint32(32, 20, true); dv.setUint32(36, 56, true);
      dv.setUint16(40, 0x9011, true); dv.setUint16(42, 2, true);
      dv.setUint32(44, 7, true); dv.setUint32(48, 76, true);
      const enc = new TextEncoder();
      tiff.set(enc.encode(dto + "\0"), 56);
      tiff.set(enc.encode(off + "\0"), 76);
      const payload = new Uint8Array(6 + tiff.length);
      payload.set(enc.encode("Exif\0\0")); payload.set(tiff, 6);
      const seg = new Uint8Array(4 + payload.length);
      seg.set([0xFF, 0xE1, (payload.length + 2) >> 8, (payload.length + 2) & 255]);
      seg.set(payload, 4);
      const parts = [[0xFF, 0xD8], seg, ...(extraSeg ? [extraSeg] : []), [0xFF, 0xD9]];
      const jpg = new Uint8Array(parts.reduce((n, a) => n + a.length, 0));
      let o = 0; for (const a of parts) { jpg.set(a, o); o += a.length; }
      return jpg.buffer;
    };
    // 壁時計12:00 +09:00 は 03:00 UTC（ブラウザTZによらない）
    const a = T.parseEXIF(buildExifJpeg("2026:01:01 12:00:00", "+09:00"));
    const b = T.parseEXIF(buildExifJpeg("2026:01:01 12:00:00", "-05:00"));
    // EXIFに時刻だけ（GPSなし）+ 後続XMPにGPS
    const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="35,0.300N" exif:GPSLongitude="135,45.900E"/></rdf:RDF></x:xmpmeta>`;
    const xp = new TextEncoder().encode("http://ns.adobe.com/xap/1.0/\0" + xmp);
    const xseg = new Uint8Array(4 + xp.length);
    xseg.set([0xFF, 0xE1, (xp.length + 2) >> 8, (xp.length + 2) & 255]);
    xseg.set(xp, 4);
    const c = T.parseEXIF(buildExifJpeg("2026:01:01 12:00:00", "+09:00", xseg));
    return { a: a && a.time, b: b && b.time, clat: c && c.lat, ctime: c && c.time };
  });
  console.log("v34:", JSON.stringify(v34));
  check("OffsetTimeOriginal +09:00 -> 03:00 UTC",
    v34.a === Date.UTC(2026, 0, 1, 3, 0, 0));
  check("OffsetTimeOriginal -05:00 -> 17:00 UTC",
    v34.b === Date.UTC(2026, 0, 1, 17, 0, 0));
  check("EXIF time + XMP GPS both read",
    Math.abs(v34.clat - 35.005) < 1e-6 && v34.ctime === Date.UTC(2026, 0, 1, 3, 0, 0));

  // --- MP4 ctts for B-frame reorder ---
  const ctts = await page.evaluate(() => {
    const T = window.__tabiato;
    const mk = (ts) => ({ data: new Uint8Array([0,0,0,1,0x65]), key: ts === 0, timestamp: ts });
    // decode order: 0, 3, 1, 2 (frames at 30fps)
    const samples = [0, 100000, 33333, 66667].map(mk);
    const bytes = T.muxMP4(samples, 640, 360, 30, new Uint8Array([1,100,0,40,255,225,0,0,1,0,0]));
    const text = new TextDecoder("latin1").decode(bytes);
    return { hasCtts: text.includes("ctts"), size: bytes.length };
  });
  check("MP4 ctts written for reordered frames", ctts.hasCtts);

  // --- v0.3.6 title/filename sync, export tabs, geo metadata ---
  const v36 = await page.evaluate(async () => {
    const T = window.__tabiato;
    const gpx = await (await fetch("tests/fixtures/test.gpx")).text();
    await T.addFiles([new File([gpx], "my-ride.gpx", { type: "application/gpx+xml" })]);
    const afterAdd = { title: document.querySelector("#titleIn").value,
      file: document.querySelector("#fileNameIn").value };
    const ti = document.querySelector("#titleIn");
    ti.value = "鴨川ライド"; ti.dispatchEvent(new Event("input", { bubbles: true }));
    const afterTitle = document.querySelector("#fileNameIn").value;
    const fn = document.querySelector("#fileNameIn");
    fn.value = "custom-name"; fn.dispatchEvent(new Event("input", { bubbles: true }));
    ti.value = "別のタイトル"; ti.dispatchEvent(new Event("input", { bubbles: true }));
    const afterManual = document.querySelector("#fileNameIn").value;
    const samples = [{ data: new Uint8Array([0,0,0,1,0x65]), key: true, timestamp: 0 }];
    const bytes = T.muxMP4(samples, 640, 360, 30,
      new Uint8Array([1,100,0,40,255,225,0,0,1,0,0]),
      { title: "test", lat: 35.005, lon: 135.765, creation: "2026-12-30T05:00:00Z" });
    const text = new TextDecoder("latin1").decode(bytes);
    return { afterAdd, afterTitle, afterManual,
      tabs: (() => { window.__selectSection("secExport");
        const pg = document.querySelector('[data-page="secExport"]');
        return pg.classList.contains("on")
          && !!pg.querySelector("#fileNameIn") && !!pg.querySelector("#geoMetaOn")
          && !document.querySelector("#exportTabs"); })(),
      geo: text.includes("+35.005000+135.765000/"),
      isoKey: text.includes("com.apple.quicktime.location.ISO6709") };
  });
  console.log("v36:", JSON.stringify(v36));
  check("track add retitles + filename", v36.afterAdd.title === "my-ride" && v36.afterAdd.file === "my-ride");
  check("title change updates filename", v36.afterTitle === "鴨川ライド");
  check("manual filename kept", v36.afterManual === "custom-name");
  check("section tabs, export page whole", v36.tabs);
  check("MP4 location metadata", v36.geo && v36.isoKey);

  if (process.argv.includes("shots")) {
    for (const [name, w, h] of [["desktop", 1600, 1000], ["portrait", 430, 932], ["landscape", 932, 430]]) {
      await page.setViewport({ width: w, height: h, deviceScaleFactor: 1.4 });
      await new Promise(r => setTimeout(r, 700));
      await page.screenshot({ path: path.join(outDir, `shot-${name}.png`) });
      console.log("shot", name);
    }
  }
  check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 400));
  await browser.close();
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} FAILURES` : "\nALL PASS");
process.exit(failures ? 1 : 0);
