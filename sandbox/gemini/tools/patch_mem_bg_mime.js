// dataUrlOfText 支持自定义 mime(记忆导出是 JSON, 不是 markdown)
const fs = require('fs');
const P = 'gemini/gemini-relay-extension/background.js';
let src = fs.readFileSync(P, 'utf8');
const report = [];
function sub(name, expect, from, to) {
  const n = src.split(from).length - 1;
  if (n !== expect) throw new Error('[' + name + '] 期望 ' + expect + ' 处, 实际 ' + n);
  src = src.split(from).join(to);
  report.push(name + ' ok');
}
sub('dataUrlOfText', 1,
  "function dataUrlOfText(s) {",
  "function dataUrlOfText(s, mime) {");
sub('mime', 1,
  "    return 'data:text/markdown;charset=utf-8;base64,' + btoa(bin);",
  "    return 'data:' + (mime || 'text/markdown') + ';charset=utf-8;base64,' + btoa(bin);");
sub('call', 1,
  "        pDownload(dataUrlOfText(msg.text || ''), String(msg.filename || 'export.txt')).then(function (r) {",
  "        pDownload(dataUrlOfText(msg.text || '', msg.mime || 'application/json'), String(msg.filename || 'export.json')).then(function (r) {");
fs.writeFileSync(P, src, 'utf8');
console.log(report.join(' | '));
console.log('bytes=' + fs.statSync(P).size);
