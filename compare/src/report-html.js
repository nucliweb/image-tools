// Builds a self-contained, interactive HTML report from comparison + sweep data.
// No external assets: images are embedded as data URIs and all CSS/JS is inline.

import { smallestAtTarget, TIE_MARGIN } from "./search.js";

const PALETTE = {
  jxl: "#4f46e5",
  avif: "#059669",
  "avif-rav1e": "#6ee7b7",
  "avif-svt": "#a7f3d0",
  webp: "#0891b2",
  "webp-sharp": "#67e8f9",
  jpegli: "#d97706",
  mozjpeg: "#dc2626",
  "jpeg-turbo": "#fca5a5",
  heic: "#7c3aed",
  "heic-444": "#c4b5fd",
};

// readAt, summarizeImages and smallestAtTarget run in the page: their source is embedded
// in the script, so they can use each other but nothing else from outside.

/**
 * A codec's size at quality s: the size at the target its search found if there is one,
 * otherwise interpolated between its measured points. `reached` is false when the
 * codec's best measured quality falls short of s by more than the tolerance; the size
 * is then its closest encode, which cannot be compared at s.
 */
export function readAt(codec, s, tolerance) {
  const pts = codec.points;
  const last = pts[pts.length - 1];
  const exact = pts.find((p) => p.t === s);
  if (exact) {
    const bytes = exact.atBytes ?? exact.bytes;
    return { bytes, bpp: (exact.bpp * bytes) / exact.bytes, reached: exact.meets ?? exact.s >= s - tolerance };
  }
  const reached = last.s >= s - tolerance;
  if (s <= pts[0].s) return { bytes: pts[0].bytes, bpp: pts[0].bpp, reached };
  if (s >= last.s) return { bytes: last.bytes, bpp: last.bpp, reached };
  const i = pts.findIndex((p) => s <= p.s);
  const a = pts[i - 1];
  const b = pts[i];
  const t = (s - a.s) / (b.s - a.s || 1);
  return { bytes: Math.round(a.bytes + (b.bytes - a.bytes) * t), bpp: a.bpp + (b.bpp - a.bpp) * t, reached };
}

/**
 * The across-all-images summary, with the terminal's rules: only sizes that reach the
 * target count, savings need mozjpeg to reach it too, and codecs averaged over every
 * image come first.
 */
export function summarizeImages(images, target, tolerance, read, tieMargin = 0) {
  const acc = new Map();
  images.forEach((im) => {
    const rows = im.codecs.map((c) => ({ c, at: read(c, target, tolerance) }));
    const reached = rows.filter((r) => r.at.reached);
    const smallest = smallestAtTarget(reached, (r) => r.at.bytes, tieMargin);
    const moz = reached.find((r) => r.c.id === "mozjpeg");
    rows.forEach((r) => {
      if (!acc.has(r.c.id)) acc.set(r.c.id, { id: r.c.id, name: r.c.name, color: r.c.color, bpps: [], savs: [], wins: 0, ties: 0 });
      const e = acc.get(r.c.id);
      if (!r.at.reached) return;
      e.bpps.push(r.at.bpp);
      if (smallest.includes(r)) e[smallest.length > 1 ? "ties" : "wins"] += 1;
      if (moz && moz.at.bytes > 0) e.savs.push((1 - r.at.bytes / moz.at.bytes) * 100);
    });
  });
  const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  const all = (r) => Number(r.n === images.length);
  return [...acc.values()]
    .map((e) => ({ id: e.id, name: e.name, color: e.color, n: e.bpps.length, avgBpp: mean(e.bpps), sav: mean(e.savs), savN: e.savs.length, wins: e.wins, ties: e.ties }))
    .sort((a, b) => all(b) - all(a) || (a.avgBpp ?? Infinity) - (b.avgBpp ?? Infinity));
}

/**
 * Reduce the rich report (with file paths) to the JSON the page needs. An RD
 * report (from --rd) also carries its targets and the BD-rates the terminal
 * prints, so the page shows the same numbers; its points are the equal-quality
 * searches at each target rather than a fixed-knob sweep. A sweep gains the
 * equal-quality encode as one more point, so the page reads the table's size there.
 */
