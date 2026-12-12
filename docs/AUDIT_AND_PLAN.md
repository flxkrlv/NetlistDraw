# NetlistDraw — аудит `mmo-chip-a` и план выделения проекта

Статус: **черновик на согласование**. Реализация не начата.
Дата аудита: 2026-12-12. Источник: `F:\MMOCHIP_WORKDIR\mmo-chip-a`, ветка `analog-re-wip`,
HEAD `73dcc62` (`feat(qoi): QOI tile format for base and overlay images`).
Исходный репозиторий в ходе аудита **не изменялся** (только чтение).

---

## 1. Краткое резюме

В `mmo-chip-a` уже есть полноценный, отделённый от UI схемный движок:

- парсер текстового netlist → `AnalogDevice[]` + `namedNets`;
- независимая электрическая модель (`shared/src/types.ts`, секция Analog);
- библиотека SVG-символов (`netlist2svgSkin.ts`) и слой атрибутов/портов
  (`netlist2svgFormat.ts`);
- ELK-раскладка с портами и локальный orthogonal-роутер
  (`interactiveAnalogLayout.ts`, 1406 строк);
- интерактивный SVG-канвас (`InteractiveAnalogSchematic.tsx`, 1903 строки) с
  drag, lock, multi-select, rotate/flip, undo/redo, иерархическими блоками;
- нейтральный обменный формат `mmo.schematic-layout` v1 (`layoutExchange.ts`) и
  чистый конвертер в проект analog-canvas schema 58 (`analogCanvasProject.ts`);
- адаптер RNL через внешний процесс analog-canvas (`backend/src/analogCanvas.ts`,
  `backend/src/api/rnl.ts`);
- тесты движка (~1270 строк) и CLI-конвертера (~828 строк).

Схемный функционал **уже отделён по данным**: раскладка и оба экспортёра — чистый
TypeScript без React/DOM/Node. Основная работа — механический перенос, замена
`shared`-типов на локальные, вынос сборочной логики сцены из React-компонента,
новый headless-сериализатор SVG и обвязка CLI/GUI/API. Переписывать алгоритмы не нужно.

Главные зависимости, которые нельзя тащить: React-компонент ссылается на глобальный
`usePreferences` (2 поля), на `computeJunctions` из цифрового `netlist.tsx` (тянет
`extraction`/React) и на `localStorage` через zustand-persist. Все три границы
закрываются минимальными правками.

---

## 2. Инвентаризация исходного кода

### 2.1. Переносим без изменений логики

| Файл | Строк | Роль | Зависимости |
|---|---:|---|---|
| `shared/src/types.ts` (фрагмент 1313–1525) | ~210 | `DeviceKind`, `DeviceGeometry*`, `AnalogDevice`, `DeviceTerminal`, `SpiceConfig`, `ResistorType`, `FloorplanRegion` | — (только типы) |
| `frontend/src/lib/schematic/netlist2svgSkin.ts` | 478 | SVG-символы (`CUSTOM_ANALOG_SKIN`), enum'ы стратегий/направлений/компакции, `buildSkin` | — |
| `frontend/src/lib/schematic/netlist2svgFormat.ts` | 492 | `cellTypeForDevice`, `DEVICE_PORT_MAP`, `deviceAttributes` (ref/value), Yosys JSON для legacy-рендера | `capacitorDefaults`, `resistorDefaults`, типы |
| `frontend/src/lib/export/resistorDefaults.ts` | 38 | `effectiveSheetR`, имена параметров | типы |
| `frontend/src/lib/export/capacitorDefaults.ts` | 41 | `effectiveCapacitance` | — |
| `frontend/src/lib/schematic/interactiveSymbols.ts` | 268 | разбор skin → шаблоны символов, пины, подписи, CSS | skin, format, типы |
| `frontend/src/lib/schematic/interactiveAnalogLayout.ts` | 1406 | ELK-раскладка + локальный роутер + блоки/пины | `elkjs`, symbols, `computeJunctions`, типы |
| `frontend/src/lib/schematic/layoutExchange.ts` | 918 | нейтральный `mmo.schematic-layout` v1 | layout, symbols, defaults |
| `frontend/src/lib/schematic/analogCanvasProject.ts` | 1438 | нейтральный layout → `.icproj.json` schema 58 | `layoutExchange` (типы) |
| `frontend/src/state/interactiveSchematic.ts` | 299 | позиции/lock/orientation/undo, scope-слоты | `zustand`, persist |
| `frontend/src/components/netlist/InteractiveAnalogSchematic.tsx` | 1903 | интерактивный канвас | symbols, layout, store, `usePreferences`, `computeJunctions`, layoutExchange, analogCanvasProject |
| `backend/src/analogCanvas.ts` | 127 | поиск checkout analog-canvas | `node:fs` |
| `backend/src/api/rnl.ts` (процессная часть) | ~200 | запрос `netlist_code {rnl:true}` к внешнему процессу | `node:child_process` |

