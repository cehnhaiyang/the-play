'use strict';

/**
 * 启动脚本退出后的提示（常显窗口，方便回看日志）。
 *
 * 为什么由 node 打印、而不写进 start-gateway.bat：.bat 里的汉字会被
 * cmd.exe 在 chcp 65001 之后按错误偏移切成半截当命令执行（实测），
 * 所以 .bat 保持纯 ASCII，中文全部放在 Node 侧。
 */

const code = process.argv[2] || '0';
const line = '='.repeat(76);
console.log('');
console.log(line);
console.log(`  已退出（退出码 ${code}）。窗口保持打开，方便回看上面的日志。`);
console.log(line);
