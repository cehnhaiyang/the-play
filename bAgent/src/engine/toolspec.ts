import type { AiToolSpec } from '../domain/types';
import { SANDBOX_ACTIONS, SANDBOX_NODE_TIMEOUT_DEFAULT_MS, SANDBOX_NODE_TIMEOUT_MAX_MS } from '../domain/types';

/**
 * Description conventions used by every tool below:
 *   1. First sentence: what the tool does, in one line.
 *   2. "Use for / Not for": routing between tools, so the model picks the right one.
 *   3. Exact semantics & pitfalls: the mistakes that actually cost a step (category
 *      replacement, invalid signatures, ambiguous cookie keys, volatile vs persistent
 *      state, environment outages vs parameter errors).
 *   4. Return shape & context cost: exact fields returned and how to interpret them.
 * Conditional requirements ("required for X action") live in the parameter descriptions,
 * because the flat schema cannot express them.
 *
 * Everything the model reads here is English: the tool result and every error message
 * are English too, so a Chinese sentence would be the only foreign text in its context.
 */
const d = (...lines: string[]): string => lines.join('\n');

const JS: AiToolSpec = {
    name: 'js',
    description: d(
        "Run JavaScript in the focused page's main world. It shares memory, globals, DOM, non-HttpOnly cookies, Web Storage, and the logged-in session with the page, so the page's own functions and credentialed fetch() work directly.",
        '',
        "Use for: reading page state, calling the page's functions or APIs, inspecting the DOM, and quick experiments.",
        'Not for: changing which page you work on (use focus), persistent interception that the page must keep receiving (use tamper; edits made here affect only that one call), raw cookies/storage bypassing tamper rules (use storage), JWT inspection/rewriting (use tokens), or local files and Node scripts (use sandbox).',
        '',
        'Pitfalls:',
        '- Fails when nothing is focused yet: call focus first.',
        '- Top-level return and await are allowed. Always explicitly return a value; omitting return hands back nothing.',
        '- Side effects: main-world mutations and credentialed fetch() calls can change live page or server state. Volatile main-world edits are lost on the next focus reload.',
        '- Empty code is rejected as an error.',
        '',
        'Return value & errors: whatever you return enters the context and is re-sent with every later step. Filter, slice, or summarize inside the code and return only the fields you need as plain JSON-serializable data (no DOM nodes, functions, or circular references). Tool or script execution failures come back under "__agentError"; a normal {"error": "..."} object is page/API business data, not a tool failure.',
    ),
    parameters: {
        type: 'object',
        properties: {
            code: {
                type: 'string',
                description:
                    'Non-empty JavaScript source to execute in the main world. Top-level return and await are allowed; '
                    + 'main-world globals and credentialed fetch() all work. Explicitly return a plain JSON-serializable value.',
            },
        },
        required: ['code'],
        additionalProperties: false,
    },
};

const FOCUS: AiToolSpec = {
    name: 'focus',
    description: d(
        'Choose the page you work on. Every page-dependent tool (js, storage, tokens, tamper) acts on the focused page, so call this before them and again whenever you switch pages.',
        '',
        'Navigation & state lifetime:',
        '- If a tab with this exact URL is already open, it is reloaded (clean main world: clears volatile JS globals, hooks, and in-memory page edits). Cookies, Web Storage, and sandbox files persist across reloads.',
        '- Otherwise, a new background tab is opened. Neither path steals focus from the user.',
        '',
        'URL handling:',
        '- Accepts an absolute URL (kept as-is), a relative path starting with / (resolved against the currently focused page), or a bare domain (https:// is prepended).',
        '- Passing a relative /path fails if no page is focused yet—use an absolute URL first.',
        '',
        'Batching: call focus on its own. Do not issue js, storage, tokens, or tamper in the same step; wait until focus returns.',
        '',
        'Return value: returns { focused, url, loaded, note }. "url" is the final URL after any redirects and may differ from the requested URL. "loaded: false" means navigation timed out: tools still run on the page, but its content may be incomplete.',
    ),
    parameters: {
        type: 'object',
        properties: {
            url: {
                type: 'string',
                description: 'Non-empty target address: absolute URL, bare domain (https:// added), or path starting with / (requires a page to already be focused).',
            },
        },
        required: ['url'],
        additionalProperties: false,
    },
};

