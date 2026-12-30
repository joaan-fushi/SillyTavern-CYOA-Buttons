import { parseChoices } from './parser.js';

const KEY = 'cyoaButtons';
const LOG = '[CYOA Buttons]';

const DEFAULT_DIRECTIVE = [
    '[Write {{user}}\'s next turn, acting on this chosen option: {{choice}}',
    'For this reply only you are writing as {{user}}, which overrides any narration-only or choice-list rule.',
    'Write only {{user}}\'s own actions and dialogue, in the point of view, tense and formatting {{user}} has used so far.',
    'Do not write {{char}}\'s actions or replies. Do not add a list of choices or a [CHOICES] block.]',
].join(' ');

/** Added after the directive when the player typed the option themselves. */
const CUSTOM_NOTE = 'That option is {{user}}\'s own rough note: expand it into a full, detailed turn that keeps its intent, rather than copying it word for word.';

const DEFAULTS = Object.freeze({
    enabled: true,
    autoSend: false,
    placement: 'message',
    hideRaw: true,
    customButton: true,
    directive: DEFAULT_DIRECTIVE,
    useQuickReply: false,
    qrSet: '',
    qrLabel: '',
});

const ctx = () => SillyTavern.getContext();

function settings() {
    const store = ctx().extensionSettings;
    store[KEY] ??= {};
    for (const [name, value] of Object.entries(DEFAULTS)) {
        if (store[KEY][name] === undefined) store[KEY][name] = value;
    }
    return store[KEY];
}

/** The choices on screen right now: {chatId, mesId, swipeId, mes, choices} */
let current = null;
/** A click is being handled: {index, stopped, ready} */
let run = null;
let renderTimer = null;

function notify(level, message) {
    console[level === 'error' ? 'error' : 'warn'](LOG, message);
    globalThis.toastr?.[level](message, 'CYOA Buttons');
}

const isGenerating = () => document.body.dataset.generating === 'true';

function textarea() {
    return /** @type {HTMLTextAreaElement} */ (document.getElementById('send_textarea'));
}

function setInput(value) {
    const box = textarea();
    box.value = value;
    box.dispatchEvent(new Event('input', { bubbles: true }));
}

function messageElement(mesId) {
    return document.querySelector(`#chat .mes[mesid="${mesId}"]`);
}

/**
 * What should be hidden right now: the choice block of the latest assistant reply.
 * @returns {{mesId: number, text: string}|null} `text` is the story without the block
 */
function hideTarget() {
    const config = settings();
    if (!config.enabled || !config.hideRaw) return null;
    const found = findChoices();
    // A translation or another extension owns the visible text when display_text is set.
    if (!found || ctx().chat[found.mesId].extra?.display_text) return null;
    return { mesId: found.mesId, text: found.mes.slice(0, found.start) };
}

function format(text, message, mesId) {
    return ctx().messageFormatting(text, message.name, message.is_system, message.is_user, mesId, {}, false);
}

const isEditing = (element) => Boolean(element.querySelector('.mes_text textarea'));

/**
 * Hides or restores blocks in upstream SillyTavern's DOM. Only the display changes; chat[].mes is never written.
 * The marker span disappears whenever SillyTavern redraws a message, so we know to hide it again.
 */
function syncHiddenBlocks() {
    const context = ctx();
    const target = hideTarget();

    for (const marker of document.querySelectorAll('#chat .cyoa-hidden-marker')) {
        const element = marker.closest('.mes');
        const mesId = Number(element?.getAttribute('mesid'));
        if (!element || mesId === target?.mesId || isEditing(element) || !context.chat[mesId]) continue;
        marker.remove();
        context.updateMessageBlock(mesId, context.chat[mesId]);
    }

    if (!target) return;
    const element = messageElement(target.mesId);
    if (!element || isEditing(element) || element.querySelector('.cyoa-hidden-marker')) return;

    const message = context.chat[target.mesId];
    // A shallow copy, so the saved message keeps its full text.
    context.updateMessageBlock(target.mesId, { ...message, extra: { ...message.extra, display_text: target.text } });
    const marker = document.createElement('span');
    marker.className = 'cyoa-hidden-marker';
    marker.hidden = true;
    element.querySelector('.mes_text')?.append(marker);
}

