'use strict';

/**
 * 令牌管理
 *
 * 上游的用户态鉴权（实测）：
 *   - 每个请求都要带 Authorization: Bearer <chatglm_token>（access JWT，约 6 天有效）
 *   - 缺了或无效 → HTTP 400/401 + {"status":40003} 或 {"status":40102}
 *   - 刷新：POST /chatglm/user-api/user/refresh
 *           Authorization: Bearer <chatglm_refresh_token>
 *           同一套 X-Timestamp/X-Nonce/X-Sign 签名头
 *           body: {}
 *         → {status:0, result:{user_id, access_token, refresh_token}}
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { signHeaders } = require('./sign');

function decodeJwt(token) {
  try {
    const part = String(token).split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

class AuthManager {
  constructor({ config, logger }) {
    this.config = config;
    this.logger = logger;
    this.file = config.paths.credentials;
    this.state = { deviceId: '', accessToken: '', refreshToken: '' };
    this._refreshing = null;
    this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.file)) {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        for (const k of ['deviceId', 'accessToken', 'refreshToken']) {
          if (typeof raw[k] === 'string' && raw[k]) this.state[k] = raw[k];
        }
      }
    } catch (err) {
      this.logger?.warn('auth', `凭证文件读取失败：${err.message}`);
    }
    if (process.env.CHATGLM_DEVICE_ID) this.state.deviceId = process.env.CHATGLM_DEVICE_ID;
    if (process.env.CHATGLM_ACCESS_TOKEN) this.state.accessToken = process.env.CHATGLM_ACCESS_TOKEN;
    if (process.env.CHATGLM_REFRESH_TOKEN) this.state.refreshToken = process.env.CHATGLM_REFRESH_TOKEN;
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8');
    } catch (err) {
      this.logger?.warn('auth', `凭证写盘失败：${err.message}`);
    }
  }

  /** 设备号：上游不校验它和令牌是否绑定，但必须是非空字符串 */
  getDeviceId() {
    if (!this.state.deviceId) {
      this.state.deviceId = crypto.randomUUID().replace(/-/g, '');
      this._save();
      this.logger?.info('auth', `生成新的 X-Device-Id=${this.state.deviceId}`);
    }
    return this.state.deviceId;
  }

  accessInfo() {
    const p = decodeJwt(this.state.accessToken);
    return {
      hasAccess: !!this.state.accessToken,
      hasRefresh: !!this.state.refreshToken,
      userId: p?.uid || p?.sub || null,
      expiresAt: p?.exp ? p.exp * 1000 : null,
      expiresInMs: p?.exp ? p.exp * 1000 - Date.now() : null,
    };
  }

  /** 取一个可用令牌；快过期就先刷新 */
  async getAccessToken() {
    if (!this.state.accessToken) {
      await this.refresh({ reason: '缺少访问令牌' });
      return this.state.accessToken;
    }
    const p = decodeJwt(this.state.accessToken);
    const expMs = p?.exp ? p.exp * 1000 : 0;
    if (!expMs || Date.now() + this.config.auth.refreshMarginMs >= expMs) {
      await this.refresh({ reason: '访问令牌即将过期' });
    }
    return this.state.accessToken;
  }

  refresh({ reason = '' } = {}) {
    if (this._refreshing) return this._refreshing;
    this._refreshing = this._doRefresh(reason).finally(() => { this._refreshing = null; });
    return this._refreshing;
  }

  async _doRefresh(reason) {
    if (!this.state.refreshToken) {
      throw new Error('缺少 chatglm_refresh_token，无法刷新访问令牌；请从浏览器重新导出凭证');
    }

    const url = new URL('/chatglm/user-api/user/refresh', this.config.upstream.baseUrl).toString();
    const headers = signHeaders({
      deviceId: this.getDeviceId(),
      accessToken: this.state.refreshToken,
      platform: this.config.upstream.platform,
      appVersion: this.config.upstream.appVersion,
      contentType: 'application/json',
      accept: 'application/json',
    });

    this.logger?.info('auth', `刷新访问令牌${reason ? `（${reason}）` : ''} → POST ${url}`);
    const res = await fetch(url, { method: 'POST', headers, body: '{}' });
    const text = await res.text();

    let json = null;
    try { json = JSON.parse(text); } catch { /* 保留原文用于报错 */ }

    if (!res.ok || !json || json.status !== 0 || !json.result?.access_token) {
      throw new Error(`刷新访问令牌失败：HTTP ${res.status} ${text.slice(0, 240)}`);
    }

    this.state.accessToken = json.result.access_token;
    if (json.result.refresh_token) this.state.refreshToken = json.result.refresh_token;
    this._save();

    const p = decodeJwt(this.state.accessToken);
    const hours = p?.exp ? ((p.exp * 1000 - Date.now()) / 3600000).toFixed(1) : '?';
    this.logger?.info('auth', `访问令牌已刷新，剩余有效期约 ${hours} 小时`);
    return this.state.accessToken;
  }

  /** 通过接口更新凭证（给 /admin/credentials 用） */
  update({ accessToken, refreshToken, deviceId } = {}) {
    if (typeof accessToken === 'string') this.state.accessToken = accessToken.trim();
    if (typeof refreshToken === 'string') this.state.refreshToken = refreshToken.trim();
    if (typeof deviceId === 'string') this.state.deviceId = deviceId.trim();
    this._save();
    return this.accessInfo();
  }
}

module.exports = { AuthManager, decodeJwt };