### 2.2. Переносим с точечными правками

1. **`interactiveAnalogLayout.ts`**: импорт `computeJunctions` из `netlist.tsx`
   заменить на новый чистый модуль `core/layout/junctions.ts` (копия ~110 строк:
   `PlacedEdge`, `Junction`, `computeJunctions`). Причина: `netlist.tsx` импортирует
   `../extraction` и React — это не должно попадать в библиотеку.
2. **`InteractiveAnalogSchematic.tsx`**:
   - заменить `usePreferences((s) => s.capDensity/sheetR)` на необязательный prop
     `values?: { capDensity?: number; sheetR?: Record<string, number> }`
     (дефолты — `DEFAULT_CAP_DENSITY` / `DEFAULT_SHEET_R`); GUI передаёт значения
     из своей панели;
   - вынести чистую сборку сцены (`RenderNode`, `autoPlaceCellNodes`, сборка
     power/io/block узлов, начальный `runInteractiveLayout`, патчи проводов) в
     `core/scene.ts`, чтобы CLI и GUI строили сцену **одним кодом**;
   - заменить DOM-clone экспорт SVG/PNG на вызов `core`-рендерера
     (`renderSchematicSvg`), чтобы GUI и CLI давали идентичный файл;
   - `computeJunctions` — из нового модуля.
3. **`netlist2svgFormat.ts`**: оставить как есть; он больше не нужен для
   рендеринга (используется только `deviceAttributes`/`cellTypeForDevice` и Yosys-JSON
   для совместимости/тестов).
4. **Типы**: импорты `from "shared"` → `from "../model/types"` (механическая замена).
   Копируется только analog-фрагмент, без die/project/CV-типов.
5. **Парсер** `netlistTextToDevices.ts` — см. §7 (нужны исправления ради
   электрической корректности SPICE-входа).

### 2.3. Не переносим

| Что | Почему |
|---|---|
| `frontend/src/components/dieViewer/*`, `cellRE/*`, `cv/*`, `ml/*` | кристаллы, CV, ML, RE — вне задачи |
| `backend/*` (Express, MCP, БД, WebSocket, LVS, ngspice) | инфраструктура приложения; RNL берём только процессной частью |
| `frontend/src/lib/schematic/netlist.tsx`, `logicSymbols.tsx`, `logicComposition.ts`, `blockDiagramFormat.ts` | цифровой legacy-движок и functional block diagram; из `netlist.tsx` берём только `computeJunctions` |
| `Netlist2SvgView.tsx` + `public/lib/netlist2svg/*` (vendored bundle 2.1 МБ) | legacy static-рендер (opt-in), требует DOM; интерактивный движок даёт паритет качества. **Решение на согласование** |
| `state/preferences.ts` | 600+ строк настроек приложения; нужны 2 значения |
| `frontend/src/lib/export/spice.ts`, `spiceTSFormat.ts`, `hierarchical.ts`, `matching.ts` | генерация netlist из геометрии кристалла; в NetlistDraw вход — уже готовый netlist. `spice.ts` может использоваться только в тестах как oracle |
| floorplan regions, IO-пины кристалла, LVS, симуляция | нет источника данных (нет кристалла) |

---

## 3. Граф зависимостей (фактический)

```
netlistTextToDevices ──► shared types
netlist2svgSkin ───────► (автономен)
netlist2svgFormat ─────► residueDefaults, capacitorDefaults, shared types
interactiveSymbols ────► netlist2svgSkin, netlist2svgFormat
interactiveAnalogLayout ► elkjs, interactiveSymbols, netlist2svgSkin (типы),
                          computeJunctions (из цифрового netlist.tsx)
layoutExchange ────────► interactiveAnalogLayout (типы), interactiveSymbols,
                          resistorDefaults, capacitorDefaults, shared types
analogCanvasProject ───► layoutExchange (типы)
InteractiveAnalogSchematic ► всё выше + zustand-store + preferences + React
                          + display code (DOM) + download/canvas
backend/rnl ───────────► child_process + checkout analog-canvas (внешний, AGPL)
```

Циклов нет. Ядро (всё до `InteractiveAnalogSchematic`) — чистые модули:
единственная среда исполнения — JS + `elkjs`; DOM/Node не требуются.