/*
 * TauriTavern chat virtualization: messages are mounted and unmounted at will, and editing
 * .mes_text from outside can fault the whole chat view. Hiding has to go through its ChatSurface API.
 */
let surfaceContent = null;
let surfaceKey = '';

function refreshManagedContent() {
    const target = hideTarget();
    const key = target ? `${ctx().getCurrentChatId?.()}|${target.mesId}|${target.text.length}` : '';
    if (key === surfaceKey) return;
    surfaceKey = key;
    Promise.resolve(surfaceContent.refresh()).catch(error => console.error(LOG, 'ChatSurface refresh failed', error));
}

/** Manifest hook. TauriTavern calls it before the first chat is drawn; SillyTavern ignores it. */
export function registerChatSurface() {
    const api = globalThis.__TAURITAVERN__?.api?.chatSurface;
    if (surfaceContent || api?.isManagedOwnershipRequired?.() !== true) return;

    try {
        surfaceContent = api.registerContentProcessor({
            id: 'cyoa-buttons/hide-choices',
            async prepare({ message, mesid }, renderBase) {
                const target = hideTarget();
                return target?.mesId === mesid ? format(target.text, message, mesid) : renderBase();
            },
        });
        api.registerParticipant({
            id: 'cyoa-buttons/buttons',
            protocolVersion: api.protocolVersion,
            didCommitContent({ element }) {
                scheduleRender();
                return () => element.querySelectorAll('.cyoa-choices').forEach(node => node.remove());
            },
        });
        console.info(LOG, 'Registered with TauriTavern ChatSurface');
    } catch (error) {
        console.error(LOG, 'ChatSurface registration failed', error);
    }
}

function removeButtons() {
    document.querySelectorAll('.cyoa-choices').forEach(node => node.remove());
}

/** The latest message, if it is an assistant reply that ends in choices. */
function findChoices() {
    const context = ctx();
    const mesId = context.chat.length - 1;
    const message = context.chat[mesId];
    if (!message || message.is_user || message.is_system) return null;
    const parsed = parseChoices(message.mes);
    if (!parsed) return null;
    return {
        chatId: context.getCurrentChatId?.() ?? context.chatId,
        mesId,
        swipeId: message.swipe_id ?? 0,
        mes: message.mes,
        choices: parsed.choices,
        start: parsed.start,
    };
}

function buildBar(found, location) {
    const bar = document.createElement('div');
    bar.className = `cyoa-choices cyoa-in-${location}`;
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Story choices');
    bar.setAttribute('aria-busy', String(Boolean(run)));
    // The custom button sits after the last choice, so its index is choices.length.
    const labels = settings().customButton ? [...found.choices, '✏️ Custom response…'] : found.choices;
    labels.forEach((choice, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'cyoa-choice menu_button';
        button.dataset.cyoaIndex = String(index);
        button.textContent = choice;
        if (index === found.choices.length) button.classList.add('cyoa-custom');
        button.disabled = Boolean(run) || isGenerating();
        if (run?.index === index) button.classList.add('cyoa-selected');
        button.addEventListener('click', onChoiceClick);
        bar.append(button);
    });
    return bar;
}

function render() {
    renderTimer = null;
    const config = settings();
    removeButtons();

    // Keep the buttons (disabled) while our own impersonation runs; hide them during any other reply.
    const found = config.enabled && (run || !isGenerating()) ? findChoices() : null;
    current = found;
    if (surfaceContent) refreshManagedContent();
    else syncHiddenBlocks();
    if (!found) return;

    if (config.placement !== 'bar') {
        messageElement(found.mesId)?.querySelector('.mes_text')?.after(buildBar(found, 'message'));
    }

    if (config.placement !== 'message') {
        const form = document.getElementById('send_form');
        if (form) form.before(buildBar(found, 'bar'));
        else console.warn(LOG, '#send_form not found; the input bar cannot be shown.');
    }
}

