/**
 * 服务商与模型配置：独立插件自持，存 chrome.storage.local，不经任何本机应用。
 *
 * 服务商表、默认配置与思考档位照搬原项目（shared/core/ai.ts 与 ai-defaults.json），
 * 不另造服务商。
 */
import type { AiConfig, ReasoningEffort } from '../domain/types';

export interface ProviderPreset {
    id: string;
    label: string;
    note: string;
    baseUrl: string;
    apiKey: string;
    models: string[];
}

/** 服务商预设表。顺序即界面按钮顺序 */
export const AI_PROVIDERS: ProviderPreset[] = [
    {
        id: 'agent2api',
        label: 'agent2api',
        note: '本地 agent2api（3065），自带默认密钥',
        baseUrl: 'http://127.0.0.1:3065/v1',
        apiKey: 'sk-a2a-2af6b85cba3b204f2ca7b440ede630db',
        models: ['deepseek-v4.1-flash', 'sensenova-6-9-flash'],
    },
];

export const DEFAULT_CONFIG: AiConfig = {
    baseUrl: AI_PROVIDERS[0].baseUrl,
    apiKey: AI_PROVIDERS[0].apiKey,
    model: AI_PROVIDERS[0].models[0],
    reasoningEffort: 'max',
};

/** 思考档位。不思考 = 不下发 reasoning_effort */
export const EFFORT_OPTIONS: { value: ReasoningEffort | undefined; label: string; hint: string }[] = [
    { value: undefined, label: '不思考', hint: '不下发思考参数，由服务商默认行为决定' },
    { value: 'low', label: '低', hint: '最快、省 token' },
    { value: 'high', label: '高', hint: '质量与速度平衡' },
    { value: 'max', label: '最大', hint: '最强推理，最慢' },
];

/** 比地址时忽略大小写与末尾斜杠 */
export const normalizeBaseUrl = (url: string): string =>
    (url || '').trim().replace(/\/+$/, '').toLowerCase();

/** 按地址找预设；找不到返回 null */
export const findProvider = (baseUrl: string): ProviderPreset | null =>
    AI_PROVIDERS.find((provider) => normalizeBaseUrl(provider.baseUrl) === normalizeBaseUrl(baseUrl)) || null;

/** 该地址下的模型候选；预设表外的地址回落到第一个服务商 */
export const modelCandidates = (baseUrl: string): string[] =>
    (findProvider(baseUrl) || AI_PROVIDERS[0]).models;

export const AI_CONFIG_KEY = 'agentAiConfig';

export const loadConfig = async (): Promise<AiConfig> => {
    const got = await chrome.storage.local.get(AI_CONFIG_KEY);
    const value = got[AI_CONFIG_KEY] as Partial<AiConfig> | undefined;
    // 从未保存过：整份用默认配置
    if (!value) return { ...DEFAULT_CONFIG };
    return {
        baseUrl: typeof value.baseUrl === 'string' && value.baseUrl.trim()
            ? value.baseUrl.trim().replace(/\/+$/, '')
            : DEFAULT_CONFIG.baseUrl,
        apiKey: typeof value.apiKey === 'string' ? value.apiKey : DEFAULT_CONFIG.apiKey,
        model: typeof value.model === 'string' && value.model.trim()
            ? value.model.trim()
            : DEFAULT_CONFIG.model,
        ...(value.reasoningEffort ? { reasoningEffort: value.reasoningEffort } : {}),
    };
};

export const saveConfig = async (config: AiConfig): Promise<AiConfig> => {
    const normalized: AiConfig = {
        baseUrl: config.baseUrl.trim().replace(/\/+$/, ''),
        apiKey: config.apiKey.trim(),
        model: config.model.trim(),
        ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {}),
    };
    await chrome.storage.local.set({ [AI_CONFIG_KEY]: normalized });
    return normalized;
};
