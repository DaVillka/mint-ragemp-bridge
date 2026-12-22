import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';

class Element {
    constructor(tag = 'div') {
        this.tag = tag;
        this.children = [];
        this.style = {};
        this.listeners = new Map();
        this.classes = new Set();
        this.classList = {
            add: name => this.classes.add(name),
            remove: name => this.classes.delete(name),
            toggle: (name, state) => state ? this.classes.add(name) : this.classes.delete(name),
        };
        this.clientHeight = this.scrollHeight = 0;
        this.value = '';
        this.hidden = false;
    }
    append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
    appendChild(child) { this.append(child); }
    addEventListener(name, callback) { this.listeners.set(name, callback); }
    fire(name, args = {}) {
        let prevented = false;
        this.listeners.get(name)?.({ ...args, preventDefault() { prevented = true; } });
        return prevented;
    }
    focus() { this.focused = true; }
    blur() { this.focused = false; }
    scrollTo() {}
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); }
    set textContent(value) { this.children = value === '' ? [] : [{ tag: '#text', textContent: value }]; }
    get textContent() { return this.children.map(child => child.textContent).join(''); }
    set innerHTML(value) { assert.fail(`Chat must not parse message HTML: ${value}`); }
    get firstElementChild() { return this.children[0] ?? null; }
}

const source = readFileSync(new URL('./chat/app.js', import.meta.url), 'utf8');
function createUi() {
    const elements = new Map(['.chatbox', '.messages', '.msglist', '.msginput', '.msginput input', '#message']
        .map(selector => [selector, new Element()]));
    const handlers = new Map();
    const sent = [];
    const timers = new Map();
    let timerId = 0;
    vm.runInNewContext(source, {
        window: { mint: { on: (name, callback) => handlers.set(name, callback), emit: (...args) => sent.push(args) } },
        document: {
            querySelector: selector => elements.get(selector),
            createElement: tag => new Element(tag),
            createTextNode: text => ({ tag: '#text', textContent: text }),
        },
        CSS: { supports: (property, value) => property === 'color' && ['red', 'green', 'rebeccapurple'].includes(value.toLowerCase()) },
        setTimeout: callback => { timers.set(++timerId, callback); return timerId; },
        clearTimeout: id => timers.delete(id),
    });
    return {
        elements, sent, timers, emit: (name, ...args) => handlers.get(name)(...args),
        input: elements.get('.msginput input'), form: elements.get('#message'),
        messages: elements.get('.messages'), box: elements.get('.chatbox'),
    };
}

test('bundled chat keeps markup and authors as text, with colors disabled by default', () => {
    const ui = createUi();
    assert.deepEqual(ui.sent, [['chatloaded']]);
    ui.emit('appendMessage', '<img src=x>', '!{#ff0000}<script>untrusted()</script>');
    const message = ui.messages.children[0];
    assert.equal(message.textContent, '<img src=x>: !{#ff0000}<script>untrusted()</script>');
    assert.equal(message.children[0].tag, 'b');
    assert.equal(message.children[1].tag, '#text');
    ui.emit('appendMessage', {}, 'ignored');
    ui.emit('appendMessage', null, {});
    assert.equal(ui.messages.children.length, 1);
    assert.match(readFileSync(new URL('./chat/index.html', import.meta.url), 'utf8'), /maxlength="256"/);
});

test('RAGE color tokens use separate text spans and invalid tokens stay literal', () => {
    const ui = createUi();
    ui.emit('setColors', true);
    ui.emit('appendMessage', null, 'base !{#12aBcD}hex <b> !{green}name !{255, 0, 10}rgb !{255, 0, 255, .5}alpha');
    const runs = ui.messages.children[0].children;
    assert.deepEqual(runs.map(run => run.style?.color ?? null), [null, '#12aBcD', 'green', 'rgb(255, 0, 10)', 'rgba(255, 0, 255, 0.5)']);
    assert.deepEqual(runs.map(run => run.textContent), ['base ', 'hex <b> ', 'name ', 'rgb ', 'alpha']);
    const invalid = '!{notacolor} !{red;background:url(x)} !{256,0,0} !{1.5,2,3} !{0,0,0,2} !{#abcd}';
    ui.emit('appendMessage', null, invalid);
    assert.equal(ui.messages.children[1].textContent, invalid);
    assert.equal(ui.messages.children[1].children[0].tag, '#text');
    ui.emit('setColors', false);
    ui.emit('appendMessage', null, '!{red}literal');
    assert.equal(ui.messages.children[2].textContent, '!{red}literal');
});

test('chat bounds displayed messages and submission history and resets navigation on reopening', () => {
    const ui = createUi();
    for (let index = 0; index < 102; index++) {
        ui.emit('appendMessage', null, `message ${index}`);
        ui.emit('openChat');
        ui.input.value = `sent ${index}`;
        assert.equal(ui.form.fire('submit'), true);
    }
    assert.equal(ui.messages.children.length, 100);
    assert.equal(ui.messages.children[0].textContent, 'message 2');
    assert.equal(ui.messages.children.at(-1).textContent, 'message 101');
    assert.equal(ui.timers.size, 0);
    ui.emit('openChat', true);
    assert.equal(ui.input.value, '/');
    for (let index = 0; index < 150; index++) ui.input.fire('keydown', { key: 'ArrowUp' });
    assert.equal(ui.input.value, 'sent 2');
    ui.emit('closeChat');
    ui.emit('openChat');
    ui.input.fire('keydown', { key: 'ArrowUp' });
    assert.equal(ui.input.value, 'sent 101');
    ui.input.fire('keydown', { key: 'ArrowDown' });
    assert.equal(ui.input.value, '');
    ui.form.fire('submit');
    assert.deepEqual(ui.sent.at(-1), ['chatmessage', '']);
    ui.emit('clearChat');
    assert.equal(ui.messages.children.length, 0);
});

test('Escape releases chat input and hiding blocks reopening without losing messages', () => {
    const ui = createUi();
    ui.emit('openChat');
    assert.equal(ui.input.focused, true);
    assert.equal(ui.elements.get('.msginput').style.display, 'block');
    assert.equal(ui.input.fire('keydown', { key: 'Escape' }), true);
    assert.equal(ui.input.focused, false);
    assert.equal(ui.elements.get('.msginput').style.display, 'none');
    assert.deepEqual(ui.sent.at(-1), ['chatclosed']);
    const sent = ui.sent.length;
    ui.input.fire('keydown', { key: 'Escape' });
    ui.form.fire('submit');
    assert.equal(ui.sent.length, sent);
    ui.emit('openChat');
    ui.emit('setVisible', false);
    assert.equal(ui.box.hidden, true);
    assert.equal(ui.input.focused, false);
    ui.emit('openChat');
    assert.equal(ui.input.focused, false);
    ui.emit('appendMessage', null, 'hidden message');
    assert.equal(ui.box.hidden, true);
    ui.emit('setVisible', true);
    ui.emit('openChat');
    assert.equal(ui.box.hidden, false);
    assert.equal(ui.input.focused, true);
    assert.equal(ui.messages.children[0].textContent, 'hidden message');
    assert.equal(ui.input.fire('keydown', { key: 'Tab' }), true);
});
