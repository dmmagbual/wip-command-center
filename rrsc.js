/* =============================================================================
   RRSC integration, Phase 1 (migrations 54 to 56)
   Workshops and billing entities, unit identity (product, machine, drawing,
   serials, hours, prior WO), work type, planned vs current destination, owner.

   Loaded after wip-app.js and uses its globals (sb, workOrders, state, esc,
   toast, hasRole, canEditWO, updateWoDb, render, ExcelJS helpers).
   If migrations 54 to 56 have not been run, rrsc.ready stays false and every
   hook in wip-app.js falls back to the old screens.
   ============================================================================= */

const rrsc = { ready:false, workshops:[], entities:[], groups:[], products:[], ptypes:[],
               brands:[], mtypes:[], models:[], drawings:[], rules:[] };

const WORK_TYPE_LABEL = { NEW:'New', REMAN:'Reman', REPAIR:'Repair', CORE:'Core', EXCHANGE:'Exchange',
                          COMPONENT:'Component', WARRANTY:'Warranty', SCRAP:'Scrap' };
const DEST_LABEL = { CUSTOMER:'Customer', STOCK:'Stock', CONSIGN:'Consign' };

/* ---------------------------------------------------------------- loading -- */
async function loadRrscMasters(){
  const q = (t, order) => sb.from(t).select('*').order(order||'id');
  const res = await Promise.all([
    q('workshops','sort'), q('billing_entities'), q('product_groups','sort'), q('products','sort'),
    q('product_types','sort'), q('machine_brands','name'), q('machine_types','name'),
    q('machine_models','name'), q('drawings','drawing_ref'), q('wo_type_rules','wo_type') ]);
  const bad = res.find(r => r.error);
  if(bad){ rrsc.ready = false; console.warn('RRSC tables not available (run sql/54 to 58):', bad.error.message); return; }
  [rrsc.workshops, rrsc.entities, rrsc.groups, rrsc.products, rrsc.ptypes, rrsc.brands,
   rrsc.mtypes, rrsc.models, rrsc.drawings, rrsc.rules] = res.map(r => r.data || []);
  rrsc.ready = true;
}

/* ---------------------------------------------------------------- lookups -- */
const _byId = (list, id) => list.find(x => x.id === Number(id)) || null;
function rrscNorm(s){ const v = String(s==null?'':s).trim().replace(/\s+/g,' ').toUpperCase(); return v || null; }
function wsName(id){ const w = _byId(rrsc.workshops, id); return w ? w.name : '—'; }
function beName(id){ const b = _byId(rrsc.entities, id); return b ? b.legal_name : '—'; }
function ptypeLabel(id){
  const t = _byId(rrsc.ptypes, id); if(!t) return '';
  const p = _byId(rrsc.products, t.product_id); const g = p ? _byId(rrsc.groups, p.product_group_id) : null;
  return [g && g.name, p && p.name, t.name].filter(Boolean).join(' › ');
}
function modelLabel(id){
  const m = _byId(rrsc.models, id); if(!m) return '';
  const b = _byId(rrsc.brands, m.brand_id); const t = _byId(rrsc.mtypes, m.machine_type_id);
  return [b && b.name, m.name].filter(Boolean).join(' ') + (t ? ' ('+t.name+')' : '');
}
function rulesFor(woType){ return rrsc.rules.filter(r => r.wo_type === woType); }
function ruleOf(woType, workType){ return rrsc.rules.find(r => r.wo_type === woType && r.work_type === workType) || null; }
function defaultWorkType(woType){ const r = rulesFor(woType).find(x => x.is_default); return r ? r.work_type : null; }

// Identity gaps worth flagging on a whole-unit customer or core job.
function identityGaps(w){
  if(!rrsc.ready || w.no_core || w.work_scope === 'COMPONENT') return [];
  if(['NEW CYLINDER','REMAN CYLINDER','PARTS','SCRAP'].includes(w.wo_type)) return [];
  const g = [];
  if(!w.product_type_id)  g.push('product type');
  if(!w.machine_model_id) g.push('machine model');
  if(!w.product_sn)       g.push('product serial');
  if(w.product_hours == null) g.push('product hours');
  return g;
}

/* ----------------------------------------------------------- pills/badges -- */
function rrscPill(w){
  if(!rrsc.ready || !w.work_type) return '—';
  const cls = w.owner === 'AKALIKO' ? 'b-gold' : 'b-blue';
  const own = w.owner === 'AKALIKO' ? 'Akaliko-owned' : 'Customer-owned';
  let h = `<span class="badge ${cls}" title="${esc(own)}">${esc(WORK_TYPE_LABEL[w.work_type]||w.work_type)} → ${esc(DEST_LABEL[w.current_destination]||w.current_destination||'')}</span>`;
  if(w.destination_changed)
    h += ` <span class="badge b-red" title="Planned ${esc(DEST_LABEL[w.planned_destination]||'')}, now ${esc(DEST_LABEL[w.current_destination]||'')}">⚑ changed</span>`;
  const gaps = identityGaps(w);
  if(gaps.length) h += ` <span class="badge b-grey" title="Missing: ${esc(gaps.join(', '))}">ID incomplete</span>`;
  return h;
}

