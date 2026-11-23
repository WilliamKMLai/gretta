/**
 * Word story-stream control-character cleanup.
 *
 * Word represents inline pictures/OLE objects (`U+0001`), table cell/row marks
 * (`U+0007`), and field delimiters (`U+0013`–`U+0015`) as C0 control codes in
 * `Range.text`. A selection covering only an inline figure therefore reads back
 * as `"\u0001"` rather than `""`, which `String.prototype.trim()` does NOT
 * strip — making an image-only selection masquerade as non-empty garbage text.
 *
 * Ordinary whitespace (`\t` U+0009, `\n` U+000A, `\r` U+000D) is preserved.
 */

function isWordInlineControlCode(code: number): boolean {
  return code === 0x01 || code === 0x07 || (code >= 0x13 && code <= 0x15);
}

/** Strips Word inline-object and field control codes while preserving `\t`, `\n`, `\r`. */
export function stripWordControlChars(text: string): string {
  let hasControl = false;
  for (let i = 0; i < text.length; i += 1) {
    if (isWordInlineControlCode(text.charCodeAt(i))) {
      hasControl = true;
      break;
    }
  }
  if (!hasControl) return text;

  let cleaned = '';
  for (let i = 0; i < text.length; i += 1) {
    if (!isWordInlineControlCode(text.charCodeAt(i))) {
      cleaned += text.charAt(i);
    }
  }
  return cleaned;
}
