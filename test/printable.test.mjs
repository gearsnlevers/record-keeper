// `printable` and `span` (docs/revert.md, "The characters that `printable` writes"): the one function of the kit that writes the code points that can hide a line, a command or the end of a
// name as \u{hex}, and the one function that puts a text of a repository into a code span. The tests state, for EVERY code point from U+0000 to U+10FFFF, whether it is written; the same
// table is in reference/check_printable.py, which checks the second implementation (reference/audit_effects_ref.py) the same way and is run from here when python3 is there.
// Nothing here reads or writes outside the folders the tests make, and nothing reaches the network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as library from '../record-keeper.mjs';
import * as updater from '../updater.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const { printable, safe, span } = updater;

/** The table of the page: the first and the last code point of each range that `printable` writes as \u{hex}. 102 code points in 11 ranges. */
const TABLE = [
  [0x0000, 0x001f], [0x007f, 0x009f], [0x00ad, 0x00ad], [0x061c, 0x061c], [0x180e, 0x180e], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0xfeff, 0xfeff], [0xfff9, 0xfffb],
  [0xfffe, 0xffff],
];
/** The 20 that the `printable` of the library did not write until 2026-12-25 and the one of the updater did: the soft hyphen, U+180E, U+200B to U+200D, U+2060 to U+2065, U+206A to U+206F, U+FFF9 to U+FFFB. */
const TWENTY = [[0x00ad, 0x00ad], [0x180e, 0x180e], [0x200b, 0x200d], [0x2060, 0x2065], [0x206a, 0x206f], [0xfff9, 0xfffb]];
/** What the `printable` of the library wrote until then (82 code points), written again from its code: the controls, U+061C, the two marks, the separators and the controls of direction, the isolates, the byte order mark and the last two code points. */
const EARLIER_LIBRARY = [[0x0000, 0x001f], [0x007f, 0x009f], [0x061c, 0x061c], [0x200e, 0x200f], [0x2028, 0x202e], [0x2066, 0x2069], [0xfeff, 0xfeff], [0xfffe, 0xffff]];
const LAST = 0x10ffff;