/* ------------------------------------------------- workshop scope (switch) -- */
function scopedWorkOrders(){
  if(!rrsc.ready || !state.workshopId) return workOrders;
  return workOrders.filter(w => w.workshop_id === Number(state.workshopId));
}
function workshopSwitchHTML(){
  if(!rrsc.ready || rrsc.workshops.length < 2) return '';
  return `<select class="ws-switch" onchange="setWorkshopScope(this.value)" title="Workshop" style="width:auto;margin:0;padding:6px 10px;border-radius:6px">
    <option value="">All workshops</option>
    ${rrsc.workshops.map(w=>`<option value="${w.id}" ${Number(state.workshopId)===w.id?'selected':''}>${esc(w.name)}${w.active?'':' (not open)'}</option>`).join('')}
  </select>`;
}
function setWorkshopScope(v){ state.workshopId = v ? Number(v) : null; render(); }

/* --------------------------------------------- identity section (forms) -- */
// prefix keeps ids unique when two forms exist; init holds current values.
// opts.newWo  -> show work type + planned destination (fixed after opening)
function rrscSectionHTML(p, init, opts){
  init = init || {}; opts = opts || {};
  const sel = (id, label, extra) => `<div class="field"><label>${label}</label><select id="${p}${id}" ${extra||''}></select></div>`;
  const inp = (id, label, val, type, extra) => `<div class="field"><label>${label}</label><input id="${p}${id}" type="${type||'text'}" value="${esc(val==null?'':val)}" ${extra||''}></div>`;
  const activeWs = rrsc.workshops.filter(w => w.active || w.id === init.workshop_id);
  return `<div class="card" style="margin:10px 0;padding:12px;border-left:4px solid var(--orange)">
    <div class="card-title" style="margin-bottom:6px">Unit identity &amp; commercial</div>
    <div class="grid grid-2">
      <div class="field"><label>Workshop</label><select id="${p}Ws">${activeWs.map(w=>`<option value="${w.id}" ${init.workshop_id===w.id?'selected':''}>${esc(w.name)}</option>`).join('')}</select>
        <div class="note" id="${p}WsBe" style="margin-top:3px"></div></div>
      ${opts.newWo ? sel('Wt','Work type *', `onchange="rrscFillDest('${p}')"`) + sel('Pd','Planned destination * <span class="small-text">(fixed once opened)</span>') : ''}
      ${sel('Pg','Product group', `onchange="rrscCascade('${p}','pg')"`)}
      ${sel('Pr','Product', `onchange="rrscCascade('${p}','pr')"`)}
      ${sel('Pt','Product type', `onchange="rrscCascade('${p}','pt')"`)}
      ${sel('Mb','Machine brand', `onchange="rrscCascade('${p}','mb')"`)}
      ${sel('Mt','Machine type', `onchange="rrscCascade('${p}','mt')"`)}
      ${sel('Mm','Machine model', `onchange="rrscCascade('${p}','mm')"`)}
      <div class="field"><label>Drawing <span class="small-text" id="${p}DwInfo"></span></label><select id="${p}Dw" onchange="rrscPickDrawing('${p}')"></select></div>
      ${inp('Msn','Machine S/N', init.machine_sn)}
      ${inp('Fleet','Fleet No.', init.fleet_no)}
      ${inp('Hrs','Product hours', init.product_hours, 'number', 'min="0" step="0.1"')}
      <div class="field"><label>Work scope</label><select id="${p}Sc">
        <option value="WHOLE" ${init.work_scope!=='COMPONENT'?'selected':''}>Whole unit (goes through Disassembly)</option>
        <option value="COMPONENT" ${init.work_scope==='COMPONENT'?'selected':''}>Single component</option></select></div>
      <div class="field"><label>Prior WO on this unit</label><input id="${p}Prior" list="${p}PriorList" value="${esc(init.prior_wo_no||'')}" placeholder="WO number">
        <datalist id="${p}PriorList">${workOrders.slice(0,500).map(w=>`<option value="${esc(w.wo_number)}">`).join('')}</datalist></div>
    </div>
    <div class="note">The drawing fills the OEM part no, machine model and product type. Product serial is the OEM / Customer Serial above; leave it blank if none is found on the unit.</div>
  </div>`;
}

function _opts(list, val, label, blank){
  return (blank!==false ? `<option value="">${blank||'—'}</option>` : '') +
    list.map(x=>`<option value="${x.id}" ${Number(val)===x.id?'selected':''}>${esc(label?label(x):x.name)}</option>`).join('');
}
function _v(p,id){ const el=document.getElementById(p+id); return el ? el.value : ''; }
function _set(p,id,html){ const el=document.getElementById(p+id); if(el) el.innerHTML=html; }
function _setVal(p,id,v){ const el=document.getElementById(p+id); if(el) el.value = v==null?'':String(v); }

// Called once after the section is in the DOM.
function rrscInitSection(p, init, woType){
  init = init || {};
  const t = _byId(rrsc.ptypes, init.product_type_id); const pr = t ? _byId(rrsc.products, t.product_id) : null;
  const m = _byId(rrsc.models, init.machine_model_id);
  _set(p,'Pg', _opts(rrsc.groups.filter(x=>x.active), pr && pr.product_group_id));
  _setVal(p,'Pg', pr ? pr.product_group_id : '');
  rrscCascade(p,'pg', {pr: pr && pr.id, pt: t && t.id});
  _set(p,'Mb', _opts(rrsc.brands.filter(x=>x.active), m && m.brand_id));
  _setVal(p,'Mb', m ? m.brand_id : '');
  rrscCascade(p,'mb', {mt: m && m.machine_type_id, mm: m && m.id});
  _refreshDrawings(p, init.drawing_id);
  const ws = document.getElementById(p+'Ws');
  if(ws){ ws.onchange = () => _showBe(p); _showBe(p); }
  if(woType !== undefined) rrscFillWorkTypes(p, woType);
}
function _showBe(p){ const w=_byId(rrsc.workshops,_v(p,'Ws')); const el=document.getElementById(p+'WsBe'); if(el) el.textContent = w ? 'Billed by '+beName(w.billing_entity_id) : ''; }

