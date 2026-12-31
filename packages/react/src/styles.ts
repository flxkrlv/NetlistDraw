/**
 * styles.ts — self-contained CSS for the interactive canvas host.
 *
 * Injected as a <style> element by <InteractiveAnalogSchematic>, so hosts
 * need no CSS import and no build-tool configuration. Everything is scoped
 * under the `nd-` prefix; the colors come from the host's design tokens
 * (`--canvas-bg`, `--card`, `--l1`, `--l2`, `--ink*`, `--accent`) with
 * neutral fallbacks so the canvas also works in an unstyled page.
 */

export const INTERACTIVE_CANVAS_CSS = `
.nd-schematic-host {
  --nd-toolbar-bg: var(--card, #1c1b16);
  --nd-toolbar-border: var(--l2, #34322c);
  --nd-toolbar-button: var(--l1, #2a2823);
  --nd-toolbar-button-hover: var(--l2, #34322c);
  --nd-toolbar-ink: var(--ink, #ece8de);
  --nd-toolbar-muted: var(--ink3, #7e7a6e);
}
.nd-toolbar {
  position: relative;
  z-index: 4;
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 42px;
  padding: 5px 8px;
  background: var(--nd-toolbar-bg);
  border-bottom: 1px solid var(--nd-toolbar-border);
  color: var(--nd-toolbar-ink);
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: thin;
}
.nd-toolbar-group {
  position: relative;
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 3px;
  flex: 0 0 auto;
}
.nd-toolbar-tools { margin-left: auto; }
.nd-toolbar-compact { overflow: visible; flex-wrap: wrap; }
.nd-export-menu { position: relative; }
.nd-export-menu summary { display: flex; align-items: center; }
.nd-export-options {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  min-width: max-content;
  display: grid;
  gap: 4px;
  padding: 5px;
  background: var(--nd-toolbar-bg);
  border: 1px solid var(--nd-toolbar-border);
  border-radius: 7px;
}
.nd-export-option {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 6px;
  color: var(--nd-toolbar-ink);
  font: 500 10px/1.2 "IBM Plex Sans", Inter, system-ui, sans-serif;
  white-space: nowrap;
}
.nd-export-option input { margin: 0; accent-color: #4f8dff; }
.nd-region-badge { outline: none; }
.nd-region-badge:focus-visible rect { stroke-width: 2.4; }
.nd-btn {
  min-width: 28px;
  min-height: 28px;
  padding: 4px 9px;
  border: 1px solid var(--nd-toolbar-border);
  border-radius: 7px;
  background: var(--nd-toolbar-button);
  color: var(--nd-toolbar-ink);
  font: 500 10px/1.15 "IBM Plex Sans", Inter, system-ui, sans-serif;
  white-space: nowrap;
  cursor: pointer;
  transition: background .12s, border-color .12s, color .12s;
}
.nd-btn:hover:not(:disabled) {
  background: var(--nd-toolbar-button-hover);
  border-color: var(--accent, #6681b3);
}
.nd-btn:disabled { opacity: .42; cursor: not-allowed; }
.nd-btn.on {
  background: var(--accent, #315ab8);
  border-color: var(--accent, #4772d0);
  color: #fff;
}
.nd-find-input {
  width: 132px;
  min-height: 28px;
  padding: 4px 8px;
  border: 1px solid var(--nd-toolbar-border);
  border-radius: 7px;
  background: var(--nd-toolbar-button);
  color: var(--nd-toolbar-ink);
  font: 10px/1.15 "IBM Plex Sans", Inter, system-ui, sans-serif;
}
.nd-find-input::placeholder { color: var(--nd-toolbar-muted); }
.nd-find-input:focus { outline: 1px solid var(--accent, #6681b3); outline-offset: 0; }
.nd-find-results {
  position: fixed;
  z-index: 3000;
  max-height: min(240px, calc(100vh - 24px));
  overflow: auto;
  padding: 4px;
  background: var(--card, #1c1b16);
  border: 1px solid var(--l2, #34322c);
  border-radius: 9px;
  box-shadow: 0 12px 32px #0008;
}
.nd-find-results button {
  display: block;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--ink, #ece8de);
  text-align: left;
  font: 11px "IBM Plex Sans", Inter, system-ui, sans-serif;
  cursor: pointer;
}
.nd-find-results button:hover { background: var(--l1, #34322c); color: var(--accent, #aac0ff); }
`;