export function toClientData(report) {
  const rd = report.rd
    ? {
        targets: report.rd.targets,
        baselineId: report.rd.baselineId,
        baselineName: report.rd.baselineName,
        aggregate: report.rd.aggregate.map((r) => ({ id: r.id, name: r.name, meanBdRate: r.meanBdRate, rated: r.rated, count: r.count })),
      }
    : null;
  const curve = (c) =>
    rd ? c.points : [...c.points, { ...c.preview, target: report.target, atBytes: c.preview.bytesAtTarget ?? undefined, meets: c.preview.meetsTarget }].sort((a, b) => a.ssimulacra2 - b.ssimulacra2);
  return {
    target: report.target,
    tolerance: report.tolerance,
    // An RD run has no size estimated at each target, too coarse to call a tie from.
    tieMargin: rd ? 0 : TIE_MARGIN,
    rd,
    images: report.images.map((im) => ({
      name: im.name,
      width: im.width,
      height: im.height,
      original: im.originalDataUri,
      codecs: im.codecs.map((c) => ({
        id: c.id,
        name: c.name,
        color: PALETTE[c.id] || "#64748b",
        bd: c.bdRate ?? null,
        points: curve(c).map((p) => ({
          s: Number(p.ssimulacra2.toFixed(3)),
          bpp: Number(p.bpp.toFixed(4)),
          bytes: p.bytes,
          label: p.label,
          ...(p.target === undefined ? {} : { t: p.target }),
          ...(p.atBytes === undefined ? {} : { atBytes: p.atBytes }),
          ...(p.meets === undefined ? {} : { meets: p.meets }),
        })),
        preview: {
          s: Number(c.preview.ssimulacra2.toFixed(2)),
          bpp: Number(c.preview.bpp.toFixed(4)),
          bytes: c.preview.bytes,
          dssim: Number(c.preview.dssim.toFixed(5)),
          label: c.preview.label,
          uri: c.preview.dataUri,
          encMs: c.preview.encodeWallMs ?? null,
          cpuMs: c.preview.encodeCpuMs ?? null,
          peakBytes: c.preview.encodePeakBytes ?? null,
        },
      })),
    })),
  };
}

const STYLE = `
:root { --bg:#0f172a; --panel:#1e293b; --ink:#e2e8f0; --muted:#94a3b8; --line:#334155; --accent:#38bdf8; }
* { box-sizing: border-box; }
body { margin:0; font:15px/1.5 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--ink); }
header { padding:24px 28px 8px; }
h1 { margin:0 0 4px; font-size:22px; letter-spacing:-0.01em; }
.sub { color:var(--muted); font-size:14px; }
main { padding:12px 28px 48px; max-width:1100px; }
.tabs { display:flex; gap:6px; flex-wrap:wrap; margin:14px 0; }
.tab { padding:6px 12px; border:1px solid var(--line); border-radius:999px; background:var(--panel); color:var(--ink); cursor:pointer; font-size:13px; }
.tab.active { background:var(--accent); color:#04202e; border-color:var(--accent); font-weight:600; }
.grid { display:grid; grid-template-columns: minmax(0,1.1fr) minmax(0,1fr); gap:22px; align-items:start; }
@media (max-width:860px){ .grid{ grid-template-columns:1fr; } }
.card { background:var(--panel); border:1px solid var(--line); border-radius:14px; padding:16px; }
.card h2 { margin:0 0 12px; font-size:14px; text-transform:uppercase; letter-spacing:0.06em; color:var(--muted); }
.viewer { position:relative; width:100%; border-radius:10px; overflow:hidden; background:#000; user-select:none; }
.viewer img { display:block; width:100%; height:auto; transform-origin:0 0; -webkit-user-drag:none; user-select:none; pointer-events:none; }
.viewer .after { position:absolute; inset:0; }
.viewer .after img { position:absolute; inset:0; height:100%; }
.viewer .handle { position:absolute; top:0; bottom:0; width:2px; background:var(--accent); }
.labels { display:flex; justify-content:space-between; font-size:12px; color:var(--muted); margin:6px 2px 0; }
.controls { margin-top:12px; }
.zoom { display:flex; align-items:center; gap:6px; margin-top:10px; font-size:13px; color:var(--muted); }
.zoom button { padding:3px 9px; border-radius:7px; border:1px solid var(--line); background:#0b1324; color:var(--ink); cursor:pointer; font-size:12px; }
.zoom button.active { border-color:var(--accent); color:var(--accent); }
.zoom .hint { margin-left:auto; font-size:11.5px; }
input[type=range]{ width:100%; accent-color:var(--accent); }
.formats { display:flex; gap:6px; flex-wrap:wrap; margin:12px 0 6px; }
.fmt { padding:5px 10px; border-radius:8px; border:1px solid var(--line); background:#0b1324; color:var(--ink); cursor:pointer; font-size:13px; display:flex; align-items:center; gap:6px; }
.fmt .dot { width:9px; height:9px; border-radius:50%; }
.fmt.active { border-color:var(--accent); box-shadow:0 0 0 1px var(--accent) inset; }
.stats { display:flex; gap:18px; flex-wrap:wrap; font-size:13px; color:var(--muted); margin-top:8px; }
.stats b { color:var(--ink); font-variant-numeric:tabular-nums; }
svg { width:100%; height:auto; display:block; }
.readout { width:100%; border-collapse:collapse; margin-top:10px; font-size:13px; }
.readout th, .readout td { text-align:right; padding:4px 8px; border-bottom:1px solid var(--line); font-variant-numeric:tabular-nums; }
.readout th:first-child, .readout td:first-child { text-align:left; }
.readout .win td { color:#22d3ee; font-weight:600; }
.swatch { display:inline-block; width:9px; height:9px; border-radius:50%; margin-right:7px; vertical-align:middle; }
.qline { display:flex; align-items:center; gap:10px; margin-top:12px; font-size:13px; color:var(--muted); }
.note { font-size:12.5px; color:var(--muted); line-height:1.5; margin:10px 2px 0; }
.note b { color:var(--ink); font-weight:600; }
.learn { margin-top:22px; }
.learn dl { display:grid; grid-template-columns:max-content 1fr; gap:8px 16px; margin:0; }
.learn dt { color:var(--ink); font-weight:600; }
.learn dd { margin:0; color:var(--muted); }
.learn a { color:var(--accent); text-decoration:none; }
.learn a:hover { text-decoration:underline; }
.links { display:flex; flex-wrap:wrap; align-items:center; gap:8px 14px; margin-top:14px; padding-top:12px; border-top:1px solid var(--line); font-size:13px; }
.links span { color:var(--muted); }
.takeaway { margin:4px 2px 16px; padding:12px 16px; background:linear-gradient(90deg, rgba(56,189,248,0.12), rgba(56,189,248,0.02)); border:1px solid var(--line); border-left:3px solid var(--accent); border-radius:10px; font-size:14.5px; color:var(--ink); }
.takeaway b { font-weight:700; }
#aggregate { margin-top:22px; }
`;

