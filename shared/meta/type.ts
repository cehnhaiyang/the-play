/**
 * ============================================================================
 * 1. 媒体与资源基础类型
 * ============================================================================
 */

/**
 * 支持的媒体内容大类
 * - `video`: 视频文件或流媒体 (MP4, WebM, M3U8 等)
 * - `audio`: 音频文件 (MP3, FLAC, WAV 等)
 * - `image`: 静态或动态图像资源 (JPG, PNG, GIF, WebP 等)
 * - `stream`: 在线直播流或切片流协议
 * - `gallery`: 画廊 (.gallery 徽标文件，代表一本多页图集)
 * - `other`: 其它未分类的多媒体/二进制资源
 *
 * 没有 `document`：播放器不处理文档（PDF/TXT/MD…），那些后缀按 `other`
 * 处理，库扫描与入列过滤会直接把它们丢掉。
 */
export type MediaType = 'video' | 'audio' | 'image' | 'stream' | 'gallery' | 'other';

/**
 * 视频资源输入源类型
 * - `file`: 本地物理文件或 Blob/File 对象
 * - `stream`: 网络在线流地址 (如 HLS / HTTP 流)
 */
export type VideoSourceType = 'file' | 'stream';

/**
 * ACG (动画/漫画/游戏/音频) 多媒体内容细分分类
 * - `manga`: 漫画 / 图集画册
 * - `animated_gallery`: 动图集 (包含动图的画册)
 * - `animation`: 动画短片 / 视频作品
 * - `asmr`: ASMR 音频 / 同人声音作品
 */
export type AcgCategory = 'manga' | 'animated_gallery' | 'animation' | 'asmr';

/**
 * 抓取或嗅探资源的数据源渠道
 * - `local`: 本地探测或已存在缓存
 * - `network`: 网络嗅探器或 HTTP 抓取截获
 */
export type MediaSourceChannel = 'local' | 'network';

/**
 * 媒体文件所属的分组分类
 * - `ai-book`: AI 生成或解析的画集/电子书
 * - `folder`: 普通文件夹分组
 * - `gallery`: 画廊分组（一本多页图集，来自 .gallery 文件夹或 ACG 推送）
 */
export type MediaGroupType = 'ai-book' | 'folder' | 'gallery';

/**
 * ============================================================================
 * 2. 播放器渲染与控制类型
 * ============================================================================
 */

/**
 * 播放器画面内容适应容器模式 (等同于 CSS `object-fit`)
 * - `contain`: 保持原有比例缩放，完整展示在画面内（可能产生黑边）
 * - `cover`: 保持原有比例缩放并裁剪，填满整个播放容器
 * - `fill`: 不保持比例，拉伸画面以铺满整个容器
 */
export type ObjectFitMode = 'contain' | 'cover' | 'fill';

/**
 * 播放器循环与轮播模式枚举
 * 字符串枚举，在运行时保留具体字符串值，方便直接存储到 LocalStorage
 */
export enum PlaybackMode {
    /** 列表循环播放 */
    ListLoop = 'List Loop',
    /** 单曲/单个视频循环 */
    SingleLoop = 'Single Loop',
    /** 随机播放列表中的媒体 */
    Random = 'Random',
    /** 当前媒体播放完毕后停止 */
    StopAfter = 'Stop After',
}

/**
 * ============================================================================
 * 3. 音频引擎与音序合成类型
 * ============================================================================
 */

/**
 * 音频工作流引擎的运行生命周期状态
 */
export enum AppState {
    /** 空闲就绪状态 */
    IDLE = 'idle',
    /** 正在通过 AI/规则生成音频语法脚本 */
    GENERATING_SYNTAX = 'generating_syntax',
    /** 正在根据音轨配置与事件合成音频数据 */
    SYNTHESIZING_AUDIO = 'synthesizing_audio',
    /** 正在将合成结果导出为音频文件 (WAV/MP3) */
    EXPORTING_AUDIO = 'exporting_audio',
    /** 音频合成完成，缓冲就绪，等待播放 */
    READY = 'ready',
    /** 音频正在播放中 */
    PLAYING = 'playing',
    /** 音频引擎发生解析或渲染异常 */
    ERROR = 'error',
}

