import type {
    MediaType,
    VideoSourceType,
    PlaybackMode,
    ObjectFitMode,
    ExpandedOscillatorType,
    AcgCategory,
    MediaGroupType,
    LFOTarget,
    ArpPattern,
    GalleryDownloadStatus,
    GalleryFetchStatus,
    AiConfig,
    AiTestResult,
    EnvelopeCurve,
    FilterKind,
    DrumName,
    AgentCompaction,
    AgentMessage,
    AgentRunStatus,
    AgentSessionMeta,
    AgentUsage,
} from './type';

/**
 * ============================================================================
 * 1. 核心媒体与资源接口
 * ============================================================================
 */

/**
 * 播放器核心视频/媒体文件数据结构
 */
export interface VideoFile {
    /** 唯一标识符 (UUID 或时间戳 hash) */
    id: string;
    /** 本地文件 File 句柄 (可选，由本地上传或拖拽注入) */
    file?: File;
    /** 媒体访问 URL (Blob URL、本地虚拟协议路径或远程 HTTP/HLS 地址) */
    url: string;
    /** 媒体名称/标题展示 */
    name: string;
    /** 资源载体类型 ('file' 本地文件或 'stream' 在线流) */
    type: VideoSourceType;
    /** 媒体分类 ('video' | 'audio' | 'image' | 'stream' | 'gallery' | 'other') */
    mediaType: MediaType;
    /** 描述信息/附加说明 */
    description?: string;
    /** 内嵌或缓存的 Base64 音频/数据 */
    audioData?: string;
    /** 所属分组 ID */
    groupId?: string;
    /** 所属分组显示名称 */
    groupName?: string;
    /** 分组类型 ('ai-book' | 'folder' | 'gallery') */
    groupType?: MediaGroupType;
    /**
     * 相对库根的文件夹路径（如 `video`、`acgmho/manga-123`），用于侧栏的目录树。
     *
     * 分组资源（画廊/绘本）用它没有意义 —— 它们整本就是一个节点，
     * 所以成组的条目不带 folder。
     */
    folder?: string;

    // 丰富 ACG 多媒体元数据
    /** 是否为动图画册 (如含有 WebP 动图/GIF/APNG) */
    isAnimated?: boolean;
    /** 图集页码（ACG 画廊推送时携带，用于有序合并与断点续抓） */
    page?: number;
    /** 视频封面/海报图 URL */
    poster?: string;
    /** 作者/创作者/画师名称 */
    artist?: string;
    /** ACG 细分大类 ('manga' | 'animated_gallery' | 'animation' | 'asmr') */
    acgCategory?: AcgCategory;
}


/**
 * 推送到播放器的一条媒体。
 *
 * 由嗅探球（独立的 Electron 窗口）发出、经主进程转给主窗口的渲染层入列。
 * **不带 `id`**：条目的 id 由 `createStreamFile` 在入列时生成，推送方造一个
 * 只会与播放列表里真正的那份对不上。
 */
export interface PlayMediaItem {
    /** 媒体直链 */
    url: string;
    /** 列表里显示的名字 */
    title: string;
    /** 媒体分类。缺省时由 `getMediaType` 按扩展名判 */
    mediaType?: MediaType;
    /** 来源页面。用于排查"这条是从哪来的"，不参与播放 */
    pageUrl?: string;
}

/**
 * 调用 Electron 媒体下载服务入参
 */
export interface DownloadMediaParams {
    /** 目标下载地址 */
    url: string;
    /** 保存的文件名或显示标题 */
    title: string;
    /** 媒体资源类型 */
    type: MediaType;
    /** 文件扩展名 */
    ext: string;
    /** 防盗链 HTTP Referer */
    referer?: string;
}

/**
 * 媒体下载实时进度（主进程 → 渲染层推送）。
 *
 * 两种下载方式共用这一个形状：流媒体走 ffmpeg（用 Duration + out_time_ms 算
 * 真实百分比），直链文件走 HTTP（用 Content-Length + 已收字节）。
 * 拿不到总长时 percent 为 null —— 界面据此显示不定进度条，
 * 而不是拿一个假百分比骗人。
 */
export interface MediaDownloadProgress {
    /** 同一 URL 的下载标识，渲染层用来确认这条进度属于当前那次下载 */
    url: string;
    /** 0~100；无法确定总长时为 null */
    percent: number | null;
    /** 已处理字节（ffmpeg 的 total_size 或 HTTP 已收字节） */
    receivedBytes: number;
    /** 总字节；未知为 0 */
    totalBytes: number;
    /** 已处理时长（秒）；直链文件无此概念时为 0 */
    processedSeconds: number;
    /** 总时长（秒）；未知为 0 */
    totalSeconds: number;
    /** 处理速度倍率（ffmpeg 的 speed=2.1x → 2.1）；未知为 0 */
    speed: number;
    /** 被跳过的 HLS 分片数（源站缺失，ffmpeg 自报） */
    skippedSegments: number;
    status: 'starting' | 'downloading' | 'completed' | 'error' | 'cancelled';
}

/**
 * 媒体下载任务返回结果
 */
export interface DownloadMediaResult {
    /** 是否启动/下载成功 */
    success: boolean;
    /** 提示或状态消息 */
    message: string;
    /** 下载成功后的本地保存绝对路径 */
    filePath?: string;
    /** 是否被用户取消（取消不算失败，半成品文件已删除） */
    cancelled?: boolean;
    /**
     * 非致命警告：下载成功但内容有缺失（如 HLS 源站丢了分片，ffmpeg 跳过继续）。
     * 与 success 并存——文件确实下下来了，只是不完整，不该当成失败。
     */
    warning?: string;
    /** 被跳过的 HLS 分片数（ffmpeg 自报，仅流媒体下载有意义） */
    skippedSegments?: number;
}

/**
 * 宿主环境下载与转码能力
 */
export interface DownloadCapabilities {
    /** FFmpeg 是否在本地系统中可用 */
    ffmpegAvailable: boolean;
    /** FFmpeg 状态或版本说明信息 */
    ffmpegMessage: string;
}

/**
 * ============================================================================
 * 2. 播放器状态与配置接口
 * ============================================================================
 */

/**
 * 播放器全局运行状态
 */
export interface PlayerState {
    /** 是否正在播放 */
    isPlaying: boolean;
    /** 是否处于缓冲等待状态 */
    isBuffering: boolean;
    /** 当前音量大小 (0 ~ 1) */
    volume: number;
    /** 当前播放进度时刻 (单位: 秒) */
    currentTime: number;
    /** 媒体总时长 (单位: 秒) */
    duration: number;
    /** 是否静音 */
    isMuted: boolean;
    /** 循环/轮播模式 (ListLoop, SingleLoop, Random, StopAfter) */
    playbackMode: PlaybackMode;
    /** 播放速率倍速 (如 0.5, 1.0, 1.25, 1.5, 2.0) */
    playbackRate: number;
    /** 渲染缩放模式 ('contain' | 'cover' | 'fill') */
    objectFit: ObjectFitMode;
    /** 是否处于全屏模式 */
    isFullscreen: boolean;
    /** 是否处于画中画 (PiP) 模式 */
    isPip: boolean;
}

/**
 * 播放器播放列表状态
 */
export interface PlaylistState {
    /** 当前列表中的媒体项数组 */
    files: VideoFile[];
    /** 当前选中的媒体索引位置 (-1 为未选中) */
    currentIndex: number;
}

/**
 * ============================================================================
 * 3. 音频引擎接口与音效/音序联合类型
 * ============================================================================
 */

/**
 * 已生成/合成音频的统计分析指标
 */
export interface AudioStats {
    /** 音频总时长 (秒) */
    duration: number;
    /** 采样率 (Hz，如 44100, 48000) */
    sampleRate: number;
    /** 声道数 (1 单声道, 2 立体声) */
    channels: number;
    /** 均方根电平能量 (RMS) */
    rms: number;
    /** 峰值电平 (Peak Amplitude, 0 ~ 1) */
    peak: number;
}

/**
 * 音频语法解析错误信息
 */
export interface ParserError {
    /** 详细错误描述 */
    message: string;
    /** 发生错误的乐谱脚本行号 */
    line: number;
}

/**
 * ADSR 振幅/滤波包络定义 (单位均为秒，Sustain 为电平比例)
 */
export interface Envelope {
    /** 起音时间 (Attack time, 秒) */
    attack: number;
    /** 衰减时间 (Decay time, 秒) */
    decay: number;
    /** 维持电平比例 (Sustain level, 0 ~ 1) */
    sustain: number;
    /** 释音时间 (Release time, 秒) */
    release: number;
    /**
     * 分段过渡曲线。
     * 缺省为 `exp`（指数，最接近真实乐器的自然衰减）。
     * 旧版本只支持指数，故保持向后兼容。
     */
    curve?: EnvelopeCurve;
    /**
     * 起音前的保持延迟 (秒)。用于模拟"吹奏起音前的气息准备"、
     * 或让和弦各声部错开进入。缺省 0。
     */
    delay?: number;
}

/**
 * 双二阶双极点滤波器配置
 */
export interface FilterDef {
    /** 滤波器类型 (lowpass, highpass, bandpass 等) */
    type: BiquadFilterType;
    /** 截止频率或中心频率 (Hz) */
    frequency: number;
    /** 品质因数 Q 值 (共振峰尖锐度) */
    Q: number;
    /**
     * 搁架/峰值滤波器的增益量 (dB)，仅 lowshelf/highshelf/peaking 有意义。
     */
    gain?: number;
    /**
     * 自动扫频目标频率 (Hz)。
     * 若设置，滤波器会在音符时值内从 `frequency` 平滑扫到该值，
     * 无需 `filter_envelope` 即可实现 riser / 扫频效果。
     */
    sweepTo?: number;
}

/**
 * 低频振荡器 (LFO) 调制配置
 */
export interface LFODef {
    /** LFO 波形 (sine, square, sawtooth, triangle) */
    type: OscillatorType;
    /** LFO 振荡调制速率 (Hz) */
    frequency: number;
    /** 调制深度与强度 */
    amount: number;
    /** 调制受控参数 ('frequency' | 'filter' | 'gain' | 'pan' | 'detune') */
    target: LFOTarget;
    /**
     * 起振淡入时间 (秒)。避免 LFO 在音符起始瞬间突变造成"咔哒"声。
     */
    ramp?: number;
    /**
     * 调制深度是否随时间线性增长（用于 riser 式渐进颤音）。
     */
    swell?: boolean;
}

/**
 * 延迟回声效果器配置
 */
export interface DelayEffectDef {
    type: 'delay';
    /** 延迟时间 (秒) */
    time: number;
    /** 反馈系数 (0 ~ 1) */
    feedback: number;
    /** 干湿比 (0 ~ 1) */
    mix: number;
    /** 反馈回路低通截止 (Hz)，越低回声越暗、越像磁带延迟 */
    damping?: number;
    /** 是否启用乒乓（左右交替）延迟 */
    pingPong?: boolean;
}

/**
 * 混响空间效果器配置
 */
export interface ReverbEffectDef {
    type: 'reverb';
    /** 混响尾音衰减时间 (秒) */
    decay: number;
    /** 干湿比 (0 ~ 1) */
    mix: number;
    /** 预延迟 (秒)，拉开干声与混响的距离以增强空间纵深感 */
    preDelay?: number;
    /** 高频阻尼 (Hz)，越低尾音越温暖 */
    damping?: number;
}

/**
 * 破音/失真效果器配置
 */
