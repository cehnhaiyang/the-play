import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { AgentMessage, AgentSessionMeta, AgentUsage, CookieItem, HeaderRule, TamperRule } from '../domain/types';
import {
    AGENT_SESSION_TITLE_MAX,
    buildCookieData,
    collectDroppedRules,
    decodeJwt,
    exportAgentSession,
    findCookieByKey,
    isFieldRuleDropped,
    isHeaderRuleDropped,
    pickJwtCandidates,
    ruleTargetKey,
} from '../engine/support/index';
import {
    agentAction,
    bridge,
    bridgeConnected,
    onBridgeEvent,
    onBridgeStatus,
    PanelShell,
    rewindTo,
    TerminalIcon,
} from './panel-kit';
import type { AgentAction, EngineSnapshot } from './panel-kit';

/**
 * Agent 面板页：入口 + 对话面板 + 四个数据页签。
 *
 * ## 为什么是一个文件
 *
 * 这三块只有这一个窗口用。判据是**生命周期是否耦合**，不是行数：面板与页签
 * 共用同一份 `rules` 状态、同一个保存去抖、同一份 `error`，拆成两个文件之后
 * 改一边的接口另一边编译期毫无提示。入口本来就只有七行，单独留着也没有信息量。
 *
 * ## 阅读顺序
 *
 * 对话面板 → 消息行 → 四个页签 → 入口（文件末尾）。
 *
 * 共用件（外壳、桥、图标）在 `panel-kit.tsx`。
 */

/**
 * 上下文占用。只给量级 —— 精确到个位的数字每秒都在变，读它没有意义
 */
const formatTokens = (usage?: AgentUsage): string => {
    const n = usage?.contextTokens ?? 0;
    if (n >= 1000) return `${(n / 1000).toFixed(0)}k tok`;
    return `${n} tok`;
};

/**
 * 会话在列表上的名字。
 *
 * `title`（用户起的）空着就回落到 `autoTitle`（第一条提问）—— 这两个字段由引擎
 * 分别存（见 AgentSessionMeta），这里只负责把它们拼成一行。条数一起带上：
 * 几条会话的名字都长得像"帮我看看…"时，条数是唯一能看出"哪条真干过活"的东西。
 */
const sessionLabel = (session: AgentSessionMeta): string =>
    `${session.title || session.autoTitle}（${session.messageCount} 条）`;

/**
 * 会话条上三个按钮的样式。
 *
 * 它们长得完全一样（同级、同权重），写三遍就是三处可能改漏的地方 ——
 * 而漏掉的那一个不会报错，只会在悬停时颜色不一样。
 */
const SESSION_BUTTON = 'h-7 shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-40';

/**
 * 压缩档位候选。
 *
 * 与插件的 `COMPACT_RATIOS`（`agent/prompt.ts`）逐字一致。这里再写一份而不是
 * import：面板页与 SW 是两个独立的运行环境，互相 import 会把对方的整个依赖图拖
 * 进来（见 panel-kit.tsx 里 AgentAction 那段）。而档位是**用户界面**的事实
 * —— 传一个插件不认的值时引擎直接忽略（`setCompactRatio` 自己校验取值），
 * 不会静默改成别的档位。
 */
const COMPACT_RATIOS = [0.4, 0.6, 0.8, 1] as const;

/**
 * Agent 面板页。
 *
 * ## 它只是一个视图
 *
 * 引擎（多条会话的历史、主循环、工具派发）在插件的 service worker 里，模型调用在
 * offscreen 文档里，页面执行在 chrome.debugger 上。这个窗口做三件事：
 *
 *   1. 把用户输入转成 `agent-action` 桥请求；
 *   2. 订阅 `agent-snapshot` 与 `agent-delta`，把引擎状态画出来；
 *   3. 显示插件连没连上。
 *
 * 会话（新建 / 切换 / 改名 / 删除）也走这条路：列表来自快照的 `sessions`，四个动作
 * 是四条 `agent-action`。这里**一个会话字段都不存** —— 存一份就会与引擎那份漂移，
 * 而"哪一份是对的"没有答案。
 *
 * ## 为什么不做乐观更新
 *
 * 用户点了"发送"，本地**不**先把这条消息插进列表，而是等引擎推回快照。
 * 乐观更新在这里会撒谎：引擎可能因为 `contextFull` 或 `busy` 直接拒绝，
 * 那条消息就永远停在界面上，而引擎根本没收到。
 *
 * 流式增量是唯一的例外（它逐字到达，等快照太慢），但那也是引擎推来的。
 *
 * ## 快照是权威，增量只是加速
 *
 * `agent-delta` 用来让文字实时滚起来，`agent-snapshot` 才是真值。所以每收到
 * 一次快照就丢掉本地累积的增量 —— 两者叠加会让文字重复一遍。
 *
 * ## 五个页签
 *
 * 「对话」「规则」「请求头」「存储」「JWT」。后四个不是装饰：
 *
 *  · **规则 / 请求头**：模型改的规则立刻生效但不落盘，用户必须能看见它改了什么，
 *    并且能自己写规则（不是所有篡改都值得让模型代劳）。
 *  · **存储 / JWT**：Agent 改页面时最常问的两个问题 —— "这个值到底存在哪"、
 *    "这个 token 里有什么"。不能查就只能反复让模型去读，慢且费上下文。
 */

/** 页签清单。顺序即显示顺序：对话在最前，JWT 在最后 */
type AgentTab = 'chat' | 'rules' | 'headers' | 'storage' | 'jwt';

const AGENT_TABS: { id: AgentTab; label: string }[] = [
    { id: 'chat', label: '对话' },
    { id: 'rules', label: '规则' },
    { id: 'headers', label: '请求头' },
    { id: 'storage', label: '存储' },
    { id: 'jwt', label: 'JWT' },
];

/**
 * 一个页签面板。
 *
 * 四个数据页共用同一个壳（同一段 className），而 `role` / `id` / `aria-labelledby`
 * 必须与页签条那边的按钮**一一对应**：抄四遍就有三遍可能抄错，而抄错不会有任何
 * 报错 —— 屏幕阅读器只是报不出面板的名字。
 */
const TabPanel = ({ id, children }: { id: AgentTab; children: ReactNode }) => (
    <div
        id={`agent-tabpanel-${id}`}
        role="tabpanel"
        aria-labelledby={`agent-tab-${id}`}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3"
    >
        {children}
    </div>
);

/**
 * 面板顶部的一条横幅。
 *
 * 「没连上插件 / 桥的报错 / 引擎的报错 / 上下文已满」四种情况都要出现，样式各写
 * 一遍的话，改一次边框色就得改四处 —— 而漏掉的那一处不会有任何提示。
 */
const Banner = ({ tone, children }: { tone: 'amber' | 'rose'; children: ReactNode }) => (
    <div className={`shrink-0 border-b px-3 py-2 text-[12px] leading-relaxed ${tone === 'rose'
        ? 'border-rose-200 bg-rose-50 text-rose-800'
        : 'border-amber-200 bg-amber-50 text-amber-800'}`}
    >
        {children}
    </div>
);

/**
 * 一次规则保存的结果。
 *
 * 是对象而不是布尔：连着两次都保存成功时，布尔的取值没有变化，React 会因为
 * `Object.is` 相等**直接跳过这次更新**，`SaveHint` 的 effect 也就不再重跑 ——
 * 症状是"已保存"只在第一次保存后出现过，之后存多少次都不再提示。
 */
type RulesSave = { ok: boolean };