function rrscCascade(p, level, keep){
  keep = keep || {};
  if(level==='pg'){
    const g = Number(_v(p,'Pg'));
    _set(p,'Pr', _opts(rrsc.products.filter(x=>x.active && (!g || x.product_group_id===g)), keep.pr));
    _setVal(p,'Pr', keep.pr||''); level='pr';
  }
  if(level==='pr'){
    const pr = Number(_v(p,'Pr'));
    _set(p,'Pt', _opts(rrsc.ptypes.filter(x=>x.active && pr && x.product_id===pr), keep.pt));
    _setVal(p,'Pt', keep.pt||''); level='pt';
  }
  if(level==='mb'){
    const b = Number(_v(p,'Mb'));
    const typeIds = new Set(rrsc.models.filter(m=>m.active && (!b || m.brand_id===b)).map(m=>m.machine_type_id));
    _set(p,'Mt', _opts(rrsc.mtypes.filter(t=>t.active && (!b || typeIds.has(t.id))), keep.mt));
    _setVal(p,'Mt', keep.mt||''); level='mt';
  }
  if(level==='mt'){
    const b = Number(_v(p,'Mb')), t = Number(_v(p,'Mt'));
    _set(p,'Mm', _opts(rrsc.models.filter(m=>m.active && b && m.brand_id===b && (!t || m.machine_type_id===t)), keep.mm));
    _setVal(p,'Mm', keep.mm||''); level='mm';
  }
  if(level==='pt' || level==='mm') _refreshDrawings(p, _v(p,'Dw'));
}
function _refreshDrawings(p, keepId){
  const mm = Number(_v(p,'Mm')), pt = Number(_v(p,'Pt'));
  const list = rrsc.drawings.filter(d => (d.active || d.id===Number(keepId))
      && (!mm || !d.machine_model_id || d.machine_model_id===mm)
      && (!pt || !d.product_type_id || d.product_type_id===pt));
  _set(p,'Dw', _opts(list, keepId, d => d.drawing_ref + (d.oem_part_no ? ' · '+d.oem_part_no : ''), list.length ? '— none —' : '— no drawing on file —'));
  _setVal(p,'Dw', list.some(d=>d.id===Number(keepId)) ? keepId : '');
  _drawingInfo(p);
}
function _drawingInfo(p){
  const d = _byId(rrsc.drawings, _v(p,'Dw')); const el = document.getElementById(p+'DwInfo');
  if(el) el.textContent = d ? ('OEM '+(d.oem_part_no||'—')+(d.weight_kg?' · '+d.weight_kg+' kg':'')) : '';
}
// Choosing a drawing sets product and machine to match it.
function rrscPickDrawing(p){
  const d = _byId(rrsc.drawings, _v(p,'Dw'));
  if(d){
    const t = _byId(rrsc.ptypes, d.product_type_id); const pr = t ? _byId(rrsc.products, t.product_id) : null;
    if(pr){ _setVal(p,'Pg', pr.product_group_id); rrscCascade(p,'pg',{pr:pr.id, pt:t.id}); }
    const m = _byId(rrsc.models, d.machine_model_id);
    if(m){ _setVal(p,'Mb', m.brand_id); rrscCascade(p,'mb',{mt:m.machine_type_id, mm:m.id}); }
    _refreshDrawings(p, d.id);
  }
  _drawingInfo(p);
}
function rrscFillWorkTypes(p, woType){
  const rules = rulesFor(woType); const def = defaultWorkType(woType);
  _set(p,'Wt', rules.map(r=>`<option value="${r.work_type}" ${r.work_type===def?'selected':''}>${esc(WORK_TYPE_LABEL[r.work_type]||r.work_type)}</option>`).join(''));
  rrscFillDest(p, woType);
}
function rrscFillDest(p, woType){
  woType = woType || (document.getElementById('nwType')||{}).value;
  const r = ruleOf(woType, _v(p,'Wt'));
  _set(p,'Pd', r ? r.destinations.map(d=>`<option value="${d}" ${d===r.default_dest?'selected':''}>${esc(DEST_LABEL[d]||d)}</option>`).join('') : '');
}

