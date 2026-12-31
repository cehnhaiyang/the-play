"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collectDroppedRules = exports.isHeaderRuleDropped = exports.isFieldRuleDropped = exports.ruleTargetKey = void 0;
/**
 * 规则的目标键名 —— 引擎取的是 `jsonPath.split('.').pop()`。
 *
 * 注意 `"."` 这种只有分隔符的写法取到空串，与空 jsonPath 同样不可用。
 */
const ruleTargetKey = (jsonPath) => String(jsonPath == null ? '' : jsonPath).split('.').pop() || '';
exports.ruleTargetKey = ruleTargetKey;
/** 这条字段规则是否会被引擎丢弃（未启用不算丢弃 —— 那是用户主动关的） */
const isFieldRuleDropped = (rule) => !!rule && rule.enabled !== false && !(0, exports.ruleTargetKey)(rule.jsonPath);
exports.isFieldRuleDropped = isFieldRuleDropped;
/** 这条请求头规则是否会被引擎丢弃 */
const isHeaderRuleDropped = (rule) => !!rule && rule.enabled !== false && !rule.headerName;
exports.isHeaderRuleDropped = isHeaderRuleDropped;
const collectDroppedRules = (rules) => {
    const out = [];
    const collectFields = (list, group) => {
        (list || []).forEach((rule, index) => {
            if ((0, exports.isFieldRuleDropped)(rule)) {
                out.push({ group, index, reason: 'jsonPath 为空（或只有 "."），没有目标键的规则永远匹配不上' });
            }
        });
    };
    collectFields(rules.intercept, 'intercept');
    collectFields(rules.request, 'request');
    (rules.headers || []).forEach((rule, index) => {
        if ((0, exports.isHeaderRuleDropped)(rule))
            out.push({ group: 'headers', index, reason: 'headerName 为空' });
    });
    return out;
};
exports.collectDroppedRules = collectDroppedRules;
