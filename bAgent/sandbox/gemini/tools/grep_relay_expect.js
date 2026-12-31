const fs=require('fs');
const P='gemini/relay.js';
const s=fs.readFileSync(P,'utf8');
const lines=s.split('\n');
lines.forEach((l,i)=>{ if(/EXPECT_BUILD|EXPECT_PB|ready/.test(l)) console.log((i+1)+': '+l.slice(0,180)); });
