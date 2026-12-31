import { useEffect, useMemo, useState } from 'react';
import { AI_PROVIDERS, DEFAULT_CONFIG, EFFORT_OPTIONS, modelCandidates } from '../model/config';
import type { ProviderPreset } from '../model/config';
import type { AiConfig } from '../domain/types';
import { request } from './panel-kit';

interface Props { onBack: () => void }

const FIELD = 'w-full rounded-lg border border-slate-900/12 bg-slate-900/[0.04] px-2.5 py-1.5 text-[12px] text-slate-800 outline-none transition focus:border-indigo-400 focus:bg-white';

const hostOf = (url: string): string => {
    try { return new URL(url).host; } catch { return url; }
};

const formatEffort = (config: AiConfig): string => config.reasoningEffort ?? '不下发';

export const Settings = ({ onBack }: Props) => {
    const [config, setConfig] = useState<AiConfig>(DEFAULT_CONFIG);
    const [saved, setSaved] = useState<AiConfig>(DEFAULT_CONFIG);
    const [status, setStatus] = useState('');
    const [keyVisible, setKeyVisible] = useState(false);

    useEffect(() => {
        void request<AiConfig>({ kind: 'config-get' }).then((got) => {
            setConfig(got);
            setSaved(got);
        }, (error: unknown) => setStatus(String(error)));
    }, []);

    const candidates = useMemo(() => modelCandidates(config.baseUrl), [config.baseUrl]);

    const patch = (next: Partial<AiConfig>): void => setConfig((c) => ({ ...c, ...next }));

    const applyProvider = (preset: ProviderPreset): void => {
        patch({ baseUrl: preset.baseUrl, apiKey: preset.apiKey, model: preset.models[0] || DEFAULT_CONFIG.model });
    };

    const save = async (): Promise<void> => {
        try {
            const next = await request<AiConfig>({ kind: 'config-set', config });
            setConfig(next);
            setSaved(next);
            setStatus('已保存，下一次模型调用立即生效');
        } catch (error) {
            setStatus(error instanceof Error ? error.message : String(error));
        }
    };

    return (
        <div className="flex h-full w-full flex-col bg-white font-sans text-slate-800 select-text">
            <div className="flex shrink-0 items-center gap-2 border-b border-slate-900/10 px-3 py-2.5">
                <button type="button" onClick={onBack}
                    className="shrink-0 rounded-lg bg-slate-900/[0.06] px-2.5 py-1 text-[11px] font-medium text-slate-600 transition hover:bg-slate-900/[0.12]">
                    ← 返回 Agent
                </button>
                <strong className="text-[14px] font-semibold text-slate-900">服务商与模型</strong>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
                <div className="flex flex-col gap-1">
                    <span className="text-[11px] font-medium text-slate-600">服务商</span>
                    <div className="flex flex-wrap gap-2" role="group" aria-label="服务商">
                        {AI_PROVIDERS.map((preset) => {
                            const active = preset.baseUrl === config.baseUrl;
                            return (
                                <button
                                    key={preset.id}
                                    type="button"
                                    onClick={() => applyProvider(preset)}
                                    title={preset.note}
                                    aria-pressed={active}
                                    className={`flex flex-col items-center gap-0.5 rounded-lg border px-3 py-1.5 transition ${active
                                        ? 'border-violet-500/50 bg-violet-500/15 text-violet-700'
                                        : 'border-slate-900/12 bg-slate-900/[0.03] text-slate-600 hover:border-slate-900/25'}`}
                                >
                                    <span className="text-[12px] font-semibold">{preset.label}</span>
                                    <span className="w-full truncate text-center text-[10px] text-slate-500">{hostOf(preset.baseUrl)}</span>
                                </button>
                            );
                        })}
                    </div>
                </div>

                <div className="rounded-lg border border-slate-900/10 bg-slate-900/[0.03] px-3 py-2">
                    <div className="flex items-center justify-between gap-3">
                        <span className="text-[10px] font-semibold text-slate-500">当前生效</span>
                        <span className="truncate text-[11px] text-slate-600">{saved.model}</span>
                    </div>
                    <div className="mt-1.5 font-mono text-[11px] text-slate-600">
                        <div className="truncate">{saved.baseUrl}</div>
                        <div className="text-slate-500">
                            密钥 {saved.apiKey ? `${saved.apiKey.slice(0, 3)}***` : '（空）'} · 思考强度 {formatEffort(saved)}
                        </div>
                    </div>
                </div>

                <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
                    接口地址 (Base URL)
                    <input className={FIELD} value={config.baseUrl} placeholder={DEFAULT_CONFIG.baseUrl}
                        onChange={(e) => patch({ baseUrl: e.target.value })} />
                    <span className="text-[10px] font-normal text-slate-500">需包含版本段（/v1），末尾斜杠会自动去掉。</span>
                </label>

                <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
                    密钥 (API Key)
                    <span className="flex items-center gap-1">
                        <input className={FIELD} type={keyVisible ? 'text' : 'password'} value={config.apiKey}
                            placeholder="本地服务可留空"
                            onChange={(e) => patch({ apiKey: e.target.value })} />
                        <button type="button" onClick={() => setKeyVisible((v) => !v)}
                            title={keyVisible ? '隐藏密钥' : '显示密钥'}
                            className="shrink-0 rounded-lg bg-slate-900/[0.06] px-2 py-1 text-[11px] text-slate-600 transition hover:bg-slate-900/[0.12]">
                            {keyVisible ? '隐藏' : '显示'}
                        </button>
                    </span>
                </label>

                <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
                    模型
                    <input className={FIELD} value={config.model} placeholder={candidates[0]}
                        onChange={(e) => patch({ model: e.target.value })} />
                </label>
                {candidates.length > 0 && (
                    <div className="flex flex-wrap gap-2" role="group" aria-label="模型候选">
                        {candidates.map((candidate) => {
                            const active = config.model === candidate;
                            return (
                                <button key={candidate} type="button" onClick={() => patch({ model: candidate })}
                                    title={candidate} aria-pressed={active}
                                    className={`max-w-full truncate rounded-full border px-3 py-1 font-mono text-[11px] transition ${active
                                        ? 'border-violet-500/50 bg-violet-500/15 text-violet-700'
                                        : 'border-slate-900/12 bg-slate-900/[0.03] text-slate-600 hover:border-slate-900/25'}`}>
                                    {candidate}
                                </button>
                            );
                        })}
                    </div>
                )}

                <div className="flex flex-col gap-1">
                    <span className="text-[11px] font-medium text-slate-600">思考强度</span>
                    <div className="flex flex-wrap gap-2" role="group" aria-label="思考强度">
                        {EFFORT_OPTIONS.map((option) => {
                            const active = config.reasoningEffort === option.value;
                            return (
                                <button key={option.value ?? 'none'} type="button"
                                    onClick={() => patch({ reasoningEffort: option.value })}
                                    title={option.hint} aria-pressed={active}
                                    className={`flex flex-col items-center gap-0.5 rounded-lg border px-3 py-1.5 transition ${active
                                        ? 'border-violet-500/50 bg-violet-500/15 text-violet-700'
                                        : 'border-slate-900/12 bg-slate-900/[0.03] text-slate-600 hover:border-slate-900/25'}`}>
                                    <span className="text-[12px] font-semibold">{option.label}</span>
                                    <span className="max-w-full truncate font-mono text-[10px] text-slate-500">{option.value ?? '不下发'}</span>
                                </button>
                            );
                        })}
                    </div>
                </div>

                <button type="button"
                    className="shrink-0 rounded-xl bg-indigo-500 px-4 py-2 text-[13px] font-semibold text-white transition hover:bg-indigo-400"
                    onClick={() => void save()}>保存配置</button>
                {status && <p className="text-[11px] text-slate-600">{status}</p>}
                <p className="text-[10px] leading-relaxed text-slate-500">配置只保存在本扩展的 chrome.storage.local，不经过任何本机应用。</p>
            </div>
        </div>
    );
};
