"""Checks `printable` of the second implementation (audit_effects_ref.py, which revert_ref.py, revert_write_ref.py and announce_ref.py take it from) against the table of
docs/revert.md, "The characters that `printable` writes": for every code point from 0 to 0x10FFFF, it is written \\u{hex} (lower case, no leading zeros) or it is left as it is,
a lone surrogate too. The same table is in test/printable.test.mjs, which runs this file when python3 is there and compares the ranges that `--ranges` prints with its own.
Usage: check_printable.py [--ranges]      (--ranges prints the table as JSON and nothing else; no argument checks every code point and exits 1 on the first 20 that differ)"""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import audit_effects_ref as effects

# The table of the page: the first and the last code point of each range, 102 code points in 11 ranges, written from the page.
TABLE = [(0x0000, 0x001f), (0x007f, 0x009f), (0x00ad, 0x00ad), (0x061c, 0x061c), (0x180e, 0x180e), (0x200b, 0x200f), (0x2028, 0x202e), (0x2060, 0x206f), (0xfeff, 0xfeff), (0xfff9, 0xfffb),
         (0xfffe, 0xffff)]
LAST = 0x10ffff


def listed(code): return any(low <= code <= high for low, high in TABLE)


def main(argv):
    if argv == ['--ranges']:
        print(json.dumps([list(r) for r in TABLE]))
        return 0
    if argv: sys.stderr.write('usage: check_printable.py [--ranges]\n'); return 2
    wrong, written = [], 0
    for code in range(LAST + 1):
        character = chr(code)   # a surrogate is a text of one lone surrogate
        got = effects.printable(character)
        want = '\\u{%x}' % code if listed(code) else character
        if got != want: wrong.append('U+%04X: %r and not %r' % (code, got, want))
        if got != character: written += 1
    # a code point inside a text is written where it stands, and a text with every one of them is the text with each of them written
    everything = ''.join(chr(code) for code in range(LAST + 1))
    if effects.printable(everything) != ''.join('\\u{%x}' % code if listed(code) else chr(code) for code in range(LAST + 1)): wrong.append('the text of every code point')
    if wrong:
        sys.stdout.write('\n'.join(wrong[:20]) + '\n%d differ\n' % len(wrong))
        return 1
    sys.stdout.write('printable: %d code points, %d written, 0 differ\n' % (LAST + 1, written))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