// Reads the section. Returns {ok:false} with a message when something is wrong.
function rrscReadSection(p, opts){
  opts = opts || {};
  const n = v => v==='' || v==null ? null : Number(v);
  const out = {
    workshop_id: n(_v(p,'Ws')),
    product_type_id: n(_v(p,'Pt')), machine_model_id: n(_v(p,'Mm')), drawing_id: n(_v(p,'Dw')),
    machine_sn: rrscNorm(_v(p,'Msn')), fleet_no: rrscNorm(_v(p,'Fleet')),
    work_scope: _v(p,'Sc') || 'WHOLE', prior_wo_id: null
  };
  const hrs = _v(p,'Hrs').trim();
  if(hrs!==''){ const h = Number(hrs); if(!isFinite(h) || h < 0) return {ok:false, msg:'Product hours must be zero or more.'}; out.product_hours = h; }
  else out.product_hours = null;
  const prior = _v(p,'Prior').trim();
  if(prior){
    const w = workOrders.find(x => (x.wo_number||'').toLowerCase() === prior.toLowerCase());
    if(!w) return {ok:false, msg:'Prior WO '+prior+' was not found.'};
    if(opts.selfId && w.id === opts.selfId) return {ok:false, msg:'A work order cannot be its own prior WO.'};
    out.prior_wo_id = w.id;
  }
  if(opts.newWo){
    out.work_type = _v(p,'Wt') || null;
    out.planned_destination = _v(p,'Pd') || null;
    if(!out.work_type || !out.planned_destination) return {ok:false, msg:'Choose the work type and planned destination.'};
  }
  if(!out.workshop_id) delete out.workshop_id;   // let the database default it
  return {ok:true, data:out};
}

/* --------------------------------------------- hooks for the New WO modal -- */
function rrscNewWoHTML(prefill){ return rrsc.ready ? rrscSectionHTML('nwR', {}, {newWo:true}) : ''; }
function rrscNewWoInit(backdrop){
  if(!rrsc.ready) return;
  const typeSel = backdrop.querySelector('#nwType');
  rrscInitSection('nwR', {}, typeSel.value);
  typeSel.addEventListener('change', () => rrscFillWorkTypes('nwR', typeSel.value));
}
// Adds identity fields to the create payload. Returns false to stop the create.
function rrscNewWoCollect(d, prefill){
  if(!rrsc.ready) return true;
  const r = rrscReadSection('nwR', {newWo:true});
  if(!r.ok){ toast(r.msg); return false; }
  d.rrsc = Object.assign(r.data, {
    product_sn: rrscNorm(d.serial_no),
    customer_description: prefill && prefill.description ? prefill.description : null });
  return true;
}

/* ------------------------------------------------ WO header + actions -- */
function rrscCanChangeDest(){ return hasRole('Admin','Workshop Manager','Operations Director','Sales/Estimating'); }
function rrscWoHeaderHTML(wo){
  if(!rrsc.ready || !wo.work_type) return '';
  const prior = wo.prior_wo_id ? workOrders.find(w=>w.id===wo.prior_wo_id) : null;
  const dw = _byId(rrsc.drawings, wo.drawing_id);
  const gaps = identityGaps(wo);
  const bits = [
    ptypeLabel(wo.product_type_id) || '<span class="muted">product type not set</span>',
    modelLabel(wo.machine_model_id) || '<span class="muted">machine model not set</span>',
    'OEM '+esc(wo.oem_part_no||wo.part_number||'—'),
    dw ? 'Drawing '+esc(dw.drawing_ref) : '',
    'Product S/N '+esc(wo.product_sn||'—'),
    wo.machine_sn ? 'Machine S/N '+esc(wo.machine_sn) : '',
    wo.fleet_no ? 'Fleet '+esc(wo.fleet_no) : '',
    wo.product_hours!=null ? esc(String(wo.product_hours))+' hrs' : '<span class="badge b-gold">hours missing</span>',
    prior ? `Prior WO <button class="link" onclick="openWo(${prior.id})">${esc(prior.wo_number)}</button>` : ''
  ].filter(Boolean);
  const acts = [
    canEditWO() && wo.wo_status!=='COMPLETED' ? `<button class="btn ghost sm" onclick="rrscIdentityModal(${wo.id})">Unit identity</button>` : '',
    rrscCanChangeDest() && wo.wo_status!=='COMPLETED' && (ruleOf(wo.wo_type, wo.work_type)||{destinations:[]}).destinations.length > 1
      ? `<button class="btn ghost sm" onclick="rrscDestModal(${wo.id})">Change destination</button>` : ''
  ].join(' ');
  return `<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;font-size:13px">
      ${rrscPill(wo)}
      <span class="small-text">Planned: <b>${esc(DEST_LABEL[wo.planned_destination]||'—')}</b></span>
      <span class="small-text">Owner: <b>${wo.owner==='AKALIKO'?'Akaliko':esc(wo.customer||'Customer')}</b></span>
      <span class="small-text">${esc(wsName(wo.workshop_id))} · billed by ${esc(beName(wo.billing_entity_id))}</span>
      ${acts}
    </div>
    <div class="small-text" style="margin-top:4px">${bits.join(' · ')}${gaps.length?` <span class="badge b-grey" title="Missing: ${esc(gaps.join(', '))}">ID incomplete</span>`:''}</div>`;
}