export interface DistortionEffectDef {
    type: 'distortion';
    /** 过载与失真程度数值 */
    amount: number;
    /** 干湿比 (0 ~ 1)，缺省 1（全湿） */
    mix?: number;
}

/**
 * 位深压缩效果器配置 (Bitcrusher)
 */
export interface BitcrushEffectDef {
    type: 'bitcrush';
    /** 量化位数，越低越脏 (1 ~ 16) */
    bits: number;
    /** 干湿比 (0 ~ 1) */
    mix: number;
}

/**
 * 合唱效果器配置
 */
export interface ChorusEffectDef {
    type: 'chorus';
    /** 调制速率 (Hz) */
    rate: number;
    /** 调制深度 (毫秒) */
    depth: number;
    /** 干湿比 (0 ~ 1) */
    mix: number;
}

/**
 * 镶边效果器配置
 */
export interface FlangerEffectDef {
    type: 'flanger';
    /** 调制速率 (Hz) */
    rate: number;
    /** 反馈系数 (0 ~ 1)，越高金属感越强 */
    feedback: number;
    /** 干湿比 (0 ~ 1) */
    mix: number;
}

/**
 * 移相效果器配置
 */
export interface PhaserEffectDef {
    type: 'phaser';
    /** 调制速率 (Hz) */
    rate: number;
    /** 扫频下限 (Hz) */
    min: number;
    /** 扫频上限 (Hz) */
    max: number;
    /** 干湿比 (0 ~ 1) */
    mix: number;
}

/**
 * 颤音（音量调制）效果器配置
 */
export interface TremoloEffectDef {
    type: 'tremolo';
    /** 调制速率 (Hz) */
    rate: number;
    /** 调制深度 (0 ~ 1) */
    depth: number;
}

/**
 * 动态压缩效果器配置
 */
export interface CompressorEffectDef {
    type: 'compressor';
    /** 阈值 (dB) */
    threshold: number;
    /** 压缩比 */
    ratio: number;
    /** 启动时间 (秒) */
    attack: number;
    /** 释放时间 (秒) */
    release: number;
}

/**
 * 滤波扫频效果器配置（作为效果链一环的整体扫频）
 */
export interface FilterEffectDef {
    type: 'filter';
    /** 滤波器类型 */
    kind: FilterKind;
    /** 起始频率 (Hz) */
    from: number;
    /** 结束频率 (Hz) */
    to: number;
    /** 品质因数 */
    Q: number;
    /** 扫频持续时长 (秒) */
    duration: number;
    /** 扫频起始时刻 (秒) */
    start: number;
}

/**
 * 三段式均衡效果器配置
 */
export interface EqEffectDef {
    type: 'eq';
    /** 低频增益 (dB)，作用在 lowShelf */
    low: number;
    /** 中频增益 (dB)，作用在 peaking */
    mid: number;
    /** 高频增益 (dB)，作用在 highShelf */
    high: number;
}

/**
 * 音频效果器联合类型
 */
export type EffectDef =
    | DelayEffectDef
    | ReverbEffectDef
    | DistortionEffectDef
    | BitcrushEffectDef
    | ChorusEffectDef
    | FlangerEffectDef
    | PhaserEffectDef
    | TremoloEffectDef
    | CompressorEffectDef
    | FilterEffectDef
    | EqEffectDef;

/**
 * 乐器音色定义契约
 */
export interface InstrumentDef {
    /** 乐器唯一名称标识 */
    name: string;
    /** 主振荡器波形类型 */
    wave: ExpandedOscillatorType;
    /** 振幅 ADSR 包络 */
    envelope: Envelope;
    /** 滤波器配置 (可选) */
    filter?: FilterDef;
    /** 滤波器专用 ADSR 包络 (可选) */
    filterEnvelope?: Envelope;
    /** 滤波包络调制深度 (可选) */
    filterEnvAmount?: number;
    /** LFO 调制配置 (可选) */
    lfo?: LFODef;
    /** 声像位置 (-1 左声道 ~ 1 右声道，可选) */
    pan?: number;
    /** 基础增益音量 (0 ~ 1) */
    gain: number;
    /** 调频合成 (FM) 调制波形 (可选) */
    fm_wave?: ExpandedOscillatorType;
    /** 调频调制深度指数 (可选) */
    fm_index?: number;
    /** 调频频率比率 (可选) */
    fm_ratio?: number;
    /** 音调微调音分 (Detune, 单位: cents，可选) */
    detune?: number;

    /* --- 表现力扩展 --- */

    /**
     * 起音滑音时长 (秒)。音高从 `portamentoFrom` 半音比滑向目标音，
     * 模拟弦乐换把、人声滑音、808 滑音贝斯。
     */
    glide?: number;
    /** 滑音起始偏移（半音数，缺省 -12 即低八度滑入） */
    glideFrom?: number;
    /**
     * 音高包络深度（半音数）。正值=起音偏高再落下（打击乐/鼓皮张力），
     * 负值=起音偏低再扬起。与 `pitchDecay` 配合使用。
     */
    pitchEnvAmount?: number;
    /** 音高包络衰减时长 (秒) */
    pitchDecay?: number;
    /**
     * 立体声展开度 (0 ~ 1)。多个发声体按此值向左右散开，
     * 是让弦乐群/合唱"变宽"的主要手段。
     */
    spread?: number;
    /** 力度灵敏度 (0 ~ 1)。1 = 力度完全影响音量，0 = 力度不影响音量 */
    velocitySensitivity?: number;
    /**
     * 力度对滤波器截止的影响量 (Hz)。
     * 让强奏时音色更亮，是管弦乐"强弱=音色变化"的关键。
     */
    velocityToFilter?: number;
    /**
     * 每音符复音数 (1 ~ 7)。大于 1 时按 `detune` 叠加多个失谐振荡器，
     * 形成 SuperSaw 式的厚实音墙。
     */
    voices?: number;
    /**
     * 声部内失谐扩散量 (cents)。第 i 个声部偏移量按此值均分，
     * 与 `voices` 配合决定"厚"的程度。
     */
    unisonSpread?: number;
    /**
     * 生成自定义 PeriodicWave 的谐波振幅数组。
     * 设置后 `wave` 会被忽略，用真实谐波叠加代替内置波形，
     * 是逼近真实乐器频谱的最强手段。
     */
    harmonics?: number[];
    /**
     * 起音噪声量 (0 ~ 1)。在音符起始处混入极短噪声爆发，
     * 用于模拟弓弦摩擦、气息、拨片触弦等"起音质感"。
     */
    attackNoise?: number;
    /**
     * 乐器级效果链。仅作用于该乐器，与全局 `effect_chain` 串联。
     * 这是让"主音吉他带失真、弦乐带混响"同时成立的关键。
     */
    effects?: EffectDef[];
    /**
     * 循环起音点 (秒)。弦乐/管乐的持续音可在此时间点后重新触发，
     * 用较少的音符时长模拟长音呼吸。
     */
    loopPoint?: number;
}

/**
 * 单个发声事件的逐音符表现力参数
 * 让同一乐器可以演奏出强弱、连断、滑音等变化，而不是机械重复同一音色。
 */
export interface NoteExpression {
    /** 力度 (0 ~ 1，缺省 0.8)。同时影响音量与音色亮度 */
    velocity?: number;
    /** 声像覆盖 (-1 ~ 1)，覆盖乐器默认声像 */
    pan?: number;
    /** 增益覆盖 (0 ~ 1)，覆盖乐器默认增益 */
    gain?: number;
    /** 时值缩放 (0 ~ 4，缺省 1)。0.5 = 断奏，1.5 = 连奏 */
    gate?: number;
    /** 音高偏移（半音），用于临时离调或装饰音 */
    transpose?: number;
    /** 滑音时长 (秒)，覆盖乐器 glide */
    glide?: number;
    /** 声部内失谐覆盖 (cents) */
    detune?: number;
    /**
     * 人性化抖动强度 (0 ~ 1)。
     * 按此强度对音高、力度、时值施加随机微扰，
     * 消除机械感 —— 这是让程序化作曲"像人演奏"的核心手段。
     */
    humanize?: number;
}

/**
 * 单音音符指令
 */
export interface NoteCommand extends NoteExpression {
    type: 'note';
    /** 音高记号 (如 'C4', 'F#5', 'Bb3') */
    pitch: string;
    /** 时值记号 (如 '4n', '8n', '16n', '1m') */
    duration: string;
}

/**
 * 和弦指令 (多音齐鸣)
 */
export interface ChordCommand extends NoteExpression {
    type: 'chord';
    /** 构成和弦的音高数组 (如 ['C4', 'E4', 'G4']) */
    pitches: string[];
    /** 和弦发声时值 */
    duration: string;
    /**
     * 琶音化程度 (0 ~ 1)。
     * 0 = 完全齐奏；大于 0 时各声部依次错开进入，模拟竖琴/吉他的滚奏。
     */
    strum?: number;
}

/**
 * 琶音指令
 */
export interface ArpCommand extends NoteExpression {
    type: 'arp';
    /** 琶音基础音阶或和弦音高数组 */
    pitches: string[];
    /** 扫描形态 */
    pattern: ArpPattern;
    /** 琶音每个单音触发速率 (如 '16n') */
    rate: string;
    /** 琶音总持续时长 */
    duration: string;
    /** 每个音的占空比 (0 ~ 1，缺省 0.9)。越小越断奏 */
    gate?: number;
    /** 跨八度数量 (1 ~ 4，缺省 1)。把和弦音向上复制若干八度扩展音域 */
    octaves?: number;
}

/**
 * 鼓组打击指令
 * 直接引用内置鼓组音色，无需定义乐器即可编写节奏声部。
 */
export interface HitCommand extends NoteExpression {
    type: 'hit';
    /** 鼓组音色名 */
    drum: DrumName;
    /** 时值 */
    duration: string;
    /**
     * 鼓组音高微调（半音）。正值更紧更高，负值更沉更低。
     * 用于把同一个 kick 音色调成不同调性的底鼓。
     */
    drumTune?: number;
    /** 衰减时长缩放倍数（1 = 音色原值）。大于 1 更长，小于 1 更短促 */
    drumDecay?: number;
    /**
     * 音色明暗偏移（Hz）。作用于鼓组的高通/噪声层，
     * 正值更亮更"脆"，负值更暗更"闷"。
     */
    drumTone?: number;
    /** 起音冲击感 (0 ~ 1)。越大瞬态越硬，适合军鼓/拍手 */
    drumSnap?: number;
}

/**
 * 和弦进行指令
 *
 * 一次写完一整段和声进行，每个和弦按时值依次发声。
 * 这是让 LLM 用"和声思维"而不是"逐音符思维"作曲的关键指令：
 * 模型只需给出和弦符号序列，具体声位由引擎按规则展开。
 */
export interface ProgressionCommand extends NoteExpression {
    type: 'progression';
    /** 每个和弦的音高数组（已由和弦符号展开） */
    chords: string[][];
    /** 每个和弦的时值记号，长度与 chords 一致 */
    beats: string[];
    /** 跨八度数量 (1 ~ 4)，把和弦向上复制若干八度铺开 */
    octaves?: number;
    /** 和弦内音的演奏方式：up/down 等做琶音化，asPlayed 齐奏 */
    pattern: ArpPattern;
    /** 每个音的占空比 (0 ~ 1，缺省 1) */
    gate?: number;
    /** 和弦内各音错开进入的程度 (0 ~ 1)，做竖琴式滚奏 */
    strum?: number;
}

