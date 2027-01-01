// Lightweight Zero-Dependency Audio Metadata & Embedded Cover Art Extractor
// Supports MP3 (ID3v2.3/2.4/2.2, ID3v1, MP3 frame duration estimate),
// M4A/MP4 (moov/mvhd duration + udta/meta/ilst tags & covr), WAV (RIFF duration), FLAC (STREAMINFO + VORBIS_COMMENT).
// Reads only header chunks for fast, low-memory laptop performance.

const fs = require("fs");
const path = require("path");

const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });
const eucKrFatalDecoder = new TextDecoder("euc-kr", { fatal: true });
const eucKrLooseDecoder = new TextDecoder("euc-kr");

function cleanText(s) {
  return String(s || "").replace(/\0/g, "").trim();
}

function decodeLegacyBytes(buf) {
  if (!buf || !buf.length) return "";
  // Trim trailing/leading NUL bytes before decoding
  let end = buf.length;
  while (end > 0 && buf[end - 1] === 0) end--;
  if (end === 0) return "";
  const slice = buf.subarray(0, end);

  let hasHigh = false;
  for (let i = 0; i < slice.length; i++) {
    if (slice[i] >= 0x80) { hasHigh = true; break; }
  }
  if (!hasHigh) return cleanText(slice.toString("ascii"));

  // 1) Valid multi-byte UTF-8 (some taggers store UTF-8 under encoding byte 0)
  try {
    return cleanText(utf8FatalDecoder.decode(slice));
  } catch {
    // not valid UTF-8
  }
  // 2) Korean EUC-KR / CP949 (standard legacy Korean Windows MP3 encoding!)
  try {
    return cleanText(eucKrFatalDecoder.decode(slice));
  } catch {
    // try loose EUC-KR if mostly valid
    const loose = cleanText(eucKrLooseDecoder.decode(slice));
    const bad = (loose.match(/\uFFFD/g) || []).length;
    if (bad === 0 || bad < loose.length * 0.15) return loose.replace(/\uFFFD/g, "");
  }
  return cleanText(slice.toString("latin1"));
}

function findImagePayload(buf, startOff) {
  if (!buf || startOff >= buf.length) return null;
  const maxScan = Math.min(buf.length, startOff + 96);
  for (let i = startOff; i + 4 <= maxScan; i++) {
    const b0 = buf[i], b1 = buf[i + 1], b2 = buf[i + 2], b3 = buf[i + 3];
    if (b0 === 0xff && b1 === 0xd8 && b2 === 0xff) {
      return { mime: "image/jpeg", data: Buffer.from(buf.subarray(i)) };
    }
    if (b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47) {
      return { mime: "image/png", data: Buffer.from(buf.subarray(i)) };
    }
    if (b0 === 0x47 && b1 === 0x49 && b2 === 0x46 && b3 === 0x38) {
      return { mime: "image/gif", data: Buffer.from(buf.subarray(i)) };
    }
    if (b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46 && i + 12 <= buf.length && buf.toString("latin1", i + 8, i + 12) === "WEBP") {
      return { mime: "image/webp", data: Buffer.from(buf.subarray(i)) };
    }
  }
  return null;
}

function decodeId3Text(buf) {
  if (!buf || buf.length < 2) return "";
  const enc = buf[0];
  const body = buf.subarray(1);
  if (enc === 0) {
    return decodeLegacyBytes(body);
  }
  if (enc === 1 || enc === 2) {
    // UTF-16 with or without BOM
    let start = 0;
    let isBE = enc === 2;
    if (body.length >= 2) {
      if (body[0] === 0xff && body[1] === 0xfe) {
        isBE = false;
        start = 2;
      } else if (body[0] === 0xfe && body[1] === 0xff) {
        isBE = true;
        start = 2;
      }
    }
    const slice = body.subarray(start);
    if (isBE) {
      const swapped = Buffer.alloc(slice.length);
      for (let i = 0; i + 1 < slice.length; i += 2) {
        swapped[i] = slice[i + 1];
        swapped[i + 1] = slice[i];
      }
      return cleanText(swapped.toString("utf16le"));
    }
    return cleanText(slice.toString("utf16le"));
  }
  return cleanText(body.toString("utf8"));
}