const AgentPanel = ({
    onOpenSettings,
    onClose,
    open = true,
}: {
    onOpenSettings?: () => void;
    onClose?: () => void;
    /** 浮层当前是否展开。收起时 DOM 保留、尺寸不缩，滚动位置靠它恢复 */
    open?: boolean;
}) => {
    const [snapshot, setSnapshot] = useState<EngineSnapshot | null>(null);
    const [streaming, setStreaming] = useState<{ content: string; reasoning: string } | null>(null);
    const [input, setInput] = useState('');
    const [error, setError] = useState('');
    const [connected, setConnected] = useState(true);
    const [tab, setTab] = useState<AgentTab>('chat');
    /** 面板当前是否展开，用来恢复滚动位置 */
    const panelOpen = open;
    /** 当前展开的是哪条压缩分界线之前的消息；新压缩换了分界线 id，自然重新收起 */
    const [historyExpandedFor, setHistoryExpandedFor] = useState<string | null>(null);

    /**
     * 正在改名的那条会话 id，以及输入框里的草稿。`null` = 没有在改名。
     *
     * 存 id 而不是布尔：改名的过程中当前会话可能被切走（别处的动作、或引擎自己
     * 拒绝了一次切换），布尔会让这次改名落到"现在这条"上 —— 而那不是用户要改的
     * 那一条。
     */
    const [renaming, setRenaming] = useState<string | null>(null);
    const [renameDraft, setRenameDraft] = useState('');

    /** 导入导出的 .md 会话文件：隐藏的文件选择框由「导入」按钮触发 */
    const importInputRef = useRef<HTMLInputElement | null>(null);

    /* 篡改规则。**唯一权威在插件**（tamper-get / tamper-set），这里只是它的一个视图 */
    const [rules, setRules] = useState<{ interceptRules: TamperRule[]; requestRules: TamperRule[]; headerRules: HeaderRule[] }>({
        interceptRules: [],
        requestRules: [],
        headerRules: [],
    });
    /** 规则的最后一次保存结果。`null` = 还没改过，不显示任何提示 */
    const [rulesSave, setRulesSave] = useState<RulesSave | null>(null);
    /**
     * 草稿版本号，以及**已被插件确认**的版本号。
     *
     * 切到数据页签会重新拉一次规则（模型可能刚用 `tamper` 工具改过），而那次读取
     * 可能是在本地改动**之前**发出的，也可能是在改动还没送出去的那 400ms 里发出去的。
     * 拿它写回本地就抹掉了用户刚敲的字；更糟的是下一次保存会以这份旧值当底整个发出去，
     * 等于把上一次编辑撤回。所以判据是"本地还有没有未确认的改动"：只有没有时，
     * 插件那份才是权威。
     */
    const rulesRev = useRef(0);
    const rulesAckRev = useRef(0);
    /** 当前活动标签页地址。存储页与 JWT 页按它取数据 */
    const [activePage, setActivePage] = useState('');

    /*
     * 流式增量的按帧合并缓冲。
     *
     * 放 ref 而不是 state：它只是"还没提交到画面的那一小段"，读它的人只有
     * 那个 rAF 回调，进 state 等于每次追加都多一次渲染 —— 正是要避免的事。
     */
    const pendingDelta = useRef({ content: '', reasoning: '' });
    const deltaRaf = useRef<number | null>(null);

    /*
     * 丢掉"还没提交到画面的那一小段"。
     *
     * 只清 streaming 不够：增量先攒在 ref 里、下一个动画帧才提交，而一个回答的
     * 最后几个 token 与定稿快照几乎同时到达 —— 快照收起气泡之后，那一帧又把
     * 缓存的尾巴提交回来，列表下面于是多出一段**刚刚定稿过的文字**，
     * 一直挂到下一步的快照才消失。
     */
    const dropPendingDelta = useCallback(() => {
        if (deltaRaf.current !== null) {
            window.cancelAnimationFrame(deltaRaf.current);
            deltaRaf.current = null;
        }
        pendingDelta.current = { content: '', reasoning: '' };
    }, []);

    /*
     * 自动滚到底。
     *
     * 必须**先看用户在哪**再决定滚不滚：他一直往上翻着看历史时，新内容一来就
     * 把他拽回底部，等于在读的过程中被抢走滚动条。判据是"离底 40px 以内"，
     * 留一点余量给"刚好贴着底但差几像素"的情况。
     */
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const stickToBottom = useRef(true);
    /** 收起前最后看到的滚动位置（离底时用于精确恢复） */
    const lastScrollTop = useRef(0);

    const onScroll = useCallback(() => {
        const box = scrollRef.current;
        if (!box) return;
        /*
         * 浮层收起时 display:none 会让滚动容器高度变成 0，浏览器随之把
         * scrollTop 夹到顶部并补一次 scroll 事件。那不是用户滚动，不能覆盖
         * 收起前的位置。
         */
        if (!panelOpen || box.clientHeight < 120) return;
        lastScrollTop.current = box.scrollTop;
        stickToBottom.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    }, [panelOpen]);

    /* 桥的连接状态：扩展内消息通道常驻，直接视为已连接 */
    useEffect(() => {
        void (async () => setConnected(await bridgeConnected()))();
        return onBridgeStatus(setConnected);
    }, []);

    /*
     * 拿一次当前快照：面板可能刚展开，而引擎早就跑过好几轮了。
     */
    useEffect(() => {
        if (!connected) return;
        void (async () => {
            try {
                const res = await bridge<{ snapshot: EngineSnapshot }>('agent-snapshot');
                setSnapshot(res.snapshot);
                setError('');
            } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
            }
        })();
    }, [connected]);

    useEffect(() => onBridgeEvent((event, payload) => {
        if (event === 'agent-snapshot') {
            setSnapshot(payload as EngineSnapshot);
            // 快照是权威：它已经含了定稿内容，本地累积的增量必须丢掉 ——
            // 包括还没提交到画面的那一帧，见 dropPendingDelta
            dropPendingDelta();
            setStreaming(null);
            return;
        }
        if (event === 'agent-delta') {
            const delta = payload as { content?: string; reasoning?: string };
            /*
             * 用 ref 累积、按帧提交，不直接在回调里 setState。
             *
             * 增量是按 token 到达的，一次回答能来几百上千条。每条都 setState
             * 就是每次一个 React 渲染 —— 而渲染的是整块面板。合并到动画帧之后，
             * 上限变成"每帧一次"，观感完全一样（人眼分辨不出帧内的中间态），
             * 开销按帧数收敛。
             */
            pendingDelta.current.content += delta.content || '';
            pendingDelta.current.reasoning += delta.reasoning || '';
            if (deltaRaf.current !== null) return;
            deltaRaf.current = window.requestAnimationFrame(() => {
                deltaRaf.current = null;
                const { content, reasoning } = pendingDelta.current;
                pendingDelta.current = { content: '', reasoning: '' };
                setStreaming((prev) => ({
                    content: (prev?.content || '') + content,
                    reasoning: (prev?.reasoning || '') + reasoning,
                }));
            });
        }
    }), [dropPendingDelta]);

    /* 卸载时把在途的那一帧取消，否则窗口关掉之后还会 setState 一次 */
    useEffect(() => () => dropPendingDelta(), [dropPendingDelta]);

    /**
     * 拉一次篡改规则与当前页面。
     *
     * 只在连上桥之后拉，理由同上面那个快照 effect。**每次切到规则/请求头/
     * 存储/JWT 页时也拉一次** —— 模型可能刚用 `tamper` 工具改过规则，
     * 而那条改动不经桥推事件（它改的是引擎内存，不是 UI 状态）。
     */
    const isDataTab = tab === 'rules' || tab === 'headers' || tab === 'storage' || tab === 'jwt';

    useEffect(() => {
        if (!connected || !isDataTab) return;
        void (async () => {
            try {
                const [res, page] = await Promise.all([
                    bridge<{ rules: { interceptRules: TamperRule[]; requestRules: TamperRule[]; headerRules: HeaderRule[] } }>('tamper-get'),
                    bridge<{ pageUrl: string }>('sniffer-active-page'),
                ]);
                // 本地还有未确认的改动：这份读取已经过期，见 rulesRev
                if (rulesRev.current === rulesAckRev.current) setRules(res.rules);
                setActivePage(page.pageUrl || '');
                setError('');
            } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
            }
        })();
    }, [connected, isDataTab]);

    /**
     * 保存规则（去抖）。
     *
     * ## 为什么必须去抖
     *
     * 输入框是受控的，每敲一个字符就会调到这里。而 `tamper-set` 不只是写一次
     * 存储 —— 它还会 `chrome.scripting.executeScript` 把整个钩子**重新注入页面**。
     * 不去抖的话，打一个 "is_vip" 就是 6 次脚本注入，每敲一下卡一下。
     *
     * 400ms：够短到用户松手就生效，够长到一次连续输入只落一次。
     * 界面**立刻**更新（下面那行 setRules），所以去抖不影响手感。
     */
    const saveTimer = useRef<number | null>(null);

    const saveRules = useCallback((next: typeof rules) => {
        setRules(next);
        setError('');
        rulesRev.current += 1;
        if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => {
            saveTimer.current = null;
            const sentRev = rulesRev.current;
            void (async () => {
                try {
                    const result = await bridge<{ saved: boolean }>('tamper-set', next);
                    setRulesSave({ ok: result.saved });
                    setConnected(true);
                } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                    setRulesSave({ ok: false });
                    setConnected(await bridgeConnected());
                } finally {
                    /*
                     * 这一次尝试有结论了（成功或失败都算），本地草稿不再需要保护。
                     * 用 max 而不是直接赋值：两个保存可以同时在途，先发的后回时
                     * 不能把版本号退回去。
                     */
                    rulesAckRev.current = Math.max(rulesAckRev.current, sentRev);
                }
            })();
        }, 400);
    }, []);

    /* 卸载时取消在途的保存：面板关掉之后那个定时器还会跑一次，而它没有意义 */
    useEffect(() => () => {
        if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    }, []);

    /** 发一个动作给引擎 */
    const act = useCallback(async (action: AgentAction): Promise<unknown> => {
        setError('');
        try {
            const result = await agentAction(action);
            setConnected(true);
            return result;
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            setConnected(await bridgeConnected());
            return null;
        }
    }, []);

    const send = useCallback(() => {
        const text = input.trim();
        if (!text) return;
        // 立刻清空输入框：引擎会推回快照，那条消息随后出现在列表里。
        // 不清空的话用户会以为没发出去而再点一次。
        setInput('');
        void act({ type: 'send', prompt: text }).then((result) => {
            /*
             * 桥这一层失败（preload 缺失、host 没起来）时 act 返回 null，而那次
             * 发送根本没到引擎 —— 输入框却已经被清空了，用户刚写的一段话就没了。
             * 只在输入框还空着的时候放回去，免得压掉他重新打的字。
             */
            if (result === null) setInput((current) => (current ? current : text));
        });
    }, [act, input]);

    /**
     * 导入导出的 `.md` 会话文件：读文本后交给引擎解析成新会话。
     *
     * 解析在引擎（插件）那一侧做 —— 「会话的权威在插件」这条边界不破：
     * 面板只负责把文件内容送过去，导入失败的原因由引擎写进 error 再经快照画出来。
     * 选完立刻清空 input.value，否则同一个文件选第二次不会触发 change。
     */
    const importSessionFile = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        setError('');
        try {
            const markdown = await file.text();
            await act({ type: 'import-session', markdown });
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        }
    }, [act]);

    const openImportPicker = useCallback(() => {
        setError('');
        importInputRef.current?.click();
    }, []);

    /**
     * 回退到某条消息之前。
     *
     * 把该条的提问填回输入框 —— 用户的意图几乎总是"改一下再问一遍"，
     * 而回退已经把那条连同之后的全部删了。不填回去等于让他凭记忆重打。
     *
     * **输入框里有东西时先问一句**：覆盖是静默的，而那段字没有任何副本
     * （回退只把提问还回来，不会还他正在写的内容）。问在调用之前 ——
     * 拒绝了就连消息都不删，而不是删完再吞掉他的草稿。
     */
    const rewind = useCallback(async (id: string) => {
        if (input.trim() && !window.confirm('回退会把这条提问填回输入框，覆盖你正在写的内容。继续？')) {
            return;
        }
        setError('');
        try {
            const prompt = await rewindTo(id);
            if (prompt) setInput(prompt);
            setConnected(true);
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            setConnected(await bridgeConnected());
        }
    }, [input]);

    const state = snapshot;

    /*
     * 超限提示只是一句气泡：引擎侧不再把它写成消息（那会进上下文），所以这里也不该常驻。
     * 触发源是 `contextFull` 的翻转 —— 两道闸门（发送入口、轮内每步）都会拒绝，
     * 按某次调用的返回值判断会漏掉另一种。
     */
    const [limitNotice, setLimitNotice] = useState(false);
    /** 超限有两个来源：历史本身就超（contextFull），或引擎拒绝本轮时的 error */
    const limitHit = Boolean(state?.contextFull) || state?.error === '上下文超限，请先压缩';
    useEffect(() => {
        if (!limitHit) return;
        setLimitNotice(true);
        const timer = window.setTimeout(() => setLimitNotice(false), 3000);
        return () => window.clearTimeout(timer);
    }, [limitHit]);

    const sessions = state?.sessions || [];
    const activeSession = sessions.find((session) => session.id === state?.activeSessionId);

    /**
     * 会话的四个动作：新建 / 切换 / 改名 / 删除。
     *
     * 都只发一条 `agent-action` 给引擎 —— 会话的权威在插件那边（历史与存储都在它
     * 手里），面板这边一个字段都不存。所以列表要等引擎推回快照才变，理由与"为什么
     * 不做乐观更新"同一条：被拒绝的动作会永远停在界面上，而引擎根本没收到。
     */
    const startRename = useCallback((session: AgentSessionMeta) => {
        /*
         * 草稿填**用户起的那个名字**，不是列表上显示的那个：显示的可能是自动名字
         * （第一条提问），把自动名字填进输入框再确认一次，就等于把它固化成了
         * 用户起的名字 —— 之后回退掉那条提问，名字也不会跟着回去了。
         */
        setRenameDraft(session.title);
        setRenaming(session.id);
    }, []);

    const commitRename = useCallback(() => {
        const id = renaming;
        setRenaming(null);
        if (!id) return;
        void act({ type: 'rename-session', id, title: renameDraft });
    }, [act, renameDraft, renaming]);

    const removeSession = useCallback((session: AgentSessionMeta) => {
        // 问在调用之前：删掉的历史没有任何副本（导出是手动的一步，程序替不了）
        if (!window.confirm(`删除会话「${session.title || session.autoTitle}」？它的全部消息会一起删掉。`)) return;
        setRenaming(null);
        void act({ type: 'delete-session', id: session.id });
    }, [act]);

    /*
     * 还没收到快照时状态是**未知**，不是"正在跑"。
     *
     * `state?.status !== 'idle'` 在 state 为 null 时左边是 undefined，于是未知被
     * 判成忙 —— 冷启动那一刻输入框禁用、标题写着"正在执行…"、还多出一个停止按钮；
     * 而快照取不回来时（桥连上了、引擎没应答）这一串会永久停在那个状态，
     * 用户连字都打不进去。
     */
    const busy = state ? state.status !== 'idle' : false;
    const messages = state?.messages || [];

    /*
     * 能不能改历史**只问引擎**（快照里的 canEdit），不在这里重算一遍。
     *
     * 这里原先是 `state?.canEdit !== false && !busy`：同一个判据存了两份，而本地
     * 那份用的正是 `status !== 'idle'` —— 引擎在 send() 一开始就置 busy，status
     * 却要等第一次请求发出才变，于是那段窗口里界面亮着「回退 / 删除」，
     * 点下去引擎拒绝，什么也不会发生。
     */
    const canEdit = state?.canEdit === true;

    /*
     * 上下文边界。
     *
     * 引擎只按**最新**一条分界线重建上下文（splitByCompaction），所以分界线
     * 之前的消息虽然全部保存在对话流里，但不会进下一次请求。把这一段整体
     * 收起并不挂载 DOM；用户点开后才渲染，避免长历史把面板拖慢。
     */
    let lastBoundaryIndex = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i].compaction?.summary) {
            lastBoundaryIndex = i;
            break;
        }
    }
    const hiddenMessages = lastBoundaryIndex > 0 ? messages.slice(0, lastBoundaryIndex) : [];
    const activeMessages = lastBoundaryIndex >= 0 ? messages.slice(lastBoundaryIndex) : messages;
    const lastBoundaryId = lastBoundaryIndex >= 0 ? messages[lastBoundaryIndex].id : '';
    const hiddenExpanded = !!lastBoundaryId && historyExpandedFor === lastBoundaryId;
    const hiddenSummaryCount = hiddenMessages.filter((m) => m.compaction?.summary).length;
    const activeCount = activeMessages.length;
    const activeFirstNumber = lastBoundaryIndex >= 0 ? lastBoundaryIndex + 1 : 1;
    const contextStatus = messages.length === 0
        ? '将提交 0 条消息'
        : lastBoundaryIndex >= 0
            ? activeCount === 1
                ? `将提交 1 条消息：摘要 #${activeFirstNumber}`
                : `将提交 ${activeCount} 条消息：摘要 #${activeFirstNumber} + 原文 #${activeFirstNumber + 1}–#${messages.length}`
            : messages.length === 1
                ? '将提交 1 条消息：#1'
                : `将提交 ${messages.length} 条消息：#1–#${messages.length}`;

    const renderMessage = (message: AgentMessage, index: number) => (
        <MessageRowMemo
            key={message.id}
            number={index + 1}
            message={message}
            canEdit={canEdit}
            onRemove={() => void act({ type: 'remove-message', id: message.id })}
            onRewind={() => void rewind(message.id)}
            onRevertCompaction={() => void act({ type: 'revert-compaction', id: message.id })}
        />
    );

    /*
     * 重新展开时恢复滚动位置。
     *
     * 浮层 DOM 常驻但曾收起，浏览器会把滚动容器的 scrollTop 夹掉；
     * 收起前若在底部，直接回到底部（新消息可能在这期间累积），否则恢复收起前
     * 的精确位置。放在 layout effect 里，发生绘制之前就位，不会先看到顶部再跳。
     */
    useLayoutEffect(() => {
        if (!panelOpen) return;
        const restore = () => {
            const box = scrollRef.current;
            if (!box) return;
            box.scrollTop = stickToBottom.current ? box.scrollHeight : lastScrollTop.current;
        };
        restore();
        // 面板从收起恢复成展开可能晚一帧生效，等布局落定后再补一次
        const raf = window.requestAnimationFrame(restore);
        return () => window.cancelAnimationFrame(raf);
    }, [panelOpen]);

    /*
     * 贴底滚动。
     *
     * 用 useLayoutEffect 而不是 useEffect：要在**浏览器绘制之前**把位置定好，
     * 否则会看到内容先出现在下面、再跳一下。
     *
     * 依赖里必须有快照版本号：条数不变的改写（同一段历史被重算成更高的内容）
     * 不会触发这个 effect，那时"贴底"就悄悄失效了。多设一次 scrollTop 没有代价。
     */
    useLayoutEffect(() => {
        if (!panelOpen) return;
        const box = scrollRef.current;
        if (!box || !stickToBottom.current) return;
        box.scrollTop = box.scrollHeight;
    }, [panelOpen, messages.length, state?.revision, streaming?.content, streaming?.reasoning]);

    /*
     * 页签条。
     *
     * 放在**标题栏下面**而不是塞进标题栏：标题栏宽度有限，五个页签加上
     * 停止/清空/收起会全部挤成单字。独立一行还能给每个页签足够的点击面积。
     *
     * 用**完整**的 tablist 语义（role / aria-selected / 方向键 / roving tabindex）：
     * 只加一半比不加更误导 —— 屏幕阅读器会宣布"页签"，而键盘用户按方向键
     * 什么也不会发生。
     */
    const onTabKeyDown = useCallback((event: React.KeyboardEvent<HTMLButtonElement>) => {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        const jump = event.key === 'Home' ? 0 : event.key === 'End' ? AGENT_TABS.length - 1 : -1;
        if (step === 0 && jump < 0) return;
        event.preventDefault();
        const next = jump >= 0
            ? AGENT_TABS[jump]
            : AGENT_TABS[(AGENT_TABS.findIndex((entry) => entry.id === tab) + step + AGENT_TABS.length) % AGENT_TABS.length];
        setTab(next.id);
        // 焦点必须跟着走：roving tabindex 下，焦点留在旧页签上会让方向键失效
        document.getElementById(`agent-tab-${next.id}`)?.focus();
    }, [tab]);

    const tabBar = (
        <nav
            role="tablist"
            aria-label="Agent 面板"
            className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-slate-200 bg-slate-50/70 px-2 py-1.5 scrollbar-hide"
        >
            {AGENT_TABS.map((entry) => (
                <button
                    key={entry.id}
                    id={`agent-tab-${entry.id}`}
                    type="button"
                    role="tab"
                    aria-selected={tab === entry.id}
                    /*
                     * 只给当前页签挂 aria-controls：面板是**按需挂载**的（存储/JWT
                     * 打开时才去读页面），此刻只有它那个 panel 真的在 DOM 里 ——
                     * 指向一个不存在的 id 是无效引用。
                     */
                    aria-controls={tab === entry.id ? `agent-tabpanel-${entry.id}` : undefined}
                    // roving tabindex：Tab 进出页签条只停一次，页签之间用方向键走
                    tabIndex={tab === entry.id ? 0 : -1}
                    onClick={() => setTab(entry.id)}
                    onKeyDown={onTabKeyDown}
                    className={`shrink-0 rounded-lg px-3 py-1.5 text-[12px] transition ${tab === entry.id
                        ? 'bg-fuchsia-50 font-semibold text-fuchsia-700 ring-1 ring-inset ring-fuchsia-200/80'
                        : 'font-medium text-slate-600 hover:bg-white hover:text-slate-900'
                        }`}
                >
                    {entry.label}
                </button>
            ))}
        </nav>
    );

    const toolbar = (
        <>
            {onOpenSettings && (
                <button
                    type="button"
                    onClick={onOpenSettings}
                    title="服务商与模型配置"
                    className="h-7 shrink-0 rounded-lg border border-transparent px-2.5 text-[12px] font-medium text-slate-600 transition hover:border-slate-200 hover:bg-white hover:text-slate-900"
                >
                    设置
                </button>
            )}
            {/*
              压缩也能停。判据是"有没有在途的模型调用"，不是"主循环在不在跑"：
              压缩是空闲时发起的一次独立调用，而它可能跑几十秒（摘要调用）。
              只按 busy 判的话，压缩中那个按钮不会出现 —— 而它恰恰最需要出现。
            */}
            {(busy || state?.compacting) && (
                <button
                    type="button"
                    onClick={() => void act({ type: 'stop' })}
                    className="h-7 shrink-0 rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-[12px] font-semibold text-rose-700 transition hover:bg-rose-100"
                >
                    停止
                </button>
            )}
            <button
                type="button"
                onClick={() => void act({ type: 'clear' })}
                disabled={busy || messages.length === 0}
                className="h-7 shrink-0 rounded-lg border border-transparent px-2.5 text-[12px] font-medium text-slate-600 transition hover:border-slate-200 hover:bg-white hover:text-slate-900 disabled:opacity-40"
            >
                清空
            </button>
        </>
    );
    /**
     * 会话条：切换 + 新建 / 改名 / 删除。
     *
     * 放在对话页**消息列表之上**，而不是塞进标题栏：标题栏已经装着停止与清空，
     * 而这里有一个选择器加三个按钮。
     *
     * 切换用原生 `<select>`：它做的就是"选中另一项"，原生控件自带键盘操作、
     * 下拉定位与点击外面收起，自绘要把这些重做一遍而每一处漏掉都不报错。
     *
     * 运行中禁用切换与增删（`!canEdit`），**但不禁用改名**：引擎那边改名一个字
     * 都不碰历史（见 renameSession），拦它只会让用户以为改名坏了。
     */
    const sessionBar = sessions.length > 0 && (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-slate-200 bg-white px-2.5 py-2">
            {renaming ? (
                <>
                    <input
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onKeyDown={(e) => {
                            // Enter 确认、Esc 放弃。与输入框那边一致：不拦 IME 组合中的 Enter
                            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                commitRename();
                            }
                            if (e.key === 'Escape') setRenaming(null);
                        }}
                        // 焦点本来就该落在刚刚打开的这个输入框里
                        autoFocus
                        maxLength={AGENT_SESSION_TITLE_MAX}
                        aria-label="会话名"
                        placeholder="会话名（留空则用第一条提问）"
                        className="h-7 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 text-[12px] text-slate-900 outline-none placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15"
                    />
                    <button
                        type="button"
                        onClick={commitRename}
                        className="h-7 shrink-0 rounded-lg bg-fuchsia-600 px-2.5 text-[11px] font-semibold text-white transition hover:bg-fuchsia-500"
                    >
                        确定
                    </button>
                    <button
                        type="button"
                        onClick={() => setRenaming(null)}
                        className="h-7 shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
                    >
                        取消
                    </button>
                </>
            ) : (
                <>
                    <select
                        value={state?.activeSessionId || ''}
                        onChange={(e) => {
                            setRenaming(null);
                            void act({ type: 'switch-session', id: e.target.value });
                        }}
                        disabled={!canEdit}
                        aria-label="切换会话"
                        title={canEdit ? '切换会话' : '运行中不能切换会话'}
                        className="h-7 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 text-[12px] text-slate-800 outline-none transition hover:border-slate-300 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 disabled:opacity-40"
                    >
                        {sessions.map((session) => (
                            <option key={session.id} value={session.id}>{sessionLabel(session)}</option>
                        ))}
                    </select>
                    <button
                        type="button"
                        onClick={() => void act({ type: 'new-session' })}
                        disabled={!canEdit}
                        title="新建会话"
                        className={SESSION_BUTTON}
                    >
                        新建
                    </button>
                    <button
                        type="button"
                        onClick={() => activeSession && startRename(activeSession)}
                        disabled={!activeSession}
                        title="给当前会话起个名字"
                        className={SESSION_BUTTON}
                    >
                        改名
                    </button>
                    <button
                        type="button"
                        onClick={() => activeSession && removeSession(activeSession)}
                        disabled={!canEdit || sessions.length <= 1}
                        // 只剩一条时按钮是灰的，这里把原因说清楚，而不是让人猜
                        title={sessions.length <= 1 ? '只剩一条会话，不能删除' : '删除当前会话'}
                        className={SESSION_BUTTON}
                    >
                        删除
                    </button>
                </>
            )}
        </div>
    );

    return (
        <PanelShell
            label="Agent"
            hint={
                !connected
                    ? '插件未连接'
                    : !state
                        ? '正在读取…'
                        : state.compacting
                            ? '正在压缩上下文…'
                            : busy
                                ? '正在执行…'
                                : `上下文 ${formatTokens(state.usage)} · 下次 ${activeCount} 条`
            }
            accent="from-fuchsia-500 via-purple-500 to-indigo-500"
            icon={<TerminalIcon className="h-6 w-6" />}
            toolbar={toolbar}
            onClose={onClose}
        >
            {!connected && (
                <Banner tone="amber">
                    没有连上扩展后台。请确认扩展已在浏览器中加载并启用；
                    需要 sandbox 时请先运行 <code className="font-mono">node bAgent/host/install.js</code> 并重启浏览器。
                </Banner>
            )}

            {/* 两条横幅说同一件事，只留一条 */}
            {error && connected && <Banner tone="rose">{error}</Banner>}

            {state?.error && !error && state.error !== '上下文超限，请先压缩' && (
                <Banner tone="amber">{state.error}</Banner>
            )}

            {limitNotice && (
                <div className="pointer-events-none absolute bottom-28 left-1/2 z-20 -translate-x-1/2 rounded-xl bg-slate-900 px-3.5 py-2 text-[12px] font-medium text-white shadow-lg">
                    上下文超限，请先压缩
                </div>
            )}

            {tabBar}

            {tab === 'rules' && (
                <TabPanel id="rules">
                    {/*
                      规则不落盘就等于没配 —— 而"引擎会跳过这条"是最容易让人
                      白费功夫的一处：面板显示启用中，页面里什么都没发生。
                      提示条与引擎的丢弃判据共用一份（collectDroppedRules）。
                    */}
                    {droppedHint(rules) && (
                        <div className="mb-2.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] leading-relaxed text-amber-800">
                            {droppedHint(rules)}
                        </div>
                    )}
                    <RulesTab rules={rules} onChange={saveRules} />
                    <SaveHint save={rulesSave} />
                </TabPanel>
            )}

            {tab === 'headers' && (
                <TabPanel id="headers">
                    {droppedHint(rules) && (
                        <div className="mb-2.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] leading-relaxed text-amber-800">
                            {droppedHint(rules)}
                        </div>
                    )}
                    <HeadersTab headers={rules.headerRules} onChange={(headerRules) => saveRules({ ...rules, headerRules })} />
                    <SaveHint save={rulesSave} />
                </TabPanel>
            )}

            {tab === 'storage' && (
                <TabPanel id="storage">
                    <StorageTab pageUrl={activePage} />
                </TabPanel>
            )}

            {tab === 'jwt' && (
                <TabPanel id="jwt">
                    <JwtTab pageUrl={activePage} />
                </TabPanel>
            )}

            {tab === 'chat' && (
                /*
                 * 对话页不是单纯的滚动容器（它是"滚动区 + 输入区"两段），所以不用
                 * TabPanel，但 role/id 必须与页签条那边对得上。
                 */
                <div
                    id="agent-tabpanel-chat"
                    role="tabpanel"
                    aria-labelledby="agent-tab-chat"
                    className="flex min-h-0 flex-1 flex-col"
                >
                    {sessionBar}
                    <div
                        aria-live="polite"
                        className={`flex shrink-0 items-center gap-1.5 border-b border-slate-200/80 px-3 py-1.5 text-[11px] tabular-nums ${state?.contextFull ? 'bg-amber-50 font-medium text-amber-800' : 'bg-slate-50/70 text-slate-600'}`}
                    >
                        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${state?.contextFull ? 'bg-amber-500' : 'bg-emerald-500'}`} aria-hidden="true" />
                        <span>{contextStatus}</span>
                    </div>
                    <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                        {messages.length === 0 && !streaming ? (
                            <div className="p-5">
                                <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4">
                                    <p className="text-[13px] font-semibold text-slate-800">已就绪，输入指令即可开始</p>
                                    <p className="mt-1.5 text-[12px] leading-relaxed text-slate-600">
                                        在已登录的页面里执行脚本。模型可以直接调用页面自己的函数、读带凭证的
                                        fetch 结果，并在跨页面导航后继续同一轮任务。
                                    </p>
                                </div>
                            </div>
                        ) : (
                            <ul className="divide-y divide-slate-200/80">
                                {hiddenMessages.length > 0 && (
                                    <li className="bg-slate-50 px-3 py-2">
                                        <button
                                            type="button"
                                            onClick={() => setHistoryExpandedFor(hiddenExpanded ? null : lastBoundaryId)}
                                            className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 text-left text-[11px] text-slate-700 transition hover:border-slate-300 hover:bg-slate-50"
                                            title={hiddenExpanded ? '收起分界线之前的消息' : '展开分界线之前的消息'}
                                        >
                                            <span className="font-semibold text-slate-800">分界线前消息已收起</span>
                                            <span className="font-mono text-slate-500">
                                                #1–#{hiddenMessages.length} · {hiddenMessages.length} 条
                                            </span>
                                            {hiddenSummaryCount > 0 && (
                                                <span className="font-medium text-fuchsia-700">含 {hiddenSummaryCount} 次历史压缩摘要</span>
                                            )}
                                            <span className="ml-auto shrink-0 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                                                {hiddenExpanded ? '收起' : '展开'}
                                            </span>
                                        </button>
                                    </li>
                                )}
                                {hiddenExpanded && hiddenMessages.map((message, index) => renderMessage(message, index))}
                                {activeMessages.map((message, index) => renderMessage(
                                    message,
                                    messages.length - activeMessages.length + index,
                                ))}
                            </ul>
                        )}

                        {streaming && (streaming.content || streaming.reasoning) && (
                            <StreamingBubble content={streaming.content} reasoning={streaming.reasoning} />
                        )}
                    </div>

                    <div className="shrink-0 border-t border-slate-200 bg-slate-50/80 p-2.5">
                        {/*
                          次要动作放在输入框上方，不占标题栏。
                          标题栏宽有限，塞进「停止 / 压缩 / 导出 /
                          简洁 / 清空 / 收起」六个按钮会把标签挤到看不见；
                          排不下时允许换行，而不是被裁掉。
                        */}
                        <div className="mb-2 flex flex-wrap items-center gap-1.5">
                            <button
                                type="button"
                                onClick={() => void act({ type: 'compact' })}
                                disabled={busy || state?.compacting || !state?.canCompact}
                                title="把分界线之后的完整累积上下文压成摘要；压缩后按档位只保留末尾原文，分界线上可回退"
                                className="h-7 shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
                            >
                                {state?.compacting ? '压缩中…' : '压缩上下文'}
                            </button>
                            <span className="h-3.5 w-px bg-slate-200" aria-hidden="true" />
                            <button
                                type="button"
                                onClick={() => exportAgentSession(messages)}
                                disabled={messages.length === 0}
                                title="导出完整会话（含推理过程）"
                                className="h-7 shrink-0 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
                            >
                                导出
                            </button>
                            <button
                                type="button"
                                onClick={() => exportAgentSession(messages, { includeReasoning: false })}
                                disabled={messages.length === 0}
                                title="导出不含推理过程的版本（适合分享）"
                                className="h-7 shrink-0 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
                            >
                                简洁版
                            </button>
                            <input
                                ref={importInputRef}
                                type="file"
                                accept=".md,.markdown,text/markdown"
                                className="hidden"
                                onChange={(e) => void importSessionFile(e)}
                            />
                            <button
                                type="button"
                                onClick={openImportPicker}
                                disabled={!canEdit}
                                title={canEdit ? '导入导出的 .md 会话文件为新会话' : '运行中不能导入会话'}
                                className="h-7 shrink-0 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
                            >
                                导入
                            </button>
                            <div className="ml-auto flex shrink-0 items-center gap-1">
                                <span
                                    className="text-[11px] font-medium text-slate-600"
                                    title="压缩档位：压缩后只发送末尾对应比例的原文（0.6 = 只留 40%，1 = 只留摘要）"
                                >
                                    档位
                                </span>
                                {/*
                                  压缩档位：只决定压缩后保留末尾多少原文（0.4 留六成、
                                  0.6 留四成、0.8 留两成、1 只留摘要）。摘要器每次都读
                                  分界线之后的完整累积上下文，与档位无关。
                                  它是**用户的选择**而不是模型能改的东西 —— 压缩会改写上下文，
                                  留多少该由人定。所以按钮放在这里而不是让模型调。
                                */}
                                <div className="flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5">
                                    {COMPACT_RATIOS.map((ratio) => (
                                        <button
                                            key={ratio}
                                            type="button"
                                            onClick={() => void act({ type: 'set-compact-ratio', ratio })}
                                            disabled={busy || state?.compacting}
                                            className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums transition disabled:opacity-40 ${state?.compactRatio === ratio
                                                ? 'bg-white font-semibold text-fuchsia-700 shadow-sm'
                                                : 'text-slate-600 hover:text-slate-900'
                                                }`}
                                        >
                                            {ratio}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>
                        <div className="flex items-end gap-1.5">
                            <textarea
                                value={input}
                                onChange={(e) => setInput(e.target.value)}
                                onKeyDown={(e) => {
                                    // Enter 发送，Shift+Enter 换行。与聊天界面一致；
                                    // 不拦 IME 组合中的 Enter，否则中文输入法选词会误发。
                                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                        e.preventDefault();
                                        send();
                                    }
                                }}
                                rows={2}
                                placeholder="Enter 发送，Shift+Enter 换行"
                                disabled={busy || state?.contextFull}
                                className="min-h-[56px] max-h-40 flex-1 resize-none rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-[13px] leading-relaxed text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 disabled:bg-slate-100 disabled:opacity-60"
                            />
                            <button
                                type="button"
                                onClick={send}
                                disabled={busy || !input.trim() || state?.contextFull}
                                className="h-[56px] shrink-0 rounded-xl bg-indigo-600 px-4 text-[13px] font-semibold text-white shadow-sm transition hover:bg-indigo-500 active:bg-indigo-700 disabled:opacity-40"
                            >
                                发送
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </PanelShell>
    );
};