---

## 4. Лицензии и происхождение

| Компонент | Лицензия | Действие |
|---|---|---|
| `mmo-chip-a` / `mmo-chip` | MIT (Giulio Zausa, Felix Korolev) | сохранить copyright в `LICENSE`/`NOTICE`, указать происхождение файлов |
| `netlist2svg` (vendored bundle) | MIT (ajsb85) | только если переносим legacy static; иначе не нужен |
| `elkjs` | EPL-2.0 | npm-зависимость без модификаций; добавить в `THIRD_PARTY.md` |
| `analog-canvas` | AGPL-3.0-only | **не копировать код**; только внешний процесс по файлам (как в источнике) |
| RNL viewer | MIT (по README источника) | не переносим в v1 |
| демо-netlist'ы | собственная/открытая | собственные схемы + 2 адаптированных fixture с пометкой происхождения |

Итог: NetlistDraw можно публиковать под **MIT**, сохранив MIT-уведомления
и указав EPL/AGPL-границы.

---

## 5. Целевая архитектура

```
                 ┌──────────────── netlistdraw (core, MIT) ───────────────┐
  netlist text ─►│ parse ─► CircuitModel ─► layout (ELK) ─► SchematicScene │
                 │                                              │        │
                 │        ┌─────────────────────────────────────┤        │
                 │        ▼                    ▼                ▼        │
                 │   SVG string          Analog Canvas     PNG (Node)    │
                 │        │               project JSON          │        │
                 │        │                    │                 │        │
                 └────────┼────────────────────┼─────────────────┼────────┘
                          │                    │                 │
             ┌────────────┴───────┐   ┌────────┴────────┐  ┌─────┴──────────┐
             │ CLI / headless     │   │ GUI (SPA)       │  │ Programmatic   │
             │ `netlistdraw`      │   │ editor+canvas   │  │ API (import)   │
             └────────────────────┘   └─────────────────┘  └────────────────┘
                                              │
                                     (optional) netlistdraw serve
                                              │  POST /api/rnl
                                              ▼
                                  внешний процесс analog-canvas (AGPL)
```

Разделение ответственности:

- **parse** — текст → `CircuitModel` (devices, nets, ports, moduleName, diagnostics);
- **CircuitModel** — электрическая семантика, не знает о координатах;
- **layout** — `CircuitModel` + `LayoutOptions` → `LayoutResult`
  (`positions`, `sizes`, `wires`, `bbox`, `usedFallback`, `applied`);
- **scene** — объединение модели и раскладки в плоский список узлов/проводов
  (power/io/блоки), пригодный и для React, и для SVG-сериализатора;
- **render** — `SchematicScene` → SVG-строка (без DOM);
- **export** — SVG / PNG / Analog Canvas / RNL;
- **cli / web / api** — тонкие оболочки, без дублирования логики.

---

## 6. Структура репозитория

```
netlistdraw/
  package.json                     # npm workspaces, scripts: build/test/typecheck
  tsconfig.base.json
  LICENSE                          # MIT + copyright mmo-chip / mmo-chip-a
  NOTICE.md                        # происхождение кода, границы AGPL/EPL
  THIRD_PARTY.md
  README.md                        # английский, с галереей и примерами
  CHANGELOG.md
  docs/
    architecture.md
    cli.md
    api.md
    formats.md
    limitations.md
    provenance.md
    images/                        # реальные рендеры примеров
  packages/
    core/                          # name: "netlistdraw"
      src/
        model/types.ts
        parse/netlist.ts
        parse/format.ts            # auto-detect
        parse/values.ts            # SI/выражения/.param
        symbols/skin.ts            # бывший netlist2svgSkin.ts
        symbols/templates.ts       # бывший interactiveSymbols.ts
        format/attributes.ts       # бывший netlist2svgFormat.ts
        layout/engine.ts           # бывший interactiveAnalogLayout.ts
        layout/junctions.ts
        scene/scene.ts             # вынесено из React-компонента
        render/svg.ts              # НОВЫЙ: DOM-free сериализатор
        export/svg.ts
        export/analogCanvas.ts     # layoutExchange + analogCanvasProject
        export/png.ts              # Node-only, динамический sharp
        export/rnl.ts              # Node-only внешний процесс
        diagnostics.ts
        index.ts                   # public API (browser-safe)
        node.ts                    # public API (Node-only: png, rnl)
      test/
        fixtures/                  # копии демо для юнит-тестов
        *-upstream.test.ts         # перенесённые тесты движка
        parity.test.ts             # сравнение с baseline из mmo-chip-a
        render.test.ts
        export.test.ts
    cli/                           # name: "@netlistdraw/cli", bin: netlistdraw
      src/main.ts, config.ts, serve.ts
      test/cli.test.ts
  apps/
    web/                           # Vite + React 19, приватный пакет
      src/App.tsx
      src/components/InteractiveSchematic.tsx  # порт канваса
      src/state/interactiveSchematic.ts
      src/theme.css
  examples/
    current-mirror.sp
    diff-pair.sp
    common-source.sp
    cascode.sp
    bandgap.sp
    opamp-2stage.sp
    ldo.sp
    cmos-inverter.sp
    nand2.sp
    ring-osc.sp
    lmv341-hier.sp                 # адаптированный fixture
    lm2937-bandgap.cir             # адаптированный fixture
    expected/                      # эталонные counts/netlist-инварианты
  testdata/baselines/              # ELK-baseline из исходного проекта (JSON)
  scripts/
    capture-upstream-baseline.mjs  # dev-only, читает соседний mmo-chip-a
    verify-analog-canvas.mjs       # опциональная проверка в checkout
    generate-gallery.mjs
  .github/workflows/ci.yml
```

