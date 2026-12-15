import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { MouseInputTap, MouseInputParser } from '../src/ui/mouse-input.js';

test('SGR wheel packets support fragments, multiple events, modifiers and adjacent typing', () => {
  const parser = new MouseInputParser();
  assert.deepEqual(parser.push('draft\u001b[<64;'), [{ type: 'text', text: 'draft' }]);
  const events = parser.push('8;9M\u001b[<81;8;9Mtail');
  assert.equal(events[0]!.type, 'wheel');
  if (events[0]!.type === 'wheel') assert.deepEqual(events[0]!.event, { direction: -1, x: 7, y: 8, shift: false, alt: false, ctrl: false });
  assert.equal(events[1]!.type, 'wheel');
  if (events[1]!.type === 'wheel') { assert.equal(events[1]!.event.direction, 1); assert.equal(events[1]!.event.ctrl, true); }
  assert.deepEqual(events[2], { type: 'text', text: 'tail' });
});

test('hover, left press, drag and release remain distinct from wheel and text events', () => {
  const parser = new MouseInputParser();
  const position = { x: 1, y: 2, shift: false, alt: false, ctrl: false };
  assert.deepEqual(parser.push('\u001b[<35;2;3M\u001b[<0;2;3M\u001b[<32;2;4M\u001b[<0;2;4m\u001b[<66;2;3M'), [
    { type: 'pointer', event: { ...position, phase: 'move' } },
    { type: 'pointer', event: { ...position, phase: 'down' } },
    { type: 'pointer', event: { ...position, y: 3, phase: 'drag' } },
    { type: 'pointer', event: { ...position, y: 3, phase: 'up' } },
  ]);
  parser.push('\u001b[<64;'); assert.equal(parser.flush(), '');
  assert.deepEqual(parser.push('ok'), [{ type: 'text', text: 'ok' }]);
  assert.deepEqual(parser.push('\u001b[A'), [{ type: 'text', text: '\u001b[A' }]);
});

test('bracketed pasted mouse-looking text remains literal, including split delimiters', () => {
  const parser = new MouseInputParser();
  const source = '\u001b[200~literal \u001b[<64;2;3M\ncode\u001b[201~';
  const pieces = [...source].flatMap(character => parser.push(character));
  assert.ok(pieces.every(piece => piece.type === 'text'));
  assert.equal(pieces.map(piece => piece.type === 'text' ? piece.text : '').join(''), source);
});

test('legacy X10 wheel reports are consumed without dropping adjacent text', () => {
  const parser = new MouseInputParser();
  const events = parser.push('\u001b[M' + String.fromCharCode(96, 40, 41) + 'after');
  assert.equal(events[0]!.type, 'wheel'); assert.deepEqual(events[1], { type: 'text', text: 'after' });
});

test('input tap removes delayed mouse fragments without replacing the original stream', async () => {
  const source = new PassThrough();
  const originalRead = source.read;
  const bridge = new MouseInputTap(source);
  source.setEncoding('utf8');
  const text: string[] = []; let wheels = 0;
  source.on('readable', () => { let chunk; while ((chunk = source.read()) !== null) text.push(String(chunk)); }); source.on('ohmycli:wheel', () => wheels++);
  source.write('abc\u001b[<64;');
  await new Promise(resolve => setTimeout(resolve, 70));
  source.write('4;8Mdef');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(text.join(''), 'abcdef'); assert.equal(wheels, 1);
  bridge.dispose(); assert.equal(source.read, originalRead); source.destroy();
});

test('mouse input capture does not take ownership of native raw mode or stream refs', () => {
  const source = new PassThrough();
  let rawChanges = 0; let refChanges = 0;
  Object.assign(source, { isTTY: true, setRawMode: () => { rawChanges++; }, ref: () => { refChanges++; }, unref: () => { refChanges++; } });
  const capture = new MouseInputTap(source);
  capture.dispose(); capture.dispose();
  assert.equal(rawChanges, 0); assert.equal(refChanges, 0); assert.equal(source.listenerCount('data'), 0);
  source.destroy();
});