function readSynchsafe(buf, off) {
  return (
    ((buf[off] & 0x7f) << 21) |
    ((buf[off + 1] & 0x7f) << 14) |
    ((buf[off + 2] & 0x7f) << 7) |
    (buf[off + 3] & 0x7f)
  );
}

const MP3_BITRATES_V1L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MP3_BITRATES_V2L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const MP3_RATES_V1 = [44100, 48000, 32000, 0];
const MP3_RATES_V2 = [22050, 24000, 16000, 0];

function estimateMp3Duration(fd, fileSize, audioStart) {
  const probeSize = Math.min(32768, Math.max(0, fileSize - audioStart));
  if (probeSize < 64) return 0;
  const buf = Buffer.alloc(probeSize);
  const bytesRead = fs.readSync(fd, buf, 0, probeSize, audioStart);
  for (let i = 0; i < bytesRead - 4; i++) {
    if (buf[i] === 0xff && (buf[i + 1] & 0xe0) === 0xe0) {
      const verBits = (buf[i + 1] >> 3) & 0x03;
      const layerBits = (buf[i + 1] >> 1) & 0x03;
      const brIdx = (buf[i + 2] >> 4) & 0x0f;
      const srIdx = (buf[i + 2] >> 2) & 0x03;
      if (verBits === 1 || layerBits === 0 || brIdx === 0 || brIdx === 15 || srIdx === 3) continue;
      const isV1 = verBits === 3;
      const sr = isV1 ? MP3_RATES_V1[srIdx] : MP3_RATES_V2[srIdx];
      if (!sr) continue;

      // Check for Xing/Info VBR header
      const xingIdx = buf.indexOf("Xing", i);
      const infoIdx = buf.indexOf("Info", i);
      const tagIdx = xingIdx >= 0 && xingIdx - i < 64 ? xingIdx : infoIdx >= 0 && infoIdx - i < 64 ? infoIdx : -1;
      if (tagIdx >= 0 && tagIdx + 12 < bytesRead) {
        const flags = buf.readUInt32BE(tagIdx + 4);
        if (flags & 0x01) {
          const frames = buf.readUInt32BE(tagIdx + 8);
          const samplesPerFrame = isV1 ? 1152 : 576;
          if (frames > 0) return Math.round((frames * samplesPerFrame) / sr);
        }
      }

      const kbps = isV1 ? MP3_BITRATES_V1L3[brIdx] : MP3_BITRATES_V2L3[brIdx];
      if (kbps > 0) {
        const audioBytes = Math.max(0, fileSize - audioStart);
        return Math.round((audioBytes * 8) / (kbps * 1000));
      }
    }
  }
  return 0;
}