/** Coalesces bursts of events (swipe, chat load) into one redraw after SillyTavern has drawn. */
function scheduleRender() {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(render, 60);
}

function setButtonsBusy(index) {
    for (const bar of document.querySelectorAll('.cyoa-choices')) {
        bar.setAttribute('aria-busy', 'true');
        bar.querySelectorAll('button').forEach(button => {
            button.disabled = true;
            button.classList.toggle('cyoa-selected', Number(button.dataset.cyoaIndex) === index);
        });
    }
}

/** Keeps model-written choice text from being read as macros or STscript syntax. */
function neutralise(choice) {
    return choice.replace(/\{(?=\{)/g, '{ ').replace(/\}(?=\})/g, '} ').replace(/\|/g, '/');
}

function buildDirective(choice, custom) {
    const template = settings().directive?.trim() || DEFAULT_DIRECTIVE;
    const directive = template.includes('{{choice}}')
        ? template.replace(/\{\{choice\}\}/g, () => choice)
        : `${template}\n${choice}`;
    return custom ? `${directive}\n${CUSTOM_NOTE}` : directive;
}

async function impersonate(choice, custom) {
    const context = ctx();
    const config = settings();
    const directive = buildDirective(choice, custom);

    if (config.useQuickReply) {
        const api = globalThis.quickReplyApi;
        if (!api?.executeQuickReply) throw new Error('Quick Reply API not found. Enable the Quick Reply extension.');
        if (!config.qrSet || !config.qrLabel) throw new Error('Set both the Quick Reply set name and label.');
        console.info(LOG, `Running Quick Reply "${config.qrSet}.${config.qrLabel}"`);
        await api.executeQuickReply(config.qrSet, config.qrLabel, { choice, directive: neutralise(directive) });
        return;
    }

    if (typeof context.generate === 'function') {
        console.info(LOG, 'Impersonating through context.generate()');
        await context.generate('impersonate', { quiet_prompt: directive, quietToLoud: true });
        return;
    }

    if (typeof context.executeSlashCommandsWithOptions === 'function') {
        console.info(LOG, 'context.generate() missing; impersonating through /impersonate');
        await context.executeSlashCommandsWithOptions(`/impersonate await=true ${neutralise(directive)}`);
        return;
    }

    throw new Error('This SillyTavern version has no usable generation API. Please update SillyTavern.');
}

async function confirmReplaceDraft() {
    const message = 'Your message box has unsent text. Replace it with the generated turn?';
    const context = ctx();
    if (context.Popup?.show?.confirm) {
        return Boolean(await context.Popup.show.confirm('CYOA Buttons', message));
    }
    return window.confirm(message);
}

/** Asks for the player's own action; resolves to null or '' when cancelled. */
async function askCustomResponse(initial) {
    const message = 'What do you do or say? A rough line is enough.';
    const context = ctx();
    if (context.Popup?.show?.input) {
        return context.Popup.show.input('Custom response', message, initial, { rows: 4, okButton: 'Write it' });
    }
    return window.prompt(message, initial);
}