/**
 * 扩展音频振荡器波形类型
 * 在 Web Audio API 原生波形基础上扩充了白噪声、粉红噪声与自定义曲线
 */
export type ExpandedOscillatorType =
    | 'sine'         // 正弦波 (纯音)
    | 'square'       // 方波 (适合明亮、8-bit 风格音色)
    | 'sawtooth'     // 锯齿波 (富含泛音，适合弦乐与合成 Lead)
    | 'triangle'     // 三角波 (泛音较弱，适合柔和笛音与低音)
    | 'white_noise'  // 白噪声 (全频段均匀能量，适合打击乐/雨声)
    | 'pink_noise'   // 粉红噪声 (按倍频程衰减，适合海浪/环境音/风声)
    | 'brown_noise'  // 布朗噪声 (低频随机游走，适合雷鸣/低频轰鸣)
    | 'custom';      // 自定义 PeriodicWave 振荡周期

/**
 * 低频振荡器 (LFO) 调制的受控目标参数
 * - `frequency`: 调制音高/振荡频率 (颤音 Vibrato)
 * - `filter`: 调制滤波器截止频率 (自动哇音 Auto-Wah)
 * - `gain`: 调制增益/音量 (震音 Tremolo)
 * - `pan`: 调制立体声声像 (自动摇摆 Auto-Pan)
 * - `detune`: 调制失谐量，制造更宽的合唱/超级锯琴听感
 */
export type LFOTarget = 'frequency' | 'filter' | 'gain' | 'pan' | 'detune';

/**
 * 滤波器响应类型
 * 覆盖 Web Audio BiquadFilterNode 的全部可用类型，
 * 解析层据此白名单校验，避免把非法字符串塞进节点 type 触发运行时异常。
 */
export type FilterKind =
    | 'lowpass'
    | 'highpass'
    | 'bandpass'
    | 'notch'
    | 'lowshelf'
    | 'highshelf'
    | 'peaking'
    | 'allpass';

/**
 * 噪声色彩
 * - `white`: 全频段等能量，适合镲片、军鼓、雨声
 * - `pink`: 按倍频程衰减，适合海浪、风声、氛围铺底
 * - `brown`: 更低频的随机游走，适合雷鸣、低沉轰鸣
 */
export type NoiseColor = 'white' | 'pink' | 'brown';

/**
 * 包络分段曲线形态
 * - `linear`: 线性过渡，听感机械、可预测
 * - `exp`: 指数过渡，接近自然衰减（打击乐、拨弦的默认形态）
 * - `hold`: 阶梯保持，用于 S 段之前制造延迟感
 */
export type EnvelopeCurve = 'linear' | 'exp' | 'hold';

/**
 * 琶音音符扫描模式
 * - `up`: 从低音扫描到高音
 * - `down`: 从高音扫描到低音
 * - `upDown`: 往返扫描且首尾音不重复 (低 -> 高 -> 低)
 * - `downUp`: 反向往返扫描
 * - `asPlayed`: 严格按书写顺序循环
 * - `random`: 在和弦音中随机选取
 */
export type ArpPattern = 'up' | 'down' | 'upDown' | 'downUp' | 'asPlayed' | 'random';

/**
 * 鼓组音色合成模型
 * - `membrane`: 带音高包络的正弦膜振动（底鼓、通鼓、808 低音）
 * - `noise`: 噪声为主叠加带通塑形（军鼓、拍手、沙锤）
 * - `metallic`: 多个非谐分音叠加（镲片、踩镲、牛铃）
 */
export type DrumVoiceType = 'membrane' | 'noise' | 'metallic';

/**
 * 内置鼓组音色名
 * 通过 `hit("kick", "4n")` 之类的指令引用，无需自建乐器即可获得节奏声部。
 */
export type DrumName =
    | 'kick' | 'sub_kick' | 'snare' | 'rim' | 'clap'
    | 'hat' | 'open_hat' | 'pedal_hat'
    | 'tom_low' | 'tom_mid' | 'tom_high'
    | 'crash' | 'ride' | 'cowbell' | 'shaker' | 'tambourine';

/**
 * 效果器种类
 * - 时间类：`delay` `reverb`
 * - 失真类：`distortion` `bitcrush` `overdrive`
 * - 滤波类：`filter` (可做自动扫频) `eq`
 * - 动态类：`chorus` `flanger` `phaser` `tremolo` `compressor` `pingpong`
 */