/**
 * 快速音阶/音型跑动指令
 *
 * 用固定速率把一串音高依次奏出，是填充乐句空隙、制造推进感最省笔墨的写法。
 */
export interface RunCommand extends NoteExpression {
    type: 'run';
    /** 依次奏出的音高序列 */
    pitches: string[];
    /** 每个音的速率（如 '16n'） */
    rate: string;
    /** 整条音型重复次数（缺省 1） */
    repeat?: number;
    /** 方向：up 原序 / down 逆序 / updown 往返 */
    direction: 'up' | 'down' | 'updown';
    /** 每个音的占空比 (0 ~ 1，缺省 1) */
    gate?: number;
}

/**
 * 休止符指令
 */
export interface RestCommand {
    type: 'rest';
    /** 休止时长 */
    duration: string;
}

/**
 * 音序事件指令联合类型
 */
export type SequenceCommand =
    | NoteCommand
    | RestCommand
    | ChordCommand
    | ArpCommand
    | HitCommand
    | ProgressionCommand
    | RunCommand;

/**
 * 音序轨道定义
 */
export interface SequenceDef {
    /** 轨道名称 */
    name: string;
    /** 指定演奏该轨道的乐器名称 */
    instrumentName: string;
    /** 轨道包含的音符与控制指令列表 */
    commands: SequenceCommand[];
    /** 整轨力度缩放 (0 ~ 2，缺省 1)，用于快速平衡声部 */
    gain?: number;
    /** 整轨移调（半音，缺省 0） */
    transpose?: number;
    /** 整轨人性化强度 (0 ~ 1) */
    humanize?: number;
}

/**
 * 混音轨道排布指令
 */
export interface MixTrack {
    /** 引用的音序名 */
    source: string;
    /** 起始时刻 (秒) */
    time: number;
    /** 重复次数 */
    loop: number;
    /** 轨道音量缩放 (缺省 1) */
    gain?: number;
    /** 轨道声像 (-1 ~ 1) */
    pan?: number;
    /** 每次循环的起始时刻递增（秒），用于做卡农式错位叠加 */
    stagger?: number;
}

/**
 * 经调度器计算生成的精准时钟发声事件
 */
export interface ScheduledEvent {
    /** 触发时间刻 (秒) */
    time: number;
    /** 音频频率 (Hz) */
    freq: number;
    /** 发声持续时间 (秒) */
    duration: number;
    /** 振荡器波形 */
    wave: ExpandedOscillatorType;
    /** 振幅 ADSR 包络 */
    envelope: Envelope;
    /** 滤波器设置 (可选) */
    filter?: FilterDef;
    /** 滤波 ADSR 包络 (可选) */
    filterEnvelope?: Envelope;
    /** 滤波调制量 (可选) */
    filterEnvAmount?: number;
    /** LFO 调制 (可选) */
    lfo?: LFODef;
    /** 声像位置 (可选) */
    pan?: number;
    /** 音量增益 (0 ~ 1) */
    gain: number;
    /** FM 调制波形 (可选) */
    fm_wave?: ExpandedOscillatorType;
    /** FM 调制深度 (可选) */
    fm_index?: number;
    /** FM 调频比率 (可选) */
    fm_ratio?: number;
    /** 音调微调 (可选) */
    detune?: number;

    /* --- 表现力扩展（由调度器从乐器定义 + 逐音符表达合并而来） --- */

    /** 起音滑音时长 (秒) */
    glide?: number;
    /** 滑音起始半音偏移 */
    glideFrom?: number;
    /** 音高包络深度（半音） */
    pitchEnvAmount?: number;
    /** 音高包络衰减时长 (秒) */
    pitchDecay?: number;
    /** 立体声展开度 (0 ~ 1) */
    spread?: number;
    /** 力度 (0 ~ 1) */
    velocity?: number;
    /** 力度对滤波器截止的影响量 (Hz) */
    velocityToFilter?: number;
    /** 每音符复音数 */
    voices?: number;
    /** 声部内失谐扩散 (cents) */
    unisonSpread?: number;
    /** 自定义谐波振幅数组 */
    harmonics?: number[];
    /** 起音噪声量 (0 ~ 1) */
    attackNoise?: number;
    /** 乐器级效果链 */
    effects?: EffectDef[];
    /** 打击乐音色（设置时走鼓组合成路径，忽略 wave/fm） */
    drum?: DrumName;
    /** 鼓组音高微调（半音） */
    drumTune?: number;
    /** 鼓组衰减缩放倍数 */
    drumDecay?: number;
    /** 鼓组音色明暗偏移 (Hz) */
    drumTone?: number;
    /** 鼓组起音冲击感 (0 ~ 1) */
    drumSnap?: number;
    /** 循环起音点 (秒) */
    loopPoint?: number;
}

/**
 * ============================================================================
 * 4. 项目与持久化接口
 * ============================================================================
 */

/**
 * 音频工作台工程项目
 */
export interface Project {
    /** 项目唯一 ID */
    id: string;
    /** 项目名称 */
    name: string;
    /** 乐谱及合成 DSL 脚本代码 */
    code: string;
    /** 创建时间戳 */
    createdAt: number;
    /** 最近修改时间戳 */
    lastModified: number;
}

/**
 * ============================================================================
 * 5. 网络篡改与存储工具接口
 * ============================================================================
 */

/**
 * 响应数据拦截与篡改规则
 *
 * 生效范围限于**当前页面主世界**的 JS。以下路径的解析发生在别处，规则不生效：
 * Web Worker / SharedWorker / Service Worker 内的解析、跨域 iframe 内的请求、
 * 页面在引擎装钩前就存下的 JSON.parse 引用、WASM 或原生层解析的 JSON。
 * （Service Worker 本身不构成绕过：它只拦截网络，响应仍由页面主世界解析。）
 */
export interface TamperRule {
    /** 规则唯一 ID */
    id?: string;
    /** 规则是否启用生效 */
    enabled: boolean;
    /**
     * URL 匹配模式。留空、`*`、`.*` 都表示匹配全部。
     *
     * 含 `*`（任意串）或 `?`（任意单字符）时按 glob 匹配，
     * 否则按子串包含匹配。**不是正则**。
     *
     * 匹配对象是「页面地址」与「接口地址」两者取或 —— 针对具体接口写的
     * 规则（如 `*api.example.com*`）不需要页面地址本身也含该串。
     */
    urlPattern: string;
    /**
     * 要替换的目标键名。取最后一段：`data.user.id` 与 `id` 等价，都匹配任意
     * 层级上名为 `id` 的字段。**不是 JSONPath**，不支持下标、通配与过滤。
     *
     * 响应/请求路径下按字段名匹配；存储路径下按完整的存储键匹配
     * （整条写法或它的末段都可以）。
     */
    jsonPath: string;
    /**
     * 替换目标新值。
     *
     * 类型按写法推断，判据是**严格 JSON 数字字面量**：
     * - `true` / `false` / `null` → 对应类型
     * - `42` / `3.14` / `-5` / `1e3` → number
     * - 其余一律按字符串（`007`、`0x10`、`Infinity`、`1.`、`.5`、`+1`、带空格的数字都是字符串）
     *
     * 两个特殊写法：
     * - `=` 前缀强制当字符串：`=007` 得到字符串 `"007"`（而不是数字 7）。
     *   想写一个**本身以 `=` 开头**的字符串就双写：`==1+1` 得到 `"=1+1"`。
     * - `undefined` 会让该字段从响应里消失（`JSON.stringify` 会丢掉值为 undefined 的键），
     *   效果等于删除字段。想写字符串 `"undefined"` 请用 `=undefined`。
     *
     * 注意：JSON 响应路径会还原成上述类型，但 **localStorage / sessionStorage 路径
     * 始终返回字符串** —— Storage 规范规定 `getItem` 只能返回字符串或 null。
     */
    newValue: string;
}

/**
 * HTTP 请求头篡改/注入规则
 */
export interface HeaderRule {
    /** 规则唯一 ID */
    id?: string;
    /** 是否启用 */
    enabled: boolean;
    /** URL 匹配模式，语义同 {@link TamperRule.urlPattern} */
    urlPattern: string;
    /** 目标 Header 键名 (如 Referer, User-Agent, Authorization)，大小写不敏感 */
    headerName: string;
    /** 注入或覆盖的 Header 值；留空表示**删除**该请求头 */
    headerValue: string;
}

/**
 * 一条 Cookie。
 *
 * 字段与 Electron `cookies.get()` 的返回对齐。除 name/value 外全部可选 ——
 * 面板与 Agent 工具都要把它们**原样回填**给 `cookies.set`：
 * 那是整条覆盖语义，漏掉 httpOnly 会把 HttpOnly 会话 cookie 降级成 JS 可读，
 * 漏掉 expirationDate 会把持久 cookie 变成会话 cookie（关窗就掉登录态）。
 */
export interface CookieItem {
    name: string;
    value: string;
    domain?: string;
    path?: string;
    secure?: boolean;
    httpOnly?: boolean;
    /** 是否为会话 cookie（无过期时间） */
    session?: boolean;
    /** Unix 秒级过期时间 */
    expirationDate?: number;
    sameSite?: string;
}

/**
 * ============================================================================
 * 6. Webview 与 Electron 桌面环境接口 (不使用 declare global，显式强类型契约)
 * ============================================================================
 */

/**
 * 内置浏览画廊：频道定义（与主进程 acgmhoService.GALLERY_CHANNELS 对齐）
 */
export type AcgmhoChannelKind = 'image' | 'video' | 'audio' | 'mixed';

export interface AcgmhoChannelDef {
    /** 频道 id：latest | hot | manga | album | animation | hanime | asmr | cosplay | webtoon | western */
    id: string;
    /** 中文展示名 */
    label: string;
    /** 站点路径前缀 */
    base: string;
    /** 内容主类型（cosplay 为图文视频混排） */
    kind: AcgmhoChannelKind;
}

/**
 * 画廊列表条目（封面流）
 */
export interface AcgmhoGalleryItem {
    /** 作品数字 ID */
    gid: string;
    /** 详情页完整地址 */
    url: string;
    /** 标题 */
    title: string;
    /** 封面直链（可能为空） */
    cover: string;
    /** 上架日期文本 */
    date?: string;
    /** 语言 */
    lang?: string;
    /** 标签/分类 */
    tag?: string;
    /** 页数文本（漫画系） */
    pages?: string;
    /** 观看数（视频系） */
    views?: string;
    /** 时长（视频/音频） */
    duration?: string;
    /** 作者/社团（有声） */
    artist?: string;
    /** 站点前缀 h | hentai | gif | hanime | asmr | cos | webtoon | western */
    prefix: string;
    /** 条目媒体类型 */
    kind: 'image' | 'video' | 'audio';
    /** 所属频道 id */
    channel: string;
}

export interface AcgmhoChannelListResult {
    channelId: string;
    page: number;
    hasMore: boolean;
    items: AcgmhoGalleryItem[];
    /** 搜索关键词（搜索流） */
    query?: string;
    /** 列表页 302 后的规范地址：搜索翻页必须基于它（/q/ 翻页服务端永远回第 1 页） */
    baseUrl?: string;
}

/**
 * 画廊站点描述（主进程 galleryRegistry 产出，UI 的站点选择按它渲染）
 */
export interface GallerySiteDef {
    /** 站点 id：acgmho | ehentai | … */
    id: string;
    /** 中文展示名 */
    label: string;
    /** 是否为成人内容站点（UI 可据此默认折叠） */
    adult: boolean;
    /** 该站点支持的内容类型 */
    kinds: AcgmhoChannelKind[];
}

