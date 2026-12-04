// Pure ISO 18004 QR Code SVG Generator (Byte mode, ECC Level L, Versions 1..14).
// Zero external dependencies; works identically in Node 24 and Cloudflare Workers.

interface VersionSpec {
  version: number;
  ecPerBlock: number;
  group1Blocks: number;
  group1Data: number;
  group2Blocks: number;
  group2Data: number;
  alignmentCoords: number[];
}

const VERSION_SPECS: readonly VersionSpec[] = [
  { version: 1, ecPerBlock: 7, group1Blocks: 1, group1Data: 19, group2Blocks: 0, group2Data: 0, alignmentCoords: [] },
  { version: 2, ecPerBlock: 10, group1Blocks: 1, group1Data: 34, group2Blocks: 0, group2Data: 0, alignmentCoords: [6, 18] },
  { version: 3, ecPerBlock: 15, group1Blocks: 1, group1Data: 55, group2Blocks: 0, group2Data: 0, alignmentCoords: [6, 22] },
  { version: 4, ecPerBlock: 20, group1Blocks: 1, group1Data: 80, group2Blocks: 0, group2Data: 0, alignmentCoords: [6, 26] },
  { version: 5, ecPerBlock: 26, group1Blocks: 1, group1Data: 108, group2Blocks: 0, group2Data: 0, alignmentCoords: [6, 30] },
  { version: 6, ecPerBlock: 18, group1Blocks: 2, group1Data: 68, group2Blocks: 0, group2Data: 0, alignmentCoords: [6, 34] },
  { version: 7, ecPerBlock: 20, group1Blocks: 2, group1Data: 78, group2Blocks: 0, group2Data: 0, alignmentCoords: [6, 22, 38] },
  { version: 8, ecPerBlock: 24, group1Blocks: 2, group1Data: 97, group2Blocks: 0, group2Data: 0, alignmentCoords: [6, 24, 42] },
  { version: 9, ecPerBlock: 30, group1Blocks: 2, group1Data: 116, group2Blocks: 0, group2Data: 0, alignmentCoords: [6, 26, 46] },
  { version: 10, ecPerBlock: 18, group1Blocks: 2, group1Data: 68, group2Blocks: 2, group2Data: 69, alignmentCoords: [6, 28, 50] },
  { version: 11, ecPerBlock: 20, group1Blocks: 4, group1Data: 81, group2Blocks: 0, group2Data: 0, alignmentCoords: [6, 30, 54] },
  { version: 12, ecPerBlock: 24, group1Blocks: 2, group1Data: 92, group2Blocks: 2, group2Data: 93, alignmentCoords: [6, 32, 58] },
  { version: 13, ecPerBlock: 26, group1Blocks: 4, group1Data: 107, group2Blocks: 0, group2Data: 0, alignmentCoords: [6, 34, 62] },
  { version: 14, ecPerBlock: 30, group1Blocks: 3, group1Data: 115, group2Blocks: 1, group2Data: 116, alignmentCoords: [6, 26, 46, 66] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j += 1) {
      next[j] = (next[j]! ^ poly[j]!) & 0xff;
      next[j + 1] = (next[j + 1]! ^ gfMul(poly[j]!, factor)) & 0xff;
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i]! ^ res[0]!;
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j += 1) {
      res[j] = res[j]! ^ gfMul(gen[j + 1]!, factor);
    }
  }
  return res;
}

class BitBuffer {
  private readonly bits: number[] = [];

  pushBits(value: number, bitLength: number): void {
    for (let i = bitLength - 1; i >= 0; i -= 1) {
      this.bits.push((value >>> i) & 1);
    }
  }

  get length(): number {
    return this.bits.length;
  }

  toBytes(targetBytes: number): Uint8Array {
    const targetBits = targetBytes * 8;
    const terminator = Math.min(4, Math.max(0, targetBits - this.bits.length));
    this.pushBits(0, terminator);
    while (this.bits.length % 8 !== 0) {
      this.bits.push(0);
    }
    const out = new Uint8Array(targetBytes);
    let idx = 0;
    for (let i = 0; i < this.bits.length && idx < targetBytes; i += 8) {
      let byte = 0;
      for (let b = 0; b < 8; b += 1) {
        byte = (byte << 1) | (this.bits[i + b] ?? 0);
      }
      out[idx++] = byte;
    }
    const pads = [0xec, 0x11];
    let padIdx = 0;
    while (idx < targetBytes) {
      out[idx++] = pads[padIdx % 2]!;
      padIdx += 1;
    }
    return out;
  }
}

