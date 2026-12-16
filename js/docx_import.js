/**
 * Client-side (and Node-compatible) .docx ZIP/XML exam importer and sample template builder.
 * Supports:
 * - Single choice (A, B, C, D... inline/multiline/table options + answer images)
 * - True / False (Đ/S free-text)
 * - Matching (Cột A - Cột B list or 2-column Word table + item images)
 * - Question images + Answer option images extracted from word/media/*
 */

const textDecoder = new TextDecoder('utf-8');
const textEncoder = new TextEncoder();

function readUint16LE(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32LE(bytes, offset) {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function writeUint16LE(view, offset, val) {
  view.setUint16(offset, val, true);
}

function writeUint32LE(view, offset, val) {
  view.setUint32(offset, val >>> 0, true);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Bytes(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function inflateRawBytes(compressed) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('Trình duyệt không hỗ trợ giải nén file .docx (DecompressionStream).');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const readPromise = new Response(ds.readable).arrayBuffer();
  await writer.write(compressed);
  await writer.close();
  return new Uint8Array(await readPromise);
}

/**
 * Extract named files from a .docx (ZIP) ArrayBuffer.
 * @param {ArrayBuffer | Uint8Array} input
 * @returns {Promise<Map<string, Uint8Array>>}
 */
export async function readZipEntries(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 22) {
    throw new Error('Tệp không phải định dạng .docx hợp lệ.');
  }

  // Search backwards for End of Central Directory (0x06054b50)
  const minOffset = Math.max(0, bytes.length - 65558);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minOffset; i -= 1) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Không đọc được cấu trúc nén ZIP của file .docx.');
  }

  const totalEntries = readUint16LE(bytes, eocdOffset + 10);
  const cdOffset = readUint32LE(bytes, eocdOffset + 16);

  const entries = new Map();
  let ptr = cdOffset;
  for (let i = 0; i < totalEntries && ptr + 46 <= bytes.length; i += 1) {
    const sig = readUint32LE(bytes, ptr);
    if (sig !== 0x02014b50) break;

    const method = readUint16LE(bytes, ptr + 10);
    const compSize = readUint32LE(bytes, ptr + 20);
    const nameLen = readUint16LE(bytes, ptr + 28);
    const extraLen = readUint16LE(bytes, ptr + 30);
    const commentLen = readUint16LE(bytes, ptr + 32);
    const localHeaderOffset = readUint32LE(bytes, ptr + 42);

    const fileName = textDecoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    if (fileName.endsWith('/')) continue;
    if (localHeaderOffset + 30 > bytes.length) continue;
    if (readUint32LE(bytes, localHeaderOffset) !== 0x04034b50) continue;

    const lhNameLen = readUint16LE(bytes, localHeaderOffset + 26);
    const lhExtraLen = readUint16LE(bytes, localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const compSlice = bytes.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      entries.set(fileName, compSlice.slice());
    } else if (method === 8) {
      entries.set(fileName, await inflateRawBytes(compSlice));
    }
  }
  return entries;
}

/**
 * Package uncompressed ZIP bytes (method 0) cleanly for generated .docx templates.
 * @param {Array<{ name: string, data: string | Uint8Array }>} entries
 * @returns {Uint8Array}
 */
export function buildStoredZipBytes(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = textEncoder.encode(entry.name);
    const rawBytes =
      entry.data instanceof Uint8Array ? entry.data : textEncoder.encode(String(entry.data));
    const crc = crc32Bytes(rawBytes);

    const lh = new Uint8Array(30);
    const lhView = new DataView(lh.buffer);
    writeUint32LE(lhView, 0, 0x04034b50);
    writeUint16LE(lhView, 4, 20);
    writeUint16LE(lhView, 6, 0x0800);
    writeUint16LE(lhView, 8, 0);
    writeUint32LE(lhView, 14, crc);
    writeUint32LE(lhView, 18, rawBytes.length);
    writeUint32LE(lhView, 22, rawBytes.length);
    writeUint16LE(lhView, 26, nameBytes.length);

    localParts.push(lh, nameBytes, rawBytes);

    const ch = new Uint8Array(46);
    const chView = new DataView(ch.buffer);
    writeUint32LE(chView, 0, 0x02014b50);
    writeUint16LE(chView, 4, 20);
    writeUint16LE(chView, 6, 20);
    writeUint16LE(chView, 8, 0x0800);
    writeUint16LE(chView, 10, 0);
    writeUint32LE(chView, 16, crc);
    writeUint32LE(chView, 20, rawBytes.length);
    writeUint32LE(chView, 24, rawBytes.length);
    writeUint16LE(chView, 28, nameBytes.length);
    writeUint32LE(chView, 42, offset);

    centralParts.push(ch, nameBytes);
    offset += lh.length + nameBytes.length + rawBytes.length;
  }

  let cdSize = 0;
  centralParts.forEach((p) => {
    cdSize += p.length;
  });

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  writeUint32LE(eocdView, 0, 0x06054b50);
  writeUint16LE(eocdView, 8, entries.length);
  writeUint16LE(eocdView, 10, entries.length);
  writeUint32LE(eocdView, 12, cdSize);
  writeUint32LE(eocdView, 16, offset);

  const totalLen = offset + cdSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of localParts) {
    out.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    out.set(part, pos);
    pos += part.length;
  }
  out.set(eocd, pos);
  return out;
}

function decodeXmlEntities(str) {
  return String(str || '').replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, code) => {
    if (code === 'amp') return '&';
    if (code === 'lt') return '<';
    if (code === 'gt') return '>';
    if (code === 'quot') return '"';
    if (code === 'apos') return "'";
    if (code.startsWith('#x') || code.startsWith('#X')) {
      const cp = Number.parseInt(code.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    if (code.startsWith('#')) {
      const cp = Number.parseInt(code.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return m;
  });
}

function parseXmlAttrs(attrStr) {
  const attrs = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2] !== undefined ? m[2] : m[3]);
  }
  return attrs;
}