const TAMPER: AiToolSpec = {
    name: 'tamper',
    description: d(
        'Engine-level request/response tampering: the only way to persistently change what the page itself receives or sends. Use it whenever the page must keep seeing modified values; edits made from js affect only that single call.',
        '',
        'Not for: reading or editing real stored values in cookies/localStorage/sessionStorage (use storage, which bypasses tamper rules).',
        '',
        'Three rule lists:',
        '- intercept: fields in JSON responses the page receives.',
        '- request: fields in JSON request bodies the page sends.',
        '- headers: outgoing request headers.',
        '',
        'Actions (case-sensitive):',
        '- get: read the live rules currently active (reflects user edits in the panel; each rule includes its id and protocol-ready fields).',
        '- set: replace each category list you pass (omitted categories stay untouched). Always call get first, preserve existing rules and their ids, and send back the full updated array for each category you modify—arrays are replaced wholesale, never merged by id.',
        '',
        'Value & persistence rules:',
        '- Field rule values preserve JSON types directly (42 is a number, "42" is a string, true is boolean, null is null, objects/arrays are JSON). No "=" prefix escaping is needed. On intercept/request, value: "" writes an empty string—use op: "delete" to remove a field.',
        '- For headers, value is a string; an empty string "" deletes the header.',
        '- Rules take effect immediately in memory for matching traffic, but are NOT written to local storage until the user clicks "Apply changes" in the panel. Tell the user when a change must persist.',
        '',
        'Return value:',
        '- get returns { intercept, request, headers, note }.',
        '- set returns { applied, counts, dropped?, note }. "applied: false" means the rules were recorded in memory, but the current page could not be instrumented (no page focused or restricted page), so they are not taking effect there. "dropped" (included only when non-empty) lists rules the engine silently skips because they can never match (e.g., missing target key).',
    ),
    parameters: {
        type: 'object',
        properties: {
            action: {
                type: 'string',
                enum: ['get', 'set'],
                description: 'Case-sensitive. get reads the current live rules; set replaces each category list you pass wholesale (omitted categories stay untouched).',
            },
            intercept: {
                type: 'array',
                description: 'set only: full replacement list for response JSON field rules. Omit to leave existing intercept rules untouched.',
                items: {
                    type: 'object',
                    properties: {
                        id: { type: 'string', description: 'Optional rule id. Preserve the id returned by get when updating an existing rule.' },
                        enabled: { type: 'boolean', description: 'Whether the rule is active. Defaults to true if omitted.' },
                        url_pattern: { type: 'string', description: '* for every URL, or a substring of the URL.' },
                        key: {
                            type: 'string',
                            description: "The field's own name—the last key of its JSON path (e.g. isVip, not data.user.isVip).",
                        },
                        value: { description: 'Any JSON value with preserved type (number, string, boolean, null, object, array). Required when op is set.' },
                        op: { type: 'string', enum: ['set', 'delete'], description: 'Defaults to set. set writes value into the field; delete removes the field (value is ignored).' },
                    },
                    required: ['url_pattern', 'key'],
                    additionalProperties: false,
                },
            },
            request: {
                type: 'array',
                description: 'set only: full replacement list for request body JSON field rules. Omit to leave existing request rules untouched.',
                items: {
                    type: 'object',
                    properties: {
                        id: { type: 'string', description: 'Optional rule id. Preserve the id returned by get when updating an existing rule.' },
                        enabled: { type: 'boolean', description: 'Whether the rule is active. Defaults to true if omitted.' },
                        url_pattern: { type: 'string', description: '* for every URL, or a substring of the URL.' },
                        key: {
                            type: 'string',
                            description: "The field's own name—the last key of its JSON path.",
                        },
                        value: { description: 'Any JSON value with preserved type. Required when op is set.' },
                        op: { type: 'string', enum: ['set', 'delete'], description: 'Defaults to set. set writes value into the field; delete removes the field (value is ignored).' },
                    },
                    required: ['url_pattern', 'key'],
                    additionalProperties: false,
                },
            },
            headers: {
                type: 'array',
                description: 'set only: full replacement list for outgoing request header rules. Omit to leave existing header rules untouched.',
                items: {
                    type: 'object',
                    properties: {
                        id: { type: 'string', description: 'Optional rule id. Preserve the id returned by get when updating an existing rule.' },
                        enabled: { type: 'boolean', description: 'Whether the rule is active. Defaults to true if omitted.' },
                        url_pattern: { type: 'string', description: '* for every URL, or a substring of the URL.' },
                        name: { type: 'string', description: 'Request header name.' },
                        value: { type: 'string', description: 'Header value as a string. An empty string "" deletes the header.' },
                    },
                    required: ['url_pattern', 'name', 'value'],
                    additionalProperties: false,
                },
            },
        },
        required: ['action'],
        additionalProperties: false,
    },
};