function rrscIdentityModal(woId){
  const wo = (currentWO && currentWO.wo && currentWO.wo.id===woId) ? currentWO.wo : workOrders.find(w=>w.id===woId);
  if(!wo) return toast('Work order not found.');
  if(!canEditWO()) return toast('You do not have permission to edit the unit identity.');
  const prior = wo.prior_wo_id ? workOrders.find(w=>w.id===wo.prior_wo_id) : null;
  const init = Object.assign({}, wo, {prior_wo_no: prior ? prior.wo_number : ''});
  const backdrop=document.createElement('div'); backdrop.className='modal-backdrop';
  backdrop.innerHTML=`<div class="modal wide"><h2>Unit identity — ${esc(wo.wo_number)}</h2>
    <p class="sub">Work type ${esc(WORK_TYPE_LABEL[wo.work_type]||wo.work_type)} · planned for ${esc(DEST_LABEL[wo.planned_destination]||'')}. These two are fixed; an Admin can correct them.</p>
    ${rrscSectionHTML('idR', init, {})}
    <div class="btn-row"><button class="btn" id="idSave">Save</button><button class="btn ghost" id="idCancel">Cancel</button></div></div>`;
  document.body.appendChild(backdrop);
  rrscInitSection('idR', init);
  backdrop.querySelector('#idCancel').onclick=()=>backdrop.remove();
  backdrop.querySelector('#idSave').onclick=async()=>{
    const r = rrscReadSection('idR', {selfId: wo.id});
    if(!r.ok) return toast(r.msg);
    await updateWoDb(wo.id, r.data); backdrop.remove(); toast('Unit identity saved.');
  };
}

function rrscDestModal(woId){
  const wo = (currentWO && currentWO.wo && currentWO.wo.id===woId) ? currentWO.wo : workOrders.find(w=>w.id===woId);
  if(!wo) return toast('Work order not found.');
  if(!rrscCanChangeDest()) return toast('Only the Workshop Manager, Operations Director or Sales can change the destination.');
  const r = ruleOf(wo.wo_type, wo.work_type); if(!r) return toast('No destination rule for this job type.');
  const backdrop=document.createElement('div'); backdrop.className='modal-backdrop';
  backdrop.innerHTML=`<div class="modal"><h2>Change destination — ${esc(wo.wo_number)}</h2>
    <p class="sub">Planned at opening: <b>${esc(DEST_LABEL[wo.planned_destination])}</b>. The planned destination stays on record; a different current destination shows as an exception.</p>
    <div class="field"><label>Current destination</label><select id="cdSel">${r.destinations.map(d=>`<option value="${d}" ${d===wo.current_destination?'selected':''}>${esc(DEST_LABEL[d]||d)}</option>`).join('')}</select></div>
    <div class="btn-row"><button class="btn" id="cdSave">Save</button><button class="btn ghost" id="cdCancel">Cancel</button></div></div>`;
  document.body.appendChild(backdrop);
  backdrop.querySelector('#cdCancel').onclick=()=>backdrop.remove();
  backdrop.querySelector('#cdSave').onclick=async()=>{
    const v = backdrop.querySelector('#cdSel').value;
    if(v === wo.current_destination){ backdrop.remove(); return; }
    await updateWoDb(wo.id, {current_destination:v}); backdrop.remove(); toast('Destination changed to '+(DEST_LABEL[v]||v)+'.');
  };
}

/* ------------------------------------------------------ register filters -- */
function rrscRegisterFiltersHTML(){
  if(!rrsc.ready) return '';
  return `<label class="small-text" style="display:flex;align-items:center;gap:4px;white-space:nowrap;width:auto;margin:0"><input type="checkbox" id="woFlagOnly" style="width:auto;margin:0" onchange="filterWoTable()"> Changed destination only</label>`;
}

/* ---------------------------------------------------------------- export -- */
const RRSC_EXPORT_HEADERS = ['Workshop','Work Type','Planned Dest.','Current Dest.','Owner','OEM Part No.','Drawing','Product Type','Machine Model','Product S/N','Machine S/N','Product Hours','Prior WO'];
function rrscExportCells(w){
  const prior = w.prior_wo_id ? workOrders.find(x=>x.id===w.prior_wo_id) : null;
  const dw = _byId(rrsc.drawings, w.drawing_id);
  return [wsName(w.workshop_id), WORK_TYPE_LABEL[w.work_type]||w.work_type||'', DEST_LABEL[w.planned_destination]||'',
          DEST_LABEL[w.current_destination]||'', w.owner==='AKALIKO'?'Akaliko':(w.owner?'Customer':''),
          w.oem_part_no||'', dw?dw.drawing_ref:'', ptypeLabel(w.product_type_id), modelLabel(w.machine_model_id),
          w.product_sn||'', w.machine_sn||'', w.product_hours, prior?prior.wo_number:''];
}

/* ============================================================ SETTINGS ==== */
function canManageIdentity(){ return hasRole('Admin','Workshop Manager','Assistant Workshop Manager'); }

async function rrscReload(){ await loadRrscMasters(); render(); }

// Find a row matching `match` in table, or create it. Returns the id.
async function rrscEnsure(table, cache, match, extra){
  const same = x => Object.keys(match).every(k => String(x[k]).toLowerCase() === String(match[k]).toLowerCase());
  const hit = cache.find(same); if(hit) return hit.id;
  const ins = await sb.from(table).insert(Object.assign({}, match, extra||{})).select().single();
  if(ins.error){
    const again = await sb.from(table).select('*');
    const h2 = (again.data||[]).find(same); if(h2){ cache.push(h2); return h2.id; }
    throw new Error(table+': '+ins.error.message);
  }
  cache.push(ins.data); return ins.data.id;
}
async function rrscEnsureProductType(group, product, type){
  const g = await rrscEnsure('product_groups', rrsc.groups, {name:group});
  const p = await rrscEnsure('products', rrsc.products, {product_group_id:g, name:product});
  return rrscEnsure('product_types', rrsc.ptypes, {product_id:p, name:type});
}
async function rrscEnsureModel(brand, mtype, model){
  const b = await rrscEnsure('machine_brands', rrsc.brands, {name:brand});
  const t = await rrscEnsure('machine_types', rrsc.mtypes, {name:mtype});
  return rrscEnsure('machine_models', rrsc.models, {brand_id:b, machine_type_id:t, name:model});
}