/**
 * Lightweight pure-JS XML parser (runs identically in Chrome Browser and Node.js).
 * @param {string} xmlInput
 */
export function parseXmlTree(xmlInput) {
  let xml = String(xmlInput || '');
  if (xml.charCodeAt(0) === 0xfeff) xml = xml.slice(1);

  const root = { tag: '#root', localName: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];

  const tokenRe = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([A-Za-z0-9_:-]+)((?:\s+[^<>]*?)?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(xml)) !== null) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) {
      top.text += m[1];
      continue;
    }
    if (m[6] !== undefined) {
      top.text += decodeXmlEntities(m[6]);
      continue;
    }
    if (m[3] === undefined) continue;

    const isClose = m[2] === '/';
    const tag = m[3];
    const colon = tag.indexOf(':');
    const localName = colon >= 0 ? tag.slice(colon + 1) : tag;

    if (isClose) {
      for (let idx = stack.length - 1; idx >= 1; idx -= 1) {
        if (stack[idx].tag === tag || stack[idx].localName === localName) {
          stack.length = idx;
          break;
        }
      }
      continue;
    }

    const attrs = m[4] ? parseXmlAttrs(m[4]) : {};
    const node = { tag, localName, attrs, children: [], text: '' };
    top.children.push(node);
    if (m[5] !== '/') {
      stack.push(node);
    }
  }
  return root;
}

function findChild(node, localName) {
  return (node?.children || []).find((c) => c.localName === localName) || null;
}

function findDescendants(node, localName, out = []) {
  for (const ch of node?.children || []) {
    if (ch.localName === localName) out.push(ch);
    findDescendants(ch, localName, out);
  }
  return out;
}

function inferImageMimeFromPath(targetPath) {
  const lower = String(targetPath || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  return '';
}

function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function defaultImageEncoder(bytes, mimeType) {
  if (!mimeType) return '';
  if (typeof File !== 'undefined' && typeof document !== 'undefined') {
    const file = new File([bytes], 'docx-image', { type: mimeType });
    const { compressImageFileToDataUrl } = await import('./utils.js');
    return await compressImageFileToDataUrl(file);
  }
  return `data:${mimeType};base64,${bytesToBase64(bytes)}`;
}

function normalizeColorAccent(val) {
  const clean = String(val || '').trim().toUpperCase();
  if (!clean || clean === 'AUTO' || clean === '000000' || clean === '202124' || clean === '132A26') {
    return false;
  }
  return /^[0-9A-F]{6}$/.test(clean);
}

function extractRunStyle(rNode) {
  const rPr = findChild(rNode, 'rPr');
  if (!rPr) return { bold: false, underline: false, highlight: false, colorAccent: false };

  const bNode = findChild(rPr, 'b');
  const bVal = bNode ? String(bNode.attrs['w:val'] ?? bNode.attrs.val ?? '1').toLowerCase() : '0';
  const bold = Boolean(bNode && bVal !== '0' && bVal !== 'false');

  const uNode = findChild(rPr, 'u');
  const uVal = uNode ? String(uNode.attrs['w:val'] ?? uNode.attrs.val ?? 'single').toLowerCase() : 'none';
  const underline = Boolean(uNode && uVal !== 'none' && uVal !== '0' && uVal !== 'false');

  const hlNode = findChild(rPr, 'highlight');
  const hlVal = hlNode ? String(hlNode.attrs['w:val'] ?? hlNode.attrs.val ?? 'none').toLowerCase() : 'none';
  const highlight = Boolean(hlNode && hlVal !== 'none');

  const colNode = findChild(rPr, 'color');
  const colVal = colNode ? colNode.attrs['w:val'] ?? colNode.attrs.val ?? '' : '';
  const colorAccent = normalizeColorAccent(colVal);

  return { bold, underline, highlight, colorAccent };
}

function createEmptyLine() {
  return {
    text: '',
    runs: [],
    images: [],
  };
}

async function resolveRelImage(rId, relsMap, zipEntries, imageCache, imageEncoder) {
  if (!rId || !relsMap.has(rId)) return '';
  if (imageCache.has(rId)) return imageCache.get(rId);

  const relPath = relsMap.get(rId);
  const bytes = zipEntries.get(relPath);
  const mime = inferImageMimeFromPath(relPath);
  let dataUrl = '';
  if (bytes && mime) {
    try {
      dataUrl = await imageEncoder(bytes, mime, relPath);
    } catch {
      dataUrl = '';
    }
  }
  imageCache.set(rId, dataUrl);
  return dataUrl;
}

async function extractLinesFromContainer(containerNode, relsMap, zipEntries, imageCache, imageEncoder) {
  const lines = [];
  const pNodes = containerNode.localName === 'p' ? [containerNode] : findDescendants(containerNode, 'p');

  for (const pNode of pNodes) {
    let curLine = createEmptyLine();
    const pushLine = () => {
      curLine.text = curLine.text
        .replace(/\t+/g, '   ')
        .replace(/ {2,}/g, '   ')
        .trim();
      if (curLine.text || curLine.images.length > 0) {
        lines.push(curLine);
      }
      curLine = createEmptyLine();
    };

    const appendTextRun = (str, style) => {
      if (!str) return;
      curLine.text += str;
      curLine.runs.push({ text: str, ...style });
    };

    const walkInline = async (node) => {
      for (const ch of node.children || []) {
        if (ch.localName === 'r') {
          const style = extractRunStyle(ch);
          for (const rc of ch.children || []) {
            if (rc.localName === 't' || rc.localName === 'delText') {
              appendTextRun(rc.text, style);
            } else if (rc.localName === 'tab') {
              appendTextRun('\t', style);
            } else if (rc.localName === 'br' || rc.localName === 'cr') {
              pushLine();
            } else if (rc.localName === 'drawing' || rc.localName === 'pict') {
              const findEmbedAttr = (attrsObj) => {
                for (const [k, v] of Object.entries(attrsObj || {})) {
                  if (k === 'r:embed' || k === 'r:link' || k === 'r:id' || /(?:^|:)(?:embed|link|id)$/i.test(k)) {
                    if (v && relsMap.has(v)) return v;
                  }
                }
                return '';
              };
              const blips = findDescendants(rc, 'blip');
              for (const b of blips) {
                const embedId = findEmbedAttr(b.attrs);
                const imgUrl = await resolveRelImage(embedId, relsMap, zipEntries, imageCache, imageEncoder);
                if (imgUrl) curLine.images.push(imgUrl);
              }
              const vImgs = findDescendants(rc, 'imagedata');
              for (const vi of vImgs) {
                const embedId = findEmbedAttr(vi.attrs);
                const imgUrl = await resolveRelImage(embedId, relsMap, zipEntries, imageCache, imageEncoder);
                if (imgUrl) curLine.images.push(imgUrl);
              }
            }
          }
        } else if (ch.localName === 'hyperlink' || ch.localName === 'smartTag' || ch.localName === 'sdt' || ch.localName === 'sdtContent') {
          await walkInline(ch);
        }
      }
    };

    await walkInline(pNode);
    pushLine();
  }
  return lines;
}

function getRunRangeMarkerFlags(line, startIdx, endIdx) {
  let cursor = 0;
  let strongMark = false;
  let boldOnly = false;
  let rawPos = 0;

  // Map runs against trimmed text loosely by joining run texts normalized
  const fullNormalized = line.runs.map((r) => r.text).join('').replace(/\s+/g, ' ').trim();
  void fullNormalized;
  void rawPos;

  for (const r of line.runs) {
    const cleanChunk = r.text.replace(/\s+/g, ' ');
    const rStart = cursor;
    const rEnd = cursor + cleanChunk.length;
    cursor = rEnd;
    if (rEnd <= startIdx || rStart >= endIdx) continue;
    if (!cleanChunk.trim()) continue;
    if (r.underline || r.highlight || r.colorAccent) strongMark = true;
    if (r.bold) boldOnly = true;
  }
  return { strongMark, boldOnly };
}

function extractPointsFromText(text) {
  const m = text.match(/[\[(]\s*(\d+(?:[.,]\d+)?)\s*(?:điểm|đ|pt|pts)\s*[\])]/i);
  if (!m) return { points: null, cleaned: text };
  const val = Number.parseFloat(m[1].replace(',', '.'));
  const cleaned = text.replace(m[0], ' ').replace(/\s+/g, ' ').trim();
  return {
    points: Number.isFinite(val) && val > 0 && val <= 100 ? val : null,
    cleaned,
  };
}

function extractTypeHintFromText(text) {
  const patterns = [
    { type: 'true_false', re: /[\[(]\s*(?:đúng\s*\/?\s*sai|đ\s*\/\s*s|true_false)\s*[\])]/i },
    { type: 'matching', re: /[\[(]\s*(?:ghép\s*nối|nối\s*cột|nối|matching)\s*[\])]/i },
    { type: 'single_choice', re: /[\[(]\s*(?:trắc\s*nghiệm(?:\s*1\s*lựa\s*chọn)?|single_choice)\s*[\])]/i },
  ];
  for (const p of patterns) {
    const m = text.match(p.re);
    if (m) {
      return {
        typeHint: p.type,
        cleaned: text.replace(m[0], ' ').replace(/\s+/g, ' ').trim(),
      };
    }
  }
  return { typeHint: '', cleaned: text };
}

function parseAnswerTokenBoolean(raw) {
  const lower = String(raw || '').normalize('NFC').trim().toLowerCase();
  if (/^(đ|d|đúng|đung|dúng|dung|true|t)$/.test(lower)) return true;
  if (/^(s|sai|false|f)$/.test(lower)) return false;
  return null;
}

function isQuestionHeaderLine(text, { allowBareNumber = true } = {}) {
  const explicit = text.match(/^(\*)?\s*(?:câu(?:\s*hỏi)?|bài)\s*(\d+)\s*[:.)\-]?\s*(.*)$/i);
  if (explicit) {
    return { num: Number.parseInt(explicit[2], 10), rest: explicit[3] || '' };
  }
  if (allowBareNumber) {
    const bare = text.match(/^(\d{1,3})\s*[.)]\s+(.+)$/);
    if (bare) {
      return { num: Number.parseInt(bare[1], 10), rest: bare[2] || '' };
    }
  }
  return null;
}