const inRanges = (code, ranges) => ranges.some(([from, to]) => code >= from && code <= to);
const sizeOf = (ranges) => ranges.reduce((sum, [from, to]) => sum + to - from + 1, 0);
const escaped = (code) => `\\u{${code.toString(16)}}`;
const named = (code) => `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;

describe('the table of the code points that printable writes', () => {
  test('is 102 code points in 11 ranges: what the library wrote until 2026-12-25 (82) and the 20 that it did not, and nothing else', () => {
    assert.equal(TABLE.length, 11);
    assert.equal(sizeOf(TABLE), 102);
    assert.equal(sizeOf(EARLIER_LIBRARY), 82);
    assert.equal(sizeOf(TWENTY), 20);
    const wrong = [];
    for (let code = 0; code <= LAST; code++) {
      const earlier = inRanges(code, EARLIER_LIBRARY);
      const twenty = inRanges(code, TWENTY);
      if ((earlier && twenty) || inRanges(code, TABLE) !== (earlier || twenty)) wrong.push(named(code));
    }
    assert.deepEqual(wrong.slice(0, 20), []);
  });

  // The function is reached under two names, `updater.printable` and `library.printable` (record-keeper.mjs exports it again), and each of the two is judged for every code point:
  // a copy that the library kept, or one that was written again, is found here even when the identity below holds.
  for (const [owner, printable] of [['updater', updater.printable], ['library', library.printable]]) {
    test(`is what printable does, for every code point from U+0000 to U+10FFFF: written as \\u{hex} or left as it is (${owner})`, () => {
      const wrong = [];
      let written = 0;
      for (let code = 0; code <= LAST; code++) {
        const character = String.fromCodePoint(code); // for a surrogate: a text of one lone surrogate
        const got = printable(character);
        const want = inRanges(code, TABLE) ? escaped(code) : character;
        if (got !== want) wrong.push(`${named(code)}: ${JSON.stringify(got)} and not ${JSON.stringify(want)}`);
        if (got !== character) written++;
      }
      assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} code points are not as the table says`);
      assert.equal(written, 102);
    });

    test(`holds at both ends of each range, inside a text, and not beside it (${owner})`, () => {
      for (const [from, to] of TABLE) {
        for (const code of new Set([from, to])) {
          const character = String.fromCodePoint(code);
          assert.equal(printable(`${character}ab`), `${escaped(code)}ab`, named(code));
          assert.equal(printable(`a${character}b`), `a${escaped(code)}b`, named(code));
          assert.equal(printable(`ab${character}`), `ab${escaped(code)}`, named(code));
          assert.equal(printable(`${character}${character}`), `${escaped(code)}${escaped(code)}`, named(code));
        }
        for (const code of [from - 1, to + 1]) {
          if (code < 0 || code > LAST || inRanges(code, TABLE)) continue;
          assert.equal(printable(`a${String.fromCodePoint(code)}b`), `a${String.fromCodePoint(code)}b`, `${named(code)} is next to a range and is not written`);
        }
      }
    });

    test(`writes a name of each group of the 20, and the ones that the library wrote before, in the words of the page (${owner})`, () => {
      const cases = [
        ['soft\u00adhyphen', 'soft\\u{ad}hyphen'],
        ['mongolian\u180evowel', 'mongolian\\u{180e}vowel'],
        ['zero\u200bwidth\u200cnon\u200djoiner', 'zero\\u{200b}width\\u{200c}non\\u{200d}joiner'],
        ['word\u2060joiner\u2061\u2062\u2063\u2064\u2065', 'word\\u{2060}joiner\\u{2061}\\u{2062}\\u{2063}\\u{2064}\\u{2065}'],
        ['deprecated\u206a\u206b\u206c\u206d\u206e\u206f', 'deprecated\\u{206a}\\u{206b}\\u{206c}\\u{206d}\\u{206e}\\u{206f}'],
        ['annotation\ufff9\ufffa\ufffb', 'annotation\\u{fff9}\\u{fffa}\\u{fffb}'],
        ['a\u202eb\u2066c\u200fd\u061ce\ufeff', 'a\\u{202e}b\\u{2066}c\\u{200f}d\\u{61c}e\\u{feff}'],
        ['a\nb\rc\td\u0000e\u007ff\u0085g\u2028h\u2029i\ufffej\uffff', 'a\\u{a}b\\u{d}c\\u{9}d\\u{0}e\\u{7f}f\\u{85}g\\u{2028}h\\u{2029}i\\u{fffe}j\\u{ffff}'],
      ];
      for (const [text, want] of cases) assert.equal(printable(text), want);
    });

    test(`leaves the rest as it is: ASCII punctuation (a backtick and an @ too), letters, a space, a no-break space, emoji, a backslash and the escapes that a person typed (${owner})`, () => {
      for (const text of ['plain text, 123', ' !"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~', 'caf\u00e9 \u00fcn\u00ef', '\u{1f600}', '\\u{ad}', '\\u{200b}', 'a\u00a0b', 'a\u2010b\u2011c\u2012d']) {
        assert.equal(printable(text), text);
      }
    });
  }
});

describe('what printable takes', () => {
  test('is String(text): a number, null, undefined, an array, a sparse array and an object are the words that String gives, and the code points of those words are written', () => {
    assert.equal(printable(null), 'null');
    assert.equal(printable(undefined), 'undefined');
    assert.equal(printable(12), '12');
    assert.equal(printable(['a\u200b', 'b']), 'a\\u{200b},b');
    assert.equal(printable(new Array(3)), ',,');
    assert.equal(printable([, 'a\u200bb']), ',a\\u{200b}b');
    assert.equal(printable({ toString: () => 'x\u2060y' }), 'x\\u{2060}y');
    assert.equal(printable(Symbol('s\u00ad')), 'Symbol(s\\u{ad})');
  });

  test('throws what String throws: a getter that throws, and a proxy that was revoked', () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    assert.throws(() => printable(proxy), TypeError);
    assert.throws(() => printable({ toString() { throw new RangeError('no'); } }), RangeError);
    assert.throws(() => span(proxy), TypeError);
  });

  test('keeps a lone surrogate as one element and a pair as one code point', () => {
    assert.equal(printable('\ud800'), '\ud800');
    assert.equal(printable('\udc00'), '\udc00');
    assert.equal(printable('a\ud800b\u200b'), 'a\ud800b\\u{200b}');
    assert.equal(printable('\udc00\ud800'), '\udc00\ud800');
    assert.equal(printable('\ud83d\ude00'), '\ud83d\ude00');
    assert.equal(printable('\ud83d\u200b\ude00'), '\ud83d\\u{200b}\ude00', 'two halves with a code point between them are two lone surrogates');
    assert.equal(Array.from('a\ud800b').length, 3);
  });
});