function parseMp3(fd, fileSize, wantCover) {
  const out = { title: "", artist: "", album: "", genre: "", bpm: 0, duration: 0, hasCover: false, cover: null };
  const head = Buffer.alloc(10);
  if (fs.readSync(fd, head, 0, 10, 0) < 10) return out;

  let audioStart = 0;
  if (head.toString("latin1", 0, 3) === "ID3") {
    const ver = head[3];
    const tagSize = readSynchsafe(head, 6);
    audioStart = 10 + tagSize;
    const maxRead = Math.min(tagSize, wantCover ? 3 * 1024 * 1024 : 256 * 1024);
    const tagBuf = Buffer.alloc(maxRead);
    const readLen = fs.readSync(fd, tagBuf, 0, maxRead, 10);

    let pos = 0;
    while (pos + 10 < readLen) {
      if (ver >= 3) {
        const frameId = tagBuf.toString("latin1", pos, pos + 4);
        if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
        const frameSize = ver === 4 ? readSynchsafe(tagBuf, pos + 4) : tagBuf.readUInt32BE(pos + 4);
        pos += 10;
        if (frameSize <= 0 || pos + frameSize > readLen) {
          if (frameId === "APIC") out.hasCover = true;
          pos += Math.max(0, frameSize);
          continue;
        }
        const fBuf = tagBuf.subarray(pos, pos + frameSize);
        if (frameId === "TIT2") out.title = decodeId3Text(fBuf);
        else if (frameId === "TPE1") out.artist = decodeId3Text(fBuf);
        else if (frameId === "TALB") out.album = decodeId3Text(fBuf);
        else if (frameId === "TCON") out.genre = decodeId3Text(fBuf).replace(/^\(\d+\)/, "").trim();
        else if (frameId === "TBPM") {
          const n = parseFloat(decodeId3Text(fBuf));
          if (Number.isFinite(n) && n > 40 && n < 240) out.bpm = Math.round(n * 10) / 10;
        } else if (frameId === "APIC") {
          const enc = fBuf[0];
          const mimeEnd = fBuf.indexOf(0, 1);
          if (mimeEnd > 1) {
            const declaredMime = fBuf.toString("latin1", 1, mimeEnd) || "image/jpeg";
            if (declaredMime !== "-->") {
              let descEnd = mimeEnd + 2; // skip null + pictureType
              if (enc === 1 || enc === 2) {
                while (descEnd + 1 < fBuf.length && !(fBuf[descEnd] === 0 && fBuf[descEnd + 1] === 0)) descEnd += 2;
                descEnd += 2;
              } else {
                const z = fBuf.indexOf(0, descEnd);
                descEnd = z >= 0 ? z + 1 : descEnd;
              }
              const img = findImagePayload(fBuf, Math.min(descEnd, fBuf.length));
              if (img && img.data.length > 64) {
                out.hasCover = true;
                if (wantCover && !out.cover) out.cover = img;
              }
            }
          }
        }
        pos += frameSize;
      } else {
        // ID3v2.2 (3-char frames)
        if (pos + 6 > readLen) break;
        const frameId = tagBuf.toString("latin1", pos, pos + 3);
        if (!/^[A-Z0-9]{3}$/.test(frameId)) break;
        const frameSize = (tagBuf[pos + 3] << 16) | (tagBuf[pos + 4] << 8) | tagBuf[pos + 5];
        pos += 6;
        if (frameSize <= 0 || pos + frameSize > readLen) break;
        const fBuf = tagBuf.subarray(pos, pos + frameSize);
        if (frameId === "TT2") out.title = decodeId3Text(fBuf);
        else if (frameId === "TP1") out.artist = decodeId3Text(fBuf);
        else if (frameId === "TAL") out.album = decodeId3Text(fBuf);
        pos += frameSize;
      }
    }
  }

  // Fallback ID3v1 at end of file (with Korean EUC-KR/CP949 support!)
  if ((!out.title || !out.artist) && fileSize > 128) {
    const tail = Buffer.alloc(128);
    if (fs.readSync(fd, tail, 0, 128, fileSize - 128) === 128 && tail.toString("latin1", 0, 3) === "TAG") {
      if (!out.title) out.title = decodeLegacyBytes(tail.subarray(3, 33));
      if (!out.artist) out.artist = decodeLegacyBytes(tail.subarray(33, 63));
      if (!out.album) out.album = decodeLegacyBytes(tail.subarray(63, 93));
    }
  }

  out.duration = estimateMp3Duration(fd, fileSize, audioStart);
  return out;
}