function chooseVersion(byteLength: number): VersionSpec {
  for (const spec of VERSION_SPECS) {
    const totalDataBytes = spec.group1Blocks * spec.group1Data + spec.group2Blocks * spec.group2Data;
    const countBits = spec.version <= 9 ? 8 : 16;
    const headerBits = 4 + countBits;
    const neededBytes = Math.ceil((headerBits + byteLength * 8) / 8);
    if (neededBytes <= totalDataBytes) {
      return spec;
    }
  }
  throw new Error(`QR payload (${byteLength} bytes) exceeds supported capacity (458 bytes)`);
}

function buildCodewords(payloadBytes: Uint8Array, spec: VersionSpec): number[] {
  const totalDataBytes = spec.group1Blocks * spec.group1Data + spec.group2Blocks * spec.group2Data;
  const countBits = spec.version <= 9 ? 8 : 16;
  const bb = new BitBuffer();
  bb.pushBits(0b0100, 4); // Byte mode
  bb.pushBits(payloadBytes.length, countBits);
  for (const byte of payloadBytes) {
    bb.pushBits(byte, 8);
  }
  const rawData = bb.toBytes(totalDataBytes);

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;

  for (let i = 0; i < spec.group1Blocks; i += 1) {
    const slice = rawData.subarray(offset, offset + spec.group1Data);
    offset += spec.group1Data;
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEc(slice, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.group2Blocks; i += 1) {
    const slice = rawData.subarray(offset, offset + spec.group2Data);
    offset += spec.group2Data;
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEc(slice, spec.ecPerBlock));
  }

  const interleaved: number[] = [];
  const maxDataLen = Math.max(spec.group1Data, spec.group2Data);
  for (let col = 0; col < maxDataLen; col += 1) {
    for (const block of dataBlocks) {
      if (col < block.length) {
        interleaved.push(block[col]!);
      }
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col += 1) {
    for (const ec of ecBlocks) {
      interleaved.push(ec[col]!);
    }
  }
  return interleaved;
}

function computeFormatBits(mask: number): number {
  // ECC Level L = 0b01
  const data = (0b01 << 3) | (mask & 0b111);
  let rem = data << 10;
  const gen = 0b10100110111;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= gen << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  const gen = 0b1111100100101;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= gen << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function maskCondition(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: return (row + col) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return col % 3 === 0;
    case 3: return (row + col) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default: return false;
  }
}

function evaluatePenalty(grid: Int8Array, size: number): number {
  let penalty = 0;
  // Rule 1: adjacent same-color modules in row/col
  for (let r = 0; r < size; r += 1) {
    let runColor = grid[r * size]!;
    let runLen = 1;
    for (let c = 1; c < size; c += 1) {
      const val = grid[r * size + c]!;
      if (val === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = val;
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = grid[c]!;
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      const val = grid[r * size + c]!;
      if (val === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = val;
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = grid[r * size + c]!;
      if (
        v === grid[r * size + c + 1] &&
        v === grid[(r + 1) * size + c] &&
        v === grid[(r + 1) * size + c + 1]
      ) {
        penalty += 3;
      }
    }
  }
  // Rule 4: dark module balance
  let darkCount = 0;
  for (let i = 0; i < grid.length; i += 1) {
    if (grid[i] === 1) darkCount += 1;
  }
  const pct = (darkCount * 100) / grid.length;
  penalty += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return penalty;
}

export interface QrMatrix {
  version: number;
  size: number;
  modules: Uint8Array;
}

export function encodeQrMatrix(text: string): QrMatrix {
  const payload = new TextEncoder().encode(text);
  const spec = chooseVersion(payload.length);
  const codewords = buildCodewords(payload, spec);
  const size = spec.version * 4 + 17;

  const base = new Int8Array(size * size).fill(-1);
  const isFunction = new Uint8Array(size * size);

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    base[r * size + c] = dark ? 1 : 0;
    isFunction[r * size + c] = 1;
  };

  const drawFinder = (top: number, left: number) => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const r = top + dy;
        const c = left + dx;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const inBorder = dx === -1 || dx === 7 || dy === -1 || dy === 7;
        const dark =
          !inBorder &&
          (dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
        setFunc(r, c, dark);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const coords = spec.alignmentCoords;
  for (const r of coords) {
    for (const c of coords) {
      if (isFunction[r * size + c]) continue;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const dark = Math.max(Math.abs(dx), Math.abs(dy)) !== 1;
          setFunc(r + dy, c + dx, dark);
        }
      }
    }
  }

  // Dark module
  setFunc(size - 8, 8, true);

  // Reserve format info cells
  for (let i = 0; i < 9; i += 1) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFunc(8, size - 1 - i, false);
    if (i < 7) {
      setFunc(size - 1 - i, 8, false);
    }
  }

  // Version info (versions >= 7)
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = i % 3;
      setFunc(size - 11 + b, a, dark);
      setFunc(a, size - 11 + b, dark);
    }
  }

  // Place data bits in zig-zag order
  const bitStream: number[] = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b -= 1) {
      bitStream.push((cw >>> b) & 1);
    }
  }

  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      const r = upward ? size - 1 - vert : vert;
      for (let step = 0; step < 2; step += 1) {
        const c = right - step;
        if (!isFunction[r * size + c]) {
          const bit = bitIdx < bitStream.length ? bitStream[bitIdx]! : 0;
          bitIdx += 1;
          base[r * size + c] = bit;
        }
      }
    }
    upward = !upward;
  }

  // Choose lowest penalty mask
  let bestGrid = new Int8Array(base);
  let bestScore = Number.POSITIVE_INFINITY;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = new Int8Array(base);
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!isFunction[r * size + c] && maskCondition(mask, r, c)) {
          candidate[r * size + c] ^= 1;
        }
      }
    }
    const fBits = computeFormatBits(mask);
    for (let i = 0; i <= 5; i += 1) {
      candidate[8 * size + i] = (fBits >>> (14 - i)) & 1;
    }
    candidate[8 * size + 7] = (fBits >>> 8) & 1;
    candidate[8 * size + 8] = (fBits >>> 7) & 1;
    candidate[7 * size + 8] = (fBits >>> 6) & 1;
    for (let i = 0; i <= 5; i += 1) {
      candidate[(5 - i) * size + 8] = (fBits >>> (5 - i)) & 1;
    }

    for (let i = 0; i < 8; i += 1) {
      candidate[8 * size + (size - 1 - i)] = (fBits >>> i) & 1;
    }
    for (let i = 0; i < 7; i += 1) {
      candidate[(size - 1 - i) * size + 8] = (fBits >>> (14 - i)) & 1;
    }

    const score = evaluatePenalty(candidate, size);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }

  const modules = new Uint8Array(size * size);
  for (let i = 0; i < bestGrid.length; i += 1) {
    modules[i] = bestGrid[i] === 1 ? 1 : 0;
  }
  return { version: spec.version, size, modules };
}

export function generateQrSvg(data: string, options?: { margin?: number; darkColor?: string; lightColor?: string }): string {
  const { size, modules } = encodeQrMatrix(data);
  const margin = options?.margin ?? 3;
  const darkColor = options?.darkColor ?? '#111827';
  const lightColor = options?.lightColor ?? '#FFFFFF';
  const viewSize = size + margin * 2;

  const paths: string[] = [];
  for (let r = 0; r < size; r += 1) {
    let runStart = -1;
    for (let c = 0; c <= size; c += 1) {
      const active = c < size && modules[r * size + c] === 1;
      if (active && runStart === -1) {
        runStart = c;
      } else if (!active && runStart !== -1) {
        const len = c - runStart;
        paths.push(`M${runStart + margin},${r + margin}h${len}v1h-${len}z`);
        runStart = -1;
      }
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" shape-rendering="crispEdges" role="img" aria-label="Solana Pay QR code">`,
    `<title>Solana Pay QR Code</title>`,
    `<rect width="${viewSize}" height="${viewSize}" rx="2" fill="${lightColor}"/>`,
    `<path d="${paths.join('')}" fill="${darkColor}"/>`,
    `</svg>`,
  ].join('');
}