/* ========================================================================== */
/* 保存提示                                                                    */
/* ========================================================================== */

/**
 * 规则的保存结果。
 *
 * 只有**失败**才值得一直显示。成功那条 2 秒后自己消失 —— 常驻的"已保存"
 * 会让人以为它说的是"当前草稿已保存"，而实际上它说的是"上一次保存成功了"。
 * `save === null`（还没改过）时什么都不画。
 */
const SaveHint = ({ save }: { save: RulesSave | null }) => {
    const [visible, setVisible] = useState(save !== null);

    useEffect(() => {
        if (save === null) return;
        setVisible(true);
        // 失败不自动消失：用户必须看到它，否则会以为规则已经存住了
        if (!save.ok) return;
        const timer = window.setTimeout(() => setVisible(false), 2000);
        return () => window.clearTimeout(timer);
    }, [save]);

    if (save === null || !visible) return null;

    return (
        <p className={`mt-2.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium ${save.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'}`}>
            {save.ok
                ? '已保存并对当前页面生效。'
                : '规则已对当前页面生效，但写入本地存储失败（配额可能已满）—— 重启浏览器后会丢失。'}
        </p>
    );
};

/* ========================================================================== */
/* 消息行                                                                      */
/* ========================================================================== */

/** 正文语气。三次判断不值得 useMemo：每次快照都是新的消息对象，依赖永远在变 */
const bodyTone = (message: AgentMessage): string => {
    if (message.role === 'user') return 'text-slate-900';
    if (message.role === 'assistant') return 'text-slate-800';
    if (message.role === 'notice') return 'text-amber-800';
    return message.ok === false ? 'text-rose-800' : 'text-emerald-800';
};

