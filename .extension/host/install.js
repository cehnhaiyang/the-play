'use strict';

/**
 * 注册本机沙箱 native messaging host（Windows HKCU，无需管理员权限）。
 *
 * Chrome 只认注册表指向的那一个 host manifest，且 manifest.path 必须是绝对路径；
 * Windows 下 Chrome 无法直接执行 .js（不认 shebang），所以生成一个 .cmd 包一层
 * node.exe —— 与本项目原 host 安装脚本同一做法。
 *
 * 用法：node .extension/host/install.js [--uninstall]
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const HERE = __dirname;
const HOST_NAME = 'com.bagent.host';
const HOST_SCRIPT = path.join(HERE, 'host.js');
const TEMPLATE = path.join(HERE, `${HOST_NAME}.json`);
const REG_KEY = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`;
const DATA_DIR = path.join(
    process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
    'bagent',
);
const INSTALLED = path.join(DATA_DIR, `${HOST_NAME}.json`);
const WRAPPER = path.join(DATA_DIR, `${HOST_NAME}.cmd`);

if (process.argv.includes('--uninstall')) {
    try {
        execFileSync('reg', ['delete', REG_KEY, '/f'], { stdio: 'pipe' });
        console.log(`已删除注册表项：${REG_KEY}`);
    } catch {
        console.log('注册表项不存在，无需删除');
    }
    process.exit(0);
}

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.writeFileSync(WRAPPER, `@echo off\r\n"${process.execPath}" "${HOST_SCRIPT}" %*\r\n`, 'utf8');

const template = JSON.parse(fs.readFileSync(TEMPLATE, 'utf8'));
template.path = WRAPPER;
fs.writeFileSync(INSTALLED, JSON.stringify(template, null, 2), 'utf8');

// /s 是 REG_MULTI_SZ 的分隔符参数，写 REG_SZ 必须用 /t REG_SZ /d
execFileSync('reg', ['add', REG_KEY, '/ve', '/t', 'REG_SZ', '/d', INSTALLED, '/f'], { stdio: 'pipe' });
console.log(`已注册 ${HOST_NAME} -> ${INSTALLED}`);
console.log(`启动命令 ${WRAPPER}`);
