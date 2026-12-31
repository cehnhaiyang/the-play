const fs = require('fs');
const vm = require('vm');
const dir = 'D:/the-play/sandbox/gemini/gemini-relay-extension';
const files = {
  'page.js': dir + '/page.js',
  'bridge.js': dir + '/bridge.js',
  'background.js': dir + '/background.js',
  'popup.js': dir + '/popup.js',
  'relay.js': 'D:/the-play/sandbox/gemini/relay.js',
};
for (const k in files) {
  const s = fs.readFileSync(files[k], 'utf8');
  try { new vm.Script(s, { filename: k }); console.log('OK  ' + k + '  ' + Buffer.byteLength(s) + 'B'); }
  catch (e) { console.log('ERR ' + k + ': ' + e.message); }
}
// manifest 必须是合法 JSON, 且 popup 文件存在
const m = JSON.parse(fs.readFileSync(dir + '/manifest.json', 'utf8'));
console.log('manifest: popup=' + (m.action && m.action.default_popup) + ' perms=' + JSON.stringify(m.permissions) + ' popupExists=' + fs.existsSync(dir + '/popup.html'));
const popupHtml = fs.readFileSync(dir + '/popup.html', 'utf8');
console.log('popup.html refs popup.js=' + (popupHtml.indexOf('src="popup.js"') >= 0));
// 版本号三处
const pg = fs.readFileSync(files['page.js'], 'utf8'), br = fs.readFileSync(files['bridge.js'], 'utf8'), rl = fs.readFileSync(files['relay.js'], 'utf8');
const pick = (s, re) => (re.exec(s) || [])[1];
console.log('page PB=' + pick(pg, /var PB = (\d+);/) + ' | bridge BUILD=' + pick(br, /var BUILD = (\d+);/) +
  ' | relay EXPECT_BUILD=' + pick(rl, /EXPECT_BUILD\) \|\| (\d+)/) + ' EXPECT_PB=' + pick(rl, /EXPECT_PB\) \|\| (\d+)/));
// background 里必须出现的接线点
for (const t of ["msg.type === 'export-chat'", 'async function doExport', 'chrome.downloads.download', 'EXPORT_SUBDIR']) {
  console.log('bg has ' + t + ' = ' + (fs.readFileSync(files['background.js'], 'utf8').indexOf(t) >= 0));
}
for (const t of ["msg.type !== 'export-chat'", 'readExport(120000']) {
  console.log('bridge has ' + t + ' = ' + (fs.readFileSync(files['bridge.js'], 'utf8').indexOf(t) >= 0));
}
