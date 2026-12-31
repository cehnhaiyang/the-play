import { useEffect, useMemo, useState } from 'react';
import { AI_PROVIDERS, DEFAULT_CONFIG, EFFORT_OPTIONS, modelCandidates } from '../model/config';
import type { ProviderPreset } from '../model/config';
import type { AiConfig } from '../domain/types';
import { request } from './panel-kit';

interface Props { onBack: () => void }

const FIELD = 'w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[12px] text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15';

const hostOf = (url: string): string => {
    try { return new URL(url).host; } catch { return url; }
};

const formatEffort = (config: AiConfig): string => config.reasoningEffort ?? '不下发';

export const Settings = ({ onBack }: Props) => {
    const [config, setConfig] = useState<AiConfig>(DEFAULT_CONFIG);
    const [saved, setSaved] = useState<AiConfig>(DEFAULT_CONFIG);
    const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
    const [keyVisible, setKeyVisible] = useState(false);

    useEffect(() => {
        void request<AiConfig>({ kind: 'config-get' }).then((got) => {
            setConfig(got);
            setSaved(got);
        }, (error: unknown) => setStatus({ ok: false, text: String(error) }));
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
            setStatus({ ok: true, text: '已保存，下一次模型调用立即生效' });
        } catch (error) {
            setStatus({ ok: false, text: error instanceof Error ? error.message : String(error) });
        }
    };

    return (
        <div className="flex h-full w-full flex-col bg-white font-sans text-slate-800 select-text">
            <div className="flex shrink-0 items-center gap-2.5 border-b border-slate-200 bg-slate-50/90 px-3 py-2.5">
                <button
                    type="button"
                    onClick={onBack}
                    className="shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[12px] font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900"
                >
                    ← 返回 Agent
                </button>
                <strong className="text-[14px] font-semibold text-slate-900">服务商与模型</strong>
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-3.5">
                <div className="flex flex-col gap-1.5">
                    <span className="text-[12px] font-semibold text-slate-700">服务商</span>
                    <div className="grid grid-cols-2 gap-2" role="group" aria-label="服务商">
                        {AI_PROVIDERS.map((preset) => {
                            const active = preset.baseUrl === config.baseUrl;
                            return (
                                <button
                                    key={preset.id}
                                    type="button"
                                    onClick={() => applyProvider(preset)}
                                    title={preset.note}
                                    aria-pressed={active}
                                    className={`flex flex-col items-start gap-0.5 rounded-xl border px-3 py-2 text-left transition ${active
                                        ? 'border-violet-400 bg-violet-50 text-violet-900 ring-1 ring-inset ring-violet-200'
                                        : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'}`}
                                >
                                    <span className="text-[12px] font-semibold">{preset.label}</span>
                                    <span className={`w-full truncate text-[11px] ${active ? 'text-violet-700' : 'text-slate-500'}`}>{hostOf(preset.baseUrl)}</span>
                                </button>
                            );
                        })}
                    </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-3">
                        <span className="text-[11px] font-semibold text-slate-600">当前生效</span>
                        <span className="truncate font-mono text-[11px] font-medium text-slate-800">{saved.model}</span>
                    </div>
                    <div className="mt-1.5 space-y-0.5 font-mono text-[11px] text-slate-600">
                        <div className="truncate">{saved.baseUrl}</div>
                        <div className="text-slate-500">
                            密钥 {saved.apiKey ? `${saved.apiKey.slice(0, 3)}***` : '（空）'} · 思考强度 {formatEffort(saved)}
                        </div>
                    </div>
                </div>

                <label className="flex flex-col gap-1 text-[12px] font-semibold text-slate-700">
                    接口地址 (Base URL)
                    <input
                        className={FIELD}
                        value={config.baseUrl}
                        placeholder={DEFAULT_CONFIG.baseUrl}
                        onChange={(e) => patch({ baseUrl: e.target.value })}
                    />
                    <span className="text-[11px] font-normal text-slate-500">需包含版本段（/v1），末尾斜杠会自动去掉。</span>
                </label>

                <label className="flex flex-col gap-1 text-[12px] font-semibold text-slate-700">
                    密钥 (API Key)
                    <span className="flex items-center gap-1.5">
                        <input
                            className={FIELD}
                            type={keyVisible ? 'text' : 'password'}
                            value={config.apiKey}
                            placeholder="本地服务可留空"
                            onChange={(e) => patch({ apiKey: e.target.value })}
                        />
                        <button
                            type="button"
                            onClick={() => setKeyVisible((v) => !v)}
                            title={keyVisible ? '隐藏密钥' : '显示密钥'}
                            className="shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[12px] font-medium text-slate-600 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
                        >
                            {keyVisible ? '隐藏' : '显示'}
                        </button>
                    </span>
                </label>

                <div className="flex flex-col gap-1.5">
                    <label className="flex flex-col gap-1 text-[12px] font-semibold text-slate-700">
                        模型
                        <input
                            className={FIELD}
                            value={config.model}
                            placeholder={candidates[0]}
                            onChange={(e) => patch({ model: e.target.value })}
                        />
                    </label>
                    {candidates.length > 0 && (
                        <div className="flex flex-wrap gap-1.5" role="group" aria-label="模型候选">
                            {candidates.map((candidate) => {
                                const active = config.model === candidate;
                                return (
                                    <button
                                        key={candidate}
                                        type="button"
                                        onClick={() => patch({ model: candidate })}
                                        title={candidate}
                                        aria-pressed={active}
                                        className={`max-w-full truncate rounded-full border px-2.5 py-1 font-mono text-[11px] transition ${active
                                            ? 'border-violet-400 bg-violet-50 font-medium text-violet-800'
                                            : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900'}`}
                                    >
                                        {candidate}
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>

                <div className="flex flex-col gap-1.5">
                    <span className="text-[12px] font-semibold text-slate-700">思考强度</span>
                    <div className="flex flex-wrap gap-2" role="group" aria-label="思考强度">
                        {EFFORT_OPTIONS.map((option) => {
                            const active = config.reasoningEffort === option.value;
                            return (
                                <button
                                    key={option.value ?? 'none'}
                                    type="button"
                                    onClick={() => patch({ reasoningEffort: option.value })}
                                    title={option.hint}
                                    aria-pressed={active}
                                    className={`flex flex-col items-center gap-0.5 rounded-lg border px-3 py-1.5 transition ${active
                                        ? 'border-violet-400 bg-violet-50 text-violet-800 ring-1 ring-inset ring-violet-200'
                                        : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'}`}
                                >
                                    <span className="text-[12px] font-semibold">{option.label}</span>
                                    <span className={`max-w-full truncate font-mono text-[11px] ${active ? 'text-violet-700' : 'text-slate-500'}`}>{option.value ?? '不下发'}</span>
                                </button>
                            );
                        })}
                    </div>
                </div>

                <div className="pt-1">
                    <button
                        type="button"
                        className="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-[13px] font-semibold text-white shadow-sm transition hover:bg-indigo-500 active:bg-indigo-700"
                        onClick={() => void save()}
                    >
                        保存配置
                    </button>
                </div>
                {status && (
                    <p className={`rounded-lg border px-2.5 py-2 text-[12px] ${status.ok
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                        : 'border-rose-200 bg-rose-50 text-rose-800'}`}
                    >
                        {status.text}
                    </p>
                )}
                <p className="text-[11px] leading-relaxed text-slate-500">
                    配置只保存在本扩展的 <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-slate-700">chrome.storage.local</code>，不经过任何本机应用。
                </p>
            </div>
        </div>
    );
};