function renderIdentityTab(){
  if(!rrsc.ready) return `<div class="card"><div class="empty">Unit identity needs migrations 54 to 58. Run them in the Neon SQL Editor, then refresh.</div></div>`;
  const can = canManageIdentity();
  const tog = (table, x) => can ? `<input type="checkbox" ${x.active?'checked':''} onchange="rrscToggleActive('${table}',${x.id},this.checked)">` : (x.active?'Yes':'No');
  const ptRows = rrsc.ptypes.map(t => `<tr><td>${esc(ptypeLabel(t.id))}</td><td style="text-align:center">${tog('product_types',t)}</td></tr>`).join('');
  const mmRows = rrsc.models.map(m => `<tr><td>${esc(modelLabel(m.id))}</td><td style="text-align:center">${tog('machine_models',m)}</td></tr>`).join('');
  const dwRows = rrsc.drawings.map(d => `<tr>
      <td><b>${esc(d.drawing_ref)}</b></td><td>${esc(d.oem_part_no||'—')}</td><td>${esc(modelLabel(d.machine_model_id)||'—')}</td>
      <td>${esc(ptypeLabel(d.product_type_id)||'—')}</td><td style="text-align:right">${d.weight_kg!=null?esc(String(d.weight_kg)):'—'}</td>
      <td class="small-text">${esc((d.component_kinds||[]).join(', '))}</td><td style="text-align:center">${tog('drawings',d)}</td></tr>`).join('');
  const dl = (id, list) => `<datalist id="${id}">${list.map(x=>`<option value="${esc(x)}">`).join('')}</datalist>`;
  return `
  <div class="card"><div class="card-title">Drawings <span class="small-text">— ${rrsc.drawings.length} on file; a drawing ties the OEM part no to a machine model and product type</span></div>
    <div class="btn-row" style="margin-bottom:8px">
      <button class="btn ghost sm" onclick="downloadDrawingTemplate()">Upload template</button>
      ${can?`<label class="btn ghost sm" style="cursor:pointer;margin:0">Import Excel<input type="file" accept=".xlsx" style="display:none" onchange="importDrawings(this)"></label>`:''}
      <button class="btn ghost sm" onclick="exportDrawingsToExcel()">Export to Excel</button>
    </div>
    <div class="table-wrap" style="max-height:360px"><table><thead><tr><th>Drawing ref</th><th>OEM part no</th><th>Machine model</th><th>Product type</th><th>Weight kg</th><th>Components</th><th>Active</th></tr></thead>
      <tbody>${dwRows||'<tr><td colspan="7" class="note">No drawings yet. Import them from the drawing database with the template.</td></tr>'}</tbody></table></div>
    ${can?`<div class="inline-fields" style="margin-top:10px;flex-wrap:wrap">
      <div class="field"><label>Drawing ref *</label><input id="ndRef" placeholder="AKC-015-2"></div>
      <div class="field"><label>OEM part no</label><input id="ndPart"></div>
      <div class="field"><label>Machine model</label><select id="ndModel">${_opts(rrsc.models.filter(m=>m.active), null, m=>modelLabel(m.id))}</select></div>
      <div class="field"><label>Product type</label><select id="ndType">${_opts(rrsc.ptypes.filter(t=>t.active), null, t=>ptypeLabel(t.id))}</select></div>
      <div class="field" style="width:100px"><label>Weight kg</label><input id="ndKg" type="number" min="0" step="0.01"></div>
      <button class="btn sm" onclick="submitAddDrawing()">+ Add</button></div>`:''}
  </div>
  <div class="grid grid-2">
    <div class="card"><div class="card-title">Product types</div>
      <div class="table-wrap" style="max-height:300px"><table><thead><tr><th>Group › Product › Type</th><th>Active</th></tr></thead><tbody>${ptRows}</tbody></table></div>
      ${can?`<div class="inline-fields" style="margin-top:10px;flex-wrap:wrap">
        <div class="field"><label>Group</label><input id="npGroup" list="dlGroups"></div>
        <div class="field"><label>Product</label><input id="npProduct" list="dlProducts"></div>
        <div class="field"><label>Type</label><input id="npType"></div>
        <button class="btn sm" onclick="submitAddProductType()">+ Add</button></div>
        ${dl('dlGroups', rrsc.groups.map(g=>g.name))}${dl('dlProducts', [...new Set(rrsc.products.map(p=>p.name))])}`:''}
    </div>
    <div class="card"><div class="card-title">Machine models</div>
      <div class="table-wrap" style="max-height:300px"><table><thead><tr><th>Brand · Model (Type)</th><th>Active</th></tr></thead><tbody>${mmRows||'<tr><td colspan="2" class="note">No models yet.</td></tr>'}</tbody></table></div>
      ${can?`<div class="inline-fields" style="margin-top:10px;flex-wrap:wrap">
        <div class="field"><label>Brand</label><input id="nmBrand" list="dlBrands"></div>
        <div class="field"><label>Machine type</label><input id="nmType" list="dlMTypes"></div>
        <div class="field"><label>Model</label><input id="nmModel" placeholder="6050 FS"></div>
        <button class="btn sm" onclick="submitAddModel()">+ Add</button></div>
        ${dl('dlBrands', rrsc.brands.map(b=>b.name))}${dl('dlMTypes', rrsc.mtypes.map(t=>t.name))}`:''}
    </div>
  </div>`;
}

