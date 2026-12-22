import { useLayoutEffect, useMemo, useRef, type MouseEvent } from "react";
import { deviceSourceLine, type CircuitModel } from "netlistdraw";

/** Match only objects in the displayed scope. Flattening may give one declaration many keys. */
export function sourceIndex(source: string, circuit?: CircuitModel) {
  const rows = source.split("\n");
  const keys = new Map<number, string[]>();
  const lines = new Map<string, number>();
  function add(key: string, line?: number) {
    if (!line) return;
    lines.set(key, line);
    const group = keys.get(line) ?? [];
    group.push(key);
    keys.set(line, group);
  }
  if (circuit) {
    for (const device of circuit.devices) add(device.instanceName ?? device.id, deviceSourceLine(device));
    const module = circuit.document.modules.find(m => m.name === circuit.moduleName);
    for (const instance of module?.instances ?? []) {
      if (instance.prefix === "X" && circuit.blockModules.has(instance.name)) add(`blk:${instance.name}`, instance.line);
    }
  }
  for (let i = 1; i < rows.length; i++) {
    const previous = keys.get(i);
    if (previous && !keys.has(i + 1) && !/^\s*(?:$|\*|\/\/|#|;|\$)/.test(rows[i]) &&
        (/^\s*\+/.test(rows[i]) || /\\\s*$/.test(rows[i - 1]))) keys.set(i + 1, previous);
  }
  return { rows, keys, lines };
}

type Props = {
  source: string;
  index: ReturnType<typeof sourceIndex>;
  selection: string[];
  preview?: readonly string[];
  onChange: (source: string) => void;
  onSelect: (keys: string[]) => void;
  onPreview: (keys?: string[]) => void;
};

const rowHeight = 21;
const padding = 12;

export function NetlistEditor({ source, index, selection, preview, onChange, onSelect, onPreview }: Props) {
  const input = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const selected = useMemo(() => new Set(selection), [selection]);
  function sync() {
    const el = input.current!;
    mirror.current!.style.transform = `translateY(${-el.scrollTop}px)`;
    mirror.current!.style.setProperty("--offset", `${-el.scrollLeft}px`);
  }
  useLayoutEffect(sync, [source]);
  useLayoutEffect(() => {
    const line = index.lines.get(selection[selection.length - 1]);
    if (!line) return;
    const el = input.current!;
    const y = padding + (line - 1) * rowHeight;
    if (y < el.scrollTop || y + rowHeight > el.scrollTop + el.clientHeight) {
      el.scrollTop = y - Math.floor(el.clientHeight / 2);
      sync();
    }
  }, [selection, index]);
  function underPointer(event: MouseEvent) {
    const el = input.current!;
    const y = event.clientY - el.getBoundingClientRect().top + el.scrollTop - padding;
    return index.keys.get(1 + Math.floor(y / rowHeight));
  }
  return (
    <div className="editor" style={{ lineHeight: `${rowHeight}px`, paddingBlock: padding }}
      onMouseMove={e => onPreview(underPointer(e))} onMouseLeave={() => onPreview()}
      onClick={e => onSelect(underPointer(e) ?? [])}>
      <div className="mirror" aria-hidden ref={mirror}>
        {index.rows.map((row, i) => {
          const keys = index.keys.get(i + 1);
          const state = keys?.some(k => selected.has(k)) ? "pinned" : keys?.some(k => preview?.includes(k)) ? "preview" : "";
          const kind = /^\s*(?:\*|\/\/|#|;|\$)/.test(row) ? "comment" : /^\s*(?:\.|subckt\b|ends\b|parameters\b)/i.test(row) ? "directive" : "";
          const head = keys && !kind ? /^\s*[^\s(]+/.exec(row)?.[0] ?? "" : "";
          return <div key={i} className={state}>
            <span>{i + 1}</span><code className={kind}><b>{head}</b>{row.slice(head.length)}</code>
          </div>;
        })}
      </div>
      <textarea ref={input} wrap="off" spellCheck={false} aria-label="Netlist source" value={source}
        style={{ paddingBlock: padding }} onScroll={sync} onChange={e => onChange(e.target.value)} />
    </div>
  );
}
