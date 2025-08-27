// Client-side ensemble forecast. No per-model charts. Cache 15 min.
const LAT = 52.8852, LON = 5.3589, TZ = "Europe/Berlin";
const START_DATE = "2025-08-30"; // Sat
const END_DATE   = "2025-08-31"; // Sun
const MODELS = [
  {id:"knmi_harmonie_arome_netherlands", name:"HARMONIE"},
  {id:"icon_d2", name:"ICON-D2"},
  {id:"icon_eu", name:"ICON-EU"},
  {id:"ecmwf_ifs025", name:"ECMWF IFS 0.25°"},
  {id:"gfs_global", name:"GFS Global"},
  {id:"knmi_seamless", name:"KNMI Seamless"},
  {id:"meteofrance_arpege_europe", name:"Météo-France ARPEGE Europe"}
];
const OM = "https://api.open-meteo.com/v1/forecast";
const HOURLY = "wind_speed_10m,wind_direction_10m,wind_gusts_10m,cloudcover,precipitation";

const $ = sel => document.querySelector(sel);
const toHH = ts => Number(ts.slice(11,13));
const hhmm = ts => ts.slice(11,16);
const clamp01 = x => Math.max(0, Math.min(1, x));

function starHTML(score01){
  const n = Math.round(clamp01(score01)*5);
  return Array.from({length:5},(_,i)=>`<span class="star ${i<n?'on':'off'}">★</span>`).join("");
}
function dirName(deg){
  const d=["N","NNO","NO","ONO","O","OZO","ZO","ZZO","Z","ZZW","ZW","WZW","W","WNW","NW","NNW"];
  return d[Math.round(((deg%360)+360)%360/22.5)%16];
}
function shoreType(deg){
  if(deg>=225 && deg<315) return "aanlandig";
  if(deg>=45 && deg<135) return "aflandig";
  return "sideshore";
}
const mean = a => { const f=a.filter(Number.isFinite); return f.length? f.reduce((s,x)=>s+x,0)/f.length : NaN; };
const stdev = a => { const f=a.filter(Number.isFinite); if(!f.length) return NaN; const m=mean(f); return Math.sqrt(mean(f.map(x=>(x-m)**2))); };

function vecAvgDir(degs){
  const rad = degs.filter(Number.isFinite).map(d=>d*Math.PI/180);
  if(!rad.length) return NaN;
  const x = rad.reduce((s,r)=>s+Math.cos(r),0);
  const y = rad.reduce((s,r)=>s+Math.sin(r),0);
  const ang = Math.atan2(y,x)*180/Math.PI;
  return (ang+360)%360;
}

function pickWeatherEmoji(avgCloud, avgPrec){
  if(avgPrec>0.2) return "🌧️";
  if(avgCloud>75) return "☁️";
  if(avgCloud>35) return "⛅";
  return "☀️";
}

// caching (sessionStorage 15 min)
const CACHE_KEY = "wsa_stavoren_ensemble_3031";
const TTL_MS = 15*60*1000;
function loadCache(){
  try{
    const raw = sessionStorage.getItem(CACHE_KEY);
    if(!raw) return null;
    const {t,data} = JSON.parse(raw);
    if(Date.now()-t>TTL_MS) return null;
    return data;
  }catch{ return null; }
}
function saveCache(data){
  try{ sessionStorage.setItem(CACHE_KEY, JSON.stringify({t:Date.now(), data})); }catch{}
}

async function fetchModel(id){
  const url = new URL(OM);
  url.searchParams.set("latitude", LAT);
  url.searchParams.set("longitude", LON);
  url.searchParams.set("timezone", TZ);
  url.searchParams.set("wind_speed_unit","kn");
  url.searchParams.set("hourly", HOURLY);
  url.searchParams.set("models", id);
  url.searchParams.set("start_date", START_DATE);
  url.searchParams.set("end_date", END_DATE);
  const res = await fetch(url.toString(), {cache:"no-store"});
  if(!res.ok) throw new Error("HTTP "+res.status);
  const j = await res.json();
  const H = j.hourly||{};
  const t = H.time||[];
  const idx = t.map((x,i)=> (x.startsWith(START_DATE)||x.startsWith(END_DATE))? i : -1).filter(i=>i>=0);
  if(!idx.length) return null;
  const pick = k => idx.map(i=> H[k]?.[i] ?? NaN);
  return { id, time: idx.map(i=> t[i]), w: pick("wind_speed_10m"), g: pick("wind_gusts_10m"), d: pick("wind_direction_10m"), c: pick("cloudcover"), p: pick("precipitation") };
}

async function getData(){
  const cached = loadCache();
  if(cached) return cached;

  const models = [];
  for(const m of MODELS){
    try{
      const r = await fetchModel(m.id);
      if(r && r.time.length){
        r.name = m.name;
        models.push(r);
      }
    }catch{}
  }
  // aggregate by time
  const map = new Map();
  models.forEach(m=>{
    m.time.forEach((t,i)=>{
      if(!map.has(t)) map.set(t,{t, W:[], G:[], D:[], C:[], P:[]});
      const row = map.get(t);
      if(Number.isFinite(m.w[i])) row.W.push(m.w[i]);
      if(Number.isFinite(m.g[i])) row.G.push(m.g[i]);
      if(Number.isFinite(m.d[i])) row.D.push(m.d[i]);
      if(Number.isFinite(m.c[i])) row.C.push(m.c[i]);
      if(Number.isFinite(m.p[i])) row.P.push(m.p[i]);
    });
  });
  const ens = Array.from(map.values()).sort((a,b)=> a.t.localeCompare(b.t)).map(r=>{
    return {
      t: r.t, h: Number(r.t.slice(11,13)),
      wAvg: mean(r.W), gAvg: mean(r.G),
      dAvg: vecAvgDir(r.D),
      cloudAvg: mean(r.C), precAvg: mean(r.P),
      spread: stdev(r.W)||0
    };
  });
  const out = { modelsUsed: models.map(m=>({id:m.id, name:m.name})), ens };
  saveCache(out);
  return out;
}

