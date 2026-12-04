import type { ExtensionAPI } from '@oh-my-pi/pi-coding-agent';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Inline renders, like T3 Code's visual replies: a ```react or ```html fence in an assistant reply is written to a
// page under RENDER_DIR and drawn as <iframe>, which Tern shows as a live `web` node. Display only: history and the
// model's context keep the fence. Needs `extensionRenderers.assistantText: true`.
// Pages call window.omp.send(text) to message the agent: a localhost server per omp process, its port and a random
// token passed in the iframe's query (never in the page file, which is shared across sessions).

export const RENDER_DIR = join(homedir(), '.omp/agent/scratch/renders');
const FENCE = /^```(react|jsx|tsx|html)([^\n]*)\n([\s\S]*?)\n```[ \t]*$/gm;
const DEFAULT_HEIGHT = 360;
const MAX_MESSAGE = 4000;
const MIN_SEND_INTERVAL_MS = 1500;

// Reads the bridge address from the page's query; a page opened without one rejects.
const BRIDGE_SCRIPT = `<script>window.omp={send(text){const q=new URLSearchParams(location.search),b=q.get('omp');if(!b)return Promise.reject(new Error('No omp bridge on this page'));const[port,token]=b.split('.');return fetch('http://127.0.0.1:'+port+'/send?token='+token,{method:'POST',body:JSON.stringify({title:q.get('title')||'',text:String(text)})}).then(r=>{if(!r.ok)return r.text().then(t=>{throw new Error('omp bridge: '+t)})})}};</script>`;

const IMPORT_MAP = JSON.stringify({
  imports: {
    react: 'https://esm.sh/react@19',
    'react/': 'https://esm.sh/react@19/',
    'react-dom': 'https://esm.sh/react-dom@19',
    'react-dom/': 'https://esm.sh/react-dom@19/',
  },
});

const BASE_CSS = `:root{color-scheme:light dark;--bg:light-dark(#fff,#16171b);--fg:light-dark(#1d1f24,#e4e6eb);--muted:light-dark(#6b7280,#9aa0aa);--border:light-dark(#e3e5e8,#2e3138);--surface:light-dark(#f6f7f9,#1f2127);--accent:light-dark(#3b6cf6,#7b9cff)}
html,body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.45 -apple-system,BlinkMacSystemFont,system-ui,sans-serif}
#root{padding:16px}#render-error{white-space:pre-wrap;color:#e5484d;font:12px ui-monospace,monospace;padding:16px}`;

const transpiler = new Bun.Transpiler({
  loader: 'tsx',
  tsconfig: { compilerOptions: { jsx: 'react', jsxFactory: 'React.createElement', jsxFragmentFactory: 'React.Fragment' } },
});

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function reactPage(code: string): string {
  const source = /\bimport\s+React\b|\bimport\s+\*\s+as\s+React\b/.test(code) ? code : `import React from 'react';\n${code}`;
  const module = transpiler.transformSync(source);
  // The component runs as a blob module so its bare imports resolve through the import map.
  return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}</style>
<script type="importmap">${IMPORT_MAP}</script>${BRIDGE_SCRIPT}</head><body><div id="root"></div>
<script type="module">
const showError = e => { const el = document.createElement('div'); el.id = 'render-error'; el.textContent = String(e?.stack ?? e); document.body.replaceChildren(el); };
addEventListener('error', e => showError(e.error ?? e.message));
addEventListener('unhandledrejection', e => showError(e.reason));
try {
  const [{ default: React }, { createRoot }] = await Promise.all([import('react'), import('react-dom/client')]);
  // Imports here run in the browser on runtime URLs; the escape keeps the inline code from ending this script tag.
  const url = URL.createObjectURL(new Blob([${JSON.stringify(module).replace(/<\/(script)/gi, '<\\/$1')}], { type: 'text/javascript' }));
  const { default: App } = await import(url);
  if (typeof App !== 'function') throw new Error('The react fence must export default a component.');
  createRoot(document.getElementById('root')).render(React.createElement(App));
} catch (e) { showError(e); }
</script></body></html>`;
}

function htmlPage(code: string): string {
  if (/<html[\s>]/i.test(code)) return /<head[^>]*>/i.test(code) ? code.replace(/<head[^>]*>/i, m => m + BRIDGE_SCRIPT) : BRIDGE_SCRIPT + code;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}</style>
<script type="importmap">${IMPORT_MAP}</script>${BRIDGE_SCRIPT}</head><body><div id="root">${code}</div></body></html>`;
}