/** 一个站点的频道表（UI 切站点时按 site 取） */
export interface GallerySiteChannels {
    site: string;
    label: string;
    adult: boolean;
    channels: AcgmhoChannelDef[];
}

/** 带站点的探测/列表/下载参数：site 缺省时主进程用默认站点 */
export interface GallerySiteScoped {
    /** 站点 id；不传 = 默认站点（acgmho），传了但认不出会明确报错 */
    site?: string;
}

/** E-Hentai 分类项（照搬 EhViewer 的 EhConfig/CategoryTable） */
export interface EhentaiCategoryDef {
    bit: number;
    slug: string;
    label: string;
    color: string;
}

/** E-Hentai 高级筛选项（照搬 EhViewer 的 AdvanceSearchTable） */
export interface EhentaiAdvancedDef {
    bit: number;
    param: string;
    label: string;
}

/** gallery-taxonomy 的返回 */
export interface GalleryTaxonomy {
    categories: EhentaiCategoryDef[];
    advanced: EhentaiAdvancedDef[];
    defaultAdvance: number;
    defaultMinRating: number;
}

/** 频道列表请求（含站点） */
export type GalleryChannelListOptions = GallerySiteScoped & {
    channelId: string;
    page?: number;
    query?: string;
    baseUrl?: string;
    /** ehentai：勾选的分类位或（bitmask），不传/0 = 不过滤（EhViewer CATEGORY.NONE=-1） */
    category?: number;
    /** ehentai：高级搜索位或（SNAME|STAGS|…），不传 = 不开高级搜索 */
    advanceSearch?: number;
    /** ehentai：最低星级 2..5 */
    minRating?: number;
    /** ehentai：页数下限/上限 */
    pageFrom?: number;
    pageTo?: number;
    /** ehentai：排行榜 follow 参数 */
    follow?: string;
};

/** 抓页请求（含站点） */
export type GalleryFetchPagesOptions = GallerySiteScoped & {
    gidOrUrl: string;
    pages?: string;
    delayMs?: number;
    runId?: string;
    skipPages?: number[];
    probe?: GalleryProbeResult;
};

/**
 * Electron 注入到渲染层的**通用**画廊 API。
 *
 * 与 ElectronAcgmhoAPI 的关系：这是按站点分发的通用版，`acgmho` 那个命名空间
 * 保留为"默认站点"的别名（同一次 invoke，不是另一份实现）。新代码一律用 gallery。
 */
export interface ElectronGalleryAPI {
    /** 站点表（UI 的站点选择按它渲染，加站点不需要改 UI） */
    sites: () => Promise<GallerySiteDef[]>;
    /** 频道表：不传 all 只返回该站点的频道；all=true 返回全部站点的两层结构 */
    channels: (options?: GallerySiteScoped & { all?: boolean }) => Promise<AcgmhoChannelDef[] | GallerySiteChannels[]>;
    /** 分类/高级筛选表（ehentai 照搬 EhViewer，其它站点空表） */
    taxonomy: (options?: GallerySiteScoped) => Promise<GalleryTaxonomy>;
    channelList: (options: GalleryChannelListOptions) => Promise<{ success: boolean; message?: string } & AcgmhoChannelListResult>;
    probe: (options: GallerySiteScoped & { target: string }) => Promise<GalleryProbeResult>;
    startDownload: (options: GalleryDownloadOptions & GallerySiteScoped) => Promise<{
        success: boolean;
        message?: string;
        outDir?: string;
        manifestPath?: string;
    }>;
    cancelDownload: (options: GallerySiteScoped & { gidOrUrl: string }) => Promise<{ success: boolean }>;
    openFolder: (folderPath: string) => Promise<{ success: boolean; message?: string }>;
    onProgress: (callback: (progress: GalleryDownloadProgress & { site?: string }) => void) => () => void;
    fetchPages: (options: GalleryFetchPagesOptions) => Promise<{
        gid: string;
        title: string;
        totalPages: number;
        pages: GalleryPageItem[];
        errors?: { page: number; error: string }[];
        runId?: string;
    }>;
    cancelFetchPages: (options: GallerySiteScoped & { gidOrUrl: string; runId?: string }) => Promise<{ success: boolean }>;
    onFetchProgress: (callback: (progress: GalleryFetchProgress & { site?: string }) => void) => () => void;
    saveImages: (options: GallerySaveOptions & GallerySiteScoped) => Promise<{
        success: boolean;
        outDir?: string;
        manifestPath?: string;
        galleryMarkerPath?: string;
        savedFiles?: string[];
    }>;
    cancelSaveImages: (options: GallerySiteScoped & { taskKey?: string; gid?: string }) => Promise<{ success: boolean }>;
    /**
     * 边下边播 · 媒体落盘（视频/音声）。
     *
     * 与 saveImages 分成两条是因为**产物完全不同**：图片是一本图集
     * （数字页文件 + manifest + .gallery 徽标），媒体就是一份视频/音频文件，
     * 文件名取作品标题，没有任何附加文件。共用的是进度事件
     * （onSaveProgress）与取消通道（cancelSaveImages）。
     */
    saveMedia: (options: GallerySaveMediaOptions & GallerySiteScoped) => Promise<{
        success: boolean;
        /** 文件所在的目录（单项时是站点根目录） */
        outDir?: string;
        savedFiles?: string[];
    }>;
    onSaveProgress: (callback: (progress: GallerySaveProgress & { site?: string }) => void) => () => void;
}

/**
 * Electron 注入到渲染层的 ACGMHO 专属画册下载与爬虫 API
 *
 * 注意：这是**默认站点（acgmho）**的别名视图。多站点能力见 ElectronGalleryAPI，
 * 两者在主进程里走同一批 handler，不存在第二份实现。
 */
export interface ElectronAcgmhoAPI {
    /** 探测画册基础信息及元数据 */
    probe: (gidOrUrl: string) => Promise<GalleryProbeResult>;
    /** 频道表（内置浏览画廊左侧分类） */
    channels: () => Promise<AcgmhoChannelDef[]>;
    /** 频道列表（分页）：{ channelId, page, query, baseUrl }，baseUrl 为上一页规范地址（搜索翻页用） */
    channelList: (options: { channelId: string; page?: number; query?: string; baseUrl?: string }) => Promise<{ success: boolean; message?: string } & AcgmhoChannelListResult>;
    /** 开启画册批量下载任务 */
    startDownload: (options: GalleryDownloadOptions) => Promise<{
        success: boolean;
        message: string;
        outDir?: string;
        manifestPath?: string;
    }>;
    /** 取消指定 gid 的下载任务 */
    cancelDownload: (gid: string) => Promise<void>;
    /** 调用系统管理器打开下载目录 */
    openFolder: (folderPath: string) => Promise<void>;
    /** 监听下载进度更新事件，返回取消订阅函数 */
    onProgress: (callback: (progress: GalleryDownloadProgress) => void) => () => void;
    /** 分页抓取画册图片页面元数据列表（单飞：同 gid 新 run 会取消旧 run，调用方用 runId 辨别过期回包） */
    fetchPages: (options: { gidOrUrl: string; pages?: string; delayMs?: number; runId?: string; skipPages?: number[]; probe?: GalleryProbeResult }) => Promise<{
        gid: string;
        title: string;
        totalPages: number;
        pages: GalleryPageItem[];
        /** 本轮最终失败的页（已重试过），可凭此重试失败页 */
        errors?: { page: number; error: string }[];
        runId?: string;
    }>;
    /** 取消分页抓取任务（传 runId 则只取消匹配的 run，防误杀新任务） */
    cancelFetchPages: (gid: string, runId?: string) => Promise<void>;
    /** 监听抓取进度事件，返回取消订阅函数 */
    onFetchProgress: (callback: (progress: GalleryFetchProgress) => void) => () => void;
    /** 边下边播落盘：按直链保存图片并写 manifest/.gallery 徽标（同 gid 新任务顶掉旧任务） */
    saveImages: (options: GallerySaveOptions) => Promise<{
        success: boolean;
        outDir?: string;
        manifestPath?: string;
        galleryMarkerPath?: string;
        savedFiles?: string[];
    }>;
    /** 取消指定 gid 的落盘任务 */
    cancelSaveImages: (gid: string) => Promise<void>;
    /** 监听落盘进度事件（含 file-done 单页完成），返回取消订阅函数 */
    onSaveProgress: (callback: (progress: GallerySaveProgress) => void) => () => void;
}

/**
 * 通用搜索结果条目。
 *
 * 各站点字段名、单位、日期格式互不相同（"709.4 MiB" / 字节数 / 秒级时间戳 /
 * "2024-01-02 03:04"），引擎在 provider 里就地归一化，UI 只认这一种结构。
 * 这样"加一个站点"不需要动结果列表一行代码。
 */
export interface SearchHit {
    /** 站点内唯一 ID（provider 自定，只需在本站内唯一） */
    id: string;
    /** 来源 provider id，如 'apibay' */
    site: string;
    /** 来源站点显示名 */
    siteLabel: string;
    /** 资源标题 */
    title: string;
    /** magnet 链接（可能为空） */
    magnet: string;
    /** .torrent 直链（可能为空） */
    torrent: string;
    /** 详情页地址（可能为空） */
    viewUrl: string;
    /**
     * 归一化后的字节数，-1 表示站点未提供。
     * 跨站排序/筛选只能用这个——各站原始文本单位不统一，按字符串排毫无意义。
     */
    sizeBytes: number;
    /** 原始体积文本，保留站点原样用于展示 */
    sizeText: string;
    /** 做种数（站点未公布为 -1） */
    seeders: number;
    /** 吸血数（站点未公布为 -1） */
    leechers: number;
    /** 完成数（站点未公布为 -1） */
    completed: number;
    /** 发布时间（epoch 毫秒，未知为 -1） */
    publishedAt: number;
    /** 分类文本 */
    category: string;
    /** info hash（小写 hex，未知为空串）——跨站去重键 */
    infoHash: string;
}

/**
 * 搜索分区。表站 = 全年龄站点，里站 = 成人站点。
 *
 * 这是**必选项**，不是"要不要带上成人站"的开关：一次搜索只打一个分区，
 * 里站结果永远不会混进表站列表（反之亦然）。UI 上必须先选定分区才能搜。
 */
export type SiteGroup = 'sfw' | 'nsfw';

/** 分区显示名（UI 与引擎共用一套措辞，避免两处各叫各的） */
export const SITE_GROUP_LABELS: Record<SiteGroup, string> = {
    sfw: '表站',
    nsfw: '里站',
};

/**
 * 站点插口描述。引擎与 UI 都只通过它认识站点，不感知任何站点细节。
 */
export interface SiteDescriptor {
    /** provider 唯一 id */
    id: string;
    /** 显示名 */
    label: string;
    /** 站点主页（作 referer 与「详情」兜底） */
    homepage: string;
    /** 是否成人内容：决定站点落在哪个分区（true = 里站），见 SiteGroup */
    adult: boolean;
    /** 站点擅长的内容类型，仅用于 UI 提示 */
    kinds: string[];
}

/** 单站搜索状态：扇出后哪几站成功、哪几站失败及原因 */
export interface SearchSiteStatus {
    site: string;
    label: string;
    ok: boolean;
    /** 该站返回条目数 */
    count: number;
    elapsedMs: number;
    /** 失败原因（ok 为 false 时有值） */
    error?: string;
}