function reliabilityFromSpread(spread){
  return Math.max(0, Math.min(1, 1 - spread/8));
}

function best3hWindow(rows){
  const cand = rows.filter(r=> r.h>=7 && r.h<=20);
  if(cand.length<3) return null;
  let best = null;
  for(let i=0;i<=cand.length-3;i++){
    const seg = cand.slice(i,i+3);
    const w = seg.map(x=>x.wAvg).filter(Number.isFinite);
    const g = seg.map(x=>x.gAvg).filter(Number.isFinite);
    if(w.length<3 || g.length<3) continue;
    const wAvg = w.reduce((s,x)=>s+x,0)/3;
    const gAvg = g.reduce((s,x)=>s+x,0)/3;
    const score = wAvg - 0.5*Math.max(0, gAvg - wAvg); // penalty voor vlagerigheid
    if(!best || score>best.score) best = {start:seg[0], end:seg[2], w:wAvg, g:gAvg, score};
  }
  return best;
}

function fillTable(tbodyId, rows, dayStr){
  const tb = document.querySelector(tbodyId);
  tb.innerHTML = "";
  const want = new Set([7,9,11,13,15,17,19]);
  rows.filter(r=> r.t.startsWith(dayStr) && want.has(r.h)).forEach(r=>{
    const tr = document.createElement("tr");
    tr.innerHTML = `<td class="nowrap">${r.t.slice(11,16)}</td>
      <td>${dirName(r.dAvg||0)}</td>
      <td>${Math.round(r.wAvg||0)}</td>
      <td>${Math.round(r.gAvg||0)}</td>`;
    tb.appendChild(tr);
  });
}

function renderDay(dayKey, ensRows, dayStr){
  const relEl = dayKey==="sat" ? document.getElementById("rel-sat") : document.getElementById("rel-sun");
  const relPctEl = dayKey==="sat" ? document.getElementById("relpct-sat") : document.getElementById("relpct-sun");
  const starsEl = dayKey==="sat" ? document.getElementById("stars-sat") : document.getElementById("stars-sun");
  const wxEl = dayKey==="sat" ? document.getElementById("wx-sat") : document.getElementById("wx-sun");
  const adviceEl = dayKey==="sat" ? document.getElementById("advice-sat") : document.getElementById("advice-sun");
  const subRows = ensRows.filter(r=> r.t.startsWith(dayStr) && r.h>=7 && r.h<=20);
  if(!subRows.length) return;
  const rel = reliabilityFromSpread((subRows.map(r=>r.spread).reduce((s,x)=>s+x,0)/subRows.length)||0);
  const pct = Math.round(rel*100);
  relEl.style.width = pct+"%";
  relPctEl.textContent = pct+"%";
  starsEl.innerHTML = starHTML(rel);

  const avgC = (subRows.map(r=>r.cloudAvg).reduce((s,x)=>s+(Number.isFinite(x)?x:0),0)/subRows.length)||0;
  const avgP = (subRows.map(r=>r.precAvg).reduce((s,x)=>s+(Number.isFinite(x)?x:0),0)/subRows.length)||0;
  wxEl.textContent = pickWeatherEmoji(avgC, avgP);

  const best = best3hWindow(ensRows.filter(r=> r.t.startsWith(dayStr)));
  if(best){
    const dir = dirName(best.start.dAvg||0);
    const shore = shoreType(best.start.dAvg||0);
    adviceEl.textContent = `Beste 3 uur: ${best.start.t.slice(11,16)}–${best.end.t.slice(11,16)} · ${dir} (${shore}) · ${Math.round(best.w)} kn · vlagen ${Math.round(best.g)} kn`;
  }

  fillTable(dayKey==="sat" ? "#table-sat" : "#table-sun", ensRows, dayStr);
}

function listModels(models){
  const tbody = document.getElementById("models-used");
  tbody.innerHTML = "";
  models.forEach(m=>{
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${m.name}</td><td>${m.id}</td>`;
    tbody.appendChild(tr);
  });
}

function lazyWindy(){
  const iframe = document.getElementById("windy");
  const src = iframe.getAttribute("data-src");
  const load = ()=> { if(!iframe.src){ iframe.src = src; } };
  if("IntersectionObserver" in window){
    const io = new IntersectionObserver((entries)=>{
      entries.forEach(e=>{ if(e.isIntersecting){ load(); io.disconnect(); } });
    }, {rootMargin:"200px"});
    io.observe(iframe);
  }else{
    setTimeout(load, 1200);
  }
}

async function main(){
  document.getElementById("refresh").addEventListener("click", ()=>{
    sessionStorage.removeItem(CACHE_KEY); location.reload();
  });

  const data = await getData();
  listModels(data.modelsUsed);
  renderDay("sat", data.ens, START_DATE);
  renderDay("sun", data.ens, END_DATE);
  lazyWindy();
}

document.addEventListener("DOMContentLoaded", main);
