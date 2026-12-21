'use strict';

/** HTTP 小工具：CORS、读请求体、JSON 响应、OpenAI 风格的错误体 */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Max-Age': '86400',
};

function setCors(res) {
  for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体超过 8MB')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

/** OpenAI 风格的错误体 */
function oaiError(message, type = 'upstream_error', code) {
  return { error: { message, type, ...(code ? { code } : {}) } };
}

function apiError(res, status, message, type = 'invalid_request_error', code = null) {
  sendJson(res, status, oaiError(message, type, code));
}

module.exports = { CORS, setCors, readBody, sendJson, oaiError, apiError };
