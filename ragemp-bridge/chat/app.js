// Adapted from MiNT's bundled chat UI. Message content always remains text.
let chatOpened = false;
let visible = true;
let colors = false;
const buffer = [];
let currentBufferIndex = -1;
let timeout;

const bridge = window.mint;
const chatbox = document.querySelector('.chatbox');
const messagesBlock = document.querySelector('.messages');
const msgListBlock = document.querySelector('.msglist');
const msgInputBlock = document.querySelector('.msginput');
const msgInputLine = document.querySelector('.msginput input');

function checkOverflow() {
    msgListBlock.classList.toggle('overflowed', messagesBlock.clientHeight > msgListBlock.clientHeight);
}

function openChat(insertSlash = false) {
    if (chatOpened || !visible) return;
    clearTimeout(timeout);
    chatOpened = true;
    currentBufferIndex = -1;
    chatbox.classList.add('active');
    msgInputBlock.style.display = 'block';
    msgInputLine.value = insertSlash ? '/' : '';
    msgInputLine.focus();
}

function closeChat() {
    if (!chatOpened) return;
    chatOpened = false;
    chatbox.classList.remove('active');
    msgInputLine.value = '';
    msgInputLine.blur();
    msgInputBlock.style.display = 'none';
}

function saveBuffer(value) {
    if (!value.trim() || value.length > 256 || value.includes('\0')) return;
    if (buffer.length >= 100) buffer.pop();
    buffer.unshift(value);
    currentBufferIndex = -1;
}

function highlightChat() {
    msgListBlock.scrollTo({ left: 0, top: msgListBlock.scrollHeight, behavior: 'smooth' });
    chatbox.classList.add('active');
    clearTimeout(timeout);
    if (!chatOpened) timeout = setTimeout(() => chatbox.classList.remove('active'), 4000);
}

function parseColor(value) {
    const token = value.trim();
    if (/^#[0-9a-f]{6}$/i.test(token)) return token;
    if (/^[a-z]+$/i.test(token) && CSS.supports('color', token)) return token;
    const parts = token.split(',').map(part => part.trim());
    if ((parts.length !== 3 && parts.length !== 4)
        || !parts.every(part => /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(part))) return null;
    const values = parts.map(Number);
    if (!values.slice(0, 3).every(value => Number.isInteger(value) && value >= 0 && value <= 255)
        || (values.length === 4 && (values[3] < 0 || values[3] > 1))) return null;
    return `${values.length === 3 ? 'rgb' : 'rgba'}(${values.join(', ')})`;
}

function appendTextRun(target, text, color) {
    if (!text) return;
    if (!color) {
        target.append(document.createTextNode(text));
        return;
    }
    const span = document.createElement('span');
    span.style.color = color;
    span.textContent = text;
    target.append(span);
}

function appendColoredText(target, text) {
    if (!colors) { appendTextRun(target, text, null); return; }
    let color = null;
    let offset = 0;
    for (const match of text.matchAll(/!\{([^{}]*)\}/g)) {
        const next = parseColor(match[1]);
        if (!next) continue;
        appendTextRun(target, text.slice(offset, match.index), color);
        color = next;
        offset = match.index + match[0].length;
    }
    appendTextRun(target, text.slice(offset), color);
}

function appendMessage(author, text) {
    if ((author !== null && typeof author !== 'string') || typeof text !== 'string') return;
    if (messagesBlock.children.length >= 100) messagesBlock.firstElementChild.remove();
    const message = document.createElement('p');
    if (author) {
        const authorElement = document.createElement('b');
        authorElement.textContent = `${author}: `;
        message.append(authorElement);
    }
    appendColoredText(message, text);
    messagesBlock.appendChild(message);
    checkOverflow();
    highlightChat();
}

document.querySelector('#message').addEventListener('submit', event => {
    event.preventDefault();
    if (!chatOpened) return;
    const value = msgInputLine.value;
    // The host closes input and validates even an empty submission.
    bridge.emit('chatmessage', value);
    saveBuffer(value);
    closeChat();
});

msgInputLine.addEventListener('keydown', event => {
    if (!chatOpened) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        closeChat();
        bridge.emit('chatclosed');
    } else if (event.key === 'Tab') {
        event.preventDefault();
    } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (currentBufferIndex >= 0) {
            currentBufferIndex--;
            msgInputLine.value = buffer[currentBufferIndex] ?? '';
        }
    } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (currentBufferIndex < buffer.length - 1) msgInputLine.value = buffer[++currentBufferIndex];
    }
});

bridge.on('appendMessage', appendMessage);
bridge.on('openChat', openChat);
bridge.on('closeChat', closeChat);
bridge.on('setVisible', value => {
    visible = value;
    if (!visible) closeChat();
    chatbox.hidden = !visible;
});
bridge.on('clearChat', () => { messagesBlock.textContent = ''; checkOverflow(); });
bridge.on('setColors', value => { colors = value; });
bridge.emit('chatloaded');