function splitInlineOptions(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return [];

  // Match option labels at line start or after >= 2 spaces / tab: *A. or A. or A)
  const labelRe = /(?:^|(?:\s{2,}|\t))(\*?\s*[A-Ha-h])\s*[.)](?=\s|$)/g;
  const matches = [];
  let m;
  while ((m = labelRe.exec(trimmed)) !== null) {
    const labelStart = m.index + (m[0].length - m[0].trimStart().length);
    const rawPrefix = m[1].trim();
    const hasStar = rawPrefix.startsWith('*');
    const letter = rawPrefix.replace('*', '').trim().toUpperCase();
    matches.push({
      letter,
      hasStar,
      labelStart,
      contentStart: m.index + m[0].length,
    });
  }
  if (matches.length === 0) return [];

  // Require first option to start at the very beginning of the line
  if (matches[0].labelStart > 2) return [];

  return matches.map((cur, idx) => {
    const end = idx + 1 < matches.length ? matches[idx + 1].labelStart : trimmed.length;
    let body = trimmed.slice(cur.contentStart, end).trim();
    let hasStar = cur.hasStar;
    if (body.startsWith('*')) {
      hasStar = true;
      body = body.slice(1).trim();
    }
    return {
      letter: cur.letter,
      text: body,
      hasStar,
      labelStart: cur.labelStart,
      end,
    };
  });
}

function parseAnswerKeyMapFromLines(lines) {
  const keyMap = new Map();
  for (const ln of lines) {
    const pairsRe = /(?:câu\s*)?(\d{1,3})\s*[:.\-)]\s*([A-Ha-h]|Đúng|Đung|Sai|Đ|S)\b/gi;
    let m;
    while ((m = pairsRe.exec(ln.text)) !== null) {
      keyMap.set(Number.parseInt(m[1], 10), m[2].toUpperCase());
    }
  }
  return keyMap;
}