Почему workspace, а не один пакет: ядро должно публиковаться и импортироваться
независимо от CLI и GUI; CLI и web при этом обязаны использовать **тот же**
пакет `netlistdraw`, а не копию. Это минимальная структура без лишних слоёв.

---

## 7. Парсер: состояние и объём доработок

Текущий `parseNetlistToDevices` — единственный путь «текст → схема» в приложении.
Он рассчитан на выход собственного экстрактора, но не на произвольный SPICE:

| Проблема | Факт | План |
|---|---|---|
| SI-суффиксы | `valueNum("10k")` вырезает буквы → `10` (а не 10 000); `siToMul` объявлен, но не используется | новый разбор с SPICE-суффиксами и базовой единицей поля (µm, Ω, fF, µm²) |
| 3-терминальный MOS (`M d g s model`) | всегда берётся 4 терминала → сдвиг полей | определять число узлов по типу: MOS 3/4, BJT 3/4, JFET 3, R/C/L/D 2 |
| Продолжение строк `+` | не поддерживается | склейка до разбора |
| `.subckt/.ends`, `X` | строки внутри `.subckt` парсятся плоско; `X` игнорируется | v1: **flatten** (с диагностикой); `--subckt <name>` — опционально; иерархия — будущее (§6 ТЗ) |
| `{}` / `'…'` / выражения (`r={1.9*Rp}`) | значение теряется | `.param`-таблица + безопасный вычислитель (порт `evaluateNumericExpression` из `shared/spiceNetlist.ts`); нерешаемое → строка-подпись + warning |
| `.model`/`.param`/`.include` | `.`-строки пропускаются (ок) | `.param` числовой — использовать; `.include` — warning |
| Дубли имён | уникализация в форматтере | сохранить |
| Единицы `c=3.4f` | «f» — фемто, значение уже в fF | трактовать как fF без масштабирования |
| Комментарии `*`, `//`, `;`, inline `;` | частично | поддержать |
| Ground `0` / `GND` / `VSS` | сравнение по точному имени | power-имена настраиваемые (`--vdd`, `--gnd`), дефолты VDD/GND; `0` поддержать |

Всё это — **улучшения парсера**, поведение на прежних входах (выход экстрактора)
сохраняется; изменения фиксируются в `CHANGELOG` и покрываются тестами.

Порты/IO: в исходном приложении `ioNetIds` приходят с кристалла; для netlist-only
режима предлагается:
- если в тексте есть `.subckt` — порты берутся из списка узлов выбранного модуля;
- иначе `--ports auto` (по умолчанию): именованные не-power цепи, встречающиеся
  ровно на одном выводе;
- `--ports none`, `--ports all`, `--ports a,b,c`.
Иначе схема из чистого netlist останется без входных/выходных символов.

---

## 8. Headless-рендеринг (новая часть)

Существующий экспорт SVG в GUI клонирует живой DOM и вызывает `getBBox()` — в Node
непригодно. Вместо jsdom/React-SSR вводится **один** чистый сериализатор:

`renderSchematicSvg(scene, { theme, padding, fontFamily }) → string`

Он повторяет текущую разметку канваса:

- `<defs>` — тела символов из `SymbolTemplate.body` (уже без `s:`-атрибутов);
- узел: `<g transform="translate(x,y)">` + `<g transform="rotate/flip">` +
  `<use href="#isch-…"/>`; подписи ref/value — отдельными `<text>` (как в компоненте);
