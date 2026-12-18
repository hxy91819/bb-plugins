const STYLE_MARKER = "data-bb-project-chronicle-styles";

const CHRONICLE_CSS = `
.bb-chronicle-editor .tiptap {
  outline: none;
  width: 100%;
  min-height: 62vh;
  font-size: 15px;
  line-height: 1.9;
  color: var(--foreground);
  caret-color: var(--foreground);
  overflow-wrap: break-word;
  -webkit-font-smoothing: antialiased;
}

.bb-chronicle-editor .tiptap > :first-child {
  margin-top: 0;
}

.bb-chronicle-editor .tiptap h1 {
  font-size: 1.85em;
  line-height: 1.3;
  font-weight: 700;
  letter-spacing: -0.02em;
  margin: 0 0 0.55em;
  color: var(--foreground);
}

.bb-chronicle-editor .tiptap h2 {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.35em;
  font-size: 1.18em;
  line-height: 1.45;
  font-weight: 650;
  letter-spacing: -0.01em;
  margin: 1.7em 0 0.55em;
  padding-top: 0.55em;
  padding-left: 1.65rem;
  border-top: 1px solid color-mix(in srgb, var(--border) 65%, transparent);
  color: var(--foreground);
}

.bb-chronicle-editor .tiptap h2[data-folded="true"] {
  margin-bottom: 0.2em;
}

.bb-chronicle-editor .tiptap h3 {
  font-size: 1.04em;
  line-height: 1.5;
  font-weight: 600;
  margin: 1.15em 0 0.35em;
  color: var(--foreground);
}

.bb-chronicle-editor .tiptap p {
  margin: 0.65em 0;
}

.bb-chronicle-editor .tiptap h2 + p,
.bb-chronicle-editor .tiptap h3 + p {
  margin-top: 0.35em;
}

.bb-chronicle-editor .tiptap ul,
.bb-chronicle-editor .tiptap ol {
  margin: 0.65em 0;
  padding-left: 1.5em;
}

.bb-chronicle-editor .tiptap ul {
  list-style: disc;
}

.bb-chronicle-editor .tiptap ol {
  list-style: decimal;
}

.bb-chronicle-editor .tiptap li {
  margin-top: 0.28em;
}

.bb-chronicle-editor .tiptap li > p {
  margin: 0.15em 0;
}

.bb-chronicle-editor .tiptap ul[data-type="taskList"] {
  list-style: none;
  padding-left: 0.2em;
}

.bb-chronicle-editor .tiptap ul[data-type="taskList"] li {
  display: flex;
  align-items: flex-start;
  gap: 0.5em;
}

.bb-chronicle-editor .tiptap ul[data-type="taskList"] li > label {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  height: 1.85em;
  user-select: none;
}

.bb-chronicle-editor .tiptap ul[data-type="taskList"] li > div {
  flex: 1 1 auto;
  min-width: 0;
}

.bb-chronicle-editor .tiptap ul[data-type="taskList"] input[type="checkbox"] {
  width: 14px;
  height: 14px;
  accent-color: var(--primary);
  cursor: pointer;
}

.bb-chronicle-editor .tiptap ul[data-type="taskList"] li[data-checked="true"] > div {
  color: var(--muted-foreground);
  text-decoration: line-through;
}

.bb-chronicle-editor .tiptap blockquote {
  border-left: 2px solid var(--border);
  padding-left: 0.9em;
  margin: 0.8em 0;
  color: var(--muted-foreground);
}

.bb-chronicle-editor .tiptap code {
  background: var(--muted);
  border-radius: 4px;
  padding: 0.1em 0.35em;
  font-size: 0.86em;
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
}

.bb-chronicle-editor .tiptap pre {
  background: var(--muted);
  border-radius: var(--radius);
  padding: 0.75em 0.95em;
  overflow-x: auto;
  font-size: 0.875em;
  line-height: 1.55;
  margin: 0.85em 0;
}

.bb-chronicle-editor .tiptap pre code {
  background: none;
  padding: 0;
}

.bb-chronicle-editor .tiptap hr {
  border: none;
  border-top: 1px solid var(--border);
  margin: 1.4em 0;
}

.bb-chronicle-editor .tiptap em {
  color: var(--muted-foreground);
}

.bb-chronicle-editor .tiptap p.is-editor-empty:first-child::before,
.bb-chronicle-editor .tiptap p.is-empty::before {
  content: attr(data-placeholder);
  float: left;
  height: 0;
  pointer-events: none;
  color: color-mix(in srgb, var(--muted-foreground) 65%, transparent);
}

.bb-doc-fold-btn {
  position: absolute;
  left: 0;
  top: 0.62em;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 5px;
  border: none;
  background: transparent;
  color: var(--muted-foreground);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  user-select: none;
  transition: background-color 120ms ease, color 120ms ease;
}

.bb-doc-fold-btn:hover {
  background: var(--muted);
  color: var(--foreground);
}

.bb-doc-heading-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: 6px;
  font-size: 11px;
  font-weight: 500;
  color: var(--muted-foreground);
  user-select: none;
  vertical-align: middle;
}

.bb-doc-heading-live {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border-radius: 9999px;
  border: 1px solid color-mix(in srgb, var(--primary) 32%, transparent);
  background: color-mix(in srgb, var(--primary) 10%, transparent);
  color: var(--primary);
  padding: 1px 7px;
  font-size: 11px;
  line-height: 1.4;
}

.bb-doc-folded-node {
  display: none !important;
}

.bb-doc-folded-preview {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0.25em 0 0.85em 1.65rem;
  padding: 7px 12px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
  background: color-mix(in srgb, var(--muted) 38%, transparent);
  color: var(--muted-foreground);
  font-size: 12.5px;
  line-height: 1.5;
  cursor: pointer;
  user-select: none;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.bb-doc-folded-preview:hover {
  border-color: var(--border);
  background: color-mix(in srgb, var(--muted) 65%, transparent);
  color: var(--foreground);
}

.bb-doc-folded-preview-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bb-doc-folded-preview-cta {
  flex: 0 0 auto;
  font-size: 11px;
  font-weight: 500;
  color: var(--primary);
}

.bb-doc-session-link {
  border-radius: 3px;
  padding: 1px 1px;
  text-decoration: underline;
  text-decoration-color: color-mix(in srgb, var(--primary) 38%, transparent);
  text-decoration-thickness: 1.5px;
  text-underline-offset: 4px;
  transition: background-color 130ms ease, text-decoration-color 130ms ease;
}

.bb-chronicle-editor[data-interaction-mode="read"] .bb-doc-session-link {
  cursor: pointer;
}

.bb-doc-session-link:hover {
  background: color-mix(in srgb, var(--primary) 9%, transparent);
  text-decoration-color: color-mix(in srgb, var(--primary) 80%, transparent);
}

.bb-doc-session-link[data-selected="true"] {
  background: color-mix(in srgb, var(--primary) 16%, transparent);
  text-decoration-color: var(--primary);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--primary) 28%, transparent);
}

.bb-doc-session-link[data-streaming="true"] {
  background: color-mix(in srgb, var(--primary) 9%, transparent);
  text-decoration-style: dashed;
  text-decoration-color: color-mix(in srgb, var(--primary) 65%, transparent);
}

.bb-doc-trace-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-left: 2px;
  margin-right: 3px;
  padding: 0 4px;
  height: 18px;
  border-radius: 4px;
  border: none;
  background: color-mix(in srgb, var(--primary) 8%, transparent);
  color: color-mix(in srgb, var(--primary) 85%, var(--foreground));
  font-size: 11px;
  line-height: 1;
  vertical-align: 0.08em;
  cursor: pointer;
  user-select: none;
  transition: background-color 120ms ease, transform 120ms ease, color 120ms ease;
}

.bb-doc-trace-chip:hover,
.bb-doc-trace-chip[data-selected="true"] {
  background: color-mix(in srgb, var(--primary) 20%, transparent);
  color: var(--primary);
  transform: translate(1px, -1px);
}

.bb-doc-live-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 260px;
  margin-left: 5px;
  margin-right: 4px;
  padding: 1px 8px;
  border-radius: 9999px;
  border: 1px solid color-mix(in srgb, var(--primary) 34%, transparent);
  background: color-mix(in srgb, var(--primary) 11%, transparent);
  color: var(--primary);
  font-size: 11px;
  line-height: 1.5;
  font-weight: 500;
  vertical-align: 0.05em;
  cursor: pointer;
  user-select: none;
  transition: background-color 120ms ease;
}

.bb-doc-live-pill:hover {
  background: color-mix(in srgb, var(--primary) 19%, transparent);
}

.bb-doc-live-pill[data-tone="warning"] {
  border-color: color-mix(in srgb, #d97706 42%, transparent);
  background: color-mix(in srgb, #f59e0b 14%, transparent);
  color: #b45309;
}

.bb-doc-live-pill[data-tone="error"] {
  border-color: color-mix(in srgb, var(--destructive) 40%, transparent);
  background: color-mix(in srgb, var(--destructive) 12%, transparent);
  color: var(--destructive);
}

.bb-doc-live-pill-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bb-doc-search-hit {
  border-radius: 3px;
  background: color-mix(in srgb, #f59e0b 30%, transparent);
}

@keyframes bb-chronicle-dot-pulse {
  0%, 80%, 100% {
    opacity: 0.25;
    transform: scale(0.8);
  }
  40% {
    opacity: 1;
    transform: scale(1.1);
  }
}

.bb-chronicle-dot {
  display: inline-block;
  width: 4px;
  height: 4px;
  border-radius: 9999px;
  background-color: currentColor;
  animation: bb-chronicle-dot-pulse 1.2s infinite ease-in-out;
}

.bb-chronicle-dot:nth-child(2) {
  animation-delay: 0.2s;
}

.bb-chronicle-dot:nth-child(3) {
  animation-delay: 0.4s;
}
`;

export function ensureChronicleStyles(): void {
  if (typeof document === "undefined") return;
  const existing = document.head.querySelector<HTMLStyleElement>(
    `[${STYLE_MARKER}]`,
  );
  if (existing) {
    existing.textContent = CHRONICLE_CSS;
    return;
  }
  const style = document.createElement("style");
  style.setAttribute(STYLE_MARKER, "");
  style.textContent = CHRONICLE_CSS;
  document.head.append(style);
}
