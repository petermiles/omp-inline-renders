# omp-inline-renders

An [omp](https://github.com/can1357/oh-my-pi) extension that renders live React and HTML inside assistant replies,
like T3 Code's visual replies. In [Tern](https://stencil.so/tern) each render is a live page in the transcript, and
the page can send messages back to the agent.

## Install

Requires omp running in Tern (the page is drawn by Tern's `web` node) and the assistant text renderer setting:

```yaml
# ~/.omp/agent/config.yml
extensionRenderers:
  assistantText: true
extensions:
  - <clone>/inline-renders.ts
```

Or drop (or symlink) `inline-renders.ts` into `~/.omp/agent/extensions/`. Start a new omp session afterwards.

## Usage

The extension adds a short section to the system prompt, so the model knows it can reply with:

````md
```react height=320 title="Pick a plan"
import { useState } from 'react';

export default function App() {
  const [plan, setPlan] = useState('');
  return (
    <div>
      {['Small', 'Large'].map(p => (
        <button key={p} onClick={() => { setPlan(p); window.omp.send(`Chose ${p}`); }}>{p}</button>
      ))}
      <p>{plan}</p>
    </div>
  );
}
```
````

- ` ```react ` / `jsx` / `tsx`: a module that `export default`s a React 19 component. JSX and TypeScript are compiled
  by Bun; React is imported automatically and loaded from esm.sh, and other packages can be imported from
  `https://esm.sh/<pkg>`. Runtime errors show inside the page.
- ` ```html `: a fragment or a whole page; scripts run.
- `height=N` and `title="…"` after the language set the frame height (default 360) and title.
- CSS variables `--bg`, `--fg`, `--muted`, `--border`, `--surface`, `--accent` follow light/dark.

While a reply streams the block shows as code; once the block is final it becomes the page. Rendering is display
only: the session history, `/export` and the model's context keep the code block. A block that fails to compile
stays code with a "Render failed" line under it.

### Talking back to the agent

`await window.omp.send(text)` delivers `[From inline render "<title>"] <text>` as a user message (queued as a
follow-up while the agent is working). It is served by a server on `127.0.0.1` that each omp process starts on a
random port, with a random token passed in the frame's address. It rejects a wrong token, empty text, text over
4000 characters and more than one message per 1.5 s.

## How it works

Pages are written once, content-addressed, to `~/.omp/agent/scratch/renders/<hash>.html`, and the block is replaced
by `<iframe src="file://…?omp=<port>.<token>&title=…">`, which omp hands to Tern as a `web` node.

## Limits

- The frame has a fixed height; Tern's `web` node reports no content size
  ([stencil-hq/tern-sdk#97](https://github.com/stencil-hq/tern-sdk/issues/97)).
- Tern turns an unfocused page into a still after 30 s; a click brings it back.
- Only the main transcript renders; subagent transcripts and replay views show the code block.
- Any script on a render page can message the agent. The prompt tells the model to send only on user actions, but
  nothing enforces that.

## License

MIT