const rowSurface = (message: AgentMessage): string => {
    if (message.role === 'user') return 'border-l-2 border-l-indigo-400 bg-slate-50/75';
    if (message.role === 'notice') return 'border-l-2 border-l-amber-400 bg-amber-50/55';
    if (message.role === 'tool') {
        return message.ok === false
            ? 'border-l-2 border-l-rose-400 bg-rose-50/45'
            : 'border-l-2 border-l-emerald-400/80 bg-white';
    }
    return 'border-l-2 border-l-transparent bg-white';
};

const MessageRow = ({
    number,
    message,
    canEdit,
    onRemove,
    onRewind,
    onRevertCompaction,
}: {
    number: number;
    message: AgentMessage;
    canEdit: boolean;
    onRemove: () => void;
    onRewind: () => void;
    onRevertCompaction: () => void;
}) => {
    const [expanded, setExpanded] = useState(false);

    const tone = bodyTone(message);

    /*
     * 界面自己补的提示（notice）与模型说的话必须分开标。
     *
     * 它长得和助手气泡一模一样，内容却是"（模型本轮没有返回内容，已停止。）"
     * 这种界面文案 —— 不标出来，用户会以为那是模型自己说的。导出件里两边
     * 早就分开了（见 agent-export.ts 的 sectionHeading）。
     */
    const badge = message.role === 'notice' ? '界面提示' : message.label || message.tool || message.role;

    /*
     * 工具消息分两层画。
     *
     * `content` 是这一步的**说明**：模型发起的调用写的是它自己的 intent
     * （一批里的几条共用同一个，带 1/N 序号），协议错误那条写的是诊断结论。
     * `result` 才是工具真正返回的东西。
     *
     * 从前只画 result，于是对话流里只剩一串返回值 —— "它为什么去读这个字段"
     * 没有任何答案，而那正是复盘时要问的第一句。
     */
    const intent = message.role === 'tool' ? message.content.trim() : '';
    const body = message.result || (message.role === 'tool' ? '' : message.content);

    /*
     * 折叠长结果。
     *
     * 工具返回值动辄几 KB，全展开会把对话冲得没法看。但**不能截断** ——
     * 用户排查时正要看那段原文，所以给一个展开开关而不是切片。
     */
    const long = body.length > 400;
    const shown = expanded || !long ? body : `${body.slice(0, 400)}…`;

    /*
     * 复制整条。
     *
     * 工具返回值动辄几 KB，用鼠标在里面选中再拖过面板边界很容易失手，而
     * "把这段报错/数据发给别人"恰恰是它最常见的用途。`navigator.clipboard`
     * 在 file:// 下需要安全上下文，拿不到时静默失败即可 —— 文字本身还能手动选。
     *
     * 复制的是**说明 + 结果**：只复制 result 会把"它当时想干什么"那一行丢掉，
     * 而收件人正是靠那句话判断这次调用对不对。
     */
    const [copied, setCopied] = useState(false);
    /*
     * "已复制"那 1.2s 的定时器要能取消：行可能在它到点之前就被卸载（下一版快照
     * 把它换掉），那时这次 setState 打在已卸载的组件上 —— React 18 之后不警告、
     * 也无副作用，但没必要留一个在途的定时器。
     */
    const copyTimer = useRef<number | null>(null);
    useEffect(() => () => {
        if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    }, []);
    const copyText = [intent, body].filter(Boolean).join('\n\n');
    const onCopy = useCallback(() => {
        void navigator.clipboard?.writeText(copyText).then(() => {
            setCopied(true);
            if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
            copyTimer.current = window.setTimeout(() => {
                copyTimer.current = null;
                setCopied(false);
            }, 1200);
        }).catch(() => undefined);
    }, [copyText]);

    /* 压缩分界线单独画：它既不是模型说的话也不是用户的提问 */
    if (message.compaction) {
        const compaction = message.compaction;
        return (
            <li className="border-y border-fuchsia-200/80 bg-fuchsia-50/55 px-3.5 py-2.5">
                <div className="mb-1.5 flex items-center gap-2">
                    <span className="rounded bg-fuchsia-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-fuchsia-800">
                        #{number}
                    </span>
                    <span className="h-px flex-1 bg-fuchsia-200" />
                    <span className="text-[11px] font-semibold text-fuchsia-800">上下文已压缩</span>
                    <span className="h-px flex-1 bg-fuchsia-200" />
                </div>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-600">
                    <span>已压缩 {compaction.coveredMessages} 条</span>
                    <span className="font-mono tabular-nums">{compaction.beforeTokens} → {compaction.afterTokens} tok</span>
                    {compaction.overBudget && <span className="font-semibold text-amber-800">压缩后仍超预算</span>}
                    <button
                        type="button"
                        onClick={() => setExpanded((v) => !v)}
                        className="rounded px-1.5 py-0.5 font-medium text-fuchsia-700 transition hover:bg-fuchsia-100 hover:text-fuchsia-900"
                    >
                        {expanded ? '收起摘要' : '查看摘要'}
                    </button>
                    <button
                        type="button"
                        onClick={onRevertCompaction}
                        disabled={!canEdit}
                        title={canEdit ? '回退这次及之后的压缩，保留全部消息' : '运行中或压缩中不能回退压缩'}
                        className="rounded px-1.5 py-0.5 font-medium text-amber-700 transition hover:bg-amber-100 hover:text-amber-900 disabled:opacity-40"
                    >
                        回退
                    </button>
                </div>
                {expanded && (
                    <pre className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-fuchsia-200/70 bg-white p-2.5 font-mono text-[11px] leading-relaxed text-slate-700">
                        {compaction.summary}
                    </pre>
                )}
            </li>
        );
    }

    return (
        <li className={`group px-3.5 py-2.5 transition-colors ${rowSurface(message)}`}>
            <div className="mb-1 flex items-center gap-1.5">
                <span className="font-mono text-[11px] tabular-nums text-slate-500">#{number}</span>
                <span className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium ${message.role === 'notice'
                    ? 'bg-amber-100 text-amber-800'
                    : message.role === 'user'
                        ? 'bg-indigo-100 text-indigo-800'
                        : message.role === 'tool' && message.ok === false
                            ? 'bg-rose-100 text-rose-800'
                            : 'bg-slate-200/70 text-slate-700'}`}
                >
                    {badge}
                </span>
                {message.usage && (
                    <span className="font-mono text-[11px] tabular-nums text-slate-500">
                        {message.usage.totalTokens} tok
                    </span>
                )}
                {long && (
                    <button
                        type="button"
                        onClick={() => setExpanded((v) => !v)}
                        className="ml-auto rounded px-1.5 py-0.5 text-[11px] font-medium text-indigo-600 transition hover:bg-indigo-50 hover:text-indigo-800"
                    >
                        {expanded ? '收起' : '展开'}
                    </button>
                )}
                {/*
                  复制与两条历史编辑操作，在悬停或键盘聚焦时出现。

                  复制**不受 canEdit 限制** —— 它只读，运行中照样该能复制。
                  所以它单独一块，与下面那块（引擎不允许改动时整体消失）分开。
                */}
                <span className={`${long ? '' : 'ml-auto'} flex shrink-0 gap-0.5 opacity-0 transition focus-within:opacity-100 group-hover:opacity-100`}>
                    <button
                        type="button"
                        onClick={onCopy}
                        title="复制这条的完整内容"
                        className="rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-600 transition hover:bg-sky-50 hover:text-sky-700"
                    >
                        {copied ? '已复制' : '复制'}
                    </button>
                </span>
                {/*
                  两条历史编辑操作。只在引擎允许时出现（canEdit）：运行中或
                  压缩中改动 messages 会和主循环抢同一个数组，而那个抢法没有
                  正确答案 —— 界面禁用比让用户点了没反应好。
                */}
                {canEdit && (
                    <span className="flex shrink-0 gap-0.5 opacity-0 transition focus-within:opacity-100 group-hover:opacity-100">
                        <button
                            type="button"
                            onClick={onRewind}
                            title="回退到这条之前（这条及之后的全部移除），提问会填回输入框"
                            className="rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-600 transition hover:bg-amber-50 hover:text-amber-700"
                        >
                            回退
                        </button>
                        <button
                            type="button"
                            onClick={onRemove}
                            title="只删这一条"
                            className="rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-600 transition hover:bg-rose-50 hover:text-rose-700"
                        >
                            删除
                        </button>
                    </span>
                )}
            </div>

            {/*
              工具卡片按「目的 → 推理 → 脚本 → 返回值」排，与导出件逐条对齐
              （见 shared/core/agent-export.ts 的 sectionBody）—— 两边各排一套顺序时，
              用户复盘"它当时为什么这么改"会看到两份不一样的记录，而无从判断该信哪个。
              助手气泡没有 intent 与脚本，于是自然退化成「推理 → 正文」。
            */}
            {intent && (
                <p className="mb-1.5 text-[12px] leading-relaxed text-slate-700">{intent}</p>
            )}

            {message.reasoning && expanded && (
                <div className="mb-1.5 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                    <div className="border-b border-slate-200/80 px-2 py-1 text-[11px] font-semibold text-slate-500">推理过程</div>
                    <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words p-2 font-mono text-[11px] leading-relaxed text-slate-600">
                        {message.reasoning}
                    </pre>
                </div>
            )}

            {message.script && expanded && (
                <div className="mb-1.5 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                    <div className="border-b border-slate-200/80 px-2 py-1 text-[11px] font-semibold text-slate-500">执行脚本</div>
                    <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words p-2 font-mono text-[11px] leading-relaxed text-slate-700">
                        {message.script}
                    </pre>
                </div>
            )}

            {shown && (
                <pre className={`whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed ${tone}`}>
                    {shown}
                </pre>
            )}
        </li>
    );
};

/**
 * 两条消息画出来是不是一样 —— 消息行 `memo` 的判据。
 *
 * ## 为什么不能比对象身份
 *
 * 快照是跨进程送进面板页的（SW → 扩展消息 → 面板页），每一跳都
 * 结构化克隆一次：`messages` 数组和里面每一条都是**新对象**，内容一个字没变也一样。
 * 所以 `prev.message === next.message` 永远为假，`memo` 形同虚设 —— 每来一份快照
 * （每一步、每次追加）整个列表都要重渲一遍，而画面其实只多了一行。
 *
 * ## 为什么逐字段比
 *
 * 判据就是"这一行画了什么"：行号、徽标取 role / label / tool，语气取
 * role 与 ok，正文取 result（工具）或 content，另有推理、脚本、用量、压缩摘要
 * 与压缩统计（条数 / token / 是否超预算）。**改这一行的渲染就要同步改这里** ——
 * 少比一个字段，那一栏此后就再也不会更新，而界面不会报错。
 */
const sameAgentRow = (a: AgentMessage, b: AgentMessage): boolean =>
    a.id === b.id
    && a.role === b.role
    && a.content === b.content
    && a.label === b.label
    && a.tool === b.tool
    && a.ok === b.ok
    && a.result === b.result
    && a.reasoning === b.reasoning
    && a.script === b.script
    && a.usage?.totalTokens === b.usage?.totalTokens
    && a.compaction?.summary === b.compaction?.summary
    && a.compaction?.coveredMessages === b.compaction?.coveredMessages
    && a.compaction?.beforeTokens === b.compaction?.beforeTokens
    && a.compaction?.afterTokens === b.compaction?.afterTokens
    && a.compaction?.overBudget === b.compaction?.overBudget;

/*
 * memo 的比较函数不能省：父组件每次渲染都会新建 onRemove / onRewind 两个箭头
 * 函数，默认的浅比较因此永远判"变了"。两个回调的语义完全由 message.id 决定，
 * 所以比 canEdit 与上面那几个字段就够了：它们没变，这一行画出来就没变。
 */
const MessageRowMemo = memo(MessageRow, (prev, next) => (
    prev.number === next.number
    && prev.canEdit === next.canEdit
    && sameAgentRow(prev.message, next.message)
));

/**
 * 流式气泡。
 *
 * 单独成一个 memo 组件，理由是**它是唯一每来一个 token 就变的东西**。
 * 增量直接挂在 AgentPanel 的 state 上时，每来一个字整棵消息列表（可能上百行、
 * 每行几 KB 的 pre）都要重新 reconcile 一遍，而画面其实只有这一小块在动。
 * 隔出来之后，增量只重渲这一个节点。
 */
const StreamingBubble = memo(({ content, reasoning }: { content: string; reasoning: string }) => (
    <div className="border-t border-slate-200 bg-fuchsia-50/25 px-3.5 py-2.5">
        {reasoning && (
            <pre className="mb-1.5 max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-slate-200/80 bg-white/80 p-2 font-mono text-[11px] leading-relaxed text-slate-600">
                {reasoning}
            </pre>
        )}
        {content && (
            <pre className="whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-slate-800">
                {content}
            </pre>
        )}
    </div>
));

/* ========================================================================== */
/* 规则页                                                                      */
/* ========================================================================== */

/**
 * 「规则 / 请求头 / 存储 / JWT」四个页签。
 *
 * ## 为什么这四个必须存在
 *
 * 对话页只是**入口**。真正让 Agent 有用的是它能改页面运行时：拦响应、改请求头、
 * 翻存储、解 token。而这四件事全都是"改了之后看不见"的 —— 规则存下来了、
 * 页面里到底生不生效、当前存储里到底有什么，只有把真实值摊开给用户看才说得清。
 *
 * ## 判据一律取自 `shared/core`
 *
 * `isFieldRuleDropped`、`collectDroppedRules`、`buildCookieData`、`decodeJwt`、
 * `pickJwtCandidates` 那几个函数是应用侧与插件侧共用的同一份实现，
 * 各写一套必然漂移。
 *
 * ## 规则的唯一权威在插件
 *
 * 这里**不存规则**。读走 `tamper-get`、写走 `tamper-set`，中间不落地 ——
 * 面板自己存一份就会与插件那份漂移，症状是"面板显示启用中、页面里没生效"。
 * 本地只留"正在编辑的草稿"，且草稿在保存成功后立即丢弃。
 */

/**
 * 一条规则的编辑动作。
 *
 * 新增规则的默认值刻意是**空目标键**：它会被引擎丢弃，而 `collectDroppedRules`
 * 会把这件事报出来（见下面的提示条）。给一个能猜的默认值（比如 `is_vip`）更糟 ——
 * 用户不填就得到一个"看起来在生效"的规则。
 */
const emptyFieldRule = (): TamperRule => ({ id: `r${Date.now()}${Math.random().toString(36).slice(2, 6)}`, enabled: true, urlPattern: '', jsonPath: '', newValue: '' });
const emptyHeaderRule = (): HeaderRule => ({ id: `h${Date.now()}${Math.random().toString(36).slice(2, 6)}`, enabled: true, urlPattern: '', headerName: '', headerValue: '' });

const FieldInput = ({
    label,
    value,
    placeholder,
    onChange,
    hint,
    tone,
}: {
    label: string;
    value: string;
    placeholder?: string;
    onChange: (value: string) => void;
    hint?: string;
    tone?: string;
}) => (
    <label className="block min-w-0">
        <span className="mb-1 block text-[11px] font-semibold text-slate-600">{label}</span>
        <input
            value={value}
            placeholder={placeholder}
            onChange={(event) => onChange(event.target.value)}
            spellCheck={false}
            className={`w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[12px] outline-none transition placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 ${tone || 'text-slate-900'}`}
        />
        {hint && <span className="mt-1 block truncate text-[11px] text-slate-500">{hint}</span>}
    </label>
);

/** 一组字段规则（响应篡改 / 请求体篡改共用同一个编辑器） */
const RuleSection = ({
    title,
    desc,
    rules,
    onChange,
    tone,
}: {
    title: string;
    desc: string;
    rules: TamperRule[];
    onChange: (rules: TamperRule[]) => void;
    tone: string;
}) => {
    const update = (index: number, field: keyof TamperRule, value: unknown) => {
        const next = [...rules];
        next[index] = { ...next[index], [field]: value };
        onChange(next);
    };

    return (
        <section>
            <div className="mb-2 flex items-start justify-between gap-2">
                <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                        <h4 className={`text-[12px] font-bold ${tone}`}>{title}</h4>
                        <span className="rounded-full bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-slate-600">{rules.length}</span>
                    </div>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-slate-600">{desc}</p>
                </div>
                <button
                    type="button"
                    onClick={() => onChange([...rules, emptyFieldRule()])}
                    className="h-7 shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
                >
                    新增
                </button>
            </div>

            {rules.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50/60 px-3 py-3 text-center text-[12px] text-slate-500">还没有规则。</p>
            ) : (
                <div className="space-y-2">
                    {rules.map((rule, index) => (
                        <div
                            key={rule.id || index}
                            className={`rounded-xl border p-2.5 transition ${rule.enabled ? 'border-slate-200 bg-white shadow-sm' : 'border-slate-200 bg-slate-50 opacity-70'}`}
                        >
                            <div className="mb-2 flex items-center gap-1.5">
                                <input
                                    type="checkbox"
                                    checked={rule.enabled}
                                    onChange={(event) => update(index, 'enabled', event.target.checked)}
                                    className="h-3.5 w-3.5 accent-fuchsia-600"
                                />
                                <span className="text-[11px] font-medium text-slate-700">{rule.enabled ? '启用中' : '已禁用'}</span>
                                {isFieldRuleDropped(rule) && (
                                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800" title="目标键为空，引擎会跳过这条规则">
                                        会被跳过
                                    </span>
                                )}
                                <button
                                    type="button"
                                    onClick={() => onChange(rules.filter((_, i) => i !== index))}
                                    className="ml-auto shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-500 transition hover:bg-rose-50 hover:text-rose-700"
                                >
                                    删除
                                </button>
                            </div>
                            {/* 面板窄，字段竖排；不并排是为了让输入框有足够宽度写字 */}
                            <div className="space-y-2">
                                <FieldInput label="URL 匹配" value={rule.urlPattern} placeholder="*（全部）" onChange={(v) => update(index, 'urlPattern', v)} />
                                <FieldInput
                                    label="目标键"
                                    value={rule.jsonPath}
                                    placeholder="例如 is_vip"
                                    onChange={(v) => update(index, 'jsonPath', v)}
                                    hint={ruleTargetKey(rule.jsonPath) ? `实际匹配字段：${ruleTargetKey(rule.jsonPath)}` : undefined}
                                />
                                <FieldInput
                                    label="新值"
                                    value={rule.newValue}
                                    placeholder="true（加 = 强制当字符串）"
                                    onChange={(v) => update(index, 'newValue', v)}
                                    tone={tone}
                                />
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </section>
    );
};

const RulesTab = ({
    rules,
    onChange,
}: {
    rules: { interceptRules: TamperRule[]; requestRules: TamperRule[]; headerRules: HeaderRule[] };
    onChange: (next: { interceptRules: TamperRule[]; requestRules: TamperRule[]; headerRules: HeaderRule[] }) => void;
}) => (
    <div className="space-y-4">
        {/*
          能力边界必须写出来。不写的话，用户遇到"改了没反应"会一直以为
          是自己规则写错了，而真正的原因在架构上（钩子只装在页面主世界）。
        */}
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-600">
            规则作用于<strong className="text-slate-800">当前页面的 JS</strong>（XHR / fetch / 存储）。
            以下不生效：Web Worker / Service Worker 内部解析、跨域 iframe 内的请求、
            页面在注入前就存下了 <code className="rounded bg-white px-1 py-0.5 text-slate-700">JSON.parse</code> 引用、WASM 解析。
            <br />
            存储规则只覆盖 <code className="rounded bg-white px-1 py-0.5 text-slate-700">storage.getItem(k)</code>，
            不覆盖 <code className="rounded bg-white px-1 py-0.5 text-slate-700">storage[k]</code> 这种具名属性读法。
        </div>

        <RuleSection
            title="响应篡改"
            desc="拦截 JSON 响应并替换目标字段。同名规则也会改写 localStorage / sessionStorage 的读取结果。"
            tone="text-cyan-700"
            rules={rules.interceptRules}
            onChange={(interceptRules) => onChange({ ...rules, interceptRules })}
        />
        <RuleSection
            title="请求体篡改"
            desc="在请求发出前修改 JSON Body 中的目标字段。"
            tone="text-violet-700"
            rules={rules.requestRules}
            onChange={(requestRules) => onChange({ ...rules, requestRules })}
        />
    </div>
);

/* ========================================================================== */
/* 请求头页                                                                    */
/* ========================================================================== */

/**
 * 请求头控制页。
 *
 * `headerValue` 留空 = **删除**该请求头（引擎里 `''` 有专门语义）。
 * 占位符必须写出来，否则用户以为留空是"不改"。
 */
const HeadersTab = ({
    headers,
    onChange,
}: {
    headers: HeaderRule[];
    onChange: (rules: HeaderRule[]) => void;
}) => {
    const update = (index: number, field: keyof HeaderRule, value: unknown) => {
        const next = [...headers];
        next[index] = { ...next[index], [field]: value };
        onChange(next);
    };

    return (
        <div className="space-y-2.5">
            <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                        <h4 className="text-[12px] font-bold text-amber-700">请求头注入</h4>
                        <span className="rounded-full bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-slate-600">{headers.length}</span>
                    </div>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-slate-600">
                        修改或注入 HTTP Request Headers，例如 Authorization、User-Agent。
                        <strong className="text-slate-800"> 值留空表示删除该请求头。</strong>
                    </p>
                </div>
                <button
                    type="button"
                    onClick={() => onChange([...headers, emptyHeaderRule()])}
                    className="h-7 shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
                >
                    新增
                </button>
            </div>

            {headers.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50/60 px-3 py-3 text-center text-[12px] text-slate-500">还没有请求头规则。</p>
            ) : (
                <div className="space-y-2">
                    {headers.map((rule, index) => (
                        <div
                            key={rule.id || index}
                            className={`rounded-xl border p-2.5 transition ${rule.enabled ? 'border-slate-200 bg-white shadow-sm' : 'border-slate-200 bg-slate-50 opacity-70'}`}
                        >
                            <div className="mb-2 flex items-center gap-1.5">
                                <input
                                    type="checkbox"
                                    checked={rule.enabled}
                                    onChange={(event) => update(index, 'enabled', event.target.checked)}
                                    className="h-3.5 w-3.5 accent-amber-600"
                                />
                                <span className="text-[11px] font-medium text-slate-700">{rule.enabled ? '启用中' : '已禁用'}</span>
                                {isHeaderRuleDropped(rule) && (
                                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800" title="Header 名为空，引擎会跳过这条规则">
                                        会被跳过
                                    </span>
                                )}
                                <button
                                    type="button"
                                    onClick={() => onChange(headers.filter((_, i) => i !== index))}
                                    className="ml-auto shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-500 transition hover:bg-rose-50 hover:text-rose-700"
                                >
                                    删除
                                </button>
                            </div>
                            <div className="space-y-2">
                                <FieldInput label="URL 匹配" value={rule.urlPattern} placeholder="*（全部）" onChange={(v) => update(index, 'urlPattern', v)} />
                                <FieldInput label="Header 名" value={rule.headerName} placeholder="例如 Authorization" onChange={(v) => update(index, 'headerName', v)} />
                                <FieldInput
                                    label="值"
                                    value={rule.headerValue}
                                    placeholder="留空 = 删除该请求头"
                                    onChange={(v) => update(index, 'headerValue', v)}
                                    tone="text-amber-700"
                                />
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

/* ========================================================================== */
/* 存储页                                                                      */
/* ========================================================================== */

/** 三块存储的展开态。默认只展开 localStorage —— 三块全开时列表太长 */
interface StorageData {
    local: Record<string, string>;
    session: Record<string, string>;
    cookies: CookieItem[];
}

const parseObject = (text: string): Record<string, string> => {
    try {
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        // 页面禁用了存储或读回的不是 JSON：当作空，而不是让整个页签崩掉
        return {};
    }
};

/**
 * 存储页。
 *
 * ## 为什么 Cookie 也在这里
 *
 * 三者是同一件事的三个面："页面能读到什么"。分开成两个页签会让用户为了
 * 改一个 token 先想清楚"它到底在 cookie 里还是 localStorage 里" ——
 * 而那正是他要来这里查的问题。
 *
 * ## 改 Cookie 必须带完整对象
 *
 * `chrome.cookies.set` 是**整条覆盖**：漏掉 httpOnly 会把 HttpOnly 会话 cookie
 * 降级成 JS 可读的普通 cookie，漏掉 expirationDate 会把持久 cookie 变成会话
 * cookie（关掉窗口就掉登录态）。所以这里把原条目整个传回去，只换 value。
 * 这条路径由插件的 `page-storage-write` 走 `pageHost.setCookie` 保证 ——
 * 面板不自己拼 cookie 对象。
 */
const StorageTab = ({ pageUrl }: { pageUrl: string }) => {
    const [expanded, setExpanded] = useState<Record<string, boolean>>({ local: true, session: false, cookie: false });
    const [data, setData] = useState<StorageData>({ local: {}, session: {}, cookies: [] });
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);

    const refresh = useCallback(async () => {
        setLoading(true);
        try {
            const result = await bridge<{ local: string; session: string; cookies: CookieItem[] }>('page-storage-read');
            setData({
                local: parseObject(result.local),
                session: parseObject(result.session),
                cookies: Array.isArray(result.cookies) ? result.cookies : [],
            });
            setError('');
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setLoading(false);
        }
    }, []);

    // 存储按当前页面取，切标签页时重新读
    useEffect(() => { void refresh(); }, [refresh, pageUrl]);

    const write = useCallback(async (area: 'local' | 'session', key: string, value: string | null) => {
        setError('');
        let failure = '';
        try {
            const result = await bridge<{ ok: boolean }>('page-storage-write', { area, key, value });
            if (!result.ok) failure = '写入失败：页面可能已禁用存储或配额已满。';
        } catch (e) {
            failure = e instanceof Error ? e.message : String(e);
        }
        /*
         * 失败要在**重读之后**才报：重读成功会清掉 error，而它正是这次写入的结果。
         * 顺序反过来（先报错、再重读）会让"写入失败"一闪而过，界面最后什么都不剩，
         * 用户以为改成功了。
         */
        await refresh();
        if (failure) setError(failure);
    }, [refresh]);

    /** 改一条 cookie。走插件侧整条覆盖语义，只换 value；`null` 表示删掉这条 */
    const writeCookie = useCallback(async (cookie: CookieItem, value: string | null) => {
        setError('');
        let failure = '';
        try {
            const result = await bridge<{ ok: boolean }>('page-storage-write', {
                area: 'cookie',
                // cookie 的写入是整条覆盖，必须把原条目整个传回去（保留 httpOnly /
                // 过期时间），只换 value。插件侧按这个对象调 pageHost.setCookie。
                key: cookie.name,
                cookie,
                value,
            });
            if (!result.ok) failure = '写入 Cookie 失败：当前没有可用的页面地址。';
        } catch (e) {
            failure = e instanceof Error ? e.message : String(e);
        }
        // 理由同 write：重读会清掉 error，失败要落在它后面
        await refresh();
        if (failure) setError(failure);
    }, [refresh]);

    const cookieData = useMemo(() => buildCookieData(data.cookies), [data.cookies]);

    return (
        <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] leading-relaxed text-slate-600">
                    改完即时生效。这里显示的是<strong className="text-slate-800">真实值</strong>，
                    页面 JS 读到的可能被规则改写。
                </p>
                <button
                    type="button"
                    onClick={() => void refresh()}
                    disabled={loading}
                    className="h-7 shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-40"
                >
                    {loading ? '读取中…' : '刷新'}
                </button>
            </div>

            {error && (
                <div className="flex items-start justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] text-rose-800">
                    <span className="min-w-0">{error}</span>
                    <button type="button" onClick={() => setError('')} className="shrink-0 font-medium text-rose-700 hover:text-rose-900">关闭</button>
                </div>
            )}

            <StorageGroup
                title="Local Storage"
                expanded={!!expanded.local}
                onToggle={() => setExpanded((prev) => ({ ...prev, local: !prev.local }))}
                data={data.local}
                onSave={(key, value) => void write('local', key, value)}
                onDelete={(key) => void write('local', key, null)}
            />
            <StorageGroup
                title="Session Storage"
                expanded={!!expanded.session}
                onToggle={() => setExpanded((prev) => ({ ...prev, session: !prev.session }))}
                data={data.session}
                onSave={(key, value) => void write('session', key, value)}
                onDelete={(key) => void write('session', key, null)}
            />
            <StorageGroup
                title="Cookies"
                expanded={!!expanded.cookie}
                onToggle={() => setExpanded((prev) => ({ ...prev, cookie: !prev.cookie }))}
                /*
                 * 同名 cookie 在 Chrome 里按 name+domain+path 并存，访问子域时会
                 * 同时返回 `sid@sub.example.com` 与 `sid@.example.com`。键必须能
                 * 区分它们，否则面板少显示一条、且回写只会命中先出现的那条。
                 */
                data={cookieData}
                onSave={(key, value) => {
                    const cookie = findCookieByKey(data.cookies, key);
                    if (cookie) void writeCookie(cookie, value);
                }}
                onDelete={(key) => {
                    const cookie = findCookieByKey(data.cookies, key);
                    // 删除用 null，不用 ''：'' 是"写成空值"，两者不能共用一个信号
                    if (cookie) void writeCookie(cookie, null);
                }}
            />
        </div>
    );
};

/** 一块存储：折叠头 + 键值列表。每行的编辑是就地输入，改完失焦即保存 */
const StorageGroup = ({
    title,
    expanded,
    onToggle,
    data,
    onSave,
    onDelete,
}: {
    title: string;
    expanded: boolean;
    onToggle: () => void;
    data: Record<string, string>;
    onSave: (key: string, value: string) => void;
    onDelete: (key: string) => void;
}) => {
    const keys = Object.keys(data);

    return (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <button
                type="button"
                onClick={onToggle}
                className="flex w-full items-center gap-2 bg-slate-50/70 px-3 py-2 text-left transition hover:bg-slate-100/70"
            >
                <span className="text-[11px] text-slate-500">{expanded ? '▾' : '▸'}</span>
                <span className="text-[12px] font-semibold text-slate-800">{title}</span>
                <span className="ml-auto rounded-full bg-slate-200/70 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-slate-700">{keys.length}</span>
            </button>

            {expanded && (
                keys.length === 0 ? (
                    <p className="border-t border-slate-200 px-3 py-2.5 text-[11px] text-slate-500">没有数据。</p>
                ) : (
                    <ul className="divide-y divide-slate-200/80 border-t border-slate-200">
                        {keys.map((key) => (
                            <StorageRow key={key} name={key} value={data[key]} onSave={onSave} onDelete={onDelete} />
                        ))}
                    </ul>
                )
            )}
        </div>
    );
};

/**
 * 一行存储。
 *
 * ## 为什么用受控草稿而不是直接改
 *
 * 每敲一个字符就写回页面等于每敲一个字符改一次页面状态，而页面可能正读着它 ——
 * 且写盘是跨进程往返，打字会卡。所以本地留草稿，失焦或回车才提交。
 *
 * ## 为什么长值要折叠
 *
 * token 动辄几百字符，全展开会把列表冲得没法看。但**不能截断显示** ——
 * 用户来这里正是要抄那个值。给一个展开开关而不是切片。
 */
const StorageRow = ({
    name,
    value,
    onSave,
    onDelete,
}: {
    name: string;
    value: string;
    onSave: (key: string, value: string) => void;
    onDelete: (key: string) => void;
}) => {
    const [draft, setDraft] = useState(value);
    const [expanded, setExpanded] = useState(false);

    /* 外部刷新（切页面、重读）之后草稿要跟着走，否则界面显示的是过期值 */
    useEffect(() => setDraft(value), [value]);

    const commit = () => {
        if (draft !== value) onSave(name, draft);
    };

    const long = value.length > 80;

    return (
        <li className="px-3 py-2">
            <div className="flex items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] font-medium text-slate-700" title={name}>{name}</span>
                {long && (
                    <button
                        type="button"
                        onClick={() => setExpanded((v) => !v)}
                        className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-indigo-600 transition hover:bg-indigo-50 hover:text-indigo-800"
                    >
                        {expanded ? '收起' : '展开'}
                    </button>
                )}
                <button
                    type="button"
                    onClick={() => onDelete(name)}
                    className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-500 transition hover:bg-rose-50 hover:text-rose-700"
                >
                    删除
                </button>
            </div>
            {expanded ? (
                <textarea
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onBlur={commit}
                    spellCheck={false}
                    rows={3}
                    className="mt-1 w-full resize-y rounded-lg border border-slate-200 bg-slate-50/60 px-2 py-1.5 font-mono text-[11px] leading-relaxed text-slate-800 outline-none focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                />
            ) : (
                <input
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onBlur={commit}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter') { event.preventDefault(); commit(); }
                    }}
                    spellCheck={false}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50/60 px-2 py-1 font-mono text-[11px] text-slate-800 outline-none focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-500/15"
                />
            )}
        </li>
    );
};

/* ========================================================================== */
/* JWT 页                                                                      */
/* ========================================================================== */

/**
 * JWT 解码页。
 *
 * ## 只做解码，不做改写
 *
 * 改 payload 会让签名失效（签名覆盖的正是 payload），而"改完还能用"这件事
 * 在客户端做不到。这类改写要交给 Agent 的 `tokens` 工具 —— 它会一并说明后果。
 * 给一个点了之后页面直接掉登录态的按钮，比没有这个功能更糟。
 *
 * ## 「自动查找」的判据与应用侧共用
 *
 * `pickJwtCandidates` 只要求**两段** base64url 即可：未签名的调试 token 只有
 * 两段，要求三段会把它们全漏掉。这个判据写在 `shared/core/jwt.ts` 里，
 * 面板与 Agent 工具读的是同一份。
 */
const JwtTab = ({ pageUrl }: { pageUrl: string }) => {
    const [input, setInput] = useState('');
    const [searchHint, setSearchHint] = useState('');

    /*
     * 解码结果由输入派生，不存 state。
     *
     * 存 state 就要在 input 变化时同步一次 —— 那是一个可以忘、忘了之后界面
     * 显示上一次结果的状态。`useMemo` 让它结构上不可能不同步。
     */
    const decoded = useMemo(() => {
        if (!input.trim()) return null;
        try {
            const { header, payload } = decodeJwt(input.trim());
            return { header: JSON.stringify(header, null, 2), payload: JSON.stringify(payload, null, 2), error: '' };
        } catch (e) {
            return { header: '', payload: '', error: e instanceof Error ? e.message : '解析失败' };
        }
    }, [input]);

    /**
     * 从 Cookie / localStorage / sessionStorage 里找一个 JWT。
     *
     * 走 `page-storage-read` 一次取回三样 —— 与应用侧的 `findJwt` 同一判据，
     * 但不用三次跨进程调用。
     */
    const findJwt = useCallback(async () => {
        setSearchHint('');
        try {
            const result = await bridge<{ local: string; session: string; cookies: CookieItem[] }>('page-storage-read');
            const values: unknown[] = [
                ...(result.cookies || []).map((cookie) => cookie.value),
                ...Object.values(parseObject(result.local)),
                ...Object.values(parseObject(result.session)),
            ];
            const [first] = pickJwtCandidates(values);
            if (first) { setInput(first); return; }
            setSearchHint('未在 Cookie 与本地存储里找到 JWT。');
        } catch (e) {
            setSearchHint(e instanceof Error ? e.message : String(e));
        }
    }, []);

    // 换页面时清空：上一个站点的 token 留在这里只会让人误以为它是当前页的
    useEffect(() => { setInput(''); setSearchHint(''); }, [pageUrl]);

    return (
        <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-bold uppercase tracking-wider text-slate-600">Encoded Token</label>
                <button
                    type="button"
                    onClick={() => void findJwt()}
                    className="h-7 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
                >
                    自动查找
                </button>
            </div>

            <textarea
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder="请粘贴 JWT，例如 eyJhbGciOi…"
                spellCheck={false}
                rows={3}
                className="w-full resize-y rounded-xl border border-slate-200 bg-white p-2.5 font-mono text-[12px] leading-relaxed text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-rose-400 focus:ring-2 focus:ring-rose-500/15"
            />

            {searchHint && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-[11px] text-slate-700">{searchHint}</div>
            )}

            {decoded?.error && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-800">
                    无法解析：{decoded.error}
                </div>
            )}

            {/* 上下叠放：面板窄，Header 与 Payload 并排会把两边都挤成竖排单字 */}
            <JwtPanel title="Header" tone="text-rose-700" content={decoded?.header || '// Header info'} />
            <JwtPanel title="Payload" tone="text-violet-700" content={decoded?.payload || '// Payload data'} />

            <p className="text-[11px] leading-relaxed text-slate-500">
                只做解码。改 payload 会让签名失效（签名覆盖的正是 payload），
                这类改写请让 Agent 用 <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-slate-700">tokens</code> 工具做。
            </p>
        </div>
    );
};

const JwtPanel = ({ title, tone, content }: { title: string; tone: string; content: string }) => (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className={`border-b border-slate-200/80 bg-slate-50/70 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider ${tone}`}>{title}</div>
        <div className="max-h-48 overflow-auto p-2.5">
            <pre className={`whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed ${tone}`}>{content}</pre>
        </div>
    </div>
);

/** 规则的"会被跳过"提示条。与引擎的丢弃判据同一份（collectDroppedRules） */
const droppedHint = (rules: { interceptRules: TamperRule[]; requestRules: TamperRule[]; headerRules: HeaderRule[] }): string => {
    const dropped = collectDroppedRules({
        intercept: rules.interceptRules,
        request: rules.requestRules,
        headers: rules.headerRules,
    });
    if (dropped.length === 0) return '';
    return `有 ${dropped.length} 条启用中的规则没填「目标键 / Header 名」，引擎会跳过它们。`;
};

/* ========================================================================== */
/* 导出                                                                        */
/* ========================================================================== */

export { AgentPanel };