/** 搜索请求 */
export interface SearchQuery {
    /** 关键词 */
    q: string;
    /**
     * 搜索分区：表站或里站。**必选**，缺失时引擎直接报"请先选择表站或里站"，
     * 不静默回落到某个分区——一次搜索打哪几个站必须是明确的。
     */
    group: SiteGroup;
    /** 单站结果上限 */
    limitPerSite?: number;
    /** 汇总排序方式 */
    sort?: SearchSort;
    /** 过滤掉做种数低于该值的条目（0 = 不过滤） */
    minSeeders?: number;
}

export type SearchSort = 'seeders' | 'size' | 'date' | 'site';

/* ------------------------------ 引擎插口契约 ------------------------------ */

/** 引擎交给 provider 的解析上下文 */
export interface ParseContext {
    /** 本次实际请求的地址（部分站点需要从中回填信息） */
    url: string;
    /** 搜索关键词 */
    query: string;
}

/**
 * provider 产出的条目。
 * site / siteLabel 由引擎按注册信息统一盖章，provider 不必也不该自己填——
 * 否则同一个站点在两处各写一遍名字，迟早不一致。
 */
export type ProviderHit = Omit<SearchHit, 'site' | 'siteLabel'>;

/** 一次取字节请求 */
export interface TransportRequest {
    url: string;
    headers?: Record<string, string>;
    /** 单次请求超时（毫秒） */
    timeoutMs?: number;
}

/** 一次取字节结果 */
export interface TransportResponse {
    ok: boolean;
    /** HTTP 状态码；0 表示连接根本没建立（超时 / DNS / 网络错误） */
    status: number;
    body: string;
    /** 跟随重定向后的最终地址 */
    finalUrl: string;
    /** 失败原因（status 为 0 或非 2xx 时有值），引擎据此在站点状态里说明原因 */
    error?: string;
}

/**
 * 传输层：引擎唯一碰网络的地方。
 *
 * 抽成接口有两个实际好处：
 * 1. 测试时可以注入假实现，离线跑完整扇出流程；
 * 2. 将来若要改走主进程代取（例如需要过 Cloudflare 挑战），
 *    只需换一个实现，引擎与全部 provider 一行都不用动。
 */
export interface Transport {
    get(req: TransportRequest): Promise<TransportResponse>;
}

/**
 * 站点插口：只需回答"这个站怎么搜、它返回的东西怎么读"。
 * 翻页、并发、限速、去重、排序、容错全部由引擎负责。
 */
export interface SiteProvider {
    /** 站点元信息（id / 显示名 / 主页 / 是否成人 / 内容类型） */
    descriptor: SiteDescriptor;
    /** 关键词 → 搜索地址。纯函数。 */
    buildSearchUrl(query: string): string;
    /**
     * 响应正文 → 归一化条目。纯函数。
     *
     * 必须容错：站点改版、返回错误页、返回空结果时应当返回空数组而不是抛错。
     * 单个站点解析失败不该让整个扇出搜索失败——引擎会把空结果记为「0 条」。
     */
    parse(body: string, ctx: ParseContext): ProviderHit[];
    /**
     * 站点要求的请求头（多为 Referer）。
     * 部分站点校验来源，缺失会返回 403 或空列表。
     */
    headers?: Record<string, string>;
}

/** 搜索汇总结果 */
export interface SearchResult {
    success: boolean;
    message?: string;
    /** 归一化并去重后的汇总条目 */
    hits: SearchHit[];
    /** 每站明细（含失败原因） */
    sites: SearchSiteStatus[];
    /** 总耗时 */
    elapsedMs: number;
}

/** 主进程出网层代取文本的返回 */
export interface NetFetchTextResult {
    ok: boolean;
    status: number;
    body: string;
    /** 最终地址（跟随重定向后） */
    finalUrl?: string;
    error?: string;
}

/**
 * 内置 BT 任务快照（与主进程 app/main/main.js 里的 btSnapshot 对齐）
 */
export type TorrentTaskStatus = 'metadata' | 'downloading' | 'seeding' | 'paused' | 'error';

export interface TorrentFileInfo {
    index: number;
    name: string;
    path: string;
    length: number;
}

export interface TorrentTaskSnapshot {
    id: string;
    name: string;
    status: TorrentTaskStatus;
    /** 0~1 */
    progress: number;
    downloaded: number;
    total: number;
    downloadSpeed: number;
    uploadSpeed: number;
    numPeers: number;
    etaMs: number;
    files: TorrentFileInfo[];
    outDir: string;
    error: string;
}

export interface TorrentStartOptions {
    magnet?: string;
    torrentPath?: string;
    torrentUrl?: string;
    site?: string;
    name?: string;
    outDir?: string;
    /** 只下载指定文件索引，为空 = 全下 */
    fileIndexes?: number[];
    /** 手动指定 peer（如 ['127.0.0.1:6881']），本机联调或 tracker 全挂时兜底 */
    addPeers?: string[];
}

/**
 * Electron 注入到渲染层的种子文件获取 API。
 *
 * 搜索本身不再需要 IPC —— 搜索引擎完整地待在 services/SearchService，
 * 用渲染层 fetch 直接请求各站点（代理配在 Chromium 会话上，自动生效）。
 * 只有"把 .torrent 落到磁盘"必须由主进程做（需要文件系统权限）。
 */
export interface ElectronTorrentFileAPI {
    /**
     * 下载 .torrent 种子文件并存盘。
     * 主进程持有站点白名单，渲染层传来的任意地址不会被无条件抓取（防 SSRF）。
     */
    fetchFile: (options: {
        url: string;
        title?: string;
        outDir?: string;
    }) => Promise<{ success: boolean; message?: string; path?: string; bytes?: number }>;
}

/**
 * 应用设置读取结果
 */
export interface AppSettingsSnapshot {
    success: boolean;
    /** SOCKS5 代理（'' = 不用）。应用自身出网优先用它。 */
    socksProxy?: string;
    /**
     * HTTP 代理（'' = 不用）。应用自身也可用它；**ffmpeg 只能用这个** ——
     * ffmpeg 的 -http_proxy 不认 SOCKS5。
     */
    httpProxy?: string;
    /** 当前实际生效的代理端点（'' 表示直连）；配了端口但连不上时这里为空 */
    applied: string;
    /**
     * 实际生效的隧道协议：'http' | 'socks5' | ''（直连时为空）。
     * 用户只填裸端口时由主进程探测得出，界面据此显示「经 …:10808（SOCKS5）」，
     * 让"填了 SOCKS 端口还是连不上"这类问题一眼可辨。
     */
    proxyProtocol?: string;
    /** ffmpeg 实际在用的 HTTP 代理（'' = ffmpeg 直连，例如只填了 SOCKS5 时） */
    ffmpegApplied?: string;
    /** AI 服务配置（OpenAI 兼容协议） */
    ai: AiConfig;
    message?: string;
}

/**
 * 保存代理端口的返回：normalized 是归一化后的值（如填 "10810" 得到 "127.0.0.1:10810"）
 */
export interface SaveProxyPortResult extends AppSettingsSnapshot {
    normalized: string;
}

/**
 * 保存 AI 配置的返回
 */
export interface SaveAiConfigResult {
    success: boolean;
    /** 归一化后真正落盘的配置；校验失败时回传当前生效的旧配置 */
    ai: AiConfig;
    message?: string;
}

/**
 * Electron 注入到渲染层的应用设置 API（主进程持久化，改完立即生效）
 */
export interface ElectronSettingsAPI {
    /** 读取当前设置与生效状态 */
    get: () => Promise<AppSettingsSnapshot>;
    /** 保存 SOCKS5 代理；留空表示不用，非法值会被拒绝并回传 message */
    setSocksProxy: (value: string) => Promise<SaveProxyPortResult>;
    /** 保存 HTTP 代理；留空表示不用。ffmpeg 只能用这个（不支持 SOCKS5）。 */
    setHttpProxy: (value: string) => Promise<SaveProxyPortResult>;
    /** 保存 AI 配置；字段非法会被拒绝并回传 message */
    setAiConfig: (value: AiConfig) => Promise<SaveAiConfigResult>;
    /**
     * 用给定配置发一次真实请求探活（不落盘），验证地址/密钥/模型是否可用。
     *
     * `reasoningEffort` 是映射后的下发取值：映射表在 AiService，
     * 主进程没有也不做映射，由渲染层算好传进来。
     * 传 `null` 表示明确不下发该参数（服务商不需要思考，或用户选了「不思考」）；
     * 缺省时才回落到配置里的档位。
     */
    testAiConfig: (value: AiConfig, reasoningEffort?: string | null) => Promise<AiTestResult>;
}

/**
 * Electron 注入到渲染层的内置 BT 下载引擎 API
 */
export interface ElectronTorrentAPI {
    /** 启动下载任务（magnet / torrentPath / torrentUrl 至少其一）；重复添加返回既有任务并置 duplicate */
    start: (options: TorrentStartOptions) => Promise<{ success: boolean; message?: string; taskId?: string; outDir?: string; duplicate?: boolean }>;
    /** 取消任务（默认同时删除未完成文件） */
    cancel: (taskId: string, deleteFiles?: boolean) => Promise<{ success: boolean; message?: string }>;
    /** 暂停任务 */
    pause: (taskId: string) => Promise<{ success: boolean; message?: string }>;
    /** 恢复任务 */
    resume: (taskId: string) => Promise<{ success: boolean; message?: string }>;
    /** 当前全部任务快照 */
    tasks: () => Promise<TorrentTaskSnapshot[]>;
    /** 打开任务目录（传 taskId 或目录路径） */
    openFolder: (target: string) => Promise<{ success: boolean; message?: string }>;
    /** 监听任务进度，返回取消订阅函数 */
    onProgress: (callback: (progress: TorrentTaskSnapshot) => void) => () => void;
}

/**
 * Electron 主进程与渲染进程桥接暴露的统一 API (preload 注入)
 */
export interface ElectronAPI {
    /** 获取当前宿主转码与下载能力 (如 FFmpeg) */
    getDownloadCapabilities: () => Promise<DownloadCapabilities>;
    /** 调用原生下载引擎保存媒体文件 */
    downloadMedia: (payload: DownloadMediaParams) => Promise<DownloadMediaResult>;
    /** 取消正在进行的媒体下载（kill 子进程/请求，并删掉半成品文件） */
    cancelMediaDownload: (url: string) => Promise<{ success: boolean; message?: string }>;
    /** 媒体下载实时进度，返回取消订阅函数 */
    onMediaDownloadProgress: (callback: (progress: MediaDownloadProgress) => void) => () => void;
    /**
     * 悬浮球推来的"加入播放列表"。返回取消订阅函数。
     *
     * 球是独立窗口（见 app/main/orbs.js），它自己的播放器不存在 —— 播放要
     * 发生在主窗口里。所以嗅探结果入列只能经主进程中转到这里。
     */
    onPlayMediaPush: (callback: (items: PlayMediaItem[]) => void) => () => void;
    /** 读取指定域名的 Cookie */
    getCookies: (url: string) => Promise<any[]>;
    /** 设置 Cookie 项 */
    setCookie: (details: any) => Promise<void>;
    /** 移除指定名称的 Cookie */
    removeCookie: (url: string, name: string) => Promise<void>;
    /** 画廊（多站点）API：按 site 分发，站点差异在主进程 registry 里 */
    gallery?: ElectronGalleryAPI;
    /** 默认站点（acgmho）的别名视图；与 gallery 走同一批 handler */
    acgmho?: ElectronAcgmhoAPI;
    /** 应用设置 API (可选模块) */
    settings?: ElectronSettingsAPI;
    /** Sukebei / Nyaa 资源搜索与种子 API (可选模块) */
    torrentFile?: ElectronTorrentFileAPI;
    /** 内置 BT 下载引擎 API (可选模块) */
    torrent?: ElectronTorrentAPI;
    /** 单文件 .gallery 打包保存 API (可选模块) */
    galleryPack?: ElectronGalleryPackAPI;
    /** SPG 源码留档 API (可选模块) */
    spg?: ElectronSpgAPI;
    /** 媒体库（磁盘目录即播放列表来源）API (可选模块) */
    library?: ElectronLibraryAPI;
}

