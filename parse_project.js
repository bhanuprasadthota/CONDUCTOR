const fs = require('fs');
const parser = require('@babel/parser');
const code = fs.readFileSync('app/renderer/main.tsx','utf8');
try {
  parser.parse(code, { sourceType: 'module', plugins: ['typescript','jsx'] });
  console.log('PARSE_OK');
} catch (e) {
  console.error('PARSE_ERROR', e.message);
  if (e.loc) console.error('LOC', JSON.stringify(e.loc));
  process.exit(1);
}