function parseWav(fd, fileSize) {
  const out = { title: "", artist: "", album: "", genre: "", bpm: 0, duration: 0, hasCover: false, cover: null };
  const head = Buffer.alloc(Math.min(256, fileSize));
  const n = fs.readSync(fd, head, 0, head.length, 0);
  if (n < 44 || head.toString("latin1", 0, 4) !== "RIFF") return out;
  let pos = 12;
  let byteRate = 0;
  let dataSize = 0;
  while (pos + 8 <= n) {
    const id = head.toString("latin1", pos, pos + 4);
    const sz = head.readUInt32LE(pos + 4);
    if (id === "fmt " && pos + 8 + 16 <= n) {
      byteRate = head.readUInt32LE(pos + 8 + 8);
    } else if (id === "data") {
      dataSize = sz;
      break;
    }
    pos += 8 + sz + (sz % 2);
  }
  if (byteRate > 0 && dataSize > 0) {
    out.duration = Math.round(dataSize / byteRate);
  }
  return out;
}

function parseFlac(fd, fileSize) {
  const out = { title: "", artist: "", album: "", genre: "", bpm: 0, duration: 0, hasCover: false, cover: null };
  const buf = Buffer.alloc(Math.min(131072, fileSize));
  const n = fs.readSync(fd, buf, 0, buf.length, 0);
  if (n < 42 || buf.toString("latin1", 0, 4) !== "fLaC") return out;
  let pos = 4;
  while (pos + 4 <= n) {
    const hdr = buf[pos];
    const isLast = (hdr & 0x80) !== 0;
    const type = hdr & 0x7f;
    const len = (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3];
    pos += 4;
    if (pos + len > n) break;

    if (type === 0 && len >= 18) {
      // STREAMINFO
      const sr = (buf[pos + 10] << 12) | (buf[pos + 11] << 4) | ((buf[pos + 12] & 0xf0) >> 4);
      const totalHi = buf[pos + 13] & 0x0f;
      const totalLo = buf.readUInt32BE(pos + 14);
      const totalSamples = totalHi * 0x100000000 + totalLo;
      if (sr > 0 && totalSamples > 0) out.duration = Math.round(totalSamples / sr);
    } else if (type === 4) {
      // VORBIS_COMMENT
      let c = pos;
      const vendorLen = buf.readUInt32LE(c);
      c += 4 + vendorLen;
      if (c + 4 <= pos + len) {
        const count = buf.readUInt32LE(c);
        c += 4;
        for (let i = 0; i < count && c + 4 <= pos + len; i++) {
          const clen = buf.readUInt32LE(c);
          c += 4;
          if (c + clen > pos + len) break;
          const entry = buf.toString("utf8", c, c + clen);
          c += clen;
          const eq = entry.indexOf("=");
          if (eq <= 0) continue;
          const k = entry.slice(0, eq).toUpperCase();
          const v = entry.slice(eq + 1).trim();
          if (k === "TITLE") out.title = v;
          else if (k === "ARTIST") out.artist = v;
          else if (k === "ALBUM") out.album = v;
          else if (k === "GENRE") out.genre = v;
          else if (k === "BPM") {
            const b = parseFloat(v);
            if (Number.isFinite(b) && b > 40 && b < 240) out.bpm = Math.round(b * 10) / 10;
          }
        }
      }
    } else if (type === 6) {
      out.hasCover = true;
    }

    pos += len;
    if (isLast) break;
  }
  return out;
}

