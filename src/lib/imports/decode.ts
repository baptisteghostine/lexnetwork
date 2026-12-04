// Bytes → text for the files people really have. An export from Excel on
// Windows is Windows-1252 ("José" arrives as "Jos�" when read as
// UTF-8); "Unicode text" from Excel and some Outlook exports are UTF-16.
// Reading every upload as UTF-8 mangled names without a word.

export type TextEncoding = "utf-8" | "utf-16le" | "utf-16be" | "windows-1252";

export type DecodedText = { text: string; encoding: TextEncoding };

function looksUtf16(bytes: Uint8Array): TextEncoding | null {
  // No byte-order mark: ASCII text in UTF-16 has a zero in every other
  // byte. Count them over the first kilobyte.
  const n = Math.min(bytes.length - (bytes.length % 2), 1024);
  if (n < 4) return null;
  let evenZeros = 0;
  let oddZeros = 0;
  for (let i = 0; i < n; i += 2) {
    if (bytes[i] === 0) evenZeros++;
    if (bytes[i + 1] === 0) oddZeros++;
  }
  const pairs = n / 2;
  if (oddZeros > pairs * 0.4 && evenZeros < pairs * 0.05) return "utf-16le";
  if (evenZeros > pairs * 0.4 && oddZeros < pairs * 0.05) return "utf-16be";
  return null;
}

export function decodeText(bytes: Uint8Array): DecodedText {
  let encoding: TextEncoding;
  let body = bytes;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    encoding = "utf-8";
    body = bytes.subarray(3);
  } else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = "utf-16le";
    body = bytes.subarray(2);
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = "utf-16be";
    body = bytes.subarray(2);
  } else {
    encoding = looksUtf16(bytes) ?? "utf-8";
  }

  if (encoding === "utf-8") {
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(body), encoding };
    } catch {
      // Not valid UTF-8: a single-byte Windows file. Windows-1252 maps
      // every byte, so this cannot fail — and is right for Western
      // European exports, which is what an "ANSI" CSV almost always is.
      return { text: new TextDecoder("windows-1252").decode(body), encoding: "windows-1252" };
    }
  }
  return { text: new TextDecoder(encoding).decode(body), encoding };
}