- power/io/block-символы;
- провода: `<polyline>` + `<circle>`-junction, толщина/цвет как на канвасе;
- bbox вычисляется из `positions+sizes+wires` (без `getBBox`), padding 12;
- тема `light` (по умолчанию для файлов: белый фон, чёрные линии/текст — как
  текущий экспорт) и `dark` (как живой канвас);
- XML валиден без namespace `s:`, без внешних CSS.

GUI-кнопки Export SVG/PNG переключаются на этот же рендерер → **CLI и GUI
байт-в-байт эквивалентны** (критерий §7 ТЗ). Живой канвас остаётся React-рендером.

PNG: `sharp(Buffer.from(svg)).png()` (librsvg) с `--scale` (по умолчанию 2) или
`--width`. Обязателен ранний spike на тексте (Courier/monospace) на Windows;
fallback — `@resvg/resvg-js` с явной загрузкой шрифта. PNG-экспорт вынесен в
`netlistdraw/node`, чтобы браузерный бандл не тянул native-зависимость.

---

## 9. Публичный API (эскиз)

```ts
import {
  parseNetlist, detectFormat, layoutCircuit, buildScene,
  renderSchematicSvg, exportAnalogCanvas, generateSchematic,
  type CircuitModel, type LayoutOptions, type SchematicScene,
} from "netlistdraw";

// 1. Поэтапно
const circuit = parseNetlist(text, { format: "auto", vdd: "VDD", gnd: "0" });
const layout  = await layoutCircuit(circuit, {
  strategy: "BRANDES_KOEPF", direction: "DOWN", compaction: 2,
  nodeNode: 35, betweenLayers: 5, edgeEdge: 10, edgeNode: 12,
  favorStraightEdges: true, ports: "auto",
});
const scene   = buildScene(circuit, layout);
const svg     = renderSchematicSvg(scene, { theme: "light" });
const project = exportAnalogCanvas(scene, { name: "ota" }); // { project, warnings }

// 2. Одним вызовом
const res = await generateSchematic(text, {
  output: { format: "svg" },          // svg | png | analog-canvas | rnl
  layout: { strategy: "BRANDES_KOEPF" },
});
// res: { ok, warnings, diagnostics, devices, nets, svg?, png?, project?, rnlText? }
```

Node-only subpath:

```ts
import { renderSchematicPng, exportRnl } from "netlistdraw/node";
```

Типы: `CircuitModel { moduleName, devices, nets, ports, diagnostics }`;
`LayoutResult { positions, sizes, wires, bbox, usedFallback, applied }`;
`SchematicScene { nodes, wires, bbox, namedNets, values }`;
`Diagnostic { severity, code, message, subject? }` — единый формат для CLI/API/GUI.

`nets` — массив `{ id, name?, terminals: [{device, terminal}] }` (JSON-friendly);
внутри движка конвертируется в существующий `Map<number, string>` без изменения
алгоритмов.

---

## 10. CLI (headless)

```bash
netlistdraw input.cir -o schematic.svg
netlistdraw input.sp -o schematic.png --scale 3
netlistdraw input.cdl --format analog-canvas -o ./project
netlistdraw input.sp --format rnl -o schematic.rnl
cat circuit.sp | netlistdraw - -o schematic.svg
netlistdraw circuit.sp -o schematic.svg --json
netlistdraw circuit.sp -o schematic.svg --config layout.json
netlistdraw serve --port 5173 --open
```

Параметры:

- ввод: файл | `-` (stdin); `--from auto|spice|cdl|spectre|spectre-scs`;
- вывод: `-o`, `--format svg|png|analog-canvas|rnl|json` (иначе по расширению;
  для `.icproj.json` → analog-canvas, `.rnl` → rnl);
- раскладка: `--strategy`, `--direction`, `--compaction`, `--node-node`,
  `--between-layers`, `--edge-edge`, `--edge-node`, `--merge-edges`,
  `--favor-straight-edges`, `--no-io`, `--ports`;
- модель: `--vdd`, `--gnd`, `--module-name`, `--subckt`, `--param k=v`;
- PNG: `--scale`, `--width`, `--background`;
- SVG: `--theme light|dark`, `--padding`;
- Analog Canvas: `--grid`, `--no-routes`, `--name`;
- RNL: `--dialect spice|spectre`, `--analog-canvas-home`, `--rnl-mcp`,
  `--rnl-headless`, `--timeout`;
- диагностика: `--json`, `--quiet`, `--verbose`, `--strict` (warning → exit 4).