export type EffectType =
    | 'delay' | 'pingpong' | 'reverb'
    | 'distortion' | 'bitcrush' | 'overdrive'
    | 'filter' | 'eq'
    | 'chorus' | 'flanger' | 'phaser' | 'tremolo'
    | 'compressor';

/**
 * ============================================================================
 * 3.1 AI 服务类型
 * ============================================================================
 */

/**
 * AI 思考（推理）强度档位：界面与配置里只有这三档
 *
 * 各模型认的 reasoning_effort 取值可能不同，下发前由
 * AiService.resolveReasoningEffort 按**模型**映射；映射结果为空即不下发该参数。
 *
 * - `low`: 最快、最省 token
 * - `high`: 平衡档，适合常规生成
 * - `max`: 最强推理，最慢
 */
export type ReasoningEffort = 'low' | 'high' | 'max';

/** 界面上的一个档位：value 是配置里的档位（缺省即「不思考」），label 是按钮文字 */
export interface AiEffortOption {
    /** 缺省表示不下发思考参数 */
    value?: ReasoningEffort;
    label: string;
    hint: string;
}

/** 服务商认的取值：low / high / max 换成它认的写法；未列出的档位原样下发 */
export type AiEffortMap = Partial<Record<ReasoningEffort, string>>;

/**
 * 模型预设：思考配置挂在这里，不挂服务商。
 *
 * 同一个服务商下不同模型对 reasoning_effort 的态度可以完全相反 —— 实测
 * agent2api 的 GET /v1/models 逐个模型给出 supports_reasoning 字段，
 * LongCat-2.0 是 false，glm-5.3 / deepseek-v4 / kimi-k3 是 true。
 * 挂在服务商上就表达不了这种差异：选一次服务商，只能对所有模型统一下发或统一不发。
 */
export interface AiModelPreset {
    /** 下发给服务商的模型标识，界面也用它显示 */
    id: string;
    /**
     * 该模型是否需要思考档位。
     * `false` = 不需要：整条链路都不带 reasoning_effort（档位可能已写进模型名）。
     * 缺省视为需要。
     */
    reasoning?: boolean;
    /** 该模型的档位映射 */
    efforts?: AiEffortMap;
}

/** 服务商预设：地址、密钥与模型候选；思考配置属于模型，服务商不持有 */
export interface AiProviderPreset {
    id: string;
    /** 按钮文字 */
    label: string;
    /** 按钮悬浮提示 */
    note: string;
    baseUrl: string;
    apiKey: string;
    /** 该服务商的模型候选；第一个是套用预设时的默认值 */
    models: AiModelPreset[];
}

/**
 * AI 服务连接配置（OpenAI 兼容协议）
 * 由主进程 settings.json 持有，渲染层只通过 IPC 读写，密钥不落到渲染进程。
 */
export interface AiConfig {
    /** 接口基址，需带版本段，如 http://127.0.0.1:3065/v1（默认值见 shared/core/ai-defaults.json，末尾斜杠会被归一化去掉） */
    baseUrl: string;
    /** 调用密钥；本地服务可为空串 */
    apiKey: string;
    /** 模型标识，如 global:deepseek-v4.1-flash */
    model: string;
    /**
     * 思考强度档位。
     *
     * 可选：缺省即「不思考」，请求不下发 reasoning_effort，交给服务商默认行为。
     * 当前模型预设声明不需要思考（AiService.AI_PROVIDERS 里模型的 reasoning 为 false）
     * 时同样不下发，档位是否真的下发要看 AiService.resolveReasoningEffort。
     */
    reasoningEffort?: ReasoningEffort;
}

/**
 * 多模态消息内容块（OpenAI /chat/completions 的 content 数组形态）
 *
 * 纯文本消息仍可直接用字符串，只有需要带图（AI 绘本读图、OCR）时才用数组。
 */
export type AiContentPart =
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } };

/**
 * 一次工具调用。**由服务商的结构化通道产生，不是模型手写的文本。**
 *
 * 这是本仓"工具调用不经模型手写 JSON"的关键：`id` / `name` / `arguments` 三个字段
 * 分别由协议层生成与约束，模型只负责产出内容本身。旧协议要求模型在回复正文里
 * 手写 `{"intent":…,"calls":[…]}` 信封，任何一处引号或换行写错都整条报废 ——
 * 实测 100 轮里 9 轮死于此，且同一个文件能连撞三次。
 */
