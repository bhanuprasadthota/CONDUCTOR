const fs=require('fs');const ts=require('typescript');const src=fs.readFileSync('app/main/tools.ts','utf8');const sf=ts.createSourceFile('tools.ts',src,ts.ScriptTarget.ESNext,true);
const tries=[];
function walk(node){ if(node.kind===ts.SyntaxKind.TryStatement){ const start=sf.getLineAndCharacterOfPosition(node.getStart()); const end=sf.getLineAndCharacterOfPosition(node.getEnd()); const hasCatch = !!node.catchClause; const hasFinally = !!node.finallyBlock; tries.push({start: start.line+1, startChar:start.character+1, end: end.line+1, hasCatch, hasFinally}); }
 ts.forEachChild(node, walk);
}
walk(sf);
console.log('found try statements:', tries.length);
tries.forEach(t=>console.log(t));