Коды завершения: `0` успех; `1` ошибка парсинга/генерации; `2` ошибка
использования; `3` ошибка экспорта; `4` предупреждения при `--strict`;
`5` отсутствует companion для RNL.

`--json` печатает в stdout один объект:
`{ ok, input, inputFormat, output, outputFormat, moduleName, devices, nets,
warnings, diagnostics, timingMs, layout: { strategy, direction, compaction,
usedFallback } }`; при ошибке — `{ ok:false, error:{code,message} }` и
соответствующий код. В `stderr` — человекочитаемые сообщения.

Конфиг-файл JSON — те же поля, что флаги; флаги перекрывают конфиг.

`serve` — статика собранного SPA + `POST /api/rnl` (и `GET /api/health`).
Нужен только для RNL из GUI; SVG/PNG/Analog Canvas экспортируются в браузере.

---

## 11. GUI

Одна страница, основное пространство — канвас:

```
┌───────────────────────────────────────────────────────────────────┐
│ NetlistDraw   [Generate]  [Export ▾]                 [⚙ Layout]   │
├──────────────┬────────────────────────────────────────────────────┤
│ netlist      │                                                    │
│ editor       │            Interactive schematic canvas            │
│ (textarea/   │      drag · lock · select · rotate/flip · undo     │
│  file drop)  │                                                    │
│              │                                                    │
│ параметры:   │                                                    │
│ strategy     │                                                    │
│ direction    │                                                    │
│ compaction   │                                                    │
│ spacing…     │                                                    │
├──────────────┴────────────────────────────────────────────────────┤
│ статус: 12 devices · 9 nets · warnings (3) ▸                      │
└───────────────────────────────────────────────────────────────────┘
```

- «Generate Schematic» → `parseNetlist` + `layoutCircuit` + `buildScene`;
- повторная генерация с другими параметрами (locked компоненты сохраняются);
- ошибки/предупреждения — панель с кодами диагностик;
- экспорт: SVG, PNG (scale), Analog Canvas, RNL (если доступен `serve`);
- сохранение позиций — localStorage, как в источнике;
- настройки `capDensity`/`sheetR` — в панели параметров (влияют на подписи).

Переносится весь функционал канваса: pan/zoom (ctrl+wheel), drag, multi-select,
rotate/flip, lock, undo/redo, find, иерархические блоки (если переданы),
подписи цепей/параметров. Ничего про кристаллы/CV/проекты — нет.

---

## 12. Экспорт: матрица сохранения

| Данные | SVG | PNG | Analog Canvas | RNL |
|---|---|---|---|---|
| связность (nets) | провода + junctions | то же | `nets` + wires | netlist-строки |
| тип/параметры | символ + value | то же | `value`, `model`, `parameters` | параметры устройства |
| имена компонентов | ref-text | то же | `reference` | имя в netlist |
| имена цепей | tooltip/порты | — | net names (hints) | net-имена |
| иерархия | блоки (если есть) | то же | child Cells | `.subckt` (если есть) |
| позиция/ориентация | `translate`/`rotate`/`flip` | то же | origin/rotation/mirror | — (RNL рисует) |
| геометрия проводов | polyline | то же | routes | RNL-записи |

RNL: только через внешний analog-canvas (AGPL, process boundary). Если companion
не найден — понятная ошибка с инструкцией и код `5`; спецификация RNL не меняется.

---

## 13. Тестирование

### 13.1. Переносимые тесты
- `interactiveAnalogLayout.test.ts` (613 строк) — роутер, lock, fallback, пины;
- `interactiveSymbols.test.ts` (132);
- `layoutExchange.test.ts` (524);
- `tools/analog-canvas/convert.test.mjs` (828) → vitest;
- фрагмент `capacitorDefaults.test.ts` про `formatDevicesAsNetlist2Svg`.

### 13.2. Новые тесты
1. **Парсер**: суффиксы (`10k`, `4.7u`, `3.4f`), 3/4-терминальные MOS/BJT,
   продолжения строк, `.param`/выражения, комментарии, `.subckt` flatten,
   битые строки (warning, не исключение), дубли имён, ground `0`.
2. **Электрическая связность**: после `layoutCircuit` каждый терминал каждого
   устройства имеет точку провода в своём pin-anchor (ε ≤ 0.51 px); каждая
   цепь представлена ≥1 polyline; число цепей совпадает с моделью.
3. **Round-trip связности**: модель → `.icproj.json` → сравнить partition
   `nets` (instance+pin) с исходной; для RNL — распарсить netlist-строки и
   сравнить множество (device, terminal, net).