/**
 * 媒体库里的一条文件（主进程扫盘产出）。
 *
 * 只带渲染层真正用到的两样东西：相对路径（决定分组与排序）和 `file://` 地址
 * （播放时换成 tpf:）。磁盘绝对路径不再单列一份 —— 它就是 `url` 解码后的结果，
 * 两份必然有一天对不上。大小/时间同理：界面上没有一处读它们。
 *
 * 也不带 `mediaType`：媒体判定住在 `shared/core/media.ts`，而主进程是纯 CJS、
 * import 不了 TS。硬在这里再放一份后缀表就是两份口径。
 */
export interface LibraryFileEntry {
    /** `file://` href（播放前会换成 tpf:，见 toPlayableUrl） */
    url: string;
    /** 相对库根的路径，统一 '/' 分隔 */
    relative: string;
}

/** 一次扫盘的结果 */
export interface LibrarySnapshot {
    /** 实际扫描的库根绝对路径 */
    root: string;
    /** 目录是否存在。false 不是错误：用户可能指向了一个还没建的目录 */
    exists: boolean;
    entries: LibraryFileEntry[];
    /** 命中条目上限，清单被截断 */
    truncated?: boolean;
    success?: boolean;
    /** 改库根失败时的原因 */
    message?: string;
}

/**
 * 媒体库 API。
 *
 * 播放列表不再接受手动导入：唯一来源是磁盘目录。`scan` 就是"刷新"，
 * `setRoot` 是"换一个目录并立刻重新加载"。
 */
export interface ElectronLibraryAPI {
    /** 扫当前库根 */
    scan: () => Promise<LibrarySnapshot>;
    /** 改库根并返回新路径的扫描结果（保存与扫描一次完成） */
    setRoot: (value: string) => Promise<LibrarySnapshot>;
}

/**
 * `spg.pick` 的回复。
 *
 * 单独命名是因为它有**三种**结果而不是两种：拿到源码、用户取消、失败。
 * 取消不是失败 —— 混在一起，用户按了取消就会看到一条报错。
 */
export interface SpgPickResult {
    success: boolean;
    /** 用户主动取消。与 success=false 分开，调用方据此决定要不要报错 */
    cancelled?: boolean;
    filePath?: string;
    /** 文件名（含后缀），用于推导工程名与留档名 */
    name?: string;
    /** 源码正文。主进程读好一起给：渲染层拿到路径也读不了文件 */
    content?: string;
    message?: string;
}

/**
 * SPG 源码留档与读取。
 *
 * 两个方向的落点都是**项目根的 .spg 目录**，由主进程决定（渲染层没有文件系统权限）。
 * 保存无对话框：生成完即落盘，用户不需要为此做任何操作。读取要弹系统文件框 ——
 * 因为 `<input type="file">` 无法指定初始目录，只能停在用户上次去过的地方。
 */
export interface ElectronSpgAPI {
    /**
     * 写入一份 SPG 源码。
     * `name` 只用于拼文件名，主进程会做文件名净化。
     */
    save: (payload: { code: string; name?: string }) => Promise<{
        success: boolean;
        filePath?: string;
        message?: string;
    }>;
    /** 从 .spg 目录里挑一份源码并读出内容（初始目录固定为项目根的 .spg） */
    pick: () => Promise<SpgPickResult>;
}

/**
 * 扩展后的全局 Window 接口声明，统一挂载强类型属性
 */
export interface AppWindow extends Window {
    /** Electron 桥接 API 实例 */
    electronAPI?: ElectronAPI;
}

/**
 * 集中获取强类型的应用窗口对象，杜绝 global 污染
 * @returns 包含 Electron 扩展的全局窗口对象
 */
export const getAppWindow = (): AppWindow => {
    return typeof window !== 'undefined' ? (window as unknown as AppWindow) : ({} as AppWindow);
};

/**
 * 安全获取注入的 ElectronAPI 实例。
 *
 * 返回 undefined 只意味着一件事：**preload 桥没加载**（加载故障）。
 * 它不是"另一种合法的运行环境"—— 本应用是桌面应用，永远在 Electron 里跑。
 * 所以调用点必须把 undefined 当故障报出来（提示重启），而不是静默降级。
 */
export const getElectronAPI = (): ElectronAPI | undefined => {
    return getAppWindow().electronAPI;
};

/**
 * ============================================================================
 * 7. ACGMHO 图集下载相关接口
 * ============================================================================
 */

/**
 * 画册探测返回元数据结构
 */
export interface GalleryProbeResult {
    /** 画册 ID (GID) */
    gid: string;
    /**
     * 来源站点 id（acgmho / ehentai …）。
     *
     * 必须由 provider 自己带上：后续的抓页、落盘、取消都要拿它回指同一个站点。
     * 缺了它就只能靠 gid 猜，而两个站点的 gid 空间互不相干（同号是两本书）。
     */
    site?: string;
    /** 画册标题名称 */
    title: string;
    /** 总页数 */
    totalPages: number;
    /**
     * 第一页图片缩略图或直链。
     *
     * 可能是**有时效的签名直链**（e-hentai 的 keystamp 最多 10 分钟失效）。
     * 因此它只用于"刚探测完的这一屏"，不能当封面长期展示、也不能跨会话复用：
     * 快照恢复后应改用 `poster`（稳定封面）。
     */
    firstImgUrl: string;
    /** 资源路径前缀 */
    prefix: string;
    /** 第一页页面地址（作品页，不是图片页） */
    firstPageUrl: string;
    /**
     * 第一页 HTML 原文（仅内存传递：下载/抓取复用它免去重下一遍第 1 页）。
     * 体积大，禁止进 localStorage（落盘前必须剔除，见 useAcgmho.StoredProbe）。
     */
    firstHtml?: string;

    // 多媒体扩展字段
    /** 媒体类型 */
    mediaType?: 'video' | 'audio' | 'image';
    /** ACG 内容分类 */
    category?: AcgCategory;
    /** 是否含有动态图片 */
    isAnimated?: boolean;
    /** 关联视频流地址 (若有) */
    videoUrl?: string;
    /** 封面海报地址（稳定地址，可长期展示与跨会话复用） */
    poster?: string;
    /** 音轨列表 (若有) */
    audioList?: Array<{ name: string; url: string; artist?: string; cover?: string; type?: string }>;
    /** 媒体时长格式化文本 */
    duration?: string;
}

/**
 * 启动画册下载任务的配置参数
 */
export interface GalleryDownloadOptions {
    /** 画册 ID (gid) 或画册网页 URL */
    gidOrUrl: string;
    /** 指定下载的页码范围 (如 "1-10,15", 可选，默认全本) */
    pages?: string;
    /** 自定义保存目标本地文件夹路径 */
    outDir?: string;
    /** 抓取请求间隔延迟 (毫秒，防风控防封禁) */
    delayMs?: number;
    /** 配套探测结果（gid+前缀双匹配时复用，防同名异站帖子串台） */
    probe?: GalleryProbeResult;
}

/**
 * 画册下载进度通知数据结构
 */
export interface GalleryDownloadProgress {
    /** 画册 ID (gid) */
    gid: string;
    /** 当前已处理的页码 */
    currentPage: number;
    /** 目标总页数 */
    totalPages: number;
    /** 当前已下载数据量 (字节数) */
    currentBytes: number;
    /** 估计总字节数 */
    totalBytes: number;
    /** 下载完成百分比 (0 ~ 100) */
    percent: number;
    /** 当前正在下载的图片直链地址 */
    currentUrl: string;
    /** 下载任务生命周期状态 */
    status: GalleryDownloadStatus;
    /** 状态文字说明或错误原因 */
    message?: string;
    /** 已保存到本地的完整文件路径列表 */
    savedFiles: string[];
}

/**
 * 画册单页下载元数据记录 (用于生成 manifest 清单)
 */
export interface GalleryRecord {
    /** 页码序号 (从 1 开始) */
    page: number;
    /** 页面网页 URL */
    page_url: string;
    /** 页面标题 */
    title?: string | null;
    /** 提取的原始图片直链 URL */
    img_url?: string | null;
    /** 图片 alt 属性或提示文字 */
    img_alt?: string | null;
    /** 本地保存相对文件名 */
    saved_as?: string;
    /** 文件大小 (字节) */
    bytes?: number;
    /** 下载失败时的错误描述 */
    error?: string;
}

/**
 * 画册下载归档 Manifest 清单文件结构
 */
export interface GalleryManifest {
    /** 画册 ID (gid) */
    gid: string;
    /** 画册标题 */
    title: string;
    /** 图片保存的基础相对路径目录 */
    base: string;
    /** 下载归档完成时间 (ISO 格式时间字符串) */
    downloadedAt: string;
    /** 包含的所有单页元数据记录 */
    records: GalleryRecord[];
}

/**
 * 边下边播落盘：单页保存完成记录（主进程 file-done 事件携带）
 */
export interface GallerySavedFile {
    /** 页码（从 1 开始） */
    page: number;
    /** 原始远程直链 */
    url: string;
    /** 页标题 */
    title?: string;
    /** 本地 file:// URL（可直接塞进播放列表） */
    localUrl: string;
    /** 本地绝对路径 */
    savedPath: string;
    /** 文件大小（字节） */
    bytes: number;
}

/**
 * 边下边播落盘任务配置
 */
export interface GallerySaveOptions {
    /** 作品数字 ID */
    gid: string;
    /** 来源站点 id：落盘目录按站点分根（不同站点同号 gid 是两本书） */
    site?: string;
    /** 任务键（prefix:gid，缺省由渲染层按 prefix 推导，主进程回传进度时原样带回） */
    taskKey?: string;
    /** 作品标题（用于目录徽标/manifest） */
    title?: string;
    /** 站点前缀（用于重建 Referer 防盗链） */
    prefix?: string;
    /** 详情页地址（写入徽标来源） */
    sourceUrl?: string;
    /** 总页数提示（写入徽标） */
    totalPages?: number;
    /** 待保存的图片直链（页码升序为佳） */
    items: { page: number; url: string; title?: string }[];
    /** 自定义保存目录（默认 Downloads/acgmho/\<prefix\>-\<gid\>） */
    outDir?: string;
}

/**
 * 边下边播落盘 · 媒体分支（视频/音声）任务配置。
 *
 * 与 GallerySaveOptions 分开而不是加一堆可选字段：媒体条目必须带 mediaType
 * （它决定传输方式 —— HLS 走 ffmpeg、音轨直连），也没有"总页数"这一说。
 * 混成一个类型的话，调用方少传一个 mediaType 就会静默退化成直链下载，
 * 落出一个装着 m3u8 文本的 .mp4。
 *
 * **媒体不是图集**：落盘产物是一份真正的视频/音频文件（文件名取作品标题），
 * 不写 manifest.json，不写 `.gallery` 徽标，也不用页码命名。
 */
