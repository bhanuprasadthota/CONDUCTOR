const fs = require('fs');
const s = fs.readFileSync('app/main/tools.ts','utf8');
// strip strings and comments (approx)
let out = '', i = 0;
while (i < s.length) {
  const ch = s[i];
  if (ch === "'") { out += ch; i++; while (i < s.length && s[i] !== "'") { if (s[i] === '\\') { i += 2; continue; } i++; } if (i < s.length) { i++; } continue; }
  if (ch === '"') { out += ch; i++; while (i < s.length && s[i] !== '"') { if (s[i] === '\\') { i += 2; continue; } i++; } if (i < s.length) { i++; } continue; }
  if (ch === '`') { out += ch; i++; while (i < s.length && s[i] !== '`') { if (s[i] === '\\') { i += 2; continue; } i++; } if (i < s.length) { i++; } continue; }
  if (ch === '/') {
    if (s[i+1] === '/') { out += '\n'; i += 2; while (i < s.length && s[i] !== '\n') i++; continue; }
    if (s[i+1] === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i+1] === '/')) i++; i += 2; continue; }
  }
  out += ch; i++;
}
const text = out;
const lines = text.split('\n');
const tries = [];
for (let li = 0; li < lines.length; li++) {
  if (/\btry\s*\{/.test(lines[li])) tries.push(li+1);
}
console.log('try lines (cleaned):', tries.join(','));
const target = 687; // reported earlier
const start = Math.max(1, target-10);
const end = Math.min(lines.length, target+40);
for (let l = start; l <= end; l++) {
  console.log((l+" ").padEnd(4), lines[l-1]);
}
// find matching '}' for first try at/after target
let pos = text.indexOf('try', Math.max(0, text.indexOf('\n',0)));
// find the try occurrence nearest to target
let acc = 0; let tryIdx = -1; let charCount=0; for (let li=0; li<lines.length; li++){ charCount += lines[li].length+1; if(li+1>=target && tryIdx===-1){ // find try before this
    tryIdx = text.lastIndexOf('try', charCount-lines[li].length-1); break; } }
console.log('approx char pos of try before target:', tryIdx);