4. **SVG**: валидный XML, нет `NaN`/`undefined`, все ref'ы присутствуют,
   viewBox = bbox+padding, тема light (белый фон/чёрные элементы).
5. **Детерминизм**: 3 прогона на пример → идентичные positions/wires.
6. **Регрессия относительно `mmo-chip-a`**: baseline JSON (positions, wires,
   bbox), снятый **исходным** кодом; новый движок должен совпасть точно
   (elkjs pinned `0.11.1`).
7. **CLI**: реальные subprocess-тесты — файл/stdin, авто-формат, `--json`,
   коды выхода, конфиг, `--strict`, отсутствие RNL companion.
8. **CLI↔GUI эквивалентность**: GUI вызывает `generateSchematic`/`renderSchematicSvg`;
   тест сравнивает результат «как из GUI» (scene из store) и CLI на одном входе.
9. **Analog Canvas**: `scripts/verify-analog-canvas.mjs` — загрузить проект
   `parseProject` в checkout и сообщить diagnostics (опционально, по env).
10. **RNL**: интеграционный тест при наличии `ANALOG_CANVAS_HOME` (иначе skip);
    проверить, что текст содержит все устройства и `@RNL`-записи, и что
    netlist-часть парсится.
11. **Ошибки**: пустой файл, неизвестный формат, нет устройств, битый `.subckt`,
    неподдерживаемый компонент (`X` без flatten) — внятные диагностики.

### 13.3. Визуальная проверка
- `examples/` → `docs/images/*.svg|png` генерируются скриптом (реальные рендеры);
- ручной чек-лист GUI (pan/zoom, drag→wires, lock→re-layout, rotate/flip,
  undo/redo, multi-select, export) фиксируется в `docs/manual-qa.md`.

---

## 14. Демонстрационный набор

| # | Схема | Состав | Назначение |
|---|---|---|---|
| 1 | `current-mirror` | NMOS+PMOS зеркала, R | базовая топология |
| 2 | `diff-pair` | 2 MOS + резисторы | дифференциальная пара |
| 3 | `common-source` | MOS + R + C | простой каскад |
| 4 | `cascode` | 4 MOS | каскод |
| 5 | `bandgap` | BJT + MOS + R | Bandgap Reference |
| 6 | `opamp-2stage` | ~8 MOS + Cc | операционный усилитель |
| 7 | `ldo` | PMOS pass + error amp + divider | стабилизатор |
| 8 | `cmos-inverter` | 2 MOS | цифровой CMOS |
| 9 | `nand2` | 4 MOS | цифровой CMOS |
| 10 | `ring-osc` | 3 инвертора | цифровой CMOS |
| 11 | `lmv341-hier` | адаптированный fixture | стресс/иерархия (flatten) |
| 12 | `lm2937-bandgap` | адаптированный fixture | реальный пример |

Собственные схемы — лицензия MIT; адаптированные — с указанием источника
`mmo-chip-a/testdata`. Каждый пример: `expected.json` (device/net counts,
инварианты) + baseline раскладки + участие в gallery.

---

## 15. Этапы работ

| Этап | Содержание | Проверка |
|---|---|---|
| 0 | Аудит, план, согласование | этот документ |
| 1 | Каркас репозитория: workspaces, tsconfig, LICENSE/NOTICE, CI, README-скелет | `npm i`, `tsc -b`, пустой тест |
| 2 | Ядро: типы, парсер, символы, формат атрибутов, layout, junctions | перенесённые тесты зелёные |
| 3 | Scene + SVG-рендерер + Analog Canvas экспорт | render/export тесты, пиксельный smoke |
| 4 | PNG (sharp spike) + RNL-адаптер | CLI-экспорт всех 4 форматов |
| 5 | CLI: аргументы, конфиг, stdin, `--json`, коды | subprocess-тесты |
| 6 | GUI: store, канвас, App, экспорт | ручной QA + equivalence test |
| 7 | Примеры + baseline из `mmo-chip-a` + регрессия | parity/determinism/integration |
| 8 | Документация, галерея, `serve`, финальный аудит | чек-лист §10 ТЗ |

Правило: исходный `mmo-chip-a` только читается. Перед/после — снимок
`git -C ../mmo-chip-a status --porcelain` в дневник.

---

## 16. Риски и меры

