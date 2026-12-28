// Access tokens that let an AI agent use the contacts over MCP.
import { $, api, attempt, formatIso, h, state, toast } from './ui.js';

const dialog = $('#access');
const form = $('#token-form');

async function refresh() {
  const tokens = await api('/tokens');
  $('#tokens').replaceChildren(...tokens.map((t) => h('li', {},
    h('div', { class: 'lines' },
      h('strong', {}, t.name),
      h('small', {}, [
        t.scope === 'write' ? 'Read and change' : 'Read only',
        `expires ${formatIso(t.expiresAt)}`,
        t.lastUsedAt ? `last used ${formatIso(t.lastUsedAt)}` : 'never used',
      ].join(' · '))),
    h('button', {
      type: 'button', class: 'danger',
      onclick: attempt(async () => {
        if (!confirm(`Revoke ${t.name}? Agents using it lose access.`)) return;
        await api(`/tokens/${t.id}`, { method: 'DELETE' });
        await refresh();
      }),
    }, 'Revoke'))));
}

const snippet = (title, text) => h('section', {},
  h('header', {}, h('h3', {}, title), h('button', {
    type: 'button',
    onclick: attempt(async () => {
      await navigator.clipboard.writeText(text);
      toast('Copied.');
    }),
  }, 'Copy')),
  h('pre', {}, text));

function howToConnect(token) {
  const url = state.me.mcpUrl;
  const headers = { Authorization: `Bearer ${token}` };
  const json = (value) => JSON.stringify(value, null, 2);
  $('#new-token').replaceChildren(
    h('p', { class: 'warning' }, 'Copy this now. It is not shown again, and anyone who has it can use it.'),
    snippet('Access token', token),
    snippet('VS Code (.vscode/mcp.json or user mcp.json)', json({ servers: { 'my-contact': { type: 'http', url, headers } } })),
    snippet('GitHub Copilot CLI (~/.copilot/mcp-config.json)',
      json({ mcpServers: { 'my-contact': { type: 'http', url, headers, tools: ['*'] } } })),
    snippet('Claude Code', `claude mcp add --transport http my-contact ${url} --header "Authorization: Bearer ${token}"`),
  );
}

export async function openAccess() {
  form.reset();
  $('#new-token').replaceChildren();
  $('#mcp-url').textContent = state.me.mcpUrl;
  await refresh();
  dialog.showModal();
}

form.addEventListener('submit', attempt(async (event) => {
  event.preventDefault();
  const { name, scope, days } = form.elements;
  const { token } = await api('/tokens', {
    method: 'POST', body: { name: name.value, scope: scope.value, days: Number(days.value) },
  });
  howToConnect(token);
  form.reset();
  await refresh();
}));
// The token is not left on screen for the next time.
dialog.addEventListener('close', () => $('#new-token').replaceChildren());