const STORAGE: AiToolSpec = {
    name: 'storage',
    description: d(
        'Read and write localStorage, sessionStorage, and cookies directly. Bypasses the tamper engine, so you always inspect the real stored values.',
        '',
        'Use for: inspecting or editing stored state (login flags, cached settings, cookies).',
        'Not for: changing what the page receives from the network (use tamper), or scanning/decoding/rewriting JWTs (use tokens).',
        '',
        'Fails when nothing is focused yet: call focus first.',
        '',
        'Key & cookie pitfalls:',
        '- Start with get (without key) to list what exists and capture exact key identifiers. Pass key with get to read one entry without dumping the whole store.',
        '- For cookies, "key" encodes name + path + domain. Always pass back the exact key returned by storage get (or tokens find)—a bare cookie name is ambiguous and rejected.',
        '- cookie set updates an EXISTING cookie only (cannot create a new cookie if key is not found) and preserves its original httpOnly, sameSite, and expirationDate.',
        '- cookie delete removes ALL cookies sharing that name across different paths, even when targeted by a single key.',
        '- set requires value explicitly; omitting value is an error, not an empty string. Pass "" to store an empty string.',
        '',
        'Return value (all actions are case-sensitive):',
        '- local/session get: { area, data, note } (all keys, parsed as a plain object; individual string values that contain JSON are not recursively parsed), or { area, key, exists, value?, note } when key is given.',
        '- cookie get: { count, cookies: [{ key, name, value, domain, path, httpOnly, secure, sameSite, expirationDate }], note }, or { cookie, note } when key is given.',
        '- set / delete: confirmation object ({ saved, ... } or { deleted: true, ... }), or { error } on failure.',
    ),
    parameters: {
        type: 'object',
        properties: {
            action: {
                type: 'string',
                enum: ['get', 'set', 'delete'],
                description: 'Case-sensitive. get lists the store (or reads one entry when key is passed); set writes one entry; delete removes one entry.',
            },
            area: {
                type: 'string',
                enum: ['local', 'session', 'cookie'],
                description: 'Which store to act on.',
            },
            key: {
                type: 'string',
                description: 'Optional for get (reads only that entry); required for set and delete. For cookies, pass the exact unique key returned by storage get or tokens find (never a bare name).',
            },
            value: {
                type: 'string',
                description: 'Required for set; always stored as a string (stringify JSON objects first). Never omit it—pass "" explicitly to store an empty string.',
            },
        },
        required: ['action', 'area'],
        additionalProperties: false,
    },
};

const TOKENS: AiToolSpec = {
    name: 'tokens',
    description: d(
        'Inspect and rewrite JWTs stored in localStorage, sessionStorage, or cookies.',
        '',
        'Use for: locating all JWTs across stores, decoding headers/payloads, or testing client-side behavior driven by claims (role, plan, exp, etc.).',
        'Not for: non-JWT storage values (use storage) or network interception (use tamper).',
        '',
        'Fails when nothing is focused yet: call focus first.',
        '',
        'Actions (case-sensitive):',
        '- find: scans localStorage, sessionStorage, and cookies for JWTs. Deduplicates by location (area.key), NOT by token value—so identical tokens stored in multiple places are all listed.',
        '- decode: parses a JWT into header and payload. Requires token.',
        '- rewrite: merges changes (plain JSON object) into the JWT payload and immediately writes the rewritten token back to area / key. Requires token, changes, and key (area defaults to "local" if omitted). For cookies, key must be the exact key returned by find or storage get.',
        '',
        'Critical caveats:',
        '- A rewritten token has an INVALID signature. It works only for client-side claim testing; any server that verifies the signature will reject it.',
        '- If find returns "sharedTokens" (only present when the same JWT appears in more than one store), rewriting one location leaves the other copies stale.',
        '',
        'Return value:',
        '- find: { count, tokens: [{ token, from, area, key }], sharedTokens? }.',
        '- decode: { header, payload }.',
        '- rewrite: { rewritten: true, area, key, token, warning }.',
    ),
    parameters: {
        type: 'object',
        properties: {
            action: {
                type: 'string',
                enum: ['find', 'decode', 'rewrite'],
                description: 'Case-sensitive. find scans all three stores; decode parses one token; rewrite merges changes into the payload and writes back.',
            },
            token: {
                type: 'string',
                description: 'Required for decode and rewrite: the JWT string.',
            },
            changes: {
                type: 'object',
                description: 'Required for rewrite: a plain JSON object (not an array) of fields to merge into the JWT payload.',
                additionalProperties: true,
            },
            area: {
                type: 'string',
                enum: ['local', 'session', 'cookie'],
                description: 'rewrite only: store to write the rewritten token back to (defaults to "local" if omitted—always pass "session" or "cookie" explicitly for non-local tokens).',
            },
            key: {
                type: 'string',
                description: 'Required for rewrite: the exact storage key or cookie key returned by find (or storage get).',
            },
        },
        required: ['action'],
        additionalProperties: false,
    },
};

