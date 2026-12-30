// Pure parsing of the trailing choice block. No SillyTavern or DOM dependencies.

const MAX_CHOICES = 10;

const DIVIDER = /^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,}|(?:[─━═—~]\s*){3,}|<hr\s*\/?>)\s*$/i;
const FENCE = /^\s*(?:```|~~~)[\w-]*\s*$/;
const CLOSING_TAGS = /^\s*(?:<\/[a-z][\w-]*>\s*)+$/i;
// "1." "1)" "1\." "**1.**" and keycap "1️⃣". "3.5 metres" is not an item.
const ITEM = /^\s{0,3}(?:\*\*|__)?(\d{1,2})(?:\\?[.)](?!\d)|\uFE0F?\u20E3)(?:\*\*|__)?\s*(.*)$/u;
const BULLET = /^\s*[-*•]\s+(.*)$/;

const isBlank = (line) => line.trim() === '';
const isNoise = (line) => isBlank(line) || DIVIDER.test(line) || CLOSING_TAGS.test(line);

/** Split into lines, keeping each line's offset in the original string. <br> counts as a newline. */
function toLines(text) {
    const lines = [];
    const separator = /\r?\n|<br\s*\/?>/gi;
    let start = 0;
    let match;
    while ((match = separator.exec(text)) !== null) {
        lines.push({ text: text.slice(start, match.index), start });
        start = separator.lastIndex;
    }
    lines.push({ text: text.slice(start), start });
    return lines;
}

/** Strips markdown wrappers and HTML tags. Emojis and guillemets are part of the choice. */
export function cleanLabel(raw) {
    let label = raw.replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    label = label.replace(/\*\*|__/g, '');
    const wrapped = /^([*_~`])(.+)\1$/.exec(label);
    if (wrapped) label = wrapped[2];
    return label.trim();
}

/** Moves the cut point up over blank lines, dividers and an opening code fence. */
function absorbAbove(lines, first, fenced) {
    let index = first;
    let needFence = fenced;
    while (index > 0) {
        const previous = lines[index - 1].text;
        if (needFence && FENCE.test(previous)) needFence = false;
        else if (!isBlank(previous) && !DIVIDER.test(previous)) break;
        index--;
    }
    return lines[index].start;
}

function finish(labels, start, source) {
    const choices = labels.map(cleanLabel).filter(Boolean).slice(0, MAX_CHOICES);
    return choices.length ? { choices, start, source } : null;
}

function parseTagged(text) {
    const opens = [...text.matchAll(/\[CHOICES\]/gi)];
    if (!opens.length) return null;
    const open = opens.at(-1);
    const bodyStart = open.index + open[0].length;
    const close = /\[\/CHOICES\]/i.exec(text.slice(bodyStart));
    const body = close ? text.slice(bodyStart, bodyStart + close.index) : text.slice(bodyStart);

    if (close) {
        // Only a trailing block counts: nothing but noise may follow the closing tag.
        const tail = text.slice(bodyStart + close.index + close[0].length);
        if (!toLines(tail).every(l => isNoise(l.text) || FENCE.test(l.text) || /^\s*[*_]+\s*$/.test(l.text))) return null;
    }

    const content = toLines(body).map(l => l.text).filter(l => !isBlank(l) && !DIVIDER.test(l) && !FENCE.test(l));
    const marked = content.some(l => ITEM.test(l) || BULLET.test(l));
    const labels = [];
    for (const line of content) {
        const match = ITEM.exec(line);
        const bullet = BULLET.exec(line);
        if (match) labels.push(match[2]);
        else if (bullet) labels.push(bullet[1]);
        else if (!marked) labels.push(line);
        else if (labels.length) labels[labels.length - 1] += ` ${line.trim()}`;
        // else: a heading above the first item, such as "What do you do?"
    }

    // An unclosed tag is only trusted when what follows really looks like a list.
    if (!close && (!marked || labels.length < 2)) return null;

    const lines = toLines(text.slice(0, open.index));
    // Drop the partial line that held the tag (e.g. "**") when it has no words in it.
    let start = open.index;
    const last = lines.at(-1);
    if (/^[\s*_`]*$/.test(last.text)) start = absorbAbove(lines, lines.length - 1, false);
    return finish(labels, start, 'tag');
}

function parseNumbered(text) {
    const lines = toLines(text);
    let end = lines.length - 1;
    let fenced = false;
    while (end >= 0 && (isNoise(lines[end].text) || FENCE.test(lines[end].text))) {
        if (FENCE.test(lines[end].text)) fenced = true;
        end--;
    }

    const items = [];
    let continuation = [];
    let first = -1;
    for (let i = end; i >= 0; i--) {
        const line = lines[i].text;
        if (isBlank(line) || DIVIDER.test(line)) continue;
        const match = ITEM.exec(line);
        if (match) {
            items.unshift({ number: Number(match[1]), label: [match[2], ...continuation].join(' ') });
            continuation = [];
            first = i;
            if (Number(match[1]) === 1) break;
        } else if (/^(?:\s{2,}|\t)\S/.test(line)) {
            continuation.unshift(line.trim());
        } else {
            break;
        }
    }

    if (items.length < 2 || !items.every((item, i) => item.number === i + 1)) return null;
    return finish(items.map(item => item.label), absorbAbove(lines, first, fenced), 'list');
}

/**
 * @param {string} text Raw message text
 * @returns {{choices: string[], start: number, source: 'tag'|'list'}|null}
 *          `start` is where the block begins, so `text.slice(0, start)` is the story without it.
 */
export function parseChoices(text) {
    if (typeof text !== 'string' || !text.trim()) return null;
    return parseTagged(text) ?? parseNumbered(text);
}
