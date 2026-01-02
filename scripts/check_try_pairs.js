const fs=require('fs');const s=fs.readFileSync('app/main/tools.ts','utf8');
// Remove strings and comments to simplify
let out='';let i=0;while(i<s.length){const ch=s[i];if(ch==='\'') {out+=ch;i++;while(i<s.length && s[i]!=='\'') {if(s[i]==='\\') {out+=s[i]+s[i+1];i+=2;continue;} i++;} if(i<s.length){out+=s[i];i++;}continue;} if(ch==='"'){out+=ch;i++;while(i<s.length && s[i]!=='"'){ if(s[i]==='\\'){out+=s[i]+s[i+1];i+=2;continue;} i++;} if(i<s.length){out+=s[i];i++;}continue;} if(ch==='`'){ out+=ch;i++; while(i<s.length && s[i]!=='`'){ if(s[i]==='\\'){out+=s[i]+s[i+1];i+=2;continue;} i++;} if(i<s.length){out+=s[i];i++;} continue;} if(ch==='/'){ if(s[i+1]=='/'){ // line comment
 out+="\n"; i+=2; while(i<s.length && s[i]!=='\n') i++; continue;} if(s[i+1]=='*'){ // block comment
 i+=2; while(i<s.length && !(s[i]=='*' && s[i+1]=='/')) i++; i+=2; continue;} }
 out+=ch; i++; }
// Now scan for try blocks and match with catch/finally using brace matching
const text=out;const tokens=[];const kw=/\btry\b/g; let m; while((m=kw.exec(text))){ tokens.push({pos:m.index}); }
function findCharPos(idx){const lines=text.slice(0,idx).split('\n');return {line:lines.length,col:lines[lines.length-1].length+1};}
for(const t of tokens){ // find next non-space char after 'try'
 let p=t.pos+3; while(p<text.length && /\s/.test(text[p])) p++; if(text[p]==='{'){ // find matching '}'
 let depth=0; let q=p; let found=false; for(;q<text.length;q++){ if(text[q]==='{') depth++; else if(text[q]==='}') { depth--; if(depth===0){ // look ahead for catch or finally
 let r=q+1; while(r<text.length && /\s/.test(text[r])) r++; if(text.slice(r,r+5)==='catch' || text.slice(r,r+7)==='finally') found=true; break; } } }
 if(!found){ console.log('try at',findCharPos(t.pos),'has no catch/finally after end of block'); }
 }
}