/** The page script, kept free of backticks/${} so it can live in a template literal. */
const SCRIPT = [
  "const DATA = JSON.parse(document.getElementById('data').textContent);",
  "let imgIdx = 0, codecId = DATA.images[0].codecs[0].id, wipe = 50, selS = DATA.target;",
  "let zoom = 1, panX = 0, panY = 0;",
  "let diffMode = false, diffAmp = 10; const diffCache = {};",
  "const $ = (s, r) => (r||document).querySelector(s);",
  "const fmtKiB = b => (b/1024).toFixed(1) + ' KiB';",
  "const fmtBd = r => r==null ? 'n/a' : (r>0?'+':'')+r.toFixed(1)+'%';",
  "const bdCell = c => c.id===DATA.rd.baselineId ? 'baseline' : fmtBd(c.bd);",
  "const fmtMiB = b => b==null ? 'n/a' : (b/1048576).toFixed(1)+' MiB';",
  "const fmtMs = m => m==null ? 'n/a' : (m<1000 ? Math.round(m)+' ms' : (m/1000).toFixed(2)+' s');",
  "function loadImg(src){ return new Promise(res=>{ const i=new Image(); i.onload=()=>res(i); i.src=src; }); }",
  "async function computeDiff(origUri, codecUri, amp){",
  "  const [a,b] = await Promise.all([loadImg(origUri), loadImg(codecUri)]);",
  "  const w=a.naturalWidth, h=a.naturalHeight;",
  "  const ca=document.createElement('canvas'); ca.width=w; ca.height=h; const xa=ca.getContext('2d'); xa.drawImage(a,0,0,w,h);",
  "  const cb=document.createElement('canvas'); cb.width=w; cb.height=h; const xb=cb.getContext('2d'); xb.drawImage(b,0,0,w,h);",
  "  const da=xa.getImageData(0,0,w,h), pa=da.data, pb=xb.getImageData(0,0,w,h).data;",
  "  for(let i=0;i<pa.length;i+=4){ pa[i]=Math.min(255,Math.abs(pa[i]-pb[i])*amp); pa[i+1]=Math.min(255,Math.abs(pa[i+1]-pb[i+1])*amp); pa[i+2]=Math.min(255,Math.abs(pa[i+2]-pb[i+2])*amp); pa[i+3]=255; }",
  "  xa.putImageData(da,0,0); return ca.toDataURL('image/png');",
  "}",
  "function showAfter(){ const im=curImage(), c=curCodec();",
  "  if(!diffMode){ $('#after-img').src = c.preview.uri; return; }",
  "  const key = imgIdx+'|'+c.id+'|'+diffAmp;",
  "  if(diffCache[key]){ $('#after-img').src = diffCache[key]; return; }",
  "  computeDiff(im.original, c.preview.uri, diffAmp).then(u=>{ diffCache[key]=u; if(diffMode && curImage()===im && curCodec().id===c.id) $('#after-img').src=u; });",
  "}",
  "function curImage(){ return DATA.images[imgIdx]; }",
  "function curCodec(){ return curImage().codecs.find(c => c.id === codecId) || curImage().codecs[0]; }",
  readAt.toString(),
  smallestAtTarget.toString(),
  summarizeImages.toString(),
  "const at = (c, s) => readAt(c, s, DATA.tolerance);",
  "const maxS = c => c.points[c.points.length-1].s;",
  "function xrange(){ let lo=100, hi=0; curImage().codecs.forEach(c=>c.points.forEach(p=>{lo=Math.min(lo,p.s);hi=Math.max(hi,p.s);})); return [Math.floor(lo-1), Math.ceil(hi+1)]; }",
  "function yMax(){ let m=0; curImage().codecs.forEach(c=>c.points.forEach(p=>{m=Math.max(m,p.bpp);})); return m*1.05; }",
  "function renderTabs(){ const t=$('#tabs'); t.innerHTML=''; DATA.images.forEach((im,i)=>{ const b=document.createElement('button'); b.className='tab'+(i===imgIdx?' active':''); b.textContent=im.name; b.onclick=()=>{imgIdx=i; codecId=curImage().codecs[0].id; selS=DATA.target; zoom=1; panX=0; panY=0; renderAll();}; t.appendChild(b); }); }",
  "function renderFormats(){ const f=$('#formats'); f.innerHTML=''; curImage().codecs.forEach(c=>{ const b=document.createElement('button'); b.className='fmt'+(c.id===codecId?' active':''); b.innerHTML='<span class=dot style=background:'+c.color+'></span>'+c.name; b.onclick=()=>{codecId=c.id; renderViewer(); renderFormats();}; f.appendChild(b); }); }",
  "function renderViewer(){ const im=curImage(), c=curCodec();",
  "  $('#before').src = im.original; showAfter();",
  "  $('#afterlabel').textContent = diffMode ? 'difference (amplified)' : 'codec';",
  "  $('#after').style.clipPath = 'inset(0 0 0 '+wipe+'%)'; $('#handle').style.left = wipe+'%';",
  "  $('#stats').innerHTML = 'format <b>'+c.name+'</b> &nbsp; setting <b>'+c.preview.label+'</b> &nbsp; size <b>'+fmtKiB(c.preview.bytes)+'</b> &nbsp; bpp <b>'+c.preview.bpp.toFixed(3)+'</b> &nbsp; ss2 <b>'+c.preview.s.toFixed(2)+'</b> &nbsp; dssim <b>'+c.preview.dssim.toFixed(5)+'</b> &nbsp; encode <b>'+fmtMs(c.preview.encMs)+'</b> &nbsp; cpu <b>'+fmtMs(c.preview.cpuMs)+'</b> &nbsp; memory <b>'+fmtMiB(c.preview.peakBytes)+'</b>';",
  "  applyZoom();",
  "}",
  "function applyZoom(){ const t='translate('+panX+'px,'+panY+'px) scale('+zoom+')';",
  "  $('#before').style.transform=t; $('#after-img').style.transform=t;",
  "  $('#viewer').style.cursor = zoom>1 ? 'grab' : 'default';",
  "  document.querySelectorAll('.zoom button[data-z]').forEach(b=>b.classList.toggle('active', +b.dataset.z===zoom)); }",
  "function clampPan(V){ panX=Math.min(0, Math.max(V.width*(1-zoom), panX)); panY=Math.min(0, Math.max(V.height*(1-zoom), panY)); if(zoom===1){ panX=0; panY=0; } }",
  "function setZoom(z){ const V=$('#viewer').getBoundingClientRect(), cx=V.width/2, cy=V.height/2;",
  "  const contentX=(cx-panX)/zoom, contentY=(cy-panY)/zoom; zoom=z; panX=cx-contentX*z; panY=cy-contentY*z; clampPan(V); applyZoom(); }",
  "function renderChart(){ const W=520,H=320,pad=44; const [x0,x1]=xrange(); const ym=yMax();",
  "  const sx=s=>pad+(s-x0)/(x1-x0)*(W-pad-12); const sy=b=>H-pad-(b/ym)*(H-pad-12);",
  "  let svg='<svg viewBox=\"0 0 '+W+' '+H+'\" role=img>';",
  "  for(let g=0;g<=4;g++){ const yy=pad+ (H-pad-12-0)*0; }",
  "  // grid + axes",
  "  for(let i=0;i<=4;i++){ const bx=x0+(x1-x0)*i/4; const X=sx(bx); svg+='<line x1='+X+' y1=12 x2='+X+' y2='+(H-pad)+' stroke=#26324a />'; svg+='<text x='+X+' y='+(H-pad+16)+' fill=#94a3b8 font-size=11 text-anchor=middle>'+bx.toFixed(0)+'</text>'; }",
  "  for(let i=0;i<=4;i++){ const by=ym*i/4; const Y=sy(by); svg+='<line x1='+pad+' y1='+Y+' x2='+(W-12)+' y2='+Y+' stroke=#26324a />'; svg+='<text x='+(pad-6)+' y='+(Y+4)+' fill=#94a3b8 font-size=11 text-anchor=end>'+by.toFixed(2)+'</text>'; }",
  "  svg+='<text x='+(W/2)+' y='+(H-6)+' fill=#94a3b8 font-size=12 text-anchor=middle>ssimulacra2 (higher = better)</text>';",
  "  svg+='<text transform=\"translate(12,'+(H/2)+') rotate(-90)\" fill=#94a3b8 font-size=12 text-anchor=middle>bpp (lower = smaller)</text>';",
  "  const gx=sx(selS);",
  "  svg+='<line x1='+gx+' y1=12 x2='+gx+' y2='+(H-pad)+' stroke=#38bdf8 stroke-width=1.5 stroke-dasharray=5,3 />';",
  "  svg+='<text x='+(gx+ (gx>0.7*W?-5:5))+' y=20 fill=#38bdf8 font-size=11 text-anchor='+(gx>0.7*W?'end':'start')+'>ss2 '+selS.toFixed(1)+'</text>';",
  "  curImage().codecs.forEach(c=>{ let d=''; c.points.forEach((p,i)=>{ d+=(i?'L':'M')+sx(p.s)+' '+sy(p.bpp)+' '; });",
  "    svg+='<path d=\"'+d+'\" fill=none stroke='+c.color+' stroke-width=2 />';",
  "    c.points.forEach(p=>{ svg+='<circle cx='+sx(p.s)+' cy='+sy(p.bpp)+' r=3 fill='+c.color+' />'; }); });",
  "  const right = gx>0.68*W, lx = right ? gx-9 : gx+9, anch = right ? 'end':'start';",
  "  let win=null; curImage().codecs.forEach(c=>{ const it=at(c, selS); if(it.reached && (!win||it.bytes<win.it.bytes)) win={c:c, it:it, cy:sy(it.bpp)}; });",
  "  curImage().codecs.forEach(c=>{ const it=at(c, selS); if(!it.reached) return; const cy=sy(it.bpp), isWin=c.id===win.c.id;",
  "    svg+='<circle cx='+gx+' cy='+cy+' r='+(isWin?6:4)+' fill='+c.color+' stroke=#0f172a stroke-width=1.5 />'; });",
  "  if(win) svg+='<text x='+lx+' y='+(win.cy-8)+' fill='+win.c.color+' font-size=11.5 font-weight=700 text-anchor='+anch+'>'+win.c.name+' '+fmtKiB(win.it.bytes)+'</text>';",
  "  svg+='</svg>'; $('#chart').innerHTML=svg;",
  "}",
  "function renderReadout(){ const rows=curImage().codecs.map(c=>{ const it=at(c, selS); return {c, bytes:it.bytes, bpp:it.bpp, reached:it.reached}; });",
  "  const smallest=smallestAtTarget(rows.filter(r=>r.reached), r=>r.bytes, DATA.tieMargin);",
  "  rows.sort((a,b)=>b.reached-a.reached||a.bytes-b.bytes);",
  "  let h='<table class=readout><tr><th>codec</th><th>size @ ss2 '+selS.toFixed(1)+'</th><th>bpp</th>'+(DATA.rd?'<th>BD-rate vs '+DATA.rd.baselineName+'</th>':'')+'</tr>';",
  "  rows.forEach(r=>{ h+='<tr class='+(smallest.includes(r)?'win':'')+'><td><span class=swatch style=background:'+r.c.color+'></span>'+r.c.name+'</td>'+(r.reached?'<td>'+fmtKiB(r.bytes)+'</td><td>'+r.bpp.toFixed(3)+'</td>':'<td colspan=2>best measured: ss2 '+maxS(r.c).toFixed(1)+'</td>')+(DATA.rd?'<td>'+bdCell(r.c)+'</td>':'')+'</tr>'; });",
  "  h+='</table>'; $('#readout').innerHTML=h; $('#qval').textContent=selS.toFixed(1);",
  "}",
  "function renderTakeaway(){ const all=curImage().codecs.map(c=>({c:c, it:at(c, DATA.target)}));",
  "  const cs=all.filter(x=>x.it.reached).map(x=>({c:x.c, bytes:x.it.bytes})), short=all.filter(x=>!x.it.reached).map(x=>x.c.name);",
  "  if(!cs.length){ $('#takeaway').innerHTML='No codec reaches ssimulacra2 '+DATA.target+' on this image, so there are no sizes to compare at equal quality.'; return; }",
  "  const win=cs.reduce((a,b)=>b.bytes<a.bytes?b:a);",
  "  let base=cs.find(x=>x.c.id==='mozjpeg'); if(!base||base.c.id===win.c.id) base=cs.reduce((a,b)=>b.bytes>a.bytes?b:a);",
  "  const pct=Math.round((1-win.bytes/base.bytes)*100);",
  "  const baseName=base.c.id==='mozjpeg'?'mozjpeg (baseline JPEG)':base.c.name;",
  "  let msg='At equal quality (ssimulacra2 '+DATA.target+'), <b>'+win.c.name+'</b> is the smallest at '+(DATA.rd?'':'about ')+'<b>'+fmtKiB(win.bytes)+'</b>';",
  "  const tied=smallestAtTarget(cs, x=>x.bytes, DATA.tieMargin).sort((a,b)=>a.bytes-b.bytes);",
  "  if(tied.length>1) msg='At equal quality (ssimulacra2 '+DATA.target+'), <b>'+tied.map(x=>x.c.name).join('</b> and <b>')+'</b> are tied for the smallest, within '+DATA.tieMargin*100+'% of each other at about <b>'+fmtKiB(win.bytes)+'</b>';",
  "  if(!tied.some(x=>x.c.id===base.c.id) && pct>0) msg+=', about <b>'+pct+'% smaller</b> than '+baseName;",
  "  if(DATA.rd){ const rated=curImage().codecs.filter(c=>c.id!==DATA.rd.baselineId && c.bd!=null);",
  "    if(rated.length){ const best=rated.reduce((a,b)=>b.bd<a.bd?b:a);",
  "      msg+='. Across the measured qualities, <b>'+best.name+'</b> has the best BD-rate: <b>'+fmtBd(best.bd)+'</b> bits vs '+DATA.rd.baselineName; } }",
  "  if(short.length) msg+='. Below the target, so not compared: '+short.join(', ');",
  "  $('#takeaway').innerHTML=msg+'.';",
  "}",
  "function renderAggregate(){ const box=$('#aggregate');",
  "  if(DATA.images.length<2){ box.style.display='none'; return; }",
  "  const N=DATA.images.length, rows=summarizeImages(DATA.images, DATA.target, DATA.tolerance, readAt, DATA.tieMargin);",
  "  // Averages over different images are not like for like: only a codec that reached the target on all of them can be the best.",
  "  const best=rows[0].n===N?rows[0].id:null;",
  "  const meanBd=id=>{ const a=DATA.rd.aggregate.find(x=>x.id===id); if(!a) return 'n/a'; return id===DATA.rd.baselineId ? 'baseline' : fmtBd(a.meanBdRate)+' ('+a.rated+'/'+a.count+')'; };",
  "  let h='<table class=readout><tr><th>codec</th><th>avg bpp</th><th>wins</th>'+(DATA.rd?'':'<th>ties</th>')+'<th>savings vs mozjpeg</th>'+(DATA.rd?'<th>mean BD-rate vs '+DATA.rd.baselineName+'</th>':'')+'<th>reached target</th></tr>';",
  "  rows.forEach(r=>{ h+='<tr class='+(r.id===best?'win':'')+'><td><span class=swatch style=background:'+r.color+'></span>'+r.name+'</td><td>'+(r.avgBpp===null?'n/a':r.avgBpp.toFixed(3))+'</td><td>'+r.wins+'/'+N+'</td>'+(DATA.rd?'':'<td>'+r.ties+'/'+N+'</td>')+'<td>'+(r.sav===null?'n/a':(r.sav.toFixed(1)+'% ('+r.savN+'/'+N+')'))+'</td>'+(DATA.rd?'<td>'+meanBd(r.id)+'</td>':'')+'<td>'+r.n+'/'+N+'</td></tr>'; });",
  "  h+='</table>'; $('#aggregate .agg').innerHTML=h;",
  "}",
  "function renderAll(){ renderTabs(); renderTakeaway(); renderFormats(); renderViewer(); const [x0,x1]=xrange(); const q=$('#quality'); q.min=x0; q.max=x1; q.step=0.5; if(selS<x0)selS=x0; if(selS>x1)selS=x1; q.value=selS; renderChart(); renderReadout(); }",
  "$('#wipe').addEventListener('input', e=>{ wipe=+e.target.value; renderViewer(); });",
  "document.querySelectorAll('.zoom button[data-z]').forEach(b=>b.addEventListener('click', ()=>setZoom(+b.dataset.z)));",
  "$('#difftoggle').addEventListener('click', ()=>{ diffMode=!diffMode; const t=$('#difftoggle'); t.textContent=diffMode?'on':'off'; t.classList.toggle('active', diffMode); renderViewer(); });",
  "$('#amp').addEventListener('input', e=>{ diffAmp=+e.target.value; $('#ampval').textContent='amplify ×'+diffAmp; if(diffMode) showAfter(); });",
  "$('#viewer').addEventListener('dragstart', e=>e.preventDefault());",
  "(function(){ let drag=false, sx=0, sy=0, px=0, py=0; const v=$('#viewer');",
  "  v.addEventListener('pointerdown', e=>{ if(zoom<=1) return; drag=true; sx=e.clientX; sy=e.clientY; px=panX; py=panY; v.style.cursor='grabbing'; v.setPointerCapture(e.pointerId); });",
  "  v.addEventListener('pointermove', e=>{ if(!drag) return; panX=px+(e.clientX-sx); panY=py+(e.clientY-sy); clampPan(v.getBoundingClientRect()); applyZoom(); });",
  "  v.addEventListener('pointerup', ()=>{ drag=false; if(zoom>1) v.style.cursor='grab'; });",
  "})();",
  "$('#quality').addEventListener('input', e=>{ selS=+e.target.value; renderChart(); renderReadout(); });",
  "renderAll();",
  "renderAggregate();",
].join("\n");

