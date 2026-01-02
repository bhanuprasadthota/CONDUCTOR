const fs = require('fs');
const path = 'app/main/tools.ts';
const s = fs.readFileSync(path,'utf8');
const lines = s.split('\n');
const startLine = 557; // function start
const seg = lines.slice(startLine-1).join('\n');
let out = '';
let i=0;
while(i<seg.length){ const ch = seg[i];
  if(ch==='\''){ out+=ch; i++; while(i<seg.length && seg[i]!=="\'") { if(seg[i]==='\\'){ out+=seg[i]+seg[i+1]; i+=2; continue; } i++; } if(i<seg.length){ out+=seg[i]; i++; } continue; }
  if(ch==='\"'){ out+=ch; i++; while(i<seg.length && seg[i]!=="\"") { if(seg[i]==='\\'){ out+=seg[i]+seg[i+1]; i+=2; continue; } i++; } if(i<seg.length){ out+=seg[i]; i++; } continue; }
  if(ch==='`'){ out+=ch; i++; while(i<seg.length && seg[i]!=="`") { if(seg[i]==='\\'){ out+=seg[i]+seg[i+1]; i+=2; continue; } i++; } if(i<seg.length){ out+=seg[i]; i++; } continue; }
  if(ch==='/'){ if(seg[i+1]=='/'){ out+="\n"; i+=2; while(i<seg.length && seg[i]!=='\n') i++; continue;} if(seg[i+1]=='*'){ i+=2; while(i<seg.length && !(seg[i]=='*' && seg[i+1]=='/')) i++; i+=2; continue;} }
  out+=ch; i++; }

const outLines = out.split('\n');
const stack=[];
for(let ln=0; ln<outLines.length; ln++){
  const line = outLines[ln];
  for(let c=0;c<line.length;c++){
    const ch = line[c];
    if(ch==='{') stack.push({line: startLine+ln, col: c+1});
    else if(ch==='}'){
      if(stack.length===0) console.log('unmatched closing at', startLine+ln, c+1);
      else stack.pop();
    }
  }
}
if(stack.length) console.log('unmatched opens in segment:', stack);
else console.log('segment braces matched');