| Риск | Мера |
|---|---|
| ELK даёт другой результат на другой версии | пин `elkjs@0.11.1`, baseline-тест |
| sharp плохо рендерит текст на Windows | ранний spike; fallback `@resvg/resvg-js` + шрифт |
| RNL недоступен без companion | код `5`, инструкция, тест skip без env |
| Расхождение GUI и CLI | единый `core`; GUI-экспорт через `renderSchematicSvg` |
| React-компонент тянет app-контекст | props для `values`, чистый `junctions`, store изолирован |
| «Тихая» потеря устройств при парсинге | диагностика на каждую пропущенную строку, `--strict` |
| Соблазн «улучшить» раскладку | код переносится дословно; изменения только в границах |
| AGPL-заражение | RNL только процессом; `NOTICE` и тест на отсутствие импортов |

---

## 17. Решения (согласовано 2026-12-12)

1. **Legacy static-рендерер** (`netlist2svg` bundle) — **не переносим**.
   Используется только интерактивный ELK-движок (он даёт паритет качества).
2. **Иерархия `.subckt`** — **поддерживается сразу**, в объёме, который уже умеет
   `mmo-chip-a`: модули/`X`-инстансы → `HierarchyBlock`, дочерние Cell-документы
   (`HierarchyCellInput`) для Analog Canvas, drill-down в GUI. Вложенность глубже
   одного уровня внутри Cell-документа разворачивается (ограничение конвертера
   analog-canvas, фиксируется warning'ом). Дополнительно доступен `--flatten`.
3. **RNL в GUI** — **нет**: RNL только через CLI и программный API
   (внешний AGPL-процесс analog-canvas). GUI экспортирует SVG/PNG/Analog Canvas
   в браузере; кнопка RNL показывает инструкцию CLI.
4. **Порты по умолчанию** — `auto`: из `.subckt`-портов выбранного модуля, иначе
   именованные не-power цепи ровно с одним выводом. Флаги `none|all|список`.
5. **Структура/имена пакетов** — как в §6: `netlistdraw` (core),
   `@netlistdraw/cli`, `apps/web`.
6. **Демо-примеры** — 10 собственных + 2 адаптированных fixture из
   `mmo-chip-a/testdata` с указанием происхождения.

Следствие для GUI: отдельный сервер не нужен, GUI — статический SPA.

Уточнение по иерархии (как в источнике, без новой архитектуры):

- парсер строит `NetlistDocument { modules, topName }`;
- для выбранного модуля верхнего уровня: собственные устройства + по одному
  `HierarchyBlock` на каждый `X`-инстанс;
- тело каждого `X`-модуля становится дочерним Cell-документом (устройства,
  граничные пины, детерминированная раскладка); вложенные `X` внутри него
  разворачиваются в плоский список устройств с префиксами путей;
- drill-down: `onOpenBlock` перестраивает сцену для выбранного модуля
  (отдельный scope-слот), поэтому иерархию можно смотреть по уровням;
- `--flatten` рисует всё дерево одной плоской схемой;
- предупреждения о развороте/потере блоков попадают в диагностику.

---

## 18. Соответствие критериям готовности (§10 ТЗ)

| Критерий | Как закрывается |
|---|---|
| самостоятельный репозиторий | отдельный git-репозиторий, без импортов из `mmo-chip-a` |
| `mmo-chip-a` не изменён | только чтение; проверка `git status` до/после |
| алгоритм сохранён | дословный перенос + baseline parity-тест |
| headless CLI | `netlistdraw` без GUI/сервера |
| одностраничный GUI + canvas | `apps/web`, порт канваса |
| публичный API | `packages/core`, `index.ts`/`node.ts` |
| единая реализация | CLI и GUI импортируют `netlistdraw` |
| SVG / PNG / Analog Canvas / RNL | 4 экспортёра + тесты |
| связность и параметры | connectivity/round-trip тесты |
| качество раскладки не хуже | ELK baseline (точное совпадение) |
| ручные правки | порт store/канваса + QA |
| демо-набор | `examples/` + `expected/` |
| тесты проходят | CI: typecheck + unit + integration |
| лицензия | MIT + `NOTICE`/`THIRD_PARTY` |
| авторство | `NOTICE.md`, README |
| англоязычная документация | README/docs на английском |

---

## 19. Оценка объёма

- Перенос + адаптация кода: ~6 400 строк core, ~2 200 строк GUI/store;
- новый код: SVG-рендерер (~350), scene (~150), CLI (~600), API/экспортёры (~250),
  тесты (~800), документация/примеры;
- основные трудозатраты — не алгоритмы, а границы зависимостей, headless-рендер,
  тесты паритета и документация.

После согласования работа идёт этапами §15 с промежуточными проверками
`tsc`/`vitest` и коммитами по этапам.