function isAnswerKeyTableRows(rows) {
  if (!rows || rows.length === 0) return false;
  let keyHits = 0;
  let cellCount = 0;
  for (const row of rows) {
    for (const cell of row) {
      cellCount += 1;
      const txt = cell.lines.map((l) => l.text).join(' ').trim();
      if (/^(?:\d{1,3}|câu\s*\d{1,3}|[A-H]|Đ|S|Đúng|Sai)$/i.test(txt)) {
        keyHits += 1;
      }
    }
  }
  return cellCount >= 4 && keyHits / cellCount >= 0.7;
}

function parseAnswerKeyTableRows(rows) {
  const keyMap = new Map();
  if (rows.length >= 2) {
    // Pattern 1: Top row = numbers, bottom row = letters (paired horizontally)
    for (let r = 0; r < rows.length - 1; r += 2) {
      const topRow = rows[r];
      const botRow = rows[r + 1];
      if (topRow.length === botRow.length) {
        let paired = 0;
        for (let c = 0; c < topRow.length; c += 1) {
          const t = topRow[c].lines.map((l) => l.text).join(' ').trim();
          const b = botRow[c].lines.map((l) => l.text).join(' ').trim();
          const numMatch = t.match(/^(?:câu\s*)?(\d{1,3})[.:]?$/i);
          const ansMatch = b.match(/^([A-H]|Đúng|Đung|Sai|Đ|S)$/i);
          if (numMatch && ansMatch) {
            keyMap.set(Number.parseInt(numMatch[1], 10), ansMatch[1].toUpperCase());
            paired += 1;
          }
        }
        if (paired > 0) continue;
      }
    }
  }
  // Pattern 2: Cells containing "1. A" or pairs in columns
  if (keyMap.size === 0) {
    for (const row of rows) {
      for (const cell of row) {
        const subMap = parseAnswerKeyMapFromLines(cell.lines);
        for (const [k, v] of subMap.entries()) keyMap.set(k, v);
      }
      if (row.length === 2) {
        const c0 = row[0].lines.map((l) => l.text).join(' ').trim();
        const c1 = row[1].lines.map((l) => l.text).join(' ').trim();
        const m0 = c0.match(/^(?:câu\s*)?(\d{1,3})[.:]?$/i);
        const m1 = c1.match(/^([A-H]|Đúng|Đung|Sai|Đ|S)$/i);
        if (m0 && m1) keyMap.set(Number.parseInt(m0[1], 10), m1[1].toUpperCase());
      }
    }
  }
  return keyMap;
}

function parseMatchingAnswerPairs(ansText, leftItems, rightItems) {
  const correctPairs = {};
  leftItems.forEach((l) => {
    correctPairs[l.id] = null;
  });

  const rightByLetter = new Map();
  rightItems.forEach((r, idx) => {
    rightByLetter.set(String.fromCharCode(65 + idx), r.id);
    rightByLetter.set(`R${idx + 1}`, r.id);
  });

  let matchedCount = 0;
  const pairRe = /(?:L)?(\d+)\s*(?:-|–|->|=>|=|:)\s*([A-Ha-h]|R\d+|không\s*ghép|__NONE__|0)/gi;
  let m;
  while ((m = pairRe.exec(ansText)) !== null) {
    const leftIdx = Number.parseInt(m[1], 10) - 1;
    if (leftIdx < 0 || leftIdx >= leftItems.length) continue;
    const leftId = leftItems[leftIdx].id;
    const rhsRaw = m[2].trim().toUpperCase();
    if (/^(KHÔNG|__NONE__|0)/.test(rhsRaw)) {
      correctPairs[leftId] = null;
      matchedCount += 1;
    } else if (rightByLetter.has(rhsRaw)) {
      correctPairs[leftId] = rightByLetter.get(rhsRaw);
      matchedCount += 1;
    }
  }
  return { correctPairs, matchedCount };
}

