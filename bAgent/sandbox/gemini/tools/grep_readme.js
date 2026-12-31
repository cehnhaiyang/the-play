const fs = require('fs');
const s = fs.readFileSync('gemini/README.md', 'utf8');
const lines = s.split(/\r?\n/);
lines.forEach((ln, i) => {
  if (/PB\s*=|BUILD|EXPECT|版本|思考|thinking|删除|会话/.test(ln)) console.log((i + 1) + ': ' + ln);
});