export interface AiToolCall {
    /** 协议里的调用 id。tool 消息靠它与 assistant 的 tool_calls 配对 */
    id: string;
    name: string;
    /**
     * 参数的**原始 JSON 字符串**，原样来自服务商。
     *
     * 不在这里解析：解析失败要能区分"服务商给了坏参数"与"我们认错了字段"，
     * 而那需要在消费方（工具派发）当场报出原文。
     */
    arguments: string;
}

/**
 * 一个可调用工具的描述（OpenAI `tools[].function` 的扁平形态）。
 *
 * 参数表是 JSON Schema：服务商据此约束模型产出，而不是靠提示词里"请只输出合法
 * JSON"这类请求。实测同一份 schema 交给不支持约束解码的服务商，返回值可能
 * 直接违反 schema（`{"ok":library_export}` 之于 `{ok: number}`），所以它同时
 * 也是"这个服务商到底约不约束"的观测点。
 */
export interface AiToolSpec {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
}

/**
 * 一次补全的完整结果。
 *
 * 三样必须一起回来，**不能只回正文**：`toolCalls` 为空才是"模型说完了"，
 * 而 `finishReason` 区分"正常说完"与"被输出上限截断"—— 后者截断的正文是半个
 * 句子，把它当结论交给用户，等于把一次失败伪装成回答。
 */
export interface AiReply {
    content: string;
    toolCalls: AiToolCall[];
    /** 服务商的收尾原因：stop / length / tool_calls / …。空串表示服务商没给 */
    finishReason: string;
}

/**
 * 单轮对话消息
 */
export interface AiChatMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    /** 纯文本用 string；带图消息用 AiContentPart[] */
    content: string | AiContentPart[];
    /**
     * assistant 消息：这一步发起的调用。
     *
     * 回放历史时必须原样带上 —— 服务商要求每条 `tool` 消息都有一个带同 id 的
     * `assistant.tool_calls` 与之配对，缺了整条请求会被拒。
     */
    tool_calls?: AiToolCall[];
    /** tool 消息：这是对哪一次调用的答复 */
    tool_call_id?: string;
}

/**
 * 流式增量。
 *
 * content 与 reasoning 分开：推理模型的思考过程与最终答复是两条独立的流，
 * 混在一起会让"已经想完了吗"完全看不出来。
 */
export interface AiStreamDelta {
    /** 正文增量 */
    content?: string;
    /** 推理过程增量（推理模型才有，字段名各家不一，服务层已归一化） */
    reasoning?: string;
}

/**
 * 一次补全请求的 token 用量。
 *
 * `estimated` 是这份数据最要紧的字段：服务端不回 usage 时由本地按字符类别估算
 * （见 AiService.estimateTokens），误差约 ±20%。界面必须把两者分开显示 ——
 * 把估算值当账单展示，用户会照着它去核对计费。
 */
export interface AiUsage {
    /** 输入 token（系统提示词 + 全部历史） */
    promptTokens: number;
    /** 输出 token */
    completionTokens: number;
    /** 合计 */
    totalTokens: number;
    /** true = 本地估算；false = 服务端实测 */
    estimated: boolean;
}

/**
 * 一次补全请求的可选参数
 */