export interface GallerySaveMediaOptions {
    /** 作品数字 ID */
    gid: string;
    /** 来源站点 id：落盘根目录按站点分（不同站点同号 gid 是两本书） */
    site?: string;
    /** 任务键（site:prefix:gid，缺省由主进程按站点推导，进度回包原样带回） */
    taskKey?: string;
    /** 作品标题：单项时就是文件名，多项时是容器目录名 */
    title?: string;
    /** 站点前缀（只进任务键，不进媒体路径 —— 媒体不套图集目录） */
    prefix?: string;
    /** 详情页地址（防盗链 Referer） */
    sourceUrl?: string;
    /** 待保存的媒体直链；数组顺序即保存顺序，没有"页"的概念 */
    items: { url: string; title?: string; mediaType?: string }[];
    /** 自定义保存目录（默认 Downloads/<站点>/，多项时其下再套一层作品标题） */
    outDir?: string;
}

/**
 * 边下边播落盘进度通知
 */
export interface GallerySaveProgress {
    /** 作品数字 ID */
    gid: string;
    /** 来源站点 id（多站点下同号 gid 是两本书，进度必须能区分） */
    site?: string;
    /** 任务键（prefix:gid）：同数字 gid 不同前缀的两本作品凭此区分进度 */
    taskKey?: string;
    /** 作品标题 */
    title?: string;
    /** 已落盘文件数 */
    doneFiles: number;
    /** 待保存文件总数 */
    totalFiles: number;
    /** 完成百分比（按文件数，0 ~ 100） */
    percent: number;
    /** 任务状态（复用下载状态机，另加 file-done 单页完成事件） */
    status: GalleryDownloadStatus | 'file-done';
    /** 状态文字说明 */
    message?: string;
    /** 落盘目录 */
    outDir?: string;
    /** 单页落盘完成时携带（status === 'file-done'） */
    file?: GallerySavedFile;
}

/**
 * 单文件包（.gallery 画廊 ZIP / .aibook 绘本 JSON）保存请求
 */
export interface GalleryPackSaveOptions {
    /** 建议文件名（不带路径，如 `我的画廊.gallery`）。后缀决定落盘类型与对话框过滤器 */
    fileName: string;
    /** 包字节 */
    data: ArrayBuffer;
}

/**
 * 单文件包保存结果
 */
export interface GalleryPackSaveResult {
    success: boolean;
    /** 用户取消了保存对话框 */
    cancelled?: boolean;
    /** 实际写入的绝对路径 */
    filePath?: string;
    /** 给用户的说明文字 */
    message?: string;
}

/**
 * Electron 注入的单文件包保存 API
 * （画廊 .gallery 与 AI 绘本 .aibook 共用，按 fileName 后缀区分类型）
 */
export interface ElectronGalleryPackAPI {
    /** 弹另存为对话框（默认下载目录 + 建议文件名），用户确认后写入 */
    savePack: (options: GalleryPackSaveOptions) => Promise<GalleryPackSaveResult>;
}

/**
 * 画册页面基础项数据
 */
export interface GalleryPageItem {
    /** 页码编号 */
    page: number;
    /** 本页图片直链（非详情页地址，可直接进播放列表/下载） */
    url: string;
    /** 页标题（如"标题 - P01/20"） */
    title: string;
    /** 图片 alt 描述 */
    alt?: string | null;
}

/**
 * 画册分页提取进度通知
 */
export interface GalleryFetchProgress {
    /** 画册 ID (gid) */
    gid: string;
    /** 本轮 run 标识（渲染层凭此丢弃过期 run 的进度） */
    runId?: string;
    /** 当前已抓取的页数 */
    current: number;
    /** 预计总页数 */
    total: number;
    /** 本次事件新增的单页（失败页为 null，渲染层凭它流式进播放列表） */
    item?: GalleryPageItem | null;
    /** 抓取阶段状态 */
    status: GalleryFetchStatus;
}

/**
 * ============================================================================
 * 8. ACG 详情探测与画廊分组
 * ============================================================================
 */

/**
 * ACG 详情探测归一化后的播放意图。
 *
 * 两条分支都不允许"拿别的资源冒充"：video 缺直链时不再拿封面图顶替、
 * audio 缺音轨时不再把页面地址当音频 —— 那会产生播不出的坏条目，
 * 表现为列表里点一下就报错。缺资源时回落成 kind:'none' 并给出 status 文案。
 */
export interface ResolvedProbeMedia {
    kind: 'video' | 'audio' | 'image' | 'none';
    streams: (Partial<VideoFile> & { url: string; title?: string })[];
    totalPages: number;
    /** kind 为 'none' 时说明缺了什么；有资源时为 null */
    status: string | null;
}

/** 图集后续页回包（主进程原样带回 runId，调用方凭空 runId 丢弃旧轮） */
export interface AcgRemainingPages {
    runId: string;
    pages: { url: string; title: string; page: number }[];
    errors: unknown[];
}

/** 从一批文件里识别出的一个画廊文件夹 */
export interface DetectedGallery {
    /** 分组唯一键 */
    groupId: string;
    /** 画廊名（徽标文件名） */
    name: string;
    /** 所在相对目录 */
    dir: string;
    /** 按页码升序排好的图片文件 */
    pages: { file: File; page: number }[];
    /** 徽标文件本身（不进播放列表，仅作凭证） */
    marker: File;
}

/** 一批导入文件按画廊分组后的结果 */
export interface SplitImportFiles {
    galleries: DetectedGallery[];
    /** 未被画廊收编的文件（含孤立徽标） */
    loose: File[];
    /** 孤立徽标（有 .gallery 但同目录无有效图片）：调用方可转为占位提示条目 */
    orphanMarkers: File[];
}

/** 打包源里的一张图：文件 + 它在画廊里的页码 */
export interface PackImage {
    file: File;
    page: number;
}

/** 从目录收集出的打包源 */
export interface CollectedPack {
    /** 所选根目录名（webkitdirectory 第一级；单文件/扁平选择为空） */
    root: string;
    /** 画廊名（.name 内容） */
    name: string;
    /** 按（页码，文件名）排好的图片 */
    images: PackImage[];
    /** 被无视的文件数（统计用，不报错） */
    ignoredFiles: number;
}

/** 单文件 .gallery（ZIP 包）解包结果 */
export interface UnpackedGallery {
    name: string;
    pages: PackImage[];
}

/**
 * 单文件夹画廊的徽标（`.gallery` 文件）正文。
 *
 * 只声明形状，不在这里生成：徽标正文由主进程 app/main/acgmhoService.js 的
 * writeGalleryOutputs 落盘（它才是写文件的那一侧）。这里曾有一个
 * buildGalleryManifest() 生成器，但从未被任何调用方使用、字段集也已与
 * 实际写出的内容漂移，故只保留类型。
 *
 * 注意与上面的 {@link GalleryManifest} 不是一回事：那个是**下载归档**的清单
 * （含 records 列表），这个是**单文件夹画廊**的徽标，两者字段集没有交集。
 */
export interface GalleryMarkerManifest {
    format: 'the-play-gallery/1';
    title: string;
    gid?: string;
    artist?: string;
    sourceUrl?: string;
    totalPages: number;
    createdAt: string;
}

/**
 * ============================================================================
 * 9. Agent 工作空间
 * ============================================================================
 *
 * 引擎与它的宿主接口都在 `extension/src/agent/`：Agent 是浏览器侧的能力
 * （要 tabId、chrome.cookies、页面主世界执行），应用侧没有任何调用者。
 *
 * 这里只留 `AgentState` 与它引用的记录类型 —— 它们是**界面契约**，
 * 悬浮球按这个形状渲染，而 `shared/core/agent-export.ts`
 * 也按 `AgentMessage[]` 导出会话 Markdown。
 */

export interface AgentState {
    messages: AgentMessage[];
    /**
     * 全部会话的元信息，按创建时刻倒序（新的在最前）。**至少一条**：
     * 引擎不让自己落到零会话 —— 没有会话时连"提问"都没有地方可落。
     */
    sessions: AgentSessionMeta[];
    /** 当前会话的 id。上面的 `messages` 就是它的消息 */
    activeSessionId: string;
    status: AgentRunStatus;
    error: string;
    /**
     * 现在能不能改历史、能不能换会话（删除 / 回退 / 清空 / 新建 / 切换 / 删除会话）。
     *
     * 运行中或压缩中为 false。运行中是因为主循环正拿着 messages 追加，此刻改动会和
     * 它的下一次 appendMessage 抢同一个数组；压缩中是因为摘要调用的锚点算在开始时
     * 那一刻，历史一变这次调用就白跑。**快照与每一个这样的动作共用同一个判据**
     * （引擎里的 locked），界面据此禁用按钮，而不是让用户点了没反应。
     */
    canEdit: boolean;
    /** 会话累计 token 统计（含当前上下文占用） */
    usage: AgentUsage;
    /**
     * 上下文是否已达硬门槛。为 true 时输入框禁用，且 send() 直接拒绝。
     *
     * 与 canCompact 正交：门槛到了但消息太少时（按当前档位算不出可压的内容），
     * 压缩救不了，只能清空 —— 界面必须分别处理这两种情况。
     */
    contextFull: boolean;
    /**
     * 现在压缩有没有意义：按当前档位压缩后至少能少发送 1 条原文，按钮才启用。
     *
     * 与 contextFull 正交：前者是"满了"，后者是"压得动吗"。合成一个判据会让用户
     * 在两件不同的事之间猜。
     */
    canCompact: boolean;
    /** 正在压缩中（摘要调用在途）。界面据此禁用按钮并显示进度 */
    compacting: boolean;
    /** 当前压缩档位（0.4 / 0.6 / 0.8 / 1），落盘持久化 */
    compactRatio: number;
    actions: {
        send: (prompt: string) => Promise<void>;
        stop: () => void;
        clear: () => void;
        /**
         * 新建一条会话并切过去。
         *
         * 已达 `MAX_SESSIONS` 时返回 false 并写一条 error —— 界面上那句"为什么
         * 建不出来"必须由这里给，而不是让按钮点了没反应。
         */
        newSession: () => Promise<boolean>;
        /**
         * 把导出的 `.md` 会话文件反向导入成一条新会话并切过去。
         *
         * 解析失败、已达会话上限、运行中/压缩中时返回 false 并写一条 error
         * —— 与其它会话动作同一个回执口径，界面据快照的 error 说明原因。
         */
        importSession: (markdown: string) => Promise<boolean>;
        /**
         * 切换会话。返回是否切成功。
         *
         * 运行中 / 压缩中一律拒绝：主循环正拿着当前这份 messages 追加，中途换一份
         * 会让这一轮的结果落进**另一条会话**，而"哪条会话得到了这些消息"没有答案。
         */
        switchSession: (id: string) => Promise<boolean>;
        /**
         * 给会话改名。空串表示恢复自动名字（第一条提问）。
         *
         * 长度由引擎截断（`agentSessionTitle` 同一把尺子），调用方不必自己裁。
         */
        renameSession: (id: string, title: string) => void;
        /**
         * 删除一条会话，连同它的历史。返回是否删成功。
         *
         * 只剩一条时拒绝：会话数是"至少一条"的不变式，删空了就没有地方落提问了
         * （要清掉内容请用 clear）。
         */
        deleteSession: (id: string) => Promise<boolean>;
        /** 删除单条消息体（只删这一条，不牵连同轮的其他消息） */
        removeMessage: (id: string) => void;
        /**
         * 回退到某次压缩之前：删掉这条分界线及之后的全部分界线，保留所有原文
         * 消息。运行中 / 压缩中拒绝（与其它改历史的动作共用 canEdit 闸门）。
         */
        revertCompaction: (id: string) => void;
        /**
         * 回退到某条消息**之前**：这条连同它之后的全部移除。
         *
         * 与 removeMessage 同一粒度（都只认这一条），差别在于一个删中间、
         * 一个砍尾巴。返回该条的提问原文供填回输入框；这条不是用户提问时返回空串。
         */
        rewindTo: (id: string) => string;
        /**
         * 把分界线之后的完整累积上下文（上次摘要 + 全部原文）压成结构化摘要，
         * 压缩后按当前档位只保留末尾一段原文。
         *
         * **只由用户手动触发，没有自动压缩。** 压缩会改写上下文并多花一次模型调用，
         * 这两样代价都不该由程序替他决定；程序只负责在 contextFull 时拦住他。
         * 原文与压缩记录都保留，用户可以通过分界线回退。
         *
         * 返回压缩记录；无可压消息或正在运行 / 压缩中时返回 null。
         */
        compact: () => Promise<AgentCompaction | null>;
        /**
         * 切换压缩档位（0.4 / 0.6 / 0.8 / 1）。非法值直接忽略 ——
         * 界面只会从 COMPACT_RATIOS 里选，这里是防手写调用传错。
         */
        setCompactRatio: (ratio: number) => void;
    };
}

