const fs=require('fs');const ts=require('typescript');const src=fs.readFileSync('app/main/tools.ts','utf8');const sf=ts.createSourceFile('tools.ts',src,ts.ScriptTarget.ESNext,true);const tries=[];function walk(node){ if(node.kind===ts.SyntaxKind.TryStatement){ const start=sf.getLineAndCharacterOfPosition(node.getStart()); const endBlockEnd = node.tryBlock.end; // position after block
 let p=endBlockEnd; while(p<src.length && /\s/.test(src[p])) p++; const next = src.slice(p,p+10); tries.push({start: start.line+1, endLine: sf.getLineAndCharacterOfPosition(node.end).line+1, nextSnippet: next}); }
 ts.forEachChild(node, walk);
}
walk(sf);
for(const t of tries) console.log(t);