async function rrscToggleActive(table, id, on){
  if(!canManageIdentity()) return toast('Not permitted.');
  const {error} = await sb.from(table).update({active:!!on}).eq('id', id);
  if(error) return toast('Could not save: '+error.message);
  await rrscReload();
}
async function submitAddProductType(){
  const g=_v('','npGroup').trim(), p=_v('','npProduct').trim(), t=_v('','npType').trim();
  if(!g || !p || !t) return toast('Enter group, product and type.');
  try{ await rrscEnsureProductType(g, p, t); await rrscReload(); toast('Product type added.'); }
  catch(e){ toast('Could not add: '+e.message); }
}
async function submitAddModel(){
  const b=_v('','nmBrand').trim(), t=_v('','nmType').trim(), m=_v('','nmModel').trim();
  if(!b || !t || !m) return toast('Enter brand, machine type and model.');
  try{ await rrscEnsureModel(b, t, m); await rrscReload(); toast('Machine model added.'); }
  catch(e){ toast('Could not add: '+e.message); }
}
async function submitAddDrawing(){
  const ref = rrscNorm(_v('','ndRef')); if(!ref) return toast('Drawing ref is required.');
  if(rrsc.drawings.some(d => d.drawing_ref === ref)) return toast('Drawing '+ref+' already exists.');
  const kg = _v('','ndKg').trim();
  if(kg!=='' && !(Number(kg) > 0)) return toast('Weight must be more than zero.');
  const row = { drawing_ref:ref, oem_part_no:rrscNorm(_v('','ndPart')),
    machine_model_id: Number(_v('','ndModel'))||null, product_type_id: Number(_v('','ndType'))||null,
    weight_kg: kg==='' ? null : Number(kg) };
  const {error} = await sb.from('drawings').insert(row);
  if(error) return toast('Could not add: '+error.message);
  await rrscReload(); toast('Drawing '+ref+' added.');
}

const DRAWING_COLS = ['Drawing Ref','OEM Part No','Machine Brand','Machine Type','Machine Model','Product Group','Product','Product Type','Weight kg','Components','Description'];
async function downloadDrawingTemplate(){
  const wb=new ExcelJS.Workbook(); const ws=wb.addWorksheet('Drawings');
  styleHeaderRow(ws.addRow(DRAWING_COLS));
  ws.addRow(['AKC-000-0','000-0000','Caterpillar','Excavator','Model','Hydraulic','Cylinder','Stick','','ROD,BARREL,PISTON,GLAND','Example row: replace or delete']);
  setColumnWidths(ws,18); borderAllUsed(ws);
  await downloadWorkbook(wb, 'Drawing_Upload_Template.xlsx');
}
async function exportDrawingsToExcel(){
  const wb=new ExcelJS.Workbook(); const ws=wb.addWorksheet('Drawings');
  styleHeaderRow(ws.addRow(DRAWING_COLS.concat(['Active'])));
  rrsc.drawings.forEach(d=>{
    const m=_byId(rrsc.models,d.machine_model_id), b=m?_byId(rrsc.brands,m.brand_id):null, mt=m?_byId(rrsc.mtypes,m.machine_type_id):null;
    const t=_byId(rrsc.ptypes,d.product_type_id), p=t?_byId(rrsc.products,t.product_id):null, g=p?_byId(rrsc.groups,p.product_group_id):null;
    ws.addRow([d.drawing_ref,d.oem_part_no||'',b?b.name:'',mt?mt.name:'',m?m.name:'',g?g.name:'',p?p.name:'',t?t.name:'',d.weight_kg,(d.component_kinds||[]).join(','),d.description||'',d.active?'Yes':'No']);
  });
  setColumnWidths(ws,18); borderAllUsed(ws);
  await downloadWorkbook(wb, 'Drawings.xlsx');
}