/** Build the full standalone HTML document for a report. */
export function buildHtml(report) {
  const json = JSON.stringify(toClientData(report)).replace(/</g, "\\u003c");
  const rd = report.rd;
  const sub = rd
    ? `Rate–distortion over ssimulacra2 ${rd.targets.join(", ")}; the images are the encodes at ${report.target}. Drag the wipe to compare original vs codec; move the quality slider to read size at any quality.`
    : `Equal-quality target: ssimulacra2 ${report.target}. Drag the wipe to compare original vs codec; move the quality slider to read size at any quality.`;
  const chartNote = rd
    ? `Each dot is one <b>real encode</b>: the equal-quality search at one target (ssimulacra2 ${rd.targets.join(", ")}), the same points as the terminal table and the CSV. A curve that sits lower and to the right is better: more quality for fewer bytes. <b>BD-rate</b> is the average bit-rate difference against ${rd.baselineName} at equal quality over the range both curves cover (negative = fewer bits). The <b>quality slider</b> interpolates between the measured points; it does not run the encoders.`
    : "Each dot is one <b>real encode</b>. A curve that sits lower and to the right is better: more quality for fewer bytes. The <b>quality slider</b> reads, from each codec's measured curve, how large a file it needs to reach that quality (interpolating between measured points) — it does not run the encoders.";
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>Codec comparison — image-tools</title>",
    `<style>${STYLE}</style>`,
    "</head><body>",
    "<header><h1>Codec comparison</h1>",
    `<div class="sub">${sub}</div></header>`,
    "<main>",
    '<div id="tabs" class="tabs"></div>',
    '<div id="takeaway" class="takeaway"></div>',
    '<div class="grid">',
    '<section class="card"><h2>Visual comparison</h2>',
    '<div id="viewer" class="viewer"><img id="before" alt="original" draggable="false">',
    '<div id="after" class="after"><img id="after-img" alt="codec" draggable="false"></div>',
    '<div id="handle" class="handle"></div></div>',
    '<div class="labels"><span>original</span><span id="afterlabel">codec</span></div>',
    '<div class="controls"><input id="wipe" type="range" min="0" max="100" value="50"></div>',
    '<div class="zoom">zoom: <button data-z="1">1×</button><button data-z="2">2×</button><button data-z="4">4×</button><span class="hint">drag to pan when zoomed</span></div>',
    '<div class="zoom">difference: <button id="difftoggle">off</button><input id="amp" type="range" min="1" max="30" value="10" style="flex:1"><span id="ampval" class="hint">amplify ×10</span></div>',
    '<div id="formats" class="formats"></div>',
    '<div id="stats" class="stats"></div>',
    `<p class="note">These are the tool's <b>real encodes</b> at the target (ssimulacra2 ${report.target}), decoded back to PNG. Drag the divider to compare the original with the selected codec. Toggle <b>difference</b> for an amplified map of where that codec departs from the original (brighter = more error; computed in your browser). The quality slider on the right does <b>not</b> re-encode or change these images; the encoders run offline, not in the browser.</p>`,
    "</section>",
    '<section class="card"><h2>Rate–distortion &amp; size at quality</h2>',
    '<div id="chart"></div>',
    '<div class="qline">quality (ssimulacra2): <input id="quality" type="range"> <b id="qval"></b></div>',
    '<div id="readout"></div>',
    `<p class="note">${chartNote}</p>`,
    "</section>",
    "</div>",
    `<section id="aggregate" class="card"><h2>Across all images</h2><div class="agg"></div><p class="note">Averages, wins and savings count only the images where a codec reaches the target quality (ssimulacra2 ${report.target}): a file that falls short is smaller because it looks worse.${rd ? "" : ` A tie is an image where the smallest sizes are within ${TIE_MARGIN * 100}% of each other.`}</p></section>`,
    '<section class="card learn">',
    "<h2>Understanding what you see</h2>",
    "<dl>",
    "<dt>Perceptual target</dt><dd>Every codec is tuned to the same ssimulacra2 score, so we compare file <b>size at equal quality</b>. That is fairer than comparing each codec's own quality number, since those scales are not equivalent.</dd>",
    '<dt>ssimulacra2</dt><dd>A perceptual quality score comparing the decoded image to the original: higher is closer, ~90 is visually near-transparent. <a href="https://github.com/cloudinary/ssimulacra2" target="_blank" rel="noopener">reference</a></dd>',
    "<dt>bpp</dt><dd>Bits per pixel = file size in bits ÷ number of pixels. Lower means a smaller file for the same image; it lets you compare images of different sizes.</dd>",
    '<dt>dssim</dt><dd>Structural dissimilarity: lower is closer to the original. Shown alongside ssimulacra2 as a second opinion. <a href="https://github.com/kornelski/dssim" target="_blank" rel="noopener">reference</a></dd>',
    "<dt>Difference view</dt><dd>An amplified map of where the selected codec departs from the original: per pixel, |original − codec| scaled by the amplify factor (1–30). It is a display gain, not a metric. At equal quality the real differences are tiny, so at ×1 the map is nearly black; raise amplify to reveal them. A pixel that is identical stays black at any amplify. The map is per-channel, so a color tint means chroma (color) error and neutral gray means luma (brightness) error. An amplified, busy map is not a sign of low quality; compare formats at the same amplify for a fair look.</dd>",
    "<dt>Rate–distortion</dt><dd>The size-vs-quality trade-off. Each codec's curve is its efficiency: the lower the curve, the fewer bytes it needs for the same quality.</dd>",
    ...(rd
      ? ['<dt>BD-rate</dt><dd>Bjøntegaard delta rate: one number for how far apart two rate–distortion curves are, the average bit-rate difference at equal quality over the qualities both codecs reached. −20% means 20% fewer bits than the baseline for the same quality. <a href="https://www.itu.int/wftp3/av-arch/video-site/0104_Aus/VCEG-M33.doc" target="_blank" rel="noopener">reference</a></dd>']
      : []),
    "</dl>",
    '<div class="links"><span>Codecs:</span>' +
      '<a href="https://github.com/libjxl/libjxl" target="_blank" rel="noopener">JPEG XL</a>' +
      '<a href="https://web.dev/articles/compress-images-avif" target="_blank" rel="noopener">AVIF</a>' +
      '<a href="https://developers.google.com/speed/webp" target="_blank" rel="noopener">WebP</a>' +
      '<a href="https://github.com/google/jpegli" target="_blank" rel="noopener">jpegli</a>' +
      '<a href="https://github.com/mozilla/mozjpeg" target="_blank" rel="noopener">mozjpeg</a>' +
      '<a href="https://github.com/strukturag/libheif" target="_blank" rel="noopener">HEIC</a>' +
      "</div>",
    "</section>",
    "</main>",
    `<script id="data" type="application/json">${json}</script>`,
    `<script>${SCRIPT}</script>`,
    "</body></html>",
  ].join("\n");
}