function parseMp4Buffer(buf, out, wantCover) {
  function walk(start, end) {
    let pos = start;
    while (pos + 8 <= end) {
      let size = buf.readUInt32BE(pos);
      const type = buf.toString("latin1", pos + 4, pos + 8);
      if (size === 0) size = end - pos;
      else if (size === 1 && pos + 16 <= end) size = Number(buf.readBigUInt64BE(pos + 8));
      if (size < 8 || pos + size > end) break;
      const bodyStart = pos + 8;
      const bodyEnd = pos + size;

      if (type === "moov" || type === "udta" || type === "ilst") {
        walk(bodyStart, bodyEnd);
      } else if (type === "meta") {
        walk(bodyStart + 4, bodyEnd);
      } else if (type === "mvhd" && bodyStart + 24 <= bodyEnd) {
        const version = buf[bodyStart];
        if (version === 0 && bodyStart + 20 <= bodyEnd) {
          const timescale = buf.readUInt32BE(bodyStart + 12);
          const dur = buf.readUInt32BE(bodyStart + 16);
          if (timescale > 0) out.duration = Math.round(dur / timescale);
        } else if (version === 1 && bodyStart + 32 <= bodyEnd) {
          const timescale = buf.readUInt32BE(bodyStart + 20);
          const dur = Number(buf.readBigUInt64BE(bodyStart + 24));
          if (timescale > 0) out.duration = Math.round(dur / timescale);
        }
      } else if (["\xa9nam", "\xa9ART", "\xa9alb", "\xa9gen", "tmpo", "covr"].includes(type)) {
        // Find nested 'data' atom
        let p2 = bodyStart;
        while (p2 + 16 <= bodyEnd) {
          const s2 = buf.readUInt32BE(p2);
          const t2 = buf.toString("latin1", p2 + 4, p2 + 8);
          if (s2 < 16 || p2 + s2 > bodyEnd) break;
          if (t2 === "data") {
            const payload = buf.subarray(p2 + 16, p2 + s2);
            if (type === "\xa9nam") out.title = cleanText(payload.toString("utf8"));
            else if (type === "\xa9ART") out.artist = cleanText(payload.toString("utf8"));
            else if (type === "\xa9alb") out.album = cleanText(payload.toString("utf8"));
            else if (type === "\xa9gen") out.genre = cleanText(payload.toString("utf8"));
            else if (type === "tmpo" && payload.length >= 2) {
              const b = payload.readUInt16BE(0);
              if (b > 40 && b < 240) out.bpm = b;
            } else if (type === "covr") {
              out.hasCover = true;
              if (wantCover && !out.cover) {
                const flag = buf.readUInt32BE(p2 + 8);
                const mime = flag === 14 ? "image/png" : "image/jpeg";
                out.cover = { mime, data: Buffer.from(payload) };
              }
            }
          }
          p2 += s2;
        }
      }
      pos += size;
    }
  }
  walk(0, buf.length);
}

function parseMp4(fd, fileSize, wantCover) {
  const out = { title: "", artist: "", album: "", genre: "", bpm: 0, duration: 0, hasCover: false, cover: null };
  // Scan top-level atoms to find 'moov' (can be at start or end of file!)
  let pos = 0;
  const hdr = Buffer.alloc(16);
  let steps = 0;
  while (pos + 8 <= fileSize && steps < 40) {
    steps++;
    const n = fs.readSync(fd, hdr, 0, 16, pos);
    if (n < 8) break;
    let size = hdr.readUInt32BE(0);
    const type = hdr.toString("latin1", 4, 8);
    if (size === 0) size = fileSize - pos;
    else if (size === 1 && n >= 16) size = Number(hdr.readBigUInt64BE(8));
    if (size < 8) break;

    if (type === "moov") {
      const readSz = Math.min(size, wantCover ? 4 * 1024 * 1024 : 512 * 1024);
      const moovBuf = Buffer.alloc(readSz);
      fs.readSync(fd, moovBuf, 0, readSz, pos);
      parseMp4Buffer(moovBuf, out, wantCover);
      break;
    }
    pos += size;
  }
  return out;
}

function extractAudioMeta(fullPath, wantCover = false) {
  const ext = path.extname(fullPath).toLowerCase();
  let fd = null;
  try {
    const st = fs.statSync(fullPath);
    fd = fs.openSync(fullPath, "r");
    if (ext === ".mp3") return parseMp3(fd, st.size, wantCover);
    if (ext === ".m4a" || ext === ".mp4" || ext === ".aac") return parseMp4(fd, st.size, wantCover);
    if (ext === ".wav") return parseWav(fd, st.size);
    if (ext === ".flac") return parseFlac(fd, st.size);
    return { title: "", artist: "", album: "", genre: "", bpm: 0, duration: 0, hasCover: false, cover: null };
  } catch {
    return { title: "", artist: "", album: "", genre: "", bpm: 0, duration: 0, hasCover: false, cover: null };
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

module.exports = { extractAudioMeta };