const SANDBOX: AiToolSpec = {
    name: 'sandbox',
    description: d(
        'Local sandbox: file operations plus script execution under the sandbox root. This is your only disk access; anything outside the sandbox root is invisible and unwritable.',
        '',
        'Actions (case-sensitive):',
        '- list: names and sizes in a directory. Use path "." for the sandbox root.',
        '- read: returns the full file (never truncated). Always run list first to check file size before reading large or minified bundles.',
        '- write: create a file, or completely replace an existing one, with content.',
        '- edit: replace one verbatim snippet (old -> new) in an existing file.',
        '- lines: replace a 1-based line range (start..end) with content.',
        '- delete: remove a file. Not recursive, so a non-empty directory fails.',
        '- checkjs: read-only syntax check on the JS source in content. Takes no path.',
        '- node: execute the file at path. Running a script can create, edit, or delete files under the sandbox root.',
        '',
        'Rules & pitfalls:',
        '- Prefer edit (or lines) for partial changes to an existing file. Do not read and write back the whole file—a full rewrite silently drops anything omitted. Use write only for a new file or an intentional full replacement.',
        '- content is required for write, lines, and checkjs. Omitting it is an error, not an empty file.',
        '- edit: old must match verbatim (indentation included) and occur exactly once. If ambiguous, extend old with a neighboring line. If not found, re-read the file before retrying. Passing new: "" deletes the matched segment.',
        '- Multiple edits to the same file in one step apply sequentially; keep snippets non-overlapping so each old matches the updated text.',
        '- node: timeout only sets how long to wait; path alone selects the file to run.',
        '- Environment outage: if an error states "The local sandbox is unavailable", the local native host is not installed or has stopped. Do not retry with tweaked parameters—report it to the user.',
        '',
        'Return value:',
        '- list: { entries: [{ name, dir, size }] } (directory names end with "/").',
        '- read: { content, bytes }.',
        '- write: { bytes }. edit / lines: { bytes, replaced }. delete: { deleted }.',
        '- checkjs: { valid: true } or { error }.',
        '- node: { exitCode, output } (plus timedOut: true and error on timeout).',
    ),
    parameters: {
        type: 'object',
        properties: {
            action: {
                type: 'string',
                enum: [...SANDBOX_ACTIONS],
                description: 'Case-sensitive operation to perform. Use list or read first when current file contents or sizes are unknown.',
            },
            path: {
                type: 'string',
                description: 'POSIX-style path relative to the sandbox root (e.g. "." or "out/notes.md"). Required for every action except checkjs.',
            },
            content: {
                type: 'string',
                description:
                    'write: full file text. lines: replacement text for the line range. '
                    + 'checkjs: JS source to syntax-check. Required (never omit) for these three actions.',
            },
            old: {
                type: 'string',
                description: 'edit only (required): exact text to replace, matching verbatim including indentation and occurring once in the file.',
            },
            new: {
                type: 'string',
                description: 'edit only: replacement text. Passing an empty string "" deletes the matched segment.',
            },
            start: {
                type: 'number',
                description: 'lines only (required): 1-based first line number of the range to replace.',
            },
            end: {
                type: 'number',
                description: 'lines only: 1-based inclusive last line number. Omit to replace only start.',
            },
            timeout: {
                type: 'number',
                description: `node only: wait timeout in ms. Default ${SANDBOX_NODE_TIMEOUT_DEFAULT_MS}, capped at ${SANDBOX_NODE_TIMEOUT_MAX_MS}. Does not change which file runs.`,
            },
        },
        required: ['action'],
        additionalProperties: false,
    },
};

export const AGENT_TOOLS: AiToolSpec[] = [JS, FOCUS, TAMPER, STORAGE, TOKENS, SANDBOX];