function parseQuestionBlock(block, globalKeyMap, defaultPoints) {
  const warnings = [];
  const headerInfo = extractPointsFromText(block.headerRest);
  const typeInfo = extractTypeHintFromText(headerInfo.cleaned);

  let points = headerInfo.points;
  let typeHint = typeInfo.typeHint;
  const promptParts = [];
  if (typeInfo.cleaned) promptParts.push(typeInfo.cleaned);
  let questionImageUrl = block.headerImages[0] || '';

  // Flatten child entries belonging to this question
  let explicitAnswerText = '';
  const bodyLines = [];
  const subTables = [];

  for (const item of block.items) {
    if (item.kind === 'table') {
      subTables.push(item.rows);
    } else {
      bodyLines.push(item.line);
    }
  }

  // Check if tables represent options (single_choice grid) or matching table
  for (const tRows of subTables) {
    // Check if cells start with A./B./C./D. options
    const cellLines = [];
    for (const row of tRows) {
      for (const cell of row) {
        for (const ln of cell.lines) cellLines.push(ln);
      }
    }
    const optHits = cellLines.filter((l) => splitInlineOptions(l.text).length > 0).length;
    if (optHits >= 2 && typeHint !== 'matching') {
      bodyLines.push(...cellLines);
    } else if (tRows.length >= 2 && tRows[0].length >= 2) {
      // Treat 2-column table as matching Left / Right unless clearly single_choice
      const hasHeaderRow = /cột\s*(?:a|1|trái)/i.test(
        tRows[0].map((c) => c.lines.map((l) => l.text).join(' ')).join(' ')
      );
      const dataRows = hasHeaderRow ? tRows.slice(1) : tRows;
      const leftItems = [];
      const rightItems = [];

      dataRows.forEach((row) => {
        const lText = (row[0]?.lines || []).map((l) => l.text).join(' ').replace(/^\d+[.)]\s*/, '').trim();
        const lImg = (row[0]?.lines || []).flatMap((l) => l.images)[0] || '';
        const rText = (row[1]?.lines || []).map((l) => l.text).join(' ').replace(/^[A-Ha-h][.)]\s*/, '').trim();
        const rImg = (row[1]?.lines || []).flatMap((l) => l.images)[0] || '';

        if (lText || lImg) {
          const itemObj = { id: `L${leftItems.length + 1}`, text: lText };
          if (lImg) itemObj.imageUrl = lImg;
          leftItems.push(itemObj);
        }
        if (rText || rImg) {
          const itemObj = { id: `R${rightItems.length + 1}`, text: rText };
          if (rImg) itemObj.imageUrl = rImg;
          rightItems.push(itemObj);
        }
      });

      if (leftItems.length >= 2 && rightItems.length >= 2) {
        // Also collect any extra prompt / Đáp án lines from bodyLines
        bodyLines.forEach((ln) => {
          const ansM = ln.text.match(/^đáp\s*án(?:\s*đúng)?\s*[:.\-]\s*(.+)$/i);
          if (ansM) explicitAnswerText = ansM[1].trim();
          else if (ln.text) promptParts.push(ln.text);
          if (!questionImageUrl && ln.images.length > 0) questionImageUrl = ln.images[0];
        });

        const parsedPairs = parseMatchingAnswerPairs(explicitAnswerText, leftItems, rightItems);
        const correctPairs = parsedPairs.correctPairs;
        if (parsedPairs.matchedCount === 0) {
          leftItems.forEach((l, idx) => {
            correctPairs[l.id] = rightItems[Math.min(idx, rightItems.length - 1)].id;
          });
          warnings.push(`Câu ${block.displayNum} (Ghép nối): chưa có dòng "Đáp án: 1-A...", hệ thống tạm ghép theo thứ tự.`);
        }
        const usedCounts = {};
        let hasNull = false;
        Object.values(correctPairs).forEach((v) => {
          if (v === null) hasNull = true;
          else usedCounts[v] = (usedCounts[v] || 0) + 1;
        });
        const allowReuseRight = Object.values(usedCounts).some((c) => c > 1) || leftItems.length > rightItems.length;

        const qObj = {
          type: 'matching',
          prompt: promptParts.join('\n') || `Câu ${block.displayNum}`,
          imageUrl: questionImageUrl,
          points: points || 1.5,
          explanation: '',
          config: {
            leftItems,
            rightItems,
            correctPairs,
            allowReuseRight,
            allowUnmatched: hasNull,
            partialCredit: true,
          },
        };
        if (questionImageUrl) qObj.config.imageUrl = questionImageUrl;
        return { question: qObj, warnings };
      }
    }
  }

  // Extract inline options, matching columns, or Đáp án lines from bodyLines
  const parsedOptions = [];
  const numberedLeftLines = [];
  const extraUnattachedLines = [];
  let inMatchingLeft = false;
  let inMatchingRight = false;
  const matchingRightItems = [];

  for (const ln of bodyLines) {
    const rawTxt = ln.text.trim();

    // Check inline points inside prompt continuation lines
    if (points === null && parsedOptions.length === 0) {
      const pCheck = extractPointsFromText(rawTxt);
      if (pCheck.points !== null) {
        points = pCheck.points;
      }
    }

    const ansM = rawTxt.match(/^(?:đáp\s*án(?:\s*đúng)?|kq|key)\s*[:.\-]\s*(.+)$/i);
    if (ansM) {
      explicitAnswerText = ansM[1].trim();
      continue;
    }

    if (/^cột\s*(?:a|1|trái)\b/i.test(rawTxt)) {
      inMatchingLeft = true;
      inMatchingRight = false;
      continue;
    }
    if (/^cột\s*(?:b|2|phải)\b/i.test(rawTxt)) {
      inMatchingLeft = false;
      inMatchingRight = true;
      continue;
    }

    if (inMatchingLeft || (typeHint === 'matching' && /^\d+\s*[.)]/.test(rawTxt))) {
      const leftM = rawTxt.match(/^\d+\s*[.)]\s*(.*)$/);
      if (leftM || ln.images.length > 0) {
        const cleanL = leftM ? leftM[1].trim() : rawTxt;
        numberedLeftLines.push({
          text: cleanL,
          imageUrl: ln.images[0] || '',
        });
        continue;
      }
    }

    if (inMatchingRight) {
      const rightM = rawTxt.match(/^[A-Ha-h]\s*[.)]\s*(.*)$/);
      if (rightM || rawTxt || ln.images.length > 0) {
        matchingRightItems.push({
          text: rightM ? rightM[1].trim() : rawTxt,
          imageUrl: ln.images[0] || '',
        });
        continue;
      }
    }

    const inlineOpts = splitInlineOptions(rawTxt);
    if (inlineOpts.length > 0) {
      inlineOpts.forEach((opt, oIdx) => {
        const flags = getRunRangeMarkerFlags(ln, opt.labelStart, opt.end);
        let optImg = '';
        if (inlineOpts.length === 1 && ln.images.length > 0) {
          optImg = ln.images[0];
        } else if (ln.images[oIdx]) {
          optImg = ln.images[oIdx];
        }
        parsedOptions.push({
          letter: opt.letter,
          text: opt.text,
          imageUrl: optImg,
          hasStar: opt.hasStar,
          strongMark: flags.strongMark,
          boldMark: flags.boldOnly,
        });
      });
      continue;
    }

    // Image-only continuation line right after an option -> attach to previous option if it has no image yet
    if (parsedOptions.length > 0 && !rawTxt && ln.images.length > 0) {
      const lastOpt = parsedOptions[parsedOptions.length - 1];
      if (!lastOpt.imageUrl) {
        lastOpt.imageUrl = ln.images[0];
        continue;
      }
    }

    // Numbered line (e.g. inside matching block without Cột A heading)
    const numLineM = rawTxt.match(/^\d+\s*[.)]\s*(.*)$/);
    if (numLineM && (typeHint === 'matching' || parsedOptions.length === 0)) {
      numberedLeftLines.push({
        text: numLineM[1].trim(),
        imageUrl: ln.images[0] || '',
      });
      continue;
    }

    if (parsedOptions.length === 0) {
      if (rawTxt) promptParts.push(rawTxt);
      if (!questionImageUrl && ln.images.length > 0) questionImageUrl = ln.images[0];
    } else {
      extraUnattachedLines.push(ln);
    }
  }

  // Case 1: Matching via numbered left items + lettered/right items
  if (
    typeHint === 'matching' ||
    (numberedLeftLines.length >= 2 && (matchingRightItems.length >= 2 || parsedOptions.length >= 2))
  ) {
    const rawRights =
      matchingRightItems.length >= 2
        ? matchingRightItems
        : parsedOptions.map((o) => ({ text: o.text, imageUrl: o.imageUrl }));
    if (numberedLeftLines.length >= 2 && rawRights.length >= 2) {
      const leftItems = numberedLeftLines.slice(0, 8).map((l, idx) => {
        const obj = { id: `L${idx + 1}`, text: l.text };
        if (l.imageUrl) obj.imageUrl = l.imageUrl;
        return obj;
      });
      const rightItems = rawRights.slice(0, 8).map((r, idx) => {
        const obj = { id: `R${idx + 1}`, text: r.text };
        if (r.imageUrl) obj.imageUrl = r.imageUrl;
        return obj;
      });

      const parsedPairs = parseMatchingAnswerPairs(explicitAnswerText, leftItems, rightItems);
      const correctPairs = parsedPairs.correctPairs;
      if (parsedPairs.matchedCount === 0) {
        leftItems.forEach((l, idx) => {
          correctPairs[l.id] = rightItems[Math.min(idx, rightItems.length - 1)].id;
        });
        warnings.push(`Câu ${block.displayNum} (Ghép nối): chưa có dòng "Đáp án: 1-A...", hệ thống tạm ghép theo thứ tự.`);
      }
      const usedCounts = {};
      let hasNull = false;
      Object.values(correctPairs).forEach((v) => {
        if (v === null) hasNull = true;
        else usedCounts[v] = (usedCounts[v] || 0) + 1;
      });
      const allowReuseRight = Object.values(usedCounts).some((c) => c > 1) || leftItems.length > rightItems.length;

      const qObj = {
        type: 'matching',
        prompt: promptParts.join('\n') || `Câu ${block.displayNum}`,
        imageUrl: questionImageUrl,
        points: points || 1.5,
        explanation: '',
        config: {
          leftItems,
          rightItems,
          correctPairs,
          allowReuseRight,
          allowUnmatched: hasNull,
          partialCredit: true,
        },
      };
      if (questionImageUrl) qObj.config.imageUrl = questionImageUrl;
      return { question: qObj, warnings };
    }
  }

  // Case 2: True/False (Đúng / Sai tự ghi Đ/S)
  const keyFromGlobal = globalKeyMap.get(block.displayNum);
  const effectiveAnsRaw = explicitAnswerText || keyFromGlobal || '';
  const tfAnsBool = parseAnswerTokenBoolean(effectiveAnsRaw);
  const onlyTrueFalseOptions =
    parsedOptions.length === 2 &&
    parsedOptions.every((o) => /^(đúng|sai|đ|s)$/i.test(o.text.trim()));

  if (
    typeHint === 'true_false' ||
    onlyTrueFalseOptions ||
    (parsedOptions.length < 2 && tfAnsBool !== null) ||
    (parsedOptions.length < 2 && numberedLeftLines.length === 0)
  ) {
    let resolvedTf = tfAnsBool;
    if (onlyTrueFalseOptions && resolvedTf === null) {
      const marked = parsedOptions.find((o) => o.hasStar || o.strongMark);
      if (marked) resolvedTf = parseAnswerTokenBoolean(marked.text);
    }
    if (resolvedTf === null) {
      resolvedTf = true;
      warnings.push(`Câu ${block.displayNum} (Đúng/Sai): chưa thấy đáp án (tạm đặt Đúng), vui lòng kiểm tra lại.`);
    }

    const qObj = {
      type: 'true_false',
      prompt: promptParts.join('\n') || `Câu ${block.displayNum}`,
      imageUrl: questionImageUrl,
      points: points || defaultPoints || 1,
      explanation: '',
      config: {
        correctAnswer: resolvedTf,
        trueLabel: 'Đúng',
        falseLabel: 'Sai',
      },
    };
    if (questionImageUrl) qObj.config.imageUrl = questionImageUrl;
    return { question: qObj, warnings };
  }

  // Case 3: Single Choice (A, B, C, D...)
  if (parsedOptions.length >= 2) {
    const cleanOptions = parsedOptions.slice(0, 8).map((o, idx) => {
      const id = String.fromCharCode(65 + idx);
      const item = { id, text: o.text };
      if (o.imageUrl) item.imageUrl = o.imageUrl;
      return item;
    });

    // Determine correct answer priority: inline * -> underline/highlight/red -> explicit Đáp án -> bottom key table -> unique bold
    let correctId = '';
    const starOpt = parsedOptions.find((o) => o.hasStar);
    if (starOpt) {
      const idx = parsedOptions.indexOf(starOpt);
      if (idx >= 0 && idx < cleanOptions.length) correctId = cleanOptions[idx].id;
    }

    if (!correctId) {
      const strongOpts = parsedOptions.filter((o) => o.strongMark);
      if (strongOpts.length === 1) {
        const idx = parsedOptions.indexOf(strongOpts[0]);
        if (idx >= 0 && idx < cleanOptions.length) correctId = cleanOptions[idx].id;
      }
    }

    if (!correctId && effectiveAnsRaw) {
      const letterMatch = effectiveAnsRaw.match(/^\*?\s*([A-Ha-h])\b/);
      if (letterMatch) {
        const target = letterMatch[1].toUpperCase();
        if (cleanOptions.some((o) => o.id === target)) correctId = target;
      }
    }

    if (!correctId) {
      const boldOpts = parsedOptions.filter((o) => o.boldMark);
      if (boldOpts.length === 1) {
        const idx = parsedOptions.indexOf(boldOpts[0]);
        if (idx >= 0 && idx < cleanOptions.length) correctId = cleanOptions[idx].id;
      }
    }

    if (!correctId) {
      correctId = cleanOptions[0].id;
      warnings.push(`Câu ${block.displayNum} (Trắc nghiệm): chưa đánh dấu đáp án đúng (tạm đặt ${correctId}).`);
    }

    const qObj = {
      type: 'single_choice',
      prompt: promptParts.join('\n') || `Câu ${block.displayNum}`,
      imageUrl: questionImageUrl,
      points: points || defaultPoints || 1,
      explanation: '',
      config: {
        options: cleanOptions,
        correctOptionId: correctId,
      },
    };
    if (questionImageUrl) qObj.config.imageUrl = questionImageUrl;
    return { question: qObj, warnings };
  }

  return { question: null, warnings };
}