/** Waits for SillyTavern to unlock the send button after a generation. */
async function waitUntilIdle(timeout = 5000) {
    const deadline = Date.now() + timeout;
    while (isGenerating() && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    return !isGenerating();
}

/** If the model tacked a new choice list onto the user's turn, take it off the draft. */
function stripChoicesFromDraft() {
    const draft = textarea().value;
    const parsed = parseChoices(draft);
    if (parsed && parsed.start > 0) setInput(draft.slice(0, parsed.start).trimEnd());
}

async function onChoiceClick(event) {
    event.preventDefault();
    event.stopPropagation();
    if (run) return;

    const index = Number(event.currentTarget.dataset.cyoaIndex);
    const shown = current;
    const fresh = findChoices();
    if (!shown || !fresh || fresh.chatId !== shown.chatId || fresh.mesId !== shown.mesId || fresh.mes !== shown.mes) {
        scheduleRender();
        return;
    }
    if (isGenerating()) return notify('warning', 'Wait for the current reply to finish.');
    if (ctx().onlineStatus === 'no_connection') return notify('warning', 'No API connection. Connect one first.');

    run = { index, stopped: false, ready: false };
    setButtonsBusy(index);
    let draft = '';
    try {
        draft = textarea().value;
        const custom = index === shown.choices.length;
        let choice = shown.choices[index];
        if (custom) {
            // Anything already in the message box becomes the starting text.
            choice = String(await askCustomResponse(draft) ?? '').trim();
            if (!choice) return;
            // The chat can move on while the popup is open.
            const latest = findChoices();
            if (isGenerating() || latest?.chatId !== shown.chatId || latest.mes !== shown.mes) {
                setInput(choice);
                return notify('warning', 'The chat changed, so your text was left in the message box.');
            }
            // Put their words back if generation fails.
            draft = choice;
        } else if (draft.trim() && !(await confirmReplaceDraft())) {
            return;
        }
        // Generate() runs a leftover slash command in the box before generating, so empty it first.
        setInput('');

        const length = ctx().chat.length;
        await impersonate(choice, custom);
        await waitUntilIdle();

        const context = ctx();
        const sameChat = (context.getCurrentChatId?.() ?? context.chatId) === shown.chatId;
        const viaQuickReply = settings().useQuickReply;
        const text = textarea().value.trim();

        if (!sameChat) return console.warn(LOG, 'Chat changed during generation; nothing was sent.');
        if (run.stopped) {
            if (!text) setInput(draft);
            return console.info(LOG, 'Generation stopped; any partial text stays in the message box.');
        }

        if (!text) {
            // A Quick Reply may send the turn itself, which leaves the box empty but adds a message.
            if (context.chat.length === length) setInput(draft);
            if (!viaQuickReply) {
                notify('warning', 'No text was generated. Check the API connection and the browser console.');
            }
            return;
        }

        stripChoicesFromDraft();

        if (settings().autoSend) {
            // IMPERSONATE_READY only fires for a complete reply, so a broken stream is never sent.
            if (!run.ready) return notify('warning', 'The reply looks incomplete, so it was left unsent.');
            const send = document.getElementById('send_but');
            if (!send) return notify('warning', 'Send button not found; the text is in the message box.');
            send.click();
        }
    } catch (error) {
        if (!textarea().value) setInput(draft);
        // The stop button rejects the generation; that is not a failure.
        if (run.stopped) return console.info(LOG, 'Generation stopped.');
        console.error(LOG, 'Impersonation failed', error);
        notify('error', error?.message || error?.error?.message || 'Generation failed. See the browser console.');
    } finally {
        run = null;
        scheduleRender();
    }
}

function registerEvents() {
    const context = ctx();
    const { eventSource } = context;
    const types = context.eventTypes ?? context.event_types;

    const on = (name, handler) => {
        if (types[name]) eventSource.on(types[name], handler);
        else console.warn(LOG, `Event ${name} is not available in this SillyTavern version.`);
    };

    [
        'CHAT_CHANGED', 'CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED', 'MESSAGE_RECEIVED',
        'MESSAGE_SWIPED', 'MESSAGE_SWIPE_DELETED', 'MESSAGE_EDITED', 'MESSAGE_UPDATED', 'MESSAGE_DELETED',
        'MORE_MESSAGES_LOADED', 'GENERATION_ENDED',
    ].forEach(name => on(name, scheduleRender));

    on('GENERATION_STARTED', (type, _options, dryRun) => {
        if (dryRun || type === 'quiet' || run) return;
        removeButtons();
        // body[data-generating] is set a little after this event, so redraw once it is.
        setTimeout(scheduleRender, 250);
    });
    on('GENERATION_STOPPED', () => {
        if (run) run.stopped = true;
        scheduleRender();
    });
    on('IMPERSONATE_READY', () => {
        if (run) run.ready = true;
    });

    // Leaving the message editor without a change emits nothing useful on some versions.
    document.getElementById('chat')?.addEventListener('click', (event) => {
        const target = /** @type {HTMLElement} */ (event.target);
        if (target.closest('.mes_edit')) removeButtons();
        if (target.closest('.mes_edit_cancel, .mes_edit_done')) setTimeout(scheduleRender, 150);
    });

    // Re-enable the buttons however a generation ends, including errors that emit no event.
    new MutationObserver(scheduleRender).observe(document.body, { attributes: true, attributeFilter: ['data-generating'] });
}

function addSettingsPanel() {
    const host = document.getElementById('extensions_settings2') ?? document.getElementById('extensions_settings');
    if (!host || document.getElementById('cyoa_settings')) return;

    const panel = document.createElement('div');
    panel.id = 'cyoa_settings';
    panel.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>CYOA Buttons</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <label class="checkbox_label"><input type="checkbox" data-setting="enabled"><span>Enabled</span></label>
                <label class="checkbox_label"><input type="checkbox" data-setting="autoSend"><span>Auto-send the generated turn</span></label>
                <label class="checkbox_label"><input type="checkbox" data-setting="hideRaw"><span>Hide the raw choice block in the message</span></label>
                <label class="checkbox_label"><input type="checkbox" data-setting="customButton"><span>Show a custom response button</span></label>
                <label>Placement
                    <select class="text_pole" data-setting="placement">
                        <option value="message">Inside the latest reply</option>
                        <option value="bar">Bar above the message box</option>
                        <option value="both">Both</option>
                    </select>
                </label>
                <label>Impersonation directive ({{choice}} is replaced)
                    <textarea class="text_pole" rows="6" data-setting="directive"></textarea>
                </label>
                <div class="menu_button" data-cyoa-reset>Reset directive</div>
                <label class="checkbox_label"><input type="checkbox" data-setting="useQuickReply"><span>Run a Quick Reply instead</span></label>
                <label>Quick Reply set<input type="text" class="text_pole" data-setting="qrSet"></label>
                <label>Quick Reply label<input type="text" class="text_pole" data-setting="qrLabel"></label>
            </div>
        </div>`;
    host.append(panel);

    const save = () => {
        ctx().saveSettingsDebounced();
        scheduleRender();
    };

    panel.querySelectorAll('[data-setting]').forEach((input) => {
        const name = input.dataset.setting;
        const isCheckbox = input.type === 'checkbox';
        input[isCheckbox ? 'checked' : 'value'] = settings()[name];
        input.addEventListener(isCheckbox || input.tagName === 'SELECT' ? 'change' : 'input', () => {
            settings()[name] = isCheckbox ? input.checked : input.value;
            save();
        });
    });

    panel.querySelector('[data-cyoa-reset]').addEventListener('click', () => {
        settings().directive = DEFAULT_DIRECTIVE;
        panel.querySelector('[data-setting="directive"]').value = DEFAULT_DIRECTIVE;
        save();
    });
}

let started = false;

function start() {
    if (started) return;
    const context = globalThis.SillyTavern?.getContext?.();
    if (!context?.eventSource || typeof context.messageFormatting !== 'function' || typeof context.updateMessageBlock !== 'function' || !context.extensionSettings) {
        console.error(LOG, 'Required SillyTavern context APIs are missing. Please update SillyTavern.');
        return;
    }
    started = true;
    settings();
    addSettingsPanel();
    registerEvents();
    scheduleRender();
    console.info(LOG, 'Loaded', {
        generate: typeof context.generate === 'function',
        slashCommands: typeof context.executeSlashCommandsWithOptions === 'function',
        quickReply: Boolean(globalThis.quickReplyApi),
        host: globalThis.__TAURITAVERN__ ? 'TauriTavern' : 'SillyTavern',
    });
}

globalThis.jQuery ? globalThis.jQuery(start) : start();
