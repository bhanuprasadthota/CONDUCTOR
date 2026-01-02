const fs = require('fs');
const parser = require('@babel/parser');
const code = fs.readFileSync('app/renderer/main.tsx','utf8');
const lines = code.split('\n');
for (let i=1;i<=lines.length;i++){
  const part = lines.slice(0,i).join('\n');
  try{
    parser.parse(part,{sourceType:'module',plugins:['typescript','jsx']});
  }catch(e){
    console.error('FAILED_AT_LINE', i, 'message:', e.message);
    if(e.loc) console.error('LOC', e.loc);
    process.exit(0);
  }
}
console.log('PARSED_ALL');
