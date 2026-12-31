'use strict';

/**
 * 智谱清言 (chatglm.cn) 网关签名模块
 *
 * 逆向自 /assets/index-DTYqWZq0.js 里的 EG() / TG() / pb() / bu()
 *
 *   X-Timestamp : 把毫秒时间戳的「倒数第二位」替换成「其余各位数字之和 mod 10」
 *   X-Nonce     : 32 位十六进制（去掉横线的 uuid v4）
 *   X-Sign      : md5(`${timestamp}-${nonce}-${SIGN_SALT}`) 小写 hex
 *
 * 这三个头是网关级 WAF 校验，必须每次请求重新生成：
 *   - 复用同一个签名  => HTTP 400 / status 40014（nonce 重放）
 *   - 缺任意一个      => HTTP 400 / status 40011
 *   - 缺 Authorization=> HTTP 400 / status 40003
 */

const crypto = require('node:crypto');

/** 写死在 bundle 里的盐值 */
const SIGN_SALT = '8a1317a7468aa3ad86e997d08f3f31cb';

/**
 * 复刻 EG()：
 *   const t = Date.now().toString()
 *   const n = t.length
 *   const r = t.split('').map(Number)
 *   const a = (r.reduce((s,i)=>s+i,0) - r[n-2]) % 10
 *   return t.substring(0, n-2) + a + t.substring(n-1, n)
 */
function computeTimestamp(now = Date.now()) {
  const s = String(now);
  if (s.length < 3) return s;
  const digits = s.split('').map(Number);
  const total = digits.reduce((acc, d) => acc + d, 0);
  const check = (total - digits[digits.length - 2]) % 10;
  return s.slice(0, s.length - 2) + check + s.slice(-1);
}

function md5(input) {
  return crypto.createHash('md5').update(input, 'utf8').digest('hex');
}

/** 复刻 TG()：genV4() 去横线 */
function makeNonce() {
  return crypto.randomUUID().replace(/-/g, '');
}

/**
 * 一次性的签名三元组。同一个返回值只能用于一次上游请求。
 */
function signOnce(now = Date.now()) {
  const timestamp = computeTimestamp(now);
  const nonce = makeNonce();
  const sign = md5(`${timestamp}-${nonce}-${SIGN_SALT}`);
  return { timestamp, nonce, sign };
}

/**
 * 生成一整套上游请求头。
 *
 * 实测必需项：X-Device-Id / X-App-Platform / X-App-Version / X-Timestamp / X-Nonce / X-Sign / Authorization
 * 可省略   ：App-Name / X-Request-Id（保留是为了和真实客户端一致）
 */
function signHeaders({
  deviceId,
  accessToken,
  platform = 'pc',
  appVersion = '0.0.1',
  contentType = 'application/json',
  accept = 'application/json',
} = {}) {
  const { timestamp, nonce, sign } = signOnce();
  const headers = {
    'App-Name': 'chatglm',
    'X-Device-Id': String(deviceId || ''),
    'X-Request-Id': crypto.randomUUID().replace(/-/g, ''),
    'X-App-Platform': platform,
    'X-App-Version': appVersion,
    'X-Timestamp': timestamp,
    'X-Nonce': nonce,
    'X-Sign': sign,
  };
  if (contentType) headers['Content-Type'] = contentType;
  if (accept) headers['Accept'] = accept;
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  return headers;
}

module.exports = { SIGN_SALT, computeTimestamp, md5, makeNonce, signOnce, signHeaders };