describe('safe and span', () => {
  test('write a backtick as \\u{60} and an @ as \\u{40} after printable, and span puts ONE code span around the text', () => {
    assert.equal(safe('a`b@c'), 'a\\u{60}b\\u{40}c');
    assert.equal(span('a`b@c'), '`a\\u{60}b\\u{40}c`');
    assert.equal(span(''), '``');
    assert.equal(span('x\u200b\u2060\u00ady'), '`x\\u{200b}\\u{2060}\\u{ad}y`');
    assert.equal(span('@octocat #12 `x`.txt'), '`\\u{40}octocat #12 \\u{60}x\\u{60}.txt`');
    assert.equal(span(null), '`null`');
    assert.equal(span('\\u{60}'), '`\\u{60}`', 'a backslash is not written in another way: the escape that a person typed stays as it is');
  });

  test('has, for every code point, one backtick at each end, no other backtick, no @ and no code point that printable writes', () => {
    const raw = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb\ufffe\uffff]/u;
    const wrong = [];
    for (let code = 0; code <= LAST; code++) {
      const text = span(String.fromCodePoint(code));
      const inner = text.slice(1, -1);
      if (!text.startsWith('`') || !text.endsWith('`') || inner.includes('`') || inner.includes('@') || raw.test(text)) wrong.push(named(code));
    }
    assert.deepEqual(wrong.slice(0, 20), []);
  });
});

describe('one function and one list for the whole kit', () => {
  const programs = fs.readdirSync(root).filter((name) => name.endsWith('.mjs')).sort();
  const sources = Object.fromEntries(programs.map((name) => [name, fs.readFileSync(path.join(root, name), 'utf8')]));
  const DEFINITION = /^[ \t]*(?:export[ \t]+)?(?:const|let|var|function)[ \t]+(printable|safe|span|hides|HIDING|revertSafe|revertSpan)\b/gm;
  const importsOf = (program, from) => [...sources[program].matchAll(/^import \{([^}]*)\} from '\.\/([a-z-]+\.mjs)';$/gm)].filter((found) => found[2] === from).flatMap((found) => found[1].split(',').map((item) => item.trim()).filter(Boolean));

  test('are defined in updater.mjs and nowhere else: no program has a copy of printable, of the list, of safe or of span', () => {
    const definitions = programs.flatMap((name) => [...sources[name].matchAll(DEFINITION)].map((found) => `${name}: ${found[1]}`));
    assert.deepEqual(definitions.sort(), ['updater.mjs: HIDING', 'updater.mjs: hides', 'updater.mjs: printable', 'updater.mjs: safe', 'updater.mjs: span']);
  });

  test('are exported again by the library as printable only: the programs that import printable from record-keeper.mjs and the ones that import it from updater.mjs get the same function', () => {
    assert.equal(library.printable, updater.printable);
    for (const name of ['span', 'safe', 'revertSpan', 'revertSafe', 'hides', 'HIDING']) assert.equal(Object.hasOwn(library, name), false, name);
    assert.match(sources['record-keeper.mjs'], /^export \{ printable \};$/m);
  });

  test('are taken from updater.mjs by record-keeper.mjs and by revert.mjs, with no other import for it', () => {
    for (const program of ['record-keeper.mjs', 'revert.mjs']) {
      const names = importsOf(program, 'updater.mjs');
      assert.ok(names.includes('printable') && names.includes('span'), `${program} imports printable and span from updater.mjs`);
    }
    assert.deepEqual(['updater.mjs'].flatMap((program) => programs.flatMap((from) => importsOf(program, from))), [], 'updater.mjs imports no file of the kit');
  });

  test('are the only place that holds a code point of the 20: no other program writes a number of them', () => {
    for (const name of programs) {
      if (name === 'updater.mjs') continue;
      assert.doesNotMatch(sources[name], /0x200b|0x2060|0xfff9|0x180e|0x00ad|0xad\b/i, `${name} holds a number of the 20`);
    }
  });
});

describe('the second implementation, reference/check_printable.py', () => {
  const python = spawnSync('python3', ['--version']);
  const skip = python.status === 0 ? false : 'python3 is not available';
  const py = (args = []) => spawnSync('python3', ['-I', path.join(root, 'reference/check_printable.py'), ...args], { encoding: 'utf8' });

  test('holds the table of this file', { skip }, () => {
    const got = py(['--ranges']);
    assert.equal(got.status, 0, got.stderr);
    assert.deepEqual(JSON.parse(got.stdout), TABLE);
  });

  test('writes, for every code point from U+0000 to U+10FFFF, what the table says', { skip }, () => {
    const got = py();
    assert.equal(got.status, 0, got.stdout + got.stderr);
    assert.equal(got.stdout, 'printable: 1114112 code points, 102 written, 0 differ\n');
  });
});