/**
 * ============================================================================
 * 10. 播放列表与 AI 绘本入列
 * ============================================================================
 */

/**
 * AI 绘本入列的一页。
 *
 * `file` 与 `url` 二选一：生成器直接产出 File；从 .aibook 导入时图片是
 * 内联 data URL，调用方先转成 Blob URL 再传 url。
 */
export interface AiBookEntryPage {
    /** 该页图片（生成器路径），有 file 时优先用它建条目 */
    file?: File | null;
    /** 该页图片地址（导入路径：blob: 或 http(s)） */
    url?: string;
    /** 该页文案 */
    text: string;
    /** 该页已缓存的语音（Base64 PCM，可选） */
    audio?: string;
}

/**
 * 当前项在其所属分组内的页码位置。
 * 画廊成组时页码必须相对本组计算：直接拿 playlist 全局下标展示，
 * 看第 3 页会显示成“第 137 项”，首项/末项跳转还会跳到别的作品去。
 */
export interface PagePosition {
    /** 组内序号（1 起；无选中项为 0） */
    index: number;
    /** 组内总项数 */
    total: number;
    /** 组首项在 playlist.files 中的下标 */
    firstIndex: number;
    /** 组末项在 playlist.files 中的下标 */
    lastIndex: number;
    /** 是否处于多页分组（画廊成组） */
    grouped: boolean;
}

/** 一次「刷新本地文件状态」的结果，供界面给一句能看懂的反馈 */
export interface UsePlayReturn {
    state: PlayerState;
    playlist: PlaylistState;
    /**
     * 媒体库根目录（绝对路径）。
     *
     * 播放列表就是它的镜像：改这里不会自己重扫，调 `setLibraryRoot` 才会。
     * 界面把它当输入框的初值用，所以必须是"当前生效值"而不是用户正在输入的草稿。
     */
    libraryRoot: string;
    /**
     * 视频元素引用。写成结构类型而不是 React.RefObject：
     * meta 要被 Node 回归测试直接编译，那里没有 React 的类型。
     * 形状与 useRef 的返回完全一致。
     */
    videoRef: { current: HTMLVideoElement | null };
    currentFile: VideoFile | null;
    mediaError: string | null;
    /**
     * 非致命警告：播放继续，但内容有缺失（如 HLS 源站丢了分片，已跳过）。
     * 与 mediaError 分开：错误是"播不了"，需要用户手动关掉；
     * 警告是"能播但少了点东西"，会自动消失，不该用红色错误横幅吓人。
     */
    mediaWarning: string | null;
    /** 当前项的组内页码位置（非分组项按整列表计算） */
    pageInfo: PagePosition;
    methods: {
        play: () => Promise<void>;
        pause: () => void;
        /**
         * 切换播放/暂停。返回「本次是否真的改变了播放态」：
         * 静态页（画廊占位/other）与文档没有播放态，此时返回 false，
         * 调用方据此决定要不要弹「播放中」提示。
         */
        togglePlay: () => boolean;
        /**
         * 跳转到指定时刻。返回「本次是否真的跳了」：直播或时长未知的源上
         * 跳转无效并返回 false，调用方据此决定要不要弹「+10s」提示。
         */
        seek: (time: number) => boolean;
        setVolume: (volume: number) => void;
        setPlaybackRate: (rate: number) => void;
        setPlaybackMode: (mode: PlaybackMode) => void;
        setObjectFit: (fit: ObjectFitMode) => void;
        toggleMute: () => void;
        toggleFullscreen: (element?: HTMLElement | null) => void;
        togglePip: () => Promise<void>;
        /**
         * AI 绘本成组入列：每页一张图 + 一段文案，groupType='ai-book'。
         * 播放器识别到该组会切到「绘本阅读器」版式（左图右文），而不是普通图片浏览。
         */
        addAiBook: (name: string, pages: AiBookEntryPage[]) => void;
        /** 绘本朗读语音缓存写回（按条目 id） */
        cacheAudioData: (fileId: string, base64: string) => void;
        /** 追加一条网络流并跳转到它（自动播放由加载流程统一发起） */
        addStream: (url: string, name?: string, mediaType?: MediaType) => void;
        addMultipleStreams: (streams: (Partial<VideoFile> & { url: string; title?: string })[], autoPlayFirst?: boolean) => void;
        appendStreams: (streams: (Partial<VideoFile> & { url: string; title?: string })[]) => void;
        /** 有序合并：同 groupId 的图集页按 page 升序归位（迟到/重试的页插回正确位置），当前看到的那页锚定不动 */
        mergeOrderedStreams: (streams: (Partial<VideoFile> & { url: string; title?: string })[], groupId?: string) => void;
        selectTrack: (index: number) => void;
        nextTrack: (manual?: boolean) => void;
        prevTrack: () => void;
        /** 顺序翻页（图集/文档专用）：无视 Random/SingleLoop/StopAfter，永远按列表顺序走 */
        nextPage: () => void;
        prevPage: () => void;
        /**
         * 重新扫一遍库根，用它替换播放列表里**来自磁盘的部分**。
         *
         * 这就是侧栏那个「刷新」：列表是目录的镜像，刷新 = 重新读目录，
         * 而不是去逐个回查"这条还在不在"。当前播放位置按 url 锚定，
         * 文件还在就停在原处，被删了就落到邻近位置。
         */
        refreshLibrary: () => Promise<LibrarySnapshot>;
        /**
         * 改库根并立即重新加载。
         *
         * 保存与扫盘在主进程一次完成：分两次调用时，用户可能在两次之间又改了输入框，
         * 结果会扫到另一条路径上去。
         */
        setLibraryRoot: (value: string) => Promise<LibrarySnapshot>;
        clearError: () => void;
        /** 关掉非致命警告横幅（如"已跳过 N 个失效分片"） */
        clearWarning: () => void;
    };
}

/**
 * ============================================================================
 * 11. 磁力搜索与 ACGMHO 图集保存
 * ============================================================================
 */

export interface MagnetSearchState {
    q: string;
    /** 搜索分区：表站 or 里站。必选，UI 上是一组二选一分段控件 */
    group: SiteGroup;
    sort: SearchSort;
    minSeeders: number;
}

export type AcgSaveTaskStatus = 'saving' | 'completed' | 'cancelled' | 'error';

/** 一次「保存整本图集到磁盘」的任务 */
export interface AcgSaveTask {
    /** 作品数字 ID（任务键） */
    gid: string;
    title: string;
    totalFiles: number;
    doneFiles: number;
    percent: number;
    status: AcgSaveTaskStatus;
    message: string;
    outDir?: string;
    updatedAt: number;
}

/**
 * ============================================================================
 * 12. 音频引擎：编译产物与和弦
 * ============================================================================
 */

/** 非致命提示。代码能编译，但某些写法大概率不是作者本意 */
export interface SPGWarning {
    message: string;
    line: number;
}

/** 一次编译的产物 */
export interface ParseResult {
    instruments: Map<string, InstrumentDef>;
    sequences: Map<string, SequenceDef>;
    effects: EffectDef[];
    mix: MixTrack[];
    tempo: number;
    masterVolumeConfig: number;
    /** 调性（如 C / Am / F#），供 LLM 自查与 UI 显示 */
    key: string;
    /** 音阶类型 */
    scale: string;
    /** 摇摆量 0~1 */
    swing: number;
    /** 编译过程中收集的非致命提示 */
    warnings: SPGWarning[];
}

/** 内置鼓组一件乐器的合成参数 */
export interface DrumSpec {
    model: 'membrane' | 'noise' | 'metallic';
    /** 基频 (Hz) */
    freq: number;
    /** 音高包络深度（半音） */
    pitchAmount: number;
    /** 音高包络衰减 (秒) */
    pitchDecay: number;
    /** 振幅衰减 (秒) */
    decay: number;
    /** 噪声层混合比 (0~1) */
    noise: number;
    /** 噪声层滤波器类型 */
    noiseFilter: BiquadFilterType;
    /** 噪声层滤波频率 (Hz) */
    noiseFreq: number;
    /** 噪声层 Q */
    noiseQ: number;
    /** 金属层的非谐比率 */
    ratios?: number[];
    /** 基础增益 */
    gain: number;
    /** 高通清理低频泥浆 (Hz) */
    highpass?: number;
}

/** 和弦声部排列方式 */
export type VoicingStyle = 'close' | 'open' | 'drop2' | 'spread';

/** 解析出的和弦符号 */
export interface ChordSymbol {
    /** 根音音名（不带八度） */
    root: string;
    /** 原始性质文本（规范化前） */
    quality: string;
    /** 转位低音音名；无则为 null */
    bass: string | null;
    /** 相对根音的半音音程 */
    intervals: number[];
}

/**
 * ============================================================================
 * 13. 组件 Props 与对外 ref
 * ============================================================================
 */

export interface GalleryPanelProps {
    onBack: () => void;
    currentUrl?: string;
    onBrowseInPlayer?: (gallery: {
        title: string;
        gid?: string;
        pages: { url: string; title: string; page?: number }[];
    }) => void;
    /**
     * 纯媒体直推（视频 / 音频）：调用方把条目直接进播放列表，不建画廊分组。
     * mediaType 必须原样带过去：ACG 音声作品的「音轨」是 HLS（.m3u8）地址，
     * 下游若按 URL 重新推断只会看到 .m3u8，会把 mp3 音轨判成流媒体、
     * 进而被播放器的「视频」筛选吞掉。类型由探测结果决定，不由扩展名决定。
     * artist 同理必须带过去：艺术家只在探测结果里，在这一层丢掉之后，
     * 音频视图的署名一行就永远是空的。
     */
    onPlayMediaStreams?: (pages: { url: string; title: string; mediaType?: MediaType; artist?: string }[]) => void;
    onAppendToPlayer?: (
        pages: { url: string; title: string; page?: number }[],
        gid?: string
    ) => void;
    onMergeToPlayer?: (
        pages: { url: string; title: string; page?: number }[],
        gid?: string
    ) => void;
}

export interface TorrentPanelProps {
    onBack: () => void;
}
