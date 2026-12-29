/**
 * Records what JSON.parse says about broken text, for agent/js.
 *
 *   node loop/scripts/record-syntax.mts [count] > agent/js/testdata/syntax.jsonl
 */
const SEEDS = [
  '{"a":1,"b":[1,2,{"c":"x\\n\\u4f60"}],"d":null,"e":true}', '[1,-2.5e+3,"你好😀",false]',
  '{"error":{"message":"bad\\\\"}}\n', 'abc', '{"a":\r\n"\\ud83d\\ude00"}', 'undefined', 'NaN',
  '[object Object]', '<!DOCTYPE html><html><body>x</body></html>', 'null', 'true',
];
const PIECES = Array.from('"\'{}[],:\\u01-.eE \n\r\tx你😀é\u0001tnf+');
let state = 7;
const random = (max: number) => {
  state = (state + 0x6d_2b_79_f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4_294_967_296) * max);
};
const seen = new Set<string>();
for (const text of ['undefined', 'NaN', 'Infinity', '[object Object]', '']) seen.add(text);
while (seen.size < Number(process.argv[2] ?? 600)) {
  const text = Array.from(SEEDS[random(SEEDS.length)]);
  for (let edits = 1 + random(3); edits > 0; edits--) {
    const at = random(text.length + 1);
    const piece = PIECES[random(PIECES.length)];
    const kind = random(10);
    if (kind < 3) text.splice(at, 1);
    else if (kind < 7) text.splice(at, 0, piece);
    else if (kind < 9) text[at] = piece;
    else text.length = at;
  }
  seen.add(text.join(''));
}
for (const text of seen) {
  let message = null;
  try {
    JSON.parse(text);
  } catch (error) {
    message = (error as Error).message;
  }
  console.log(JSON.stringify([text, message]));
}
