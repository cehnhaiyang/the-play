const fs = require('fs');
const L = fs.readFileSync('gemini/README.md', 'utf8').split('\n');
console.log(L.slice(79, 130).join('\n'));
console.log('==== 228..265 ====');
console.log(L.slice(228, 265).join('\n'));
