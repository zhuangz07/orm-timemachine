// ==UserScript==
// @name         铁路时光机 · Overpass Turbo
// @namespace    local.rail.time
// @version      1.2.1
// @description  在 Overpass Turbo 中按日期查看铁路、地铁等线路与站点，支持限速和电气化图层。
// @author       zhuangz07
// @license      PolyForm-Noncommercial-1.0.0
// @match        https://overpass-turbo.eu/*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==
(() => {
  'use strict';
  if (!['/', '/index.html'].includes(location.pathname) || document.querySelector('#rail-time')) return;
  const min = '2012-09-13';
  const today = () => new Date().toISOString().slice(0,10);
  const clamp = d => d < min ? min : d > today() ? today() : d;
  const key = 'rail-time.v1';
  let prefs = {}, last = null, backup = null;
  try { prefs = JSON.parse(localStorage.getItem(key)) || {}; } catch {}
  const host = document.createElement('div');
  host.id = 'rail-time';
  const root = host.attachShadow({mode:'open'});
  root.innerHTML = `
    <style>
      :host {all:initial;position:fixed;right:12px;top:var(--rail-top,116px);z-index:1001;
        font:14px/1.5 system-ui,sans-serif;color:#183446;max-width:calc(100vw - 24px);
        border-radius:13px;background:white;box-shadow:0 4px 24px #10273940;overflow:hidden}
      * {box-sizing:border-box}
      button,input,select {font:inherit;color:inherit;border:1px solid #cedbe1;border-radius:7px;
        padding:6px 8px;background:white;min-width:0;accent-color:#00776c}
      button,select,input[type=range] {cursor:pointer}
      button:hover {background:#edf6f5}
      :disabled {opacity:.48;cursor:default}
      #fold,#go {background:#125963;color:white;border:0;font-weight:600;width:100%}
      #fold {display:flex;justify-content:space-between;gap:14px;border-radius:0;padding:10px 14px}
      #go:hover,#fold:hover {background:#08756c}
      main {width:min(268px,calc(100vw - 24px));padding:13px;max-height:calc(100dvh - var(--rail-top,116px) - 57px);overflow:auto;overscroll-behavior:contain}
      section {display:flex;align-items:center;gap:6px;margin-bottom:9px}
      #types {justify-content:space-between;flex-wrap:wrap}
      #types label {display:flex;align-items:center;cursor:pointer}
      #date,#layer,#year,section button {flex:1}
      #year {width:100%;margin:0 0 8px;padding:0}
      small,#msg,#legend {display:block;font-size:12px;color:#506976}
      #legend {display:flex;flex-wrap:wrap;gap:3px 10px;margin:6px 0 12px}
      i {display:inline-block;width:14px;height:3px;margin:0 4px 3px 0}
      #msg {margin-top:8px}
      #go {padding:9px;margin-bottom:8px}
      #msg.err {color:#aa3219}
    </style>
    <button id="fold" aria-expanded="true">铁路时光机 <span>−</span></button>
    <main>
      <section><small>00:00 UTC</small><input type="date" id="date" aria-label="历史日期"></section>
      <input type="range" id="year" aria-label="年份" min="2012" step="1">
      <section><button id="prev">上一年</button><button id="next">下一年</button>
      <label><input id="now" type="checkbox">最新</label></section>
      <section id="types" role="group" aria-label="线路和站点类型">类型
        <label title="普通铁路、高铁、窄轨和保留铁路"><input type="checkbox" id="train">铁路</label>
        <label title="标记为 subway 的线路"><input type="checkbox" id="metro">地铁</label>
        <label title="轻轨、有轨电车、单轨、缆索铁路及类型不明的在建、规划或停用线路"><input type="checkbox" id="other">其它</label>
      </section>
      <section>图层<select id="layer" aria-label="图层"><option value="rail">基础设施</option>
      <option value="speed">限速 · km/h</option><option value="power">电气化</option></select></section>
      <div id="legend"></div>
      <button id="go">填入并运行</button>
      <section><button id="fill">仅填入</button><button id="undo" disabled>恢复原查询</button></section>
      <small>建议放大到车站或城区。底图仍为现代地图。</small>
      <div id="msg" role="status"></div>
    </main>`;
  // Turbo sets the active map to 1001. At equal z-index, paint after the map
  // and before the following modal dialogs, outside the Leaflet event tree.
  const viewer = document.querySelector('#dataviewer') || document.body;
  viewer.append(host);
  const map = document.querySelector('#map');
  function placePanel() {
    const bounds = map?.getBoundingClientRect();
    const top = bounds?.height ? bounds.top : 51;
    // Leave the map search field accessible, even when the editor is collapsed.
    const y = Math.max(8, Math.min(top + 64, window.innerHeight - 154));
    host.style.setProperty('--rail-top', Math.round(y) + 'px');
  }
  placePanel();
  if (map) new ResizeObserver(placePanel).observe(map);
  window.addEventListener('resize', placePanel);
  document.addEventListener('fullscreenchange', () => {
    const target = document.fullscreenElement;
    (target?.contains(map) ? target : viewer).append(host);
    placePanel();
  });
  const $ = id => root.getElementById(id);
  const date = $('date'), year = $('year'), now = $('now'), layer = $('layer');
  date.min = min;
  date.max = today();
  year.max = today().slice(0,4);
  date.value = prefs.date || '';
  date.value = clamp(date.value || '2018-01-01');
  now.checked = !!prefs.now;
  layer.value = prefs.layer || 'rail';
  if (!layer.value) layer.value = 'rail';
  const types = {
    train: ['rail','narrow_gauge','preserved'],
    metro: ['subway'],
    other: ['light_rail','tram','monorail','funicular']
  };
  const groups = Object.keys(types);
  const selected = () => groups.filter(id => $(id).checked);
  for (const id of groups) {
    $(id).checked = !Array.isArray(prefs.types) || prefs.types.includes(id);
    $(id).onchange = sync;
  }

  // Each row drives both the legend and MapCSS. Later matching rows override earlier ones.
  const styles = {
    rail: [
      ['默认线色','#424c57',''],
      ['干线','#ff8100','[usage=main]'],['支线','#daca00','[usage=branch]'],
      ['高速','#ff0c00','[highspeed=yes]'],['站线','#55606e','[service]'],
      ['工业','#87491d','[usage=industrial]','[service=spur]'],
      ['地铁','#0300c3','[railway=subway]'],['轻轨','#00a635','[railway=light_rail]'],
      ['有轨电车','#d35eab','[railway=tram]']
    ],
    speed: [
      ['未知或非纯数字','#84929e',''],
      ['<80','#267ab4','[maxspeed=~/^(0|1|2|3|4|5|6|7|8|9)$/]','[maxspeed=~/^(1|2|3|4|5|6|7)(0|1|2|3|4|5|6|7|8|9)$/]'],
      ['80–119','#069a82','[maxspeed=~/^(8|9)(0|1|2|3|4|5|6|7|8|9)$/]','[maxspeed=~/^1(0|1)(0|1|2|3|4|5|6|7|8|9)$/]'],
      ['120–159','#db9900','[maxspeed=~/^1(2|3|4|5)(0|1|2|3|4|5|6|7|8|9)$/]'],
      ['160–249','#f36119','[maxspeed=~/^1(6|7|8|9)(0|1|2|3|4|5|6|7|8|9)$/]','[maxspeed=~/^2(0|1|2|3|4)(0|1|2|3|4|5|6|7|8|9)$/]'],
      ['≥250','#bb1553','[maxspeed=~/^2(5|6|7|8|9)(0|1|2|3|4|5|6|7|8|9)$/]','[maxspeed=~/^(3|4|5|6|7|8|9)(0|1|2|3|4|5|6|7|8|9)(0|1|2|3|4|5|6|7|8|9)$/]']
    ],
    power: [
      ['未知','#84929e',''],['非电气化','#73482d','[electrified=no]'],
      ['已电气化','#089c79','[electrified=yes]'],['接触网','#146ee0','[electrified=contact_line]'],
      ['接触轨','#ad3291','[electrified=rail]','[electrified=4th_rail]']
    ]
  };
  let coolingDown = false;
  function currentStyles() {
    return styles[layer.value].filter(([, , selector]) => {
      const mode = selector.match(/^\[railway=(\w+)\]$/)?.[1];
      return !mode || selected().some(id => types[id].includes(mode));
    });
  }
  function sync() {
    if (date.value && date.validity.valid) year.value = date.value.slice(0,4);
    date.disabled = year.disabled = now.checked;
    $('prev').disabled = now.checked || +year.value <= 2012;
    $('next').disabled = now.checked || +year.value >= +year.max;
    $('legend').replaceChildren(...currentStyles().map(([label,color]) => {
      const tag = document.createElement('span'), line = document.createElement('i');
      line.style.background = color;
      tag.append(line,label);
      return tag;
    }));
    const active = selected();
    $('fill').disabled = !active.length;
    $('go').disabled = coolingDown || !active.length;
    if (!active.length) return message('请至少勾选一种线路。',true);
    try { localStorage.setItem(key, JSON.stringify({date:date.value,now:now.checked,layer:layer.value,types:active})); } catch {}
    message('选择后点击运行，拖动滑块不会发送请求。');
  }
  function shift(y) {
    const monthDay = (date.value || '2018-01-01').slice(4);
    const d = y + monthDay;
    date.value = clamp(monthDay === '-02-29' && y % 4 ? y + '-02-28' : d);
    sync();
  }
  year.oninput = () => shift(+year.value);
  $('prev').onclick = () => shift(+year.value - 1);
  $('next').onclick = () => shift(+year.value + 1);
  date.onchange = layer.onchange = now.onchange = sync;
  $('fold').onclick = () => {
    const main = root.querySelector('main');
    main.hidden = !main.hidden;
    $('fold').setAttribute('aria-expanded',String(!main.hidden));
    root.querySelector('span').textContent = main.hidden ? '+' : '−';
  };
  function wayFilters() {
    const states = ['construction','proposed','disused','abandoned','razed','dismantled'];
    const active = selected();
    const modes = active.flatMap(id => types[id]);
    const pattern = values => '^(' + values.join('|') + ')$';
    if (active.length === groups.length)
      return `way["railway"~"${pattern([...modes,...states])}"]({{bbox}});`;
    // For railway=construction etc., the matching state key holds the mode.
    // Exclude known unchecked modes when "其它" includes unclassified ways.
    const other = active.includes('other');
    const excluded = groups.filter(id => !active.includes(id)).flatMap(id => types[id]);
    const filter = (other ? '!~' : '~') + '"' + pattern(other ? excluded : modes) + '"';
    return [`way["railway"~"${pattern(modes)}"]({{bbox}});`,
      ...states.map(s => `way["railway"="${s}"]["${s}"${filter}]({{bbox}});`)
    ].join('\n  ');
  }
  function stationFilters() {
    const base = 'node["railway"~"^(station|halt|yard)$"]';
    const active = selected();
    if (active.length === groups.length) return base + '({{bbox}});';

    // A shared station may match multiple modes. Older railway stations
    // often have no mode tags, so keep unclassified stops under train.
    const modes = {
      train: ['train', ...types.train],
      metro: [...types.metro, 'metro'],
      other: types.other
    };
    const filters = [];
    for (const id of active) {
      filters.push(`["station"~"(^|;)(${modes[id].join('|')})(;|$)"]`);
      for (const mode of modes[id]) filters.push(`["${mode}"="yes"]`);
    }
    if (active.includes('train')) {
      const urban = [...modes.metro, ...modes.other];
      filters.push(`["station"!~"(^|;)(${urban.join('|')})(;|$)"]["train"!="no"]` +
        urban.map(mode => `["${mode}"!="yes"]`).join(''));
    }
    return filters.map(filter => base + filter + '({{bbox}});').join('\n  ');
  }
  function query() {
    const stamp = now.checked ? '' : `[date:"${date.value}T00:00:00Z"]`;
    const lines = currentStyles().map(([,color,...selectors]) =>
      selectors.map(s => 'way' + s).join(', ') + ' { color: ' + color + '; }').join('\n');
    return `[out:json][timeout:120]${stamp};
(
  ${wayFilters()}
  ${stationFilters()}
);
out geom;

{{style:
way { width: 3; opacity: 1; }
${lines}
way[service] { width: 1.5; }
way[railway=construction], way[railway=proposed] { dashes: 8,5; }
way[railway=disused], way[railway=abandoned], way[railway=razed], way[railway=dismantled] { color: #999999; dashes: 3,5; }
node { color: #203142; fill-color: #ffffff; fill-opacity: 1; width: 2; symbol-size: 7; text: name; }
}}`;
  }
  function editor() {
    const wrapper = document.querySelector('#editor .CodeMirror');
    if (wrapper?.CodeMirror?.setValue) return wrapper.CodeMirror;
    const area = document.querySelector('#editor > textarea');
    if (!wrapper && area && (area.getClientRects().length || typeof area.getValue === 'function')) return {
      getValue: () => area.value,
      setValue(v) {
        area.value = v;
        area.dispatchEvent(new Event('input',{bubbles:true}));
        area.dispatchEvent(new Event('change',{bubbles:true}));
      }
    };
    throw Error('编辑器尚未就绪。请等待加载，或在网站设置中关闭富文本编辑器后刷新。');
  }
  function message(text,err=false) {
    $('msg').textContent = text;
    $('msg').className = err ? 'err' : '';
  }
  function apply(action) {
    try {
      const undo = action === 'undo', run = action === 'go';
      if (!undo && !selected().length) throw Error('请至少勾选一种线路。');
      if (!undo && !now.checked && (!date.value || !date.validity.valid))
        throw Error('请填写有效日期，范围为 ' + min + ' 至 ' + date.max + '。');
      const ed = editor(), old = ed.getValue();
      const button = document.querySelector('[data-ide-handler="click:onRunClick"], #run, #run_query, [data-t="nav.run"]');
      if (run && (!button || button.disabled)) throw Error('运行按钮不可用。可先仅填入，再手动运行。');
      const url = document.querySelector('#map .leaflet-tile-loaded')?.src || '';
      const z = url.match(/\/(\d{1,2})\/\d+\/\d+\.(?:png|jpg|webp)/);
      if (run && z && +z[1] < 11 && !confirm('地图范围较大，可能超时或卡顿。仍然运行？')) return;
      if (old !== last && old.trim() && !confirm(undo ? '恢复会覆盖手动修改，确定继续？' :
        '将替换当前编辑器内容。可在本页恢复本次替换前的代码，刷新后备份失效。继续？')) return;
      if (!undo && old !== last) backup = old;
      const code = undo ? backup : query();
      ed.setValue(code);
      if (ed.getValue() !== code) throw Error('编辑器写入失败，未执行查询。');
      last = undo ? null : code;
      $('undo').disabled = undo;
      if (run) {
        button.click();
        coolingDown = $('go').disabled = true;
        setTimeout(() => {
          coolingDown = false;
          $('go').disabled = !selected().length;
        },1500);
      }
      message(undo ? '已恢复代码，地图未重新运行。' :
        (run ? '已点击运行 · ' : '已填入 · ') + (now.checked ? '最新' : date.value) + ' · ' + layer.selectedOptions[0].text);
    } catch(e) { message(e.message,true); }
  }
  for (const id of ['go','fill','undo']) $(id).onclick = () => apply(id);
  sync();
})();