/** Writes the page for one fence (content-addressed, so re-renders and resumes reuse it) and returns its path. */
function writePage(lang: string, code: string): string {
  const html = lang === 'html' ? htmlPage(code) : reactPage(code);
  const path = join(RENDER_DIR, `${createHash('sha256').update(html).digest('hex').slice(0, 16)}.html`);
  if (!existsSync(path)) {
    mkdirSync(RENDER_DIR, { recursive: true });
    writeFileSync(path, html);
  }
  return path;
}

/**
 * Replaces each closed ```react/```html fence with an <iframe> of its page; a fence that fails to build stays code.
 * `bridge` (`<port>.<token>`) lets the page message the agent.
 */
export function renderFences(text: string, bridge?: string): string {
  if (!text.includes('```')) return text;
  return text.replace(FENCE, (fence, lang: string, info: string, code: string) => {
    const height = /\bheight=(\d+)/.exec(info)?.[1] ?? DEFAULT_HEIGHT;
    const title = /\btitle="([^"]*)"/.exec(info)?.[1] ?? (lang === 'html' ? 'HTML render' : 'React render');
    try {
      const query = bridge ? `?${new URLSearchParams({ omp: bridge, title })}` : '';
      const src = `file://${writePage(lang === 'html' ? 'html' : 'react', code)}${query}`;
      return `<iframe src="${escapeAttr(src)}" title="${escapeAttr(title)}" height="${height}"></iframe>`;
    } catch (error) {
      return `${fence}\n\n> Render failed: ${(error as Error).message.split('\n')[0]}`;
    }
  });
}

const PROMPT = `# Inline renders
When a chart, mockup, interactive widget or small UI explains something better than prose, put it in the reply as a fence; omp builds it into a live page shown inline.
- \`\`\`react (optionally \`height=480 title="…"\` after the language): a module that \`export default\`s a React 19 component. JSX/TSX allowed; React is auto-imported; other packages import as \`https://esm.sh/<pkg>\`.
- \`\`\`html: a fragment or a whole page (scripts allowed).
- Style with the CSS variables --bg, --fg, --muted, --border, --surface, --accent (follow light/dark). No local network, no secrets.
- \`await window.omp.send(text)\` sends text back to you as a user message tagged with the render's title (for a choice, a filled form, a picked option). Call it only from a user action such as a click, never on load or on a timer.`;

export default function (pi: ExtensionAPI) {
  const token = randomBytes(16).toString('hex');
  let busy = false;
  let lastSend = 0;
  pi.on('agent_start', () => { busy = true; });
  pi.on('agent_end', () => { busy = false; });

  const reply = (status: number, body: string) =>
    new Response(body, { status, headers: { 'Access-Control-Allow-Origin': '*' } });
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      try {
        const url = new URL(request.url);
        if (request.method !== 'POST' || url.pathname !== '/send') return reply(404, 'not found');
        if (url.searchParams.get('token') !== token) return reply(403, 'bad token');
        const now = Date.now();
        if (now - lastSend < MIN_SEND_INTERVAL_MS) return reply(429, 'too fast');
        const { title, text } = (await request.json()) as { title?: unknown; text?: unknown };
        if (typeof text !== 'string' || !text.trim()) return reply(400, 'empty text');
        if (text.length > MAX_MESSAGE) return reply(413, `text over ${MAX_MESSAGE} characters`);
        lastSend = now;
        const label = typeof title === 'string' && title ? title.slice(0, 80) : 'render';
        pi.sendUserMessage(`[From inline render "${label}"] ${text}`, busy ? { deliverAs: 'followUp' } : undefined);
        return reply(200, 'ok');
      } catch (error) {
        return reply(500, (error as Error).message);
      }
    },
  });
  // One server per omp process (unref'd, so it never keeps omp alive); /new keeps the same extension instance.
  server.unref();
  const bridge = `${server.port}.${token}`;

  // While streaming the fence shows as code; it becomes a page once the block is final.
  pi.registerAssistantTextRenderer(({ text, streaming }) => (streaming ? undefined : renderFences(text, bridge)));

  pi.on('before_agent_start', async event => {
    if (event.systemPrompt.includes('# Inline renders')) return;
    return { systemPrompt: `${event.systemPrompt}\n\n${PROMPT}` };
  });
}