export interface AiChatOptions {
    /**
     * 本次调用使用的配置。
     *
     * 配置的**所有者是应用主进程**（settings.json），桌面宿主由 AiService 自己经
     * preload 去读；而插件宿主读不到（offscreen 文档里没有 electronAPI，扩展的
     * localStorage 也不是配置的存放处），必须由插件侧经桥取回后随请求带进来。
     *
     * 不传即"由 AiService 自行读取当前配置"（桌面宿主的行为）。
     * 插件侧**必须传**：漏传会静默落回内置默认值，那正是"改了设置不生效"。
     */
    config?: AiConfig;
    /** 系统提示词，会作为首条 system 消息插入 */
    system?: string;
    /** 对话消息列表 */
    messages: AiChatMessage[];
    /** 采样温度 */
    temperature?: number;
    /** 回复长度上限 */
    maxTokens?: number;
    /** 要求模型返回严格 JSON 对象 */
    jsonMode?: boolean;
    /**
     * 可调用的工具。传了它，服务商就**用自己的结构化通道**产出调用，
     * 模型不写任何 JSON 外壳（见 AiToolSpec）。
     */
    tools?: AiToolSpec[];
    /** 工具选择策略，默认 `auto`（由模型决定这一步要不要调） */
    toolChoice?: 'auto' | 'none' | 'required';
    /** 覆盖默认思考强度（不传则用配置里的档位） */
    reasoningEffort?: ReasoningEffort;
    /**
     * 流式回调。传入即请求 stream:true，并在每个增量到达时调用；
     * **返回值仍是完整文本**，调用方无需自己拼接。
     *
     * 服务端不认 stream 时会自动回落成一次性请求（见 AiService.chat）。
     */
    onDelta?: (delta: AiStreamDelta) => void;
    /**
     * 本次请求的 token 用量回调，**成功收到回复后**调用一次（失败不调用）。
     *
     * 服务端回了 usage 就是实测值；没回（流式默认不带、部分本地代理不带）则由
     * AiService 按完整入参估算 —— 估算只能在这一层做：系统提示词是在 chat 内部
     * 拼进 messages 的，调用方手上那份不含它，自己估算会系统性少算一大截。
     */
    onUsage?: (usage: AiUsage) => void;
    /** 中断信号。中止后 fetch 抛 AbortError，调用方据此区分"用户停止"与"真失败" */
    signal?: AbortSignal;
}

/**
 * AI 连接测试结果
 */
export interface AiTestResult {
    success: boolean;
    message: string;
    /** 往返耗时（毫秒） */
    latency?: number;
    /** 服务端回显的实际模型名 */
    model?: string;
    /** 服务端返回内容的截断预览 */
    reply?: string;
}

/**
 * ============================================================================
 * 3.2 AI 绘本（读图成书）
 * ============================================================================
 */

/**
 * 送入模型的一张图片。
 * base64 不含 `data:...;base64,` 前缀，由调用方拆好。
 */
export interface AiImageInput {
    /** Base64 编码的图片数据（不含 data URL 前缀） */
    base64: string;
    /** MIME 类型，如 image/png；缺失时按 image/png 处理 */
    mimeType?: string;
}

/**
 * AI 根据一组图片创作出的故事
 */
export interface AiStory {
    /** 故事标题 */
    title: string;
    /** 与输入图片一一对应的分页文案 */
    pages: string[];
}

/**
 * .aibook 单文件（JSON）结构
 *
 * 与播放列表的 VideoFile 是两套东西：VideoFile 是运行时条目，
 * .aibook 是可落盘/可分享的归档格式，图片内联为 data URL。
 */
export interface AiBookPage {
    /** 图片的 data URL（或远程 URL） */
    image: string;
    /** 该页文案 */
    text: string;
    /** 该页语音（Base64 PCM，可选，朗读后缓存） */
    audio?: string;
}

export interface AiBookFile {
    /** 格式版本，便于以后演进 */
    version: string;
    /** 书名 */
    title: string;
    pages: AiBookPage[];
}

/** .aibook 文本解析结果（书名缺省时已回落到调用方给的 fallback） */
export interface ParsedAiBook {
    title: string;
    pages: AiBookPage[];
}

/**
 * ============================================================================
 * 4. 图集下载生命周期状态
 * ============================================================================
 */

/**
 * 画册全量下载过程中的任务进度状态
 * - `probing`: 探测解析画册元数据中
 * - `downloading`: 正在批量下载图片资源
 * - `completed`: 画册全部内容下载并写入完成
 * - `cancelled`: 下载任务已被取消
 * - `error`: 下载过程中遇到错误
 */
export type GalleryDownloadStatus = 'probing' | 'downloading' | 'completed' | 'cancelled' | 'error';

/**
 * 画册页面拉取阶段的状态
 * - `fetching`: 正在分页拉取页面信息
 * - `completed`: 页面信息拉取完毕
 * - `cancelled`: 已取消拉取
 * - `error`: 拉取失败
 */
export type GalleryFetchStatus = 'fetching' | 'completed' | 'cancelled' | 'error';
