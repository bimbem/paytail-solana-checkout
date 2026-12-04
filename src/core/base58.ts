const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_MAP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE58_ALPHABET.length; i += 1) {
  BASE58_MAP[BASE58_ALPHABET.charCodeAt(i)] = i;
}

export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) {
    zeros += 1;
  }

  const encoded: number[] = [];
  let startAt = zeros;
  while (startAt < bytes.length) {
    let carry = bytes[startAt]!;
    for (let i = 0; i < encoded.length; i += 1) {
      carry += encoded[i]! << 8;
      encoded[i] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      encoded.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
    startAt += 1;
  }

  let out = '1'.repeat(zeros);
  for (let i = encoded.length - 1; i >= 0; i -= 1) {
    out += BASE58_ALPHABET[encoded[i]!];
  }
  return out;
}

export function decodeBase58(input: string): Uint8Array {
  if (typeof input !== 'string' || input.length === 0) {
    throw new Error('Base58 string cannot be empty');
  }
  let zeros = 0;
  while (zeros < input.length && input[zeros] === '1') {
    zeros += 1;
  }

  const size = Math.ceil((input.length * 733) / 1000) + 1;
  const b256 = new Uint8Array(size);
  let length = 0;

  for (let i = zeros; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 128 || BASE58_MAP[code] === -1) {
      throw new Error(`Invalid Base58 character "${input[i]}"`);
    }
    let carry = BASE58_MAP[code]!;
    let j = 0;
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k -= 1, j += 1) {
      carry += 58 * b256[k]!;
      b256[k] = carry % 256;
      carry = Math.floor(carry / 256);
    }
    length = j;
  }

  let it = size - length;
  while (it < size && b256[it] === 0) {
    it += 1;
  }

  const out = new Uint8Array(zeros + (size - it));
  out.set(b256.subarray(it), zeros);
  return out;
}

export function isValidSolanaAddress(address: string): boolean {
  if (typeof address !== 'string' || address.length < 32 || address.length > 44) {
    return false;
  }
  try {
    const bytes = decodeBase58(address);
    return bytes.length === 32;
  } catch {
    return false;
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function generateRandomSolanaPubkey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return encodeBase58(bytes);
}