// Import: one row per drawing. Missing brands, types, models and product types
// are created. An existing drawing ref is updated, never duplicated.
async function importDrawings(inputEl){
  if(!canManageIdentity()) return toast('Not permitted to import drawings.');
  const f = inputEl && inputEl.files && inputEl.files[0]; if(!f) return;
  const errors=[]; let ins=0, upd=0;
  try{
    const wb=new ExcelJS.Workbook(); await wb.xlsx.load(await f.arrayBuffer());
    const ws=wb.worksheets[0]; if(!ws){ toast('No sheet found.'); return; }
    const rows=[]; ws.eachRow((r,i)=>rows.push({i, v:r.values.slice(1).map(c=>(c&&c.text!=null)?c.text:(c&&c.result!=null)?c.result:(c!=null?c:''))}));
    const hi = rows.findIndex(r => r.v.some(c => String(c).toLowerCase().includes('drawing')));
    if(hi<0){ toast('Could not find a Drawing Ref column. Use the template.'); return; }
    const head = rows[hi].v.map(c=>String(c||'').toLowerCase().trim());
    const col = k => head.findIndex(h => h === k.toLowerCase());
    const ci = {}; DRAWING_COLS.forEach(c => ci[c] = col(c));
    const seen = new Set();
    for(const r of rows.slice(hi+1)){
      const g = c => ci[c]>=0 ? String(r.v[ci[c]]==null?'':r.v[ci[c]]).trim() : '';
      const ref = rrscNorm(g('Drawing Ref')); if(!ref) continue;
      if(ref==='AKC-000-0') continue;   // template example
      if(seen.has(ref)){ errors.push('Row '+r.i+': '+ref+' appears twice in the file.'); continue; }
      seen.add(ref);
      try{
        let model=null, ptype=null;
        if(g('Machine Model')){
          if(!g('Machine Brand') || !g('Machine Type')) throw new Error('machine model needs brand and type');
          model = await rrscEnsureModel(g('Machine Brand'), g('Machine Type'), g('Machine Model'));
        }
        if(g('Product Type')){
          if(!g('Product Group') || !g('Product')) throw new Error('product type needs group and product');
          ptype = await rrscEnsureProductType(g('Product Group'), g('Product'), g('Product Type'));
        }
        const kgTxt = g('Weight kg'); let kg = null;
        if(kgTxt!==''){ kg = Number(kgTxt.replace(/,/g,'')); if(!(kg>0)) throw new Error('weight must be a number above zero'); }
        let kinds = g('Components') ? g('Components').toUpperCase().split(/[,;\s]+/).filter(Boolean) : null;
        if(kinds && kinds.some(k => !['ROD','BARREL','PISTON','GLAND','BOLTS','OTHER'].includes(k))) throw new Error('components must be ROD, BARREL, PISTON, GLAND, BOLTS or OTHER');
        const rec = { drawing_ref:ref, oem_part_no:rrscNorm(g('OEM Part No')), machine_model_id:model, product_type_id:ptype,
                      weight_kg:kg, description:g('Description')||null };
        if(kinds) rec.component_kinds = kinds;
        const ex = rrsc.drawings.find(d => d.drawing_ref === ref);
        const res = ex ? await sb.from('drawings').update(rec).eq('id', ex.id) : await sb.from('drawings').insert(rec);
        if(res.error) throw new Error(res.error.message);
        ex ? upd++ : ins++;
      }catch(e){ errors.push('Row '+r.i+' ('+ref+'): '+e.message); }
    }
  }catch(e){ errors.push('File: '+e.message); }
  if(inputEl) inputEl.value='';
  await rrscReload();
  toast('Drawings: '+ins+' added, '+upd+' updated'+(errors.length?', '+errors.length+' rejected':'')+'.');
  if(errors.length){
    const b=document.createElement('div'); b.className='modal-backdrop';
    b.innerHTML=`<div class="modal wide"><h2>Rows not imported (${errors.length})</h2>
      <div class="table-wrap" style="max-height:360px"><table><tbody>${errors.map(e=>`<tr><td>${esc(e)}</td></tr>`).join('')}</tbody></table></div>
      <div class="btn-row"><button class="btn" onclick="this.closest('.modal-backdrop').remove()">Close</button></div></div>`;
    document.body.appendChild(b);
  }
}

/* ------------------------------------------------------ Workshops tab -- */
function renderWorkshopsTab(){
  if(!rrsc.ready) return `<div class="card"><div class="empty">Workshops need migration 54. Run it in the Neon SQL Editor, then refresh.</div></div>`;
  const rows = rrsc.workshops.map(w=>`<tr>
    <td><b>${esc(w.code)}</b></td>
    <td><input type="text" value="${esc(w.name)}" onchange="rrscUpdate('workshops',${w.id},{name:this.value})"></td>
    <td>${esc(w.wo_prefix)}</td>
    <td><select onchange="rrscUpdate('workshops',${w.id},{billing_entity_id:Number(this.value)})">${_opts(rrsc.entities, w.billing_entity_id, e=>e.legal_name, false)}</select></td>
    <td style="text-align:center"><input type="checkbox" ${w.active?'checked':''} onchange="rrscUpdate('workshops',${w.id},{active:this.checked})"></td></tr>`).join('');
  const beRows = rrsc.entities.map(e=>`<tr><td><b>${esc(e.code)}</b></td>
    <td><input type="text" value="${esc(e.legal_name)}" onchange="rrscUpdate('billing_entities',${e.id},{legal_name:this.value})"></td>
    <td><input type="text" value="${esc(e.netsuite_subsidiary_id||'')}" onchange="rrscUpdate('billing_entities',${e.id},{netsuite_subsidiary_id:this.value||null})"></td></tr>`).join('');
  return `<div class="card"><div class="card-title">Workshops <span class="small-text">— the physical shop floors; each bills through one company</span></div>
    <div class="table-wrap"><table><thead><tr><th>Code</th><th>Name</th><th>WO prefix</th><th>Billing entity</th><th>Active</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="note" style="margin-top:8px">A work order can only be opened in an active workshop. With one active workshop it is chosen automatically.</div></div>
  <div class="card"><div class="card-title">Billing entities <span class="small-text">— the legal companies that invoice</span></div>
    <div class="table-wrap"><table><thead><tr><th>Code</th><th>Legal name</th><th>NetSuite subsidiary ID</th></tr></thead><tbody>${beRows}</tbody></table></div></div>`;
}
async function rrscUpdate(table, id, patch){
  if(!hasRole('Admin')) return toast('Admin only.');
  const {error} = await sb.from(table).update(patch).eq('id', id);
  if(error){ toast('Could not save: '+error.message); }
  await rrscReload();
}