/**
 * Parse a .docx exam binary buffer into a structured exam draft object compatible with Exam Builder.
 * @param {ArrayBuffer | Uint8Array} arrayBuffer
 * @param {{ fileName?: string, imageEncoder?: (bytes: Uint8Array, mime: string, path: string) => Promise<string> }} [options]
 */
export async function parseDocxExamBuffer(arrayBuffer, options = {}) {
  const zipEntries = await readZipEntries(arrayBuffer);
  const docBytes = zipEntries.get('word/document.xml');
  if (!docBytes) {
    throw new Error('Không tìm thấy nội dung word/document.xml bên trong tệp .docx.');
  }

  const relsMap = new Map();
  const relsBytes = zipEntries.get('word/_rels/document.xml.rels');
  if (relsBytes) {
    const relsTree = parseXmlTree(textDecoder.decode(relsBytes));
    for (const rel of findDescendants(relsTree, 'Relationship')) {
      const id = rel.attrs.Id;
      let target = rel.attrs.Target || '';
      if (target) {
        target = target.replace(/^(?:\.\.\/|\/)+/, '');
        if (!target.startsWith('word/')) target = `word/${target}`;
      }
      if (id && target) relsMap.set(id, target);
    }
  }

  const imageEncoder = options.imageEncoder || defaultImageEncoder;
  const imageCache = new Map();

  const docTree = parseXmlTree(textDecoder.decode(docBytes));
  const bodyNode = findDescendants(docTree, 'body')[0] || docTree;

  // Extract sequential blocks (paragraphs and tables)
  const docSequence = [];
  for (const ch of bodyNode.children || []) {
    if (ch.localName === 'p') {
      const lines = await extractLinesFromContainer(ch, relsMap, zipEntries, imageCache, imageEncoder);
      for (const ln of lines) {
        docSequence.push({ kind: 'line', line: ln });
      }
    } else if (ch.localName === 'tbl') {
      const rows = [];
      for (const tr of findDescendants(ch, 'tr')) {
        const rowCells = [];
        for (const tc of (tr.children || []).filter((n) => n.localName === 'tc')) {
          const cellLines = await extractLinesFromContainer(tc, relsMap, zipEntries, imageCache, imageEncoder);
          rowCells.push({ lines: cellLines });
        }
        if (rowCells.length > 0) rows.push(rowCells);
      }
      if (rows.length > 0) {
        docSequence.push({ kind: 'table', rows });
      }
    }
  }

  // Separate metadata lines, question blocks, and bottom Answer Key section
  const meta = {
    title: '',
    code: '',
    subject: 'Tin học Tiểu học',
    durationMinutes: 15,
    description: '',
    defaultPoints: 1,
  };

  const globalKeyMap = new Map();
  const questionBlocks = [];
  let curBlock = null;
  let inGlobalAnswerKey = false;
  const preambleLines = [];

  for (const entry of docSequence) {
    if (entry.kind === 'line') {
      const txt = entry.line.text.trim();
      if (!inGlobalAnswerKey && /^(?:bảng\s*đáp\s*án|đáp\s*án(?:\s*đề\s*thi|\s*tham\s*khảo)?)\s*[:\-]?$/i.test(txt)) {
        inGlobalAnswerKey = true;
        continue;
      }
      if (inGlobalAnswerKey) {
        const map = parseAnswerKeyMapFromLines([entry.line]);
        for (const [k, v] of map.entries()) globalKeyMap.set(k, v);
        continue;
      }

      const qHead = isQuestionHeaderLine(txt, { allowBareNumber: curBlock === null || preambleLines.length > 0 });
      const explicitQHead = /^(?:câu(?:\s*hỏi)?|bài)\s*\d+/i.test(txt);
      if (explicitQHead || (qHead && curBlock === null)) {
        curBlock = {
          displayNum: qHead.num,
          headerRest: qHead.rest,
          headerImages: [...entry.line.images],
          items: [],
        };
        questionBlocks.push(curBlock);
        continue;
      }

      // Allow bare `2. ...` only if previous block already finished options or does not look like a matching left item
      if (qHead && curBlock !== null) {
        const isInMatching = curBlock.items.some(
          (it) => it.kind === 'line' && /cột\s*(?:a|trái)|\[(?:ghép\s*nối|nối)\]/i.test(it.line.text)
        ) || /\[(?:ghép\s*nối|nối)\]/i.test(curBlock.headerRest);

        if (!isInMatching) {
          curBlock = {
            displayNum: qHead.num,
            headerRest: qHead.rest,
            headerImages: [...entry.line.images],
            items: [],
          };
          questionBlocks.push(curBlock);
          continue;
        }
      }

      if (curBlock === null) {
        preambleLines.push(txt);
      } else {
        curBlock.items.push(entry);
      }
    } else if (entry.kind === 'table') {
      if (inGlobalAnswerKey || isAnswerKeyTableRows(entry.rows)) {
        const tMap = parseAnswerKeyTableRows(entry.rows);
        for (const [k, v] of tMap.entries()) globalKeyMap.set(k, v);
      } else if (curBlock !== null) {
        curBlock.items.push(entry);
      }
    }
  }

  for (const pTxt of preambleLines) {
    let m;
    if ((m = pTxt.match(/^(?:tiêu\s*đề|tên\s*đề|đề\s*thi|bài\s*thi)\s*[:\-]\s*(.+)$/i))) {
      meta.title = m[1].trim();
    } else if ((m = pTxt.match(/^mã\s*đề\s*[:\-]\s*(.+)$/i))) {
      meta.code = m[1].trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
    } else if ((m = pTxt.match(/^môn(?:\s*học)?\s*[:\-]\s*(.+)$/i))) {
      meta.subject = m[1].trim();
    } else if ((m = pTxt.match(/^thời\s*gian(?:\s*làm\s*bài)?\s*[:\-]\s*(\d+)/i))) {
      meta.durationMinutes = Math.min(360, Math.max(0, Number.parseInt(m[1], 10)));
    } else if ((m = pTxt.match(/^mô\s*tả\s*[:\-]\s*(.+)$/i))) {
      meta.description = m[1].trim();
    } else if (!meta.title && pTxt.length >= 6 && !/^(?:trường\s|ubnd|phòng\s*gd)/i.test(pTxt)) {
      meta.title = pTxt;
    }
  }

  if (!meta.title) {
    meta.title = String(options.fileName || 'Đề thi tải lên từ Word')
      .replace(/\.docx$/i, '')
      .replace(/[_-]+/g, ' ')
      .trim();
  }

  const questions = [];
  const warnings = [];
  for (const block of questionBlocks) {
    const parsed = parseQuestionBlock(block, globalKeyMap, meta.defaultPoints);
    if (parsed.question) {
      questions.push(parsed.question);
    }
    warnings.push(...parsed.warnings);
  }

  if (questions.length === 0) {
    throw new Error(
      'Không tìm thấy câu hỏi nào trong file .docx. Hãy đánh dấu mỗi câu bắt đầu bằng "Câu 1:", "Câu 2:"...'
    );
  }

  let imageCount = 0;
  questions.forEach((q) => {
    if (q.imageUrl) imageCount += 1;
    (q.config?.options || []).forEach((o) => {
      if (o.imageUrl) imageCount += 1;
    });
    (q.config?.leftItems || []).forEach((l) => {
      if (l.imageUrl) imageCount += 1;
    });
    (q.config?.rightItems || []).forEach((r) => {
      if (r.imageUrl) imageCount += 1;
    });
  });

  return {
    meta,
    questions,
    warnings,
    stats: {
      totalQuestions: questions.length,
      singleChoiceCount: questions.filter((q) => q.type === 'single_choice').length,
      trueFalseCount: questions.filter((q) => q.type === 'true_false').length,
      matchingCount: questions.filter((q) => q.type === 'matching').length,
      imageCount,
    },
  };
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wParagraph(text, { bold = false, sizeHalfPts = 24 } = {}) {
  const rPr = bold ? `<w:rPr><w:b/><w:sz w:val="${sizeHalfPts}"/></w:rPr>` : `<w:rPr><w:sz w:val="${sizeHalfPts}"/></w:rPr>`;
  return `<w:p><w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

/**
 * Generate a ready-to-edit valid sample .docx file bytes covering all 3 question types.
 * @returns {Uint8Array}
 */
export function buildSampleDocxBytes() {
  const sampleLines = [
    { text: 'Tiêu đề: Kiểm tra Tin học Tiểu học (Mẫu Word)', bold: true, sizeHalfPts: 28 },
    { text: 'Mã đề: TINMAU01', bold: false },
    { text: 'Môn học: Tin học Tiểu học', bold: false },
    { text: 'Thời gian: 15 phút', bold: false },
    { text: '', bold: false },
    { text: 'Câu 1: (1 điểm) Thiết bị nào dùng để điều khiển con trỏ trên màn hình máy tính?', bold: true },
    { text: 'A. Loa máy tính' },
    { text: '*B. Chuột máy tính' },
    { text: 'C. Máy in' },
    { text: 'D. Bàn phím' },
    { text: '', bold: false },
    { text: 'Câu 2: (1 điểm) Phím nào dùng để xuống dòng khi soạn thảo văn bản?', bold: true },
    { text: 'A. Phím Enter' },
    { text: 'B. Phím Space' },
    { text: 'C. Phím Esc' },
    { text: 'D. Phím Shift' },
    { text: 'Đáp án: A' },
    { text: '', bold: false },
    { text: 'Câu 3: [Đúng/Sai] (1 điểm) Thao tác tắt máy tính đúng là chọn Start -> Power -> Shut down.', bold: true },
    { text: 'Đáp án: Đúng' },
    { text: '', bold: false },
    { text: 'Câu 4: [Đúng/Sai] (1 điểm) Em nên vừa ăn uống vừa sử dụng bàn phím máy tính.', bold: true },
    { text: 'Đáp án: S' },
    { text: '', bold: false },
    { text: 'Câu 5: [Ghép nối] (2 điểm) Ghép mỗi thiết bị ở Cột A với nhóm chức năng đúng ở Cột B:', bold: true },
    { text: 'Cột A' },
    { text: '1. Chuột máy tính' },
    { text: '2. Bàn phím' },
    { text: '3. Màn hình máy tính' },
    { text: 'Cột B' },
    { text: 'A. Thiết bị đưa thông tin vào' },
    { text: 'B. Thiết bị đưa thông tin ra' },
    { text: 'Đáp án: 1-A, 2-A, 3-B' },
  ];

  const bodyXml = sampleLines.map((l) => wParagraph(l.text, l)).join('');
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body>${bodyXml}<w:sectPr/></w:body></w:document>`;

  const contentTypesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '</Types>';

  const relsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '</Relationships>';

  return buildStoredZipBytes([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: relsXml },
    { name: 'word/document.xml', data: documentXml },
  ]);
}
