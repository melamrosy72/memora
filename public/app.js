// Memora chat UI (Phase 9, option A): plain DOM, same-origin API, no build step.
// Safety: replies and memories are untrusted text (an LLM wrote them), so they are rendered with
// textContent only, never innerHTML. The CSP (src/web.ts) is the backstop.

const $ = (id) => document.getElementById(id);
const els = {
  conversations: $('conversations'),
  messages: $('messages'),
  empty: $('empty'),
  composer: $('composer'),
  input: $('input'),
  send: $('send'),
  stop: $('stop'),
  status: $('status'),
  newChat: $('new-chat'),
  memoryList: $('memory-list'),
  noMemories: $('no-memories'),
  runBatch: $('run-batch'),
  batchReport: $('batch-report'),
  showAll: $('show-all'),
};

let currentId = null; // conversation shown; null = a new chat, created on the first send
let streaming = null; // AbortController of the reply being streamed

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  if (!res.ok) throw new Error(await errorText(res));
  return res.status === 204 ? null : res.json();
}

// Nest error bodies are { message, ... }; show the message, never a stack or provider detail.
async function errorText(res) {
  try {
    const body = await res.json();
    return Array.isArray(body.message) ? body.message.join(', ') : body.message || res.statusText;
  } catch {
    return res.statusText || `HTTP ${res.status}`;
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// ---- Conversations sidebar ----

async function loadConversations() {
  const { items } = await api('/conversations?limit=50');
  els.conversations.replaceChildren(
    ...items.map((c) => {
      const button = el('button', '', c.title || 'Untitled');
      button.type = 'button';
      button.dir = 'auto';
      button.title = c.title || 'Untitled';
      button.setAttribute('aria-current', String(c.id === currentId));
      button.append(el('small', '', new Date(c.updatedAt).toLocaleString()));
      button.addEventListener('click', () => openConversation(c.id));
      const li = el('li');
      li.append(button);
      return li;
    }),
  );
}

async function openConversation(id) {
  if (streaming) return; // finish or stop the current reply first
  currentId = id;
  const messages = await api(`/conversations/${id}/messages`);
  els.messages.replaceChildren(...messages.map((m) => messageNode(m.role, m.content, m.status)));
  showEmpty();
  scrollDown();
  await loadConversations();
}

function newChat() {
  if (streaming) return;
  currentId = null;
  els.messages.replaceChildren();
  showEmpty();
  loadConversations().catch(showError);
  els.input.focus();
}

// ---- Messages ----

const STATUS_TAG = {
  STREAMING: 'still streaming (or the server stopped mid-reply)',
  INTERRUPTED: 'stopped before the end',
  FAILED: 'failed',
};

function messageNode(role, content, status = 'COMPLETED') {
  const li = el('li', `message ${role.toLowerCase()}`);
  li.dir = 'auto'; // Arabic replies read right to left
  li.append(el('span', 'text', content));
  setStatus(li, status);
  return li;
}

function setStatus(li, status, detail) {
  li.classList.toggle('failed', status === 'FAILED');
  li.querySelector('.tag')?.remove();
  const text = detail ?? STATUS_TAG[status];
  if (text) li.append(el('span', 'tag', text));
}

function showEmpty() {
  els.empty.hidden = els.messages.children.length > 0;
}

function scrollDown() {
  els.messages.scrollTop = els.messages.scrollHeight;
}

// ---- Sending + streaming ----

async function send(content) {
  if (!currentId) {
    const conversation = await api('/conversations', {
      method: 'POST',
      body: JSON.stringify({ title: content.slice(0, 60) }),
    });
    currentId = conversation.id;
  }

  els.messages.append(messageNode('USER', content));
  const reply = messageNode('ASSISTANT', '');
  const text = reply.querySelector('.text');
  setStatus(reply, 'STREAMING', 'thinking…');
  els.messages.append(reply);
  showEmpty();
  scrollDown();

  streaming = new AbortController();
  setBusy(true);
  try {
    const res = await fetch(`/conversations/${currentId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
      signal: streaming.signal,
    });
    if (!res.ok) throw new Error(await errorText(res));

    let failed = null;
    for await (const chunk of uiMessageChunks(res.body)) {
      if (chunk.type === 'text-delta') {
        if (!text.textContent) setStatus(reply, 'STREAMING', 'writing…');
        text.textContent += chunk.delta;
        scrollDown();
      } else if (chunk.type === 'error') {
        failed = chunk.errorText; // generic text from the server, no provider detail
      }
      // reasoning-* chunks are ignored: decision A (PROGRESS) is not to show the model's reasoning.
    }
    if (failed) setStatus(reply, 'FAILED', `failed: ${failed}`);
    else setStatus(reply, 'COMPLETED', text.textContent ? undefined : '(empty reply)');
  } catch (error) {
    if (error.name === 'AbortError') setStatus(reply, 'INTERRUPTED', 'stopped');
    else setStatus(reply, 'FAILED', `failed: ${error.message}`);
  } finally {
    streaming = null;
    setBusy(false);
    loadConversations().catch(showError); // this conversation moves to the top
  }
}

// The AI SDK UI message stream (ai 7.x, checked in node_modules/ai): server-sent events, one JSON chunk
// per `data:` line, ended by `data: [DONE]`. Network reads can split an event, so buffer until "\n\n".
async function* uiMessageChunks(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    let end;
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = event
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (!data) continue; // comment / keep-alive
      if (data === '[DONE]') return;
      yield JSON.parse(data);
    }
  }
}

function setBusy(busy) {
  els.send.disabled = busy;
  els.stop.hidden = !busy;
  els.newChat.disabled = busy;
  els.status.textContent = busy ? 'Memora is replying…' : '';
}

function showError(error) {
  els.status.textContent = `Error: ${error.message}`;
}

// ---- Memories panel ----

async function loadMemories() {
  // Active only by default: what retrieval can inject. "Show superseded" adds the history (ADR-003).
  const memories = await api(els.showAll.checked ? '/memories' : '/memories?status=ACTIVE');
  els.memoryList.replaceChildren(...memories.map(memoryNode));
  els.noMemories.hidden = memories.length > 0;
}

function memoryNode(m) {
  const li = el('li', `memory ${m.status.toLowerCase()}`);
  const meta = el('div', 'meta');
  meta.append(el('span', 'badge', m.type.toLowerCase()));
  if (m.status !== 'ACTIVE') meta.append(el('span', 'badge', m.status.toLowerCase()));
  meta.append(el('span', '', `${new Date(m.createdAt).toLocaleDateString()} · importance ${m.importance}`));
  const remove = el('button', '', 'Delete');
  remove.type = 'button';
  remove.addEventListener('click', () => deleteMemory(m).catch(showMemoryError));
  meta.append(remove);
  const content = el('p', '', m.content);
  content.dir = 'auto';
  li.append(content, meta);
  return li;
}

async function deleteMemory(m) {
  // Hard delete (confirmed decision): the row and its sources are gone, there is no undo.
  if (!confirm(`Delete this memory for good?\n\n${m.content}`)) return;
  await api(`/memories/${m.id}`, { method: 'DELETE' });
  await loadMemories();
}

async function runBatch() {
  els.runBatch.disabled = true;
  els.batchReport.textContent = 'Running… this can take a minute per conversation.';
  try {
    els.batchReport.textContent = summarizeRun(await api('/processing/run', { method: 'POST' }));
    await loadMemories();
  } catch (error) {
    showMemoryError(error);
  } finally {
    els.runBatch.disabled = false;
  }
}

// RunReport (src/memory/processing.service.ts): one entry per conversation that had new messages.
function summarizeRun({ conversations }) {
  if (!conversations.length) return 'Nothing new to process.';
  const count = (status) => conversations.filter((c) => c.status === status).length;
  const stored = conversations.reduce((sum, c) => sum + (c.memories ?? 0), 0);
  const rejected = {};
  for (const c of conversations)
    for (const [reason, n] of Object.entries(c.rejected ?? {})) if (n) rejected[reason] = (rejected[reason] ?? 0) + n;
  const parts = [`${count('processed')} conversation(s) processed`, `${stored} memory(ies) stored`];
  const rejects = Object.entries(rejected).map(([reason, n]) => `${reason} ${n}`);
  if (rejects.length) parts.push(`rejected: ${rejects.join(', ')}`);
  if (count('failed')) parts.push(`${count('failed')} failed (retried next run)`);
  if (count('waiting')) parts.push(`${count('waiting')} waiting for a reply to finish`);
  if (count('notRun')) parts.push(`${count('notRun')} not run: daily request cap reached`);
  return `${parts.join(' · ')}.`;
}

function showMemoryError(error) {
  els.batchReport.textContent = `Error: ${error.message}`;
}

// ---- Wiring ----

els.composer.addEventListener('submit', (event) => {
  event.preventDefault();
  const content = els.input.value.trim();
  if (!content || streaming) return;
  els.input.value = '';
  // Only creating the conversation can throw out of send(); give the text back so it is not lost.
  send(content).catch((error) => {
    showError(error);
    if (!els.input.value) els.input.value = content;
  });
});

els.input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    els.composer.requestSubmit();
  }
});

// Closing the request is the stop signal: the server aborts the model call and stores INTERRUPTED.
els.stop.addEventListener('click', () => streaming?.abort());
els.newChat.addEventListener('click', newChat);
els.runBatch.addEventListener('click', runBatch);
els.showAll.addEventListener('change', () => loadMemories().catch(showMemoryError));

newChat();
loadMemories().catch(showMemoryError);
