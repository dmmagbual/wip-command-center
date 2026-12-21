/* ===================== Akaliko WIP Command Center — real app ===================== */
/* Talks to the real Supabase project set up in login.html. Roles come from the       */
/* `profiles` table (auth.uid() -> role). RLS on every table is currently wide open   */
/* to any authenticated user (see sql/04's security note) — this file enforces who    */
/* can do what in the UI; hardening RLS per role is the natural next step.            */

let sb = null;
let authUser = null;
let profile = null;      // {id, email, full_name, role, is_active}
let profiles = [];       // all users (Admin management)
let previewRole = null;  // Admin-only UI preview of another role, does not change real perms
let settings = {};       // app_settings key -> value
let labourItems = [];

let inventory = [];
let workOrders = [];
let wmiByWo = {};   // work_order_id -> {count,total} imported materials issued
let jobCards = [];
let crfs = [];
let customers = [];
let suppliers = [];
let dats = [];
let dars = [];
let currentWO = null;    // { wo, findings, labourLines, flatFees, partsLines, approvals, revisions, documents, actualsLabour, actualsParts }

const state = { workshopId:null, view:'dashboard', woId:null, tab:'overview', registerFilter:'INPROGRESS', repairStage:'Receiving', settingsTab:'company', invTab:'items', navOpen:{reports:false, help:false}, qaOpen:false, invItemFilter:'', invWoFilter:'', invFrom:'', invTo:'', grnSearch:'', mivSearch:'' };
let invTxns = [];        // inventory movement ledger (loaded when Inventory opens)
let costCentres = [];    // non-WO issue reasons
let invIssuePrefillWo = null;  // WO id to prefill the Issue form when jumping from a WO
let grns = [];                 // recent Goods Receiving Notices
let grnLines = [{item_id:'',qty:'',uom:'',unit_cost:''}];  // working GRN line grid
let awaitingJos = [];          // Job Order Records still awaiting a Work Order
let mivs = [];                 // recent Material Issue Vouchers
let mivLines = [{item_id:'',qty:'',uom:''}];               // working MIV line grid

/* Units of measure — grouped, covering metric, imperial and packaging units. */
const UOM_GROUPS = [
  ['Count / packaging', ['pc','ea','set','pair','dozen','gross','pack','box','carton','case','bag','sack','drum','pail','bucket','tin','can','bottle','tube','cartridge','roll','reel','coil','spool','bundle','kit','sheet','length','pallet','crate','skid','unit']],
  ['Mass / weight',     ['mg','g','kg','t','ct','oz','lb','cwt','ton','long ton']],
  ['Length',            ['mm','cm','dm','m','km','in','ft','yd','mi','nmi']],
  ['Area',              ['mm2','cm2','m2','km2','in2','ft2','yd2','acre','ha']],
  ['Volume / capacity', ['ml','cl','l','kl','cm3','m3','mm3','fl oz','pt','qt','gal (US)','gal (UK)','in3','ft3','yd3','bbl']],
  ['Time / service',    ['sec','min','hr','day','week','month','year','shift','service','job','lot']],
  ['Energy / other',    ['kWh','Wh','W','kW','A','V','psi','bar','kPa','MPa','rpm','%']]
];
function uomOptions(sel){
  return UOM_GROUPS.map(([g,list])=>`<optgroup label="${esc(g)}">${list.map(u=>`<option value="${esc(u)}" ${String(sel||'').toLowerCase()===u.toLowerCase()?'selected':''}>${esc(u)}</option>`).join('')}</optgroup>`).join('');
}

const ROLES = ['Admin','Operations Director','Workshop Manager','Assistant Workshop Manager','Warehouse Manager','Workshop Assistant','Purchasing Officer','Storeman/Receiving','Quality & Inspection','Production Technician','Sales/Estimating','Accounting','Warehouse - Dispatch','Viewer'];
const QUOTE_STATUS_LABEL = { Draft:'Draft', PendingODApproval:'Pending OD Approval', Approved:'Approved', Rejected:'Rejected — sent back to WM' };

/* ---------------------- Utilities ---------------------- */
function uid(){ return Math.random().toString(36).slice(2,10); }
function todayISO(){ return new Date().toISOString().slice(0,10); }
function nowISO(){ return new Date().toISOString(); }
function mmyy(){ const d=new Date(); return String(d.getMonth()+1).padStart(2,'0')+String(d.getFullYear()).slice(-2); }
function fmtDate(iso){ if(!iso) return '—'; const d=new Date(iso); if(isNaN(d)) return iso; return d.toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}); }
function fmtDateTime(iso){ if(!iso) return '—'; const d=new Date(iso); if(isNaN(d)) return iso; return d.toLocaleString('en-GB',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}); }
function fmtMoney(n, cur){ n=Number(n)||0; return (cur||'PGK')+' '+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}); }
/* ===================== Lazy-loaded Excel form templates =====================
   These are large base64 blobs (~800KB in total) that are only needed when
   someone actually prints a form. Loading them on demand keeps the app usable
   on a slow mobile connection.                                              */
const TEMPLATE_FILES = {
  DAR_TEMPLATE_B64:'dar-template.js', DAT_TEMPLATE_B64:'dat-template.js',
  CW_TEMPLATE_B64:'cw-template.js',   CRF_TEMPLATE_B64:'crf-template.js',
  MATERIALS_ISSUED_B64:'materials-issued-template.js', GRN_B64:'grn-template.js',
  MIV_B64:'miv-template.js', ITEM_HISTORY_B64:'item-history-template.js',
  STAGE_FORMS:'stage-forms.js', DAR_ASSETS:'dar-assets.js',
  PACKING_SLIP_B64:'packing-dispatch-templates.js', DELIVERY_DOCKET_B64:'packing-dispatch-templates.js'
};
const _scriptOnce = {};
function loadScriptOnce(src){
  if(_scriptOnce[src]) return _scriptOnce[src];
  _scriptOnce[src] = new Promise((resolve,reject)=>{
    const s=document.createElement('script');
    s.src = src + (window.APP_VERSION? ('?v='+window.APP_VERSION) : '');
    s.onload=()=>resolve(true);
    s.onerror=()=>{ delete _scriptOnce[src]; reject(new Error('could not download '+src)); };
    document.head.appendChild(s);
  });
  return _scriptOnce[src];
}
// Returns true once window[globalName] is available.
async function ensureTemplate(globalName){
  if(window[globalName]) return true;
  const file=TEMPLATE_FILES[globalName];
  if(!file){ toast('Unknown form template: '+globalName); return false; }
  try{
    toast('Preparing the form…');
    await loadScriptOnce(file);
    if(!window[globalName]){ toast('Form template did not load — please refresh.'); return false; }
    return true;
  }catch(e){ toast('Could not load the form ('+e.message+'). Check your connection.'); return false; }
}

// Money inputs are shown formatted (1,000.00), so every parse must strip the
// separators first — parseFloat("1,000") would otherwise return 1.
function num(v){ if(typeof v==='string') v=v.replace(/,/g,'').trim(); const n=parseFloat(v); return isNaN(n)?0:n; }
// Plain 2-decimal number for input boxes (no currency prefix).
function fmtNum(v){ return (Number(v)||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}); }
// Editing shows the raw number; leaving the field re-formats it.
function moneyFocus(el){ const v=num(el.value); el.value = v? String(v) : ''; el.select&&el.select(); }
function moneyBlur(el){ el.value = fmtNum(num(el.value)); }
// Attributes for any money field — use with value="${fmtNum(x)}"
const MONEY_IN = 'type="text" inputmode="decimal" onfocus="moneyFocus(this)" onblur="moneyBlur(this)" style="text-align:right"';
function round2(v){ return Math.round((num(v)+Number.EPSILON)*100)/100; }
function esc(s){ return (s==null?'':String(s)).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function daysBetween(a,b){ if(!a||!b) return null; return Math.floor((new Date(b)-new Date(a))/86400000); }

/* ---------------------- Toast / modals ---------------------- */
function toast(msg){
  const t=document.getElementById('toast'); t.textContent=msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t=setTimeout(()=>t.classList.remove('show'),2800);
}
function promptModal({title,label,required=false,placeholder='',textarea=true}){
  return new Promise(resolve=>{
    const backdrop=document.createElement('div'); backdrop.className='modal-backdrop';
    backdrop.innerHTML=`<div class="modal"><h2>${esc(title)}</h2>
      <div class="field"><label>${esc(label)}${required?' *':' (optional)'}</label>
      ${textarea?`<textarea id="pmInput" placeholder="${esc(placeholder)}"></textarea>`:`<input id="pmInput" type="text" placeholder="${esc(placeholder)}">`}</div>
      <div class="btn-row"><button class="btn" id="pmOk">Confirm</button><button class="btn ghost" id="pmCancel">Cancel</button></div></div>`;
    document.body.appendChild(backdrop);
    backdrop.querySelector('#pmInput').focus();
    backdrop.querySelector('#pmCancel').onclick=()=>{backdrop.remove();resolve(null);};
    backdrop.querySelector('#pmOk').onclick=()=>{
      const v=backdrop.querySelector('#pmInput').value.trim();
      if(required && !v){ toast('A reason is required.'); return; }
      backdrop.remove(); resolve(v);
    };
  });
}
function confirmModal(msg){
  return new Promise(resolve=>{
    const backdrop=document.createElement('div'); backdrop.className='modal-backdrop';
    backdrop.innerHTML=`<div class="modal"><h2>Please confirm</h2><p>${esc(msg)}</p>
      <div class="btn-row"><button class="btn success" id="cmOk">Yes, proceed</button><button class="btn ghost" id="cmCancel">Cancel</button></div></div>`;
    document.body.appendChild(backdrop);
    backdrop.querySelector('#cmCancel').onclick=()=>{backdrop.remove();resolve(false);};
    backdrop.querySelector('#cmOk').onclick=()=>{backdrop.remove();resolve(true);};
  });
}
function changePassword(){
  const backdrop=document.createElement('div'); backdrop.className='modal-backdrop';
  backdrop.innerHTML=`<div class="modal"><h2>Change password</h2>
    <p class="sub">Signed in as ${esc((profile&&(profile.full_name||profile.email))||'')}</p>
    <div class="field"><label>New password *</label><input id="cpNew" type="password" placeholder="At least 8 characters"></div>
    <div class="field"><label>Confirm new password *</label><input id="cpNew2" type="password" placeholder="Re-type it"></div>
    <div id="cpErr" class="err" style="display:none"></div>
    <div class="btn-row"><button class="btn success" id="cpOk">Update password</button><button class="btn ghost" id="cpCancel">Cancel</button></div></div>`;
  document.body.appendChild(backdrop);
  const err=backdrop.querySelector('#cpErr');
  const showErr=m=>{ err.textContent=m; err.style.display='block'; };
  backdrop.querySelector('#cpNew').focus();
  backdrop.querySelector('#cpCancel').onclick=()=>backdrop.remove();
  backdrop.querySelector('#cpOk').onclick=async ()=>{
    const a=backdrop.querySelector('#cpNew').value, b=backdrop.querySelector('#cpNew2').value;
    if(a.length<8) return showErr('Password must be at least 8 characters.');
    if(a!==b) return showErr('The two passwords do not match.');
    const btn=backdrop.querySelector('#cpOk'); btn.disabled=true; btn.textContent='Updating…';
    const {error}=await sb.auth.updateUser({password:a});
    if(error){ btn.disabled=false; btn.textContent='Update password'; return showErr(error.message); }
    backdrop.remove(); toast('Password updated. Use it next time you sign in.');
  };
}
/* ===================== Files: Neon Object Storage ===========================
   Files live in the private 'wo-files' bucket; the database row keeps only a
   short path. The browser never holds storage keys: /api/files (a Netlify
   function) checks the signed-in user is active, then returns short-lived
   upload/download links. Older records may still hold base64 in data_url.   */
const FILE_BUCKET='wo-files';
async function _filesApi(body){
  const {data}=await sb.auth.getSession();
  const token=data && data.session && data.session.access_token;
  if(!token) throw new Error('Not signed in');
  const r=await fetch('/api/files',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body)});
  let j={}; try{ j=await r.json(); }catch(e){}
  if(!r.ok) throw new Error(j.error||('File service error '+r.status));
  return j;
}
async function uploadFile(file, pathPrefix){
  const safe=(file.name||'file').replace(/[^\w.\-]+/g,'_').slice(-80);
  const path=`${pathPrefix}/${Date.now()}-${Math.random().toString(36).slice(2,8)}-${safe}`;
  try{
    const {url,headers}=await _filesApi({op:'upload', path, contentType:file.type||'application/octet-stream', size:file.size});
    const put=await fetch(url,{method:'PUT',headers:headers||{},body:file});
    if(!put.ok) throw new Error('storage returned '+put.status);
    return path;
  }catch(e){ toast('Upload failed: '+e.message); return null; }
}
// Blobs (e.g. a resized DAR photo) rather than a File from an <input>
async function uploadBlob(blob, pathPrefix, name){
  const f=new File([blob], name||'image.jpg', {type:blob.type||'image/jpeg'});
  return uploadFile(f, pathPrefix);
}
// One round-trip for a whole gallery instead of one per image
async function signedUrlMap(paths, secs=3600){
  const list=[...new Set((paths||[]).filter(Boolean))];
  if(!list.length) return {};
  try{ const {urls}=await _filesApi({op:'download', paths:list, expiresIn:secs}); return urls||{}; }
  catch(e){ console.error('[storage]', e); return {}; }
}
async function signedUrl(path, secs=3600){
  if(!path) return null;
  const m=await signedUrlMap([path], secs);
  return m[path]||null;
}
// Works for both new (storage_path) and legacy (data_url) records
async function fileUrlFor(row){
  if(!row) return null;
  if(row.storage_path) return await signedUrl(row.storage_path);
  return row.data_url || null;
}

// Resolve photo rows (new storage_path or legacy data_url) to displayable URLs
// in ONE round-trip, setting row._url on each.
async function attachPhotoUrls(rows){
  const list=rows||[];
  const map=await signedUrlMap(list.map(r=>r.storage_path));
  list.forEach(r=>{ r._url = r.storage_path ? (map[r.storage_path]||null) : (r.data_url||null); });
  return list;
}
// For Excel embedding we need raw base64, whatever the storage method.
async function photoBase64(row){
  try{
    if(row.storage_path){
      const u=await signedUrl(row.storage_path, 300);
      if(!u) return null;
      const resp=await fetch(u); if(!resp.ok) return null;
      const buf=await resp.arrayBuffer(); let bin='';
      const bytes=new Uint8Array(buf);
      for(let i=0;i<bytes.length;i++) bin+=String.fromCharCode(bytes[i]);
      const ext=(row.storage_path.split('.').pop()||'jpg').toLowerCase();
      return {b64:btoa(bin), ext:(ext==='jpeg'?'jpg':ext)};
    }
    const m=(row.data_url||'').match(/^data:image\/(\w+);base64,(.*)$/);
    if(!m) return null;
    return {b64:m[2], ext:(m[1]==='jpeg')?'jpg':m[1]};
  }catch(e){ return null; }
}
async function dataUrlToBlob(dataUrl){ const r=await fetch(dataUrl); return await r.blob(); }

async function downloadDocument(docId){
  toast('Fetching file…');
  const {data,error}=await sb.from('documents').select('file_name,data_url,storage_path').eq('id',docId).maybeSingle();
  if(error||!data){ toast('Could not fetch the file'+(error?': '+error.message:'.')); return; }
  const url=await fileUrlFor(data);
  if(!url){ toast('That file is missing.'); return; }
  const a=document.createElement('a'); a.href=url; a.download=data.file_name||('document-'+docId);
  a.target='_blank'; document.body.appendChild(a); a.click(); a.remove();
}
function fileToDataURL(file){
  return new Promise((resolve,reject)=>{ const r=new FileReader(); r.onload=()=>resolve(r.result); r.onerror=reject; r.readAsDataURL(file); });
}

/* ---- Safety net: never let a database write fail silently ----------------
   Roughly two thirds of the app's writes did not check .error, so an RLS
   refusal or a dropped connection looked like a successful save. This patches
   the client itself, so every insert/update/upsert/delete reports failure
   no matter which call site made it.                                       */
function installDbErrorReporter(client){
  const origFrom = client.from.bind(client);
  client.from = (table)=>{
    const qb = origFrom(table);
    ['insert','update','upsert','delete'].forEach(op=>{
      const orig = (typeof qb[op]==='function') ? qb[op].bind(qb) : null;
      if(!orig) return;
      qb[op] = (...args)=>{
        const b = orig(...args);
        if(b && typeof b.then==='function' && !b.__errWrapped){
          b.__errWrapped = true;
          const origThen = b.then.bind(b);
          b.then = (onOk,onErr)=> origThen(r=>{
            if(r && r.error){
              console.error('[db]', table, op, r.error);
              toast('Could not save ('+table+'): '+r.error.message);
            }
            return onOk ? onOk(r) : r;
          }, onErr);
        }
        return b;
      };
    });
    return qb;
  };
  return client;
}

/* ---- Connectivity: warn before someone types work that cannot save ---- */
function installConnectivityWatch(){
  const el=document.createElement('div'); el.id='netBanner';
  el.style.cssText='position:fixed;top:0;left:0;right:0;z-index:9999;background:#a3271b;color:#fff;'+
    'padding:7px 12px;text-align:center;font-weight:700;font-size:13px;display:none';
  el.textContent='No internet connection — anything you enter now will NOT be saved.';
  document.body.appendChild(el);
  const upd=()=>{ el.style.display = navigator.onLine ? 'none' : 'block'; };
  window.addEventListener('online', ()=>{ upd(); toast('Back online.'); });
  window.addEventListener('offline', upd);
  upd();
}

/* ---- Deactivated users were only caught at login; re-check as they work ---- */
let _lastActiveCheck = 0;
async function verifyStillActive(){
  const now = Date.now();
  if(now - _lastActiveCheck < 120000) return true;   // at most once every 2 minutes
  _lastActiveCheck = now;
  try{
    const {data} = await sb.from('profiles').select('is_active,roles,role').eq('id', authUser.id).maybeSingle();
    if(data){
      if(data.is_active === false){
        toast('Your account has been deactivated. Signing out…');
        setTimeout(async()=>{ await sb.auth.signOut(); location.reload(); }, 1600);
        return false;
      }
      profile.roles = data.roles; profile.role = data.role;   // pick up role changes live
    }
  }catch(e){ /* offline or transient — the banner already tells them */ }
  return true;
}

/* ---------------------- Boot ---------------------- */
async function boot(_sb, user){
  sb = installDbErrorReporter(_sb); authUser = user;
  try{
    installConnectivityWatch();
    await ensureProfile();
    if(profile && profile.is_active===false){ toast('Your account is not active yet. Ask the Admin to approve it under Users.'); setTimeout(async()=>{ await sb.auth.signOut(); location.reload(); }, 1800); return; }
    await Promise.all([loadSettings(), loadLabourItems(), loadInventory(), loadCustomers(), loadSuppliers(), loadProfiles(), loadWmiSummary(), loadDarMeasItems(), loadRrscMasters()]);
    document.getElementById('who').textContent = (profile.full_name||profile.email) + ' — ' + (_roleSet().join(', ')||profile.role);
    setupPreviewRoleSelect();
    await goView('dashboard');
  }catch(e){
    console.error(e);
    toast('Startup error — see console. '+e.message);
  }
}
async function ensureProfile(){
  let { data } = await sb.from('profiles').select('*').eq('id', authUser.id).maybeSingle();
  if(!data){
    const { count } = await sb.from('profiles').select('id', {count:'exact', head:true});
    const role = (!count) ? 'Admin' : 'Workshop Assistant';
    const ins = await sb.from('profiles').insert({ id:authUser.id, email:authUser.email, full_name: authUser.email.split('@')[0], role, roles:[role] }).select().single();
    if(ins.error){ toast('Could not create profile: '+ins.error.message); }
    data = ins.data;
  }
  profile = data;
}
function _roleSet(){ return (profile && Array.isArray(profile.roles) && profile.roles.length) ? profile.roles : (profile && profile.role ? [profile.role] : []); }
function _dberr(error, msg){ if(error){ toast((msg||'Save failed')+': '+error.message); return true; } return false; }
function isAdminUser(){ return _roleSet().includes('Admin'); }
function userRoles(){ if(isAdminUser() && previewRole) return [previewRole]; return _roleSet(); }
function effectiveRole(){ const rs=userRoles(); return rs[0]||''; }
function hasRole(){ const rs=userRoles(); for(let i=0;i<arguments.length;i++) if(rs.includes(arguments[i])) return true; return false; }
function isViewer(){ const rs=_roleSet(); return rs.length>0 && rs.every(r=>r==='Viewer'); }
function setupPreviewRoleSelect(){
  const sel = document.getElementById('previewRoleSelect');
  if(!isAdminUser()){ sel.classList.add('hidden'); return; }
  sel.classList.remove('hidden');
  sel.innerHTML = '<option value="">Preview as: (Admin)</option>' + ROLES.filter(r=>r!=='Admin').map(r=>`<option value="${esc(r)}">Preview as: ${esc(r)}</option>`).join('');
  sel.onchange = (e)=>{ previewRole = e.target.value||null; render(); toast(previewRole? 'Previewing as '+previewRole : 'Back to Admin'); };
}

/* ---------------------- Permissions (use effectiveRole()) ---------------------- */
function canBuildQuote(){ return hasRole('Admin') || repairPerms().quote.some(_r=>userRoles().includes(_r)); }
function canApproveReject(){ return hasRole('Admin') || repairPerms().approve.some(_r=>userRoles().includes(_r)); }
function canManageSettings(){ return hasRole('Admin'); }
function canManageInventory(){ return ['Admin','Warehouse Manager'].some(_r=>userRoles().includes(_r)); }
function canEditInventoryItems(){ return hasRole('Admin'); }  // edit/delete an existing catalogue item — Admin only
function canInventory(){ return hasRole('Admin','Warehouse Manager','Accounting'); }  // full inventory access (post movements)
function canManageCustomers(){ return hasRole('Admin','Warehouse Manager','Purchasing Officer','Accounting'); }
function canManageSuppliers(){ return hasRole('Admin','Warehouse Manager','Purchasing Officer','Accounting'); }
function canMasterData(){ return hasRole('Admin','Warehouse Manager','Purchasing Officer','Accounting'); }  // Customers + Suppliers tabs in Settings
const DEFAULT_REPAIR_PERMS = {
  crf:['Storeman/Receiving','Warehouse Manager','Workshop Manager'],
  quote:['Workshop Manager','Assistant Workshop Manager'],
  approve:['Operations Director'],
  wo:['Workshop Manager','Assistant Workshop Manager','Workshop Assistant','Storeman/Receiving'],
  dat:['Workshop Manager','Assistant Workshop Manager','Workshop Assistant','Production Technician','Quality & Inspection'],
  dar:['Workshop Manager','Assistant Workshop Manager','Quality & Inspection'],
  stage:['Workshop Manager','Assistant Workshop Manager','Production Technician','Quality & Inspection'],
  dispatch:['Warehouse Manager','Warehouse - Dispatch','Storeman/Receiving','Workshop Manager'],
  parts:['Warehouse Manager'],
  invoice:['Warehouse Manager','Operations Director','Accounting']
};
function repairPerms(){
  let cfg={}; try{ cfg = settings.repair_permissions? JSON.parse(settings.repair_permissions) : {}; }catch(e){ cfg={}; }
  const out={}; for(const k of Object.keys(DEFAULT_REPAIR_PERMS)){ out[k] = Array.isArray(cfg[k]) ? cfg[k] : DEFAULT_REPAIR_PERMS[k]; }
  return out;
}
function canEditWO(){ return hasRole('Admin') || repairPerms().wo.some(_r=>userRoles().includes(_r)); }
function canEditDat(){ return hasRole('Admin') || repairPerms().dat.some(_r=>userRoles().includes(_r)); }
function canEditDar(){ return hasRole('Admin') || repairPerms().dar.some(_r=>userRoles().includes(_r)); }
function canEditStage(){ return hasRole('Admin') || repairPerms().stage.some(_r=>userRoles().includes(_r)); }
function canEditDispatch(){ return hasRole('Admin') || repairPerms().dispatch.some(_r=>userRoles().includes(_r)); }
function canEnterActualLabour(){ return ['Admin','Workshop Assistant'].some(_r=>userRoles().includes(_r)); }
function canEnterActualParts(){ return hasRole('Admin') || repairPerms().parts.some(_r=>userRoles().includes(_r)); }
function canRaiseVendorPO(){ return ['Admin','Purchasing Officer'].some(_r=>userRoles().includes(_r)); }
function canMarkInvoiced(){ return hasRole('Admin') || repairPerms().invoice.some(_r=>userRoles().includes(_r)); }
function canExtendValidity(){ return ['Admin','Warehouse Manager','Sales/Estimating'].some(_r=>userRoles().includes(_r)); }
function canCreateWO(){ return ['Admin','Workshop Assistant','Storeman/Receiving'].some(_r=>userRoles().includes(_r)); }
function isGatekeeper(wo){
  wo = wo || (currentWO && currentWO.wo);
  if(!wo) return false;
  if(hasRole('Admin')) return true;
  const s = wo.quote_status;
  if((s==='Draft'||s==='Rejected') && hasRole('Workshop Manager','Assistant Workshop Manager')) return true;
  if((s==='PendingODApproval'||s==='Approved') && hasRole('Operations Director')) return true;
  return false;
}
function quoteEditable(wo){ return (wo.quote_status==='Draft'||wo.quote_status==='Rejected') && canBuildQuote(); }

/* ---------------------- Settings / Labour Items / Inventory ---------------------- */
async function loadSettings(){
  const {data} = await sb.from('app_settings').select('*');
  settings = {}; (data||[]).forEach(r=> settings[r.key]=r.value);
}
async function saveSetting(key, value){
  if(!canManageSettings()){ toast('Only Admin can edit Settings.'); render(); return; }
  await sb.from('app_settings').upsert({key, value:String(value)});
  settings[key]=String(value);
}
async function loadLabourItems(){ const {data}=await sb.from('labour_items').select('*').order('sort_order'); labourItems = data||[]; }
async function loadProfiles(){ if(!canManageSettings()) { profiles=[]; return; } const {data}=await sb.from('profiles').select('*').order('email'); profiles = data||[]; }
async function submitAddLabourItem(){
  if(!canManageSettings()) return toast('Admin only.');
  const name=document.getElementById('newLabName').value.trim();
  const actual=document.getElementById('newLabActual').value;
  const sell=document.getElementById('newLabSell').value;
  if(!name) return toast('Enter an item name.');
  const {error} = await sb.from('labour_items').insert({name, actual_rate:num(actual), sell_rate:num(sell), default_rate:num(sell), sort_order: labourItems.length+1});
  if(error) return toast('Could not add: '+error.message);
  await loadLabourItems(); render();
}
async function removeLabourItemDb(id){
  if(!canManageSettings()) return toast('Admin only.');
  await sb.from('labour_items').delete().eq('id', id);
  await loadLabourItems(); render();
}
async function updateLabourItemFieldDb(id, field, value){
  const patch={}; patch[field]=num(value); if(field==='sell_rate') patch.default_rate=num(value);
  await sb.from('labour_items').update(patch).eq('id', id);
  await loadLabourItems();
}
async function renameLabourItemDb(id, name){
  await sb.from('labour_items').update({name}).eq('id', id);
  await loadLabourItems();
}
async function loadInventory(){ const {data}=await sb.from('inventory_items').select('*').order('id'); inventory = data||[]; }
async function loadCostCentres(){ const {data}=await sb.from('inv_cost_centres').select('*').eq('active',true).order('sort'); costCentres = data||[]; }
// Unfiltered = latest 500. With an item/date filter we query the DB directly so
// the ledger reaches the full history, not just the cached page.
async function loadInvTxns(){
  try{
    const it=state.invItemFilter, f=state.invFrom, t=state.invTo, wo=state.invWoFilter;
    let sel=sb.from('inv_txn').select('*').order('id',{ascending:false});
    if(it) sel=sel.eq('item_id', Number(it));
    if(wo) sel=sel.eq('work_order_id', Number(wo));
    if(f)  sel=sel.gte('created_at', f);
    if(t)  sel=sel.lte('created_at', t+'T23:59:59');
    sel=sel.limit((it||wo||f||t)?2000:500);
    const {data}=await sel; invTxns = data||[];
  }catch(e){ invTxns=[]; }
}
// Document lists. With no search term these show the most recent 100; with a
// term they query the WHOLE table so any document, however old, is reachable.
// Job Orders still waiting for a Work Order — small, bounded query used by the
// "What needs you" panel on the Dashboard.
async function loadAwaitingJobOrders(){
  try{
    const {data}=await sb.from('crf').select('id,job_order_no,crf_no,customer,core_description,record_type')
      .eq('status','AwaitingWO').order('id',{ascending:false}).limit(50);
    awaitingJos = data||[];
  }catch(e){ awaitingJos=[]; }
}
async function loadGrns(){
  try{
    const q=(state.grnSearch||'').trim();
    let sel=sb.from('inv_grn').select('*').order('id',{ascending:false});
    if(q){ sel=sel.or(`grn_no.ilike.%${q}%,supplier_name.ilike.%${q}%,po_no.ilike.%${q}%,bill_no.ilike.%${q}%`).limit(300); }
    else { sel=sel.limit(100); }
    const {data}=await sel; grns = data||[];
  }catch(e){ grns=[]; }
}
async function loadMivs(){
  try{
    const q=(state.mivSearch||'').trim();
    let sel=sb.from('inv_miv').select('*').order('id',{ascending:false});
    if(q){ sel=sel.or(`miv_no.ilike.%${q}%,issued_to.ilike.%${q}%`).limit(300); }
    else { sel=sel.limit(100); }
    let {data}=await sel;
    data=data||[];
    // also match by Work Order number (stored on work_orders, not on the voucher)
    if(q){
      const woIds=workOrders.filter(w=>String(w.wo_number||'').toLowerCase().includes(q.toLowerCase())).map(w=>w.id);
      if(woIds.length){
        const {data:byWo}=await sb.from('inv_miv').select('*').in('work_order_id',woIds).order('id',{ascending:false}).limit(300);
        const seen=new Set(data.map(m=>m.id));
        (byWo||[]).forEach(m=>{ if(!seen.has(m.id)) data.push(m); });
        data.sort((a,b)=>b.id-a.id);
      }
    }
    mivs = data;
  }catch(e){ mivs=[]; }
}
async function searchGrns(v){ state.grnSearch=v; await loadGrns(); render(); }
async function searchMivs(v){ state.mivSearch=v; await loadMivs(); render(); }
async function clearGrnSearch(){ state.grnSearch=''; await loadGrns(); render(); }
async function clearMivSearch(){ state.mivSearch=''; await loadMivs(); render(); }
async function loadJobCards(){ const {data}=await sb.from('job_cards').select('*'); jobCards = data||[]; }
async function loadCrfs(){ const {data}=await sb.from('crf').select('*').order('id',{ascending:false}); crfs = data||[]; }
async function submitAddInventory(){
  if(!canManageInventory()) return toast('Only Warehouse Manager (or Admin).');
  const sku=document.getElementById('invSku').value.trim();
  const description=document.getElementById('invDesc').value.trim();
  const uom=document.getElementById('invUom').value.trim()||'pc';
  const qty_on_hand=document.getElementById('invQty').value;
  const unit_cost=document.getElementById('invCost').value;
  if(!description) return toast('Enter a description.');
  const {error}=await sb.from('inventory_items').insert({sku, description, uom, qty_on_hand:num(qty_on_hand), unit_cost:num(unit_cost)});
  if(error) return toast('Could not add: '+error.message);
  await loadInventory(); render();
}
async function updateInventoryFieldDb(id, field, value){
  if(!canEditInventoryItems()){ toast('Only Admin can edit an inventory item.'); render(); return; }
  if(field==='qty_on_hand'||field==='unit_cost') return toast('On hand qty and Avg cost are set by Receive/Issue/Returns — not editable here.');
  const patch = {}; patch[field] = value;
  patch.updated_at = nowISO();
  await sb.from('inventory_items').update(patch).eq('id', id);
  await loadInventory(); render();
}
async function removeInventoryItemDb(id){
  if(!canEditInventoryItems()) return toast('Only Admin can delete an inventory item.');
  const it=(inventory||[]).find(x=>x.id===id);
  const ok=await confirmModal(`Delete "${(it&&(it.sku||it.description))||'this item'}" from the inventory catalogue? This cannot be undone. Any movement history referencing it stays in the ledger.`);
  if(!ok) return;
  const {error}=await sb.from('inventory_items').delete().eq('id', id);
  if(error) return toast('Could not delete: '+error.message);
  await loadInventory(); render();
  toast('Item deleted.');
}
async function downloadInventoryTemplate(){
  const wb=new ExcelJS.Workbook(); const ws=wb.addWorksheet('Inventory');
  styleHeaderRow(ws.addRow(['SKU','Description','UoM','Qty on Hand','Carrying Cost (PGK)']));
  ws.addRow(['SEAL-KIT-100','Seal kit 100mm bore','set',10,600]);
  ws.addRow(['ROD-EYE-BUSH','Rod eye bushing','pc',25,120]);
  ws.addRow(['','(fill your items below — SKU is the match key)','','','']);
  setColumnWidths(ws,24); borderAllUsed(ws);
  await downloadWorkbook(wb, 'Inventory_Upload_Template.xlsx');
}
async function importInventory(inputEl){
  if(!canManageInventory()) return toast('Only Warehouse Manager (or Admin) can import.');
  const f=inputEl && inputEl.files && inputEl.files[0]; if(!f) return;
  toast('Reading file...');
  try{
    let rows=[];
    const nm=(f.name||'').toLowerCase();
    if(nm.endsWith('.csv')){
      const text=await f.text();
      rows=text.split(/\r?\n/).filter(l=>l.trim()).map(l=>l.split(',').map(c=>c.replace(/^"|"$/g,'').trim()));
    } else {
      const buf=await f.arrayBuffer(); const wb=new ExcelJS.Workbook(); await wb.xlsx.load(buf);
      const ws=wb.worksheets[0]; if(!ws){ toast('No sheet found.'); return; }
      ws.eachRow(r=>{ const v=r.values.slice(1).map(c=> (c&&c.text!=null)?c.text:(c!=null?c:'')); rows.push(v); });
    }
    if(!rows.length){ toast('File is empty.'); return; }
    let hi=rows.findIndex(r=>r.map(c=>String(c||'').toLowerCase()).some(c=>c.includes('sku')));
    if(hi<0) hi=0;
    const header=rows[hi].map(c=>String(c||'').toLowerCase().trim());
    const find=(...keys)=>{ for(const k of keys){ const idx=header.findIndex(h=>h.includes(k)); if(idx>=0) return idx; } return -1; };
    const ci={ sku:find('sku'), desc:find('desc'), uom:find('uom','unit of measure','unit'), qty:find('qty','on hand','stock'), cost:find('carrying','unit cost','cost') };
    if(ci.sku<0 && ci.desc<0){ toast('Could not find SKU/Description columns. Use the template.'); return; }
    let ins=0,upd=0;
    for(let i=hi+1;i<rows.length;i++){ const r=rows[i]||[];
      const sku=String(ci.sku>=0?(r[ci.sku]||''):'').trim();
      const desc=String(ci.desc>=0?(r[ci.desc]||''):'').trim();
      if(!sku && !desc) continue;
      const rec={ sku, description:desc, uom:ci.uom>=0?String(r[ci.uom]||'').trim():'', qty_on_hand:num(r[ci.qty]), unit_cost:num(r[ci.cost]) };
      const ex=sku? inventory.find(x=>String(x.sku||'').toLowerCase()===sku.toLowerCase()) : null;
      if(ex){ await sb.from('inventory_items').update({description:rec.description||ex.description, uom:rec.uom||ex.uom, qty_on_hand:rec.qty_on_hand, unit_cost:rec.unit_cost}).eq('id',ex.id); upd++; }
      else { await sb.from('inventory_items').insert(rec); ins++; }
    }
    await loadInventory(); render();
    toast('Import done — '+ins+' added, '+upd+' updated.');
  }catch(e){ toast('Import failed: '+e.message); }
  if(inputEl) inputEl.value='';
}

/* ---------------------- Numbering ---------------------- */
function customerCode(name){
  if(!name) return 'GEN';
  const clean = name.toUpperCase().replace(/[^A-Z0-9 ]/g,'');
  const words = clean.split(/\s+/).filter(Boolean);
  if(words.length===0) return 'GEN';
  if(words.length===1) return words[0].slice(0,4);
  return words.map(w=>w[0]).join('').slice(0,4);
}
async function nextWoNumber(customerName, woType){
  const code = woType==='INTERNAL' ? 'AKP' : customerCode(customerName);
  const prefix = code+'-'+mmyy()+'-';
  const {data} = await sb.from('work_orders').select('wo_number').ilike('wo_number', prefix+'%');
  let maxSeq=0;
  (data||[]).forEach(r=>{ const m=(r.wo_number||'').match(/-(\d+)$/); if(m) maxSeq=Math.max(maxSeq, parseInt(m[1],10)); });
  return prefix + String(maxSeq+1).padStart(4,'0');
}
async function nextQuotationNo(){
  const {data} = await sb.from('work_orders').select('quotation_no').ilike('quotation_no','EST-AP-%');
  let maxSeq=0;
  (data||[]).forEach(r=>{ const m=(r.quotation_no||'').match(/EST-AP-(\d+)$/); if(m) maxSeq=Math.max(maxSeq, parseInt(m[1],10)); });
  return 'EST-AP-' + String(maxSeq+1).padStart(7,'0');
}

/* ---------------------- Work Orders: list + CRUD ---------------------- */
async function loadWorkOrders(){
  const {data, error} = await sb.from('work_orders').select('*').order('id',{ascending:false});
  if(error){ toast('Could not load work orders: '+error.message); workOrders=[]; return; }
  workOrders = data||[];
}
function jobProgressLadder(wo){
  if(wo.wo_status==='COMPLETED') return 'INVOICED';
  if(wo.wo_status==='ON HOLD') return 'ON HOLD';
  if(wo.po_number && wo.po_date) return 'REPAIR IN PROGRESS';
  if(wo.quotation_no && wo.date_quoted) return 'PO IN PROGRESS (awaiting client PO)';
  if(wo.date_dar_received) return 'DAR / QUOTATION PREP';
  if(wo.date_inspection) return 'INSPECTION IN PROGRESS';
  if(wo.date_disassembly) return 'DISASSEMBLY IN PROGRESS';
  return 'RECEIVED — AWAITING DISASSEMBLY';
}
async function createWorkOrderDb(d){
  if(!canCreateWO()) return toast('Not permitted to open new work orders.');
  const wo_type = d.wo_type||'STANDARD';
  const wo_number = (d.wo_number||'').trim();
  if(!wo_number){ toast('Work Order Number is required.'); return null; }
  const payload = {
    wo_number, wo_type, wo_status:'IN PROGRESS',
    description:d.description||null, date_received:d.date_received||todayISO(),
    customer:d.customer||null, unit:d.unit||null, component:d.component||null,
    part_number:d.part_number||null, material_no:d.material_no||null, rfq_no:d.rfq_no||null,
    model:d.model||null, serial_no:d.serial_no||null, contact:d.contact||null,
    crf_no:d.crf_no||null, time_received:d.time_received||null, accessories:d.accessories||null,
    core_tagged:d.core_tagged||false, condition_on_arrival:d.condition_on_arrival||null,
    received_by:d.received_by||null, verified_by:d.verified_by||null,
    crf_id:d.crf_id||null, crf_na:d.crf_na||false, crf_na_reason:d.crf_na_reason||null,
    no_core:d.no_core||false, no_core_reason:d.no_core_reason||null, quantity:d.quantity||1,
    currency: settings.default_currency||'PGK',
    gst_pct: (parseFloat(settings.default_gst_pct)||10)/100,
    parts_markup_pct: parseFloat(settings.default_parts_markup_pct)||20,
    quote_validity_days: parseInt(settings.default_quote_validity_days)||30,
    quote_status:'Draft', quote_revision_no:0, warranty_against_wo:d.warranty_against_wo||null
  };
  if(d.rrsc) Object.assign(payload, d.rrsc);   // RRSC identity + commercial (sql/54-56)
  const {data, error} = await sb.from('work_orders').insert(payload).select().single();
  if(error){ toast(error.code==='23505' ? 'That Work Order number already exists — please use a different one.' : 'Could not create work order: '+error.message); return null; }
  return data;
}
// Job Order numbers come from a database counter (JO-00001) — never from a row
// count, which could re-issue a number after a delete and hit the unique index.
async function nextJobOrderNo(){
  const {data,error}=await sb.rpc('fn_next_job_order_no');
  if(error||!data){ toast('Could not issue a Job Order No.'+(error?': '+error.message:'')+' — run sql/40.'); return null; }
  return data;
}
async function uploadWoPhotos(woId, files){
  for(const file of files){
    try{
      const storage_path = await uploadFile(file, 'wo/'+woId);
      if(!storage_path) continue;
      await sb.from('documents').insert({ work_order_id:woId, label:'Job Order Record Photo — '+file.name, file_name:file.name, storage_path, uploaded_by:authUser.email, status:'active' });
    }catch(e){ toast('Photo upload failed: '+e.message); }
  }
}
async function updateWoFieldDb(id, field, value){ if(!canEditWO()) return toast('You do not have permission to edit work orders.');
  const patch = {}; patch[field]=value; patch.updated_at = nowISO();
  const {error}=await sb.from('work_orders').update(patch).eq('id', id);
  if(_dberr(error,'Could not save')) { render(); return; }
  if(currentWO && currentWO.wo.id===id) currentWO.wo[field]=value;
}

async function loadWoBundle(id){
  if(canBuildQuote()){
    await syncLockedLabour(id, true);
    const _seedChk=await sb.from('work_orders').select('quote_seeded').eq('id',id).maybeSingle();
    if(_seedChk.data && !_seedChk.data.quote_seeded){ await seedCostingFromDar(id); await sb.from('work_orders').update({quote_seeded:true}).eq('id',id); }
    await refreshWoTotals(id);
  }
  const [wo, findings, labour, fees, parts, approvals, revisions, docs, actLab, actParts, jc] = await Promise.all([
    sb.from('work_orders').select('*').eq('id', id).single(),
    sb.from('dar_findings').select('*').eq('work_order_id', id).order('id'),
    sb.from('quote_labour_lines').select('*').eq('work_order_id', id).order('id'),
    sb.from('quote_flat_fees').select('*').eq('work_order_id', id).order('id'),
    sb.from('quote_parts_lines').select('*').eq('work_order_id', id).order('id'),
    sb.from('quote_approvals').select('*').eq('work_order_id', id).order('at',{ascending:false}),
    sb.from('quote_revisions').select('*').eq('work_order_id', id).order('revision_no'),
    sb.from('documents').select('id,work_order_id,label,file_name,uploaded_by,uploaded_at,status,voided_by,voided_at,void_reason').eq('work_order_id', id).order('uploaded_at',{ascending:false}),
    sb.from('actuals_labour').select('*').eq('work_order_id', id).order('id'),
    sb.from('actuals_parts').select('*').eq('work_order_id', id).order('id'),
    sb.from('job_cards').select('*').eq('work_order_id', id).order('id'),
  ]);
  if(wo.error){ toast('Could not load work order: '+wo.error.message); currentWO=null; return; }
  currentWO = {
    wo: wo.data, findings: findings.data||[], labourLines: labour.data||[], flatFees: fees.data||[],
    partsLines: parts.data||[], approvals: approvals.data||[], revisions: revisions.data||[],
    documents: docs.data||[], actualsLabour: actLab.data||[], actualsParts: actParts.data||[], jobCards: jc.data||[]
  };
  // Actual materials now come LIVE from the inventory ledger (issues − returns for this WO).
  // Fall back to any legacy wo_materials_issued rows for jobs created before Step 35.
  try{
    const led = (await sb.from('inv_txn').select('*').eq('work_order_id', id).in('txn_type',['ISSUE','RETURN']).order('id')).data||[];
    currentWO.invTxns = led;
    if(led.length){
      const by={};
      led.forEach(t=>{ const sign=(t.txn_type==='ISSUE')?1:-1; const it=(typeof _invItem==='function')?_invItem(t.item_id):null;
        const k=t.item_id; by[k]=by[k]||{pn:(it&&it.sku)||'',description:(it&&it.description)||('Item #'+t.item_id),qty:0,line_total:0};
        by[k].qty += sign*num(t.qty); by[k].line_total += sign*num(t.line_value); });
      currentWO.materialsIssued = Object.values(by).filter(r=>Math.abs(r.qty)>1e-9||Math.abs(r.line_total)>1e-9)
        .map(r=>({pn:r.pn,description:r.description,qty:r.qty,line_total:round2(r.line_total),unit_cost: r.qty? round2(r.line_total/r.qty):0}));
    } else {
      currentWO.materialsIssued = (await sb.from('wo_materials_issued').select('*').eq('work_order_id', id).order('id')).data||[];
    }
  }catch(e){ currentWO.materialsIssued=[]; currentWO.invTxns=[]; }
  // Sell prices for sale work orders (qty + COGS come from the ledger above)
  try{ currentWO.saleLines = (await sb.from('wo_sale_lines').select('*').eq('work_order_id', id)).data||[]; }
  catch(e){ currentWO.saleLines=[]; }
  try{
    const [crfR, darHdrR, datHdrR] = await Promise.all([
      sb.from('crf').select('*').eq('work_order_id', id).maybeSingle(),
      sb.from('dar').select('*').eq('work_order_id', id).maybeSingle(),
      sb.from('dat_disassembly').select('*').eq('work_order_id', id).maybeSingle()
    ]);
    currentWO.crf = crfR.data||null;
    if(darHdrR.data){ const [sm,cm,ph]=await Promise.all([
      sb.from('dar_summary_lines').select('*').eq('dar_id',darHdrR.data.id).order('sort_order'),
      sb.from('dar_components').select('*').eq('dar_id',darHdrR.data.id).order('sort_order'),
      sb.from('dar_photos').select('*').eq('dar_id',darHdrR.data.id).order('sort_order')]);
      currentWO.dar={hdr:darHdrR.data, summary:sm.data||[], components:cm.data||[],
                     photos: await attachPhotoUrls(ph.data||[])};
    } else currentWO.dar=null;
    if(datHdrR.data){ const dl=await sb.from('dat_disassembly_lines').select('*').eq('dat_id',datHdrR.data.id).order('sort_order');
      currentWO.dat={hdr:datHdrR.data, lines:dl.data||[]};
    } else currentWO.dat=null;
  }catch(e){ currentWO.crf=currentWO.crf||null; currentWO.dar=currentWO.dar||null; currentWO.dat=currentWO.dat||null; }
}

/* ---------------------- Quote totals ---------------------- */
async function recalcAndSaveQuoteTotals(){
  const wo = currentWO.wo;
  // Charged labour only — flat-rate labour is covered by the flat fee, so excluded from SELL (cost still counts below).
  const subtotalLabour = currentWO.labourLines.reduce((s,l)=>s+(l.flat_rate?0:num(l.amount)),0);
  const subtotalFlatFees = currentWO.flatFees.reduce((s,f)=>s+num(f.amount),0);
  // Charged parts only — flat-rate parts are covered by the flat fee, so excluded from SELL.
  const subtotalParts = currentWO.partsLines.reduce((s,p)=>s+(p.flat_rate?0:num(p.line_total)),0);
  const subtotalBeforeTax = subtotalLabour+subtotalFlatFees+subtotalParts;
  const gstAmount = subtotalBeforeTax * num(wo.gst_pct);
  const grandTotal = subtotalBeforeTax + gstAmount;
  // Production cost (Option A): labour actual hrs x actual rate + ALL parts qty x carrying cost (incl flat-rate).
  const labourCost = currentWO.labourLines.reduce((s,l)=>s+num(l.cost_amount),0);
  const partsCost  = currentWO.partsLines.reduce((s,p)=>s+num(p.qty)*num(p.unit_cost),0);
  const totalCost = labourCost + partsCost;
  const margin = subtotalBeforeTax - totalCost;
  const patch = { quote_subtotal_labour:subtotalLabour, quote_subtotal_flatfees:subtotalFlatFees,
    quote_subtotal_parts:subtotalParts, quote_gst_amount:gstAmount, quoted_amount:grandTotal,
    quote_total_cost:totalCost, quote_margin:margin, updated_at: nowISO() };
  await sb.from('work_orders').update(patch).eq('id', wo.id);
  Object.assign(wo, patch);
}

/* ---------------------- DAR ---------------------- */
async function updateDarHeaderDb(field, value){ await updateWoFieldDb(currentWO.wo.id, field, value); }
async function submitAddFinding(){ if(!canEditDar()) return toast('You do not have permission to edit the DAR.');
  if(!quoteEditable(currentWO.wo)) return toast('Not editable at this stage.');
  const component=document.getElementById('findComponent').value.trim();
  const description=document.getElementById('findDesc').value.trim();
  const category=document.getElementById('findCategory').value;
  const severity=document.getElementById('findSeverity').value;
  const fileInput=document.getElementById('findPhoto');
  if(!component||!description) return toast('Component and description are required.');
  let photo_url=null;
  if(fileInput.files[0]){
    const _p = await uploadFile(fileInput.files[0], 'wo/'+currentWO.wo.id+'/findings');
    if(_p) photo_url = await signedUrl(_p, 60*60*24*365);   // long-lived link for the finding
  }
  const {error} = await sb.from('dar_findings').insert({
    work_order_id: currentWO.wo.id, component, description, category, severity, photo_url, created_by: authUser.email
  });
  if(error) return toast('Could not add finding: '+error.message);
  await loadWoBundle(currentWO.wo.id); render();
}
async function removeFindingDb(id){
  await sb.from('dar_findings').delete().eq('id', id);
  await loadWoBundle(currentWO.wo.id); render();
}
/* ---------------------- DAR damage summary: Labour + Parts (feeds Costing Worksheet) ---------------------- */
async function submitDarLabour(){
  if(!quoteEditable(currentWO.wo)) return toast('Not editable at this stage.');
  const sel=document.getElementById('darLabItem'); const opt=sel.options[sel.selectedIndex];
  const category=opt?opt.getAttribute('data-name'):'';
  const sell=opt?num(opt.getAttribute('data-sell')):0;
  const actual=opt?num(opt.getAttribute('data-actual')):0;
  const description=document.getElementById('darLabDesc').value.trim();
  const hours=num(document.getElementById('darLabHours').value);
  if(!category) return toast('Choose a labour category.');
  if(['disassembly','inspection'].includes(category.toLowerCase())) return toast(category+' is auto-filled and locked — not selectable here.');
  if(hours<=0) return toast('Enter estimated hours.');
  const flat=!!(document.getElementById('darLabFlat')&&document.getElementById('darLabFlat').checked);
  const {error}=await sb.from('quote_labour_lines').insert({
    work_order_id:currentWO.wo.id, revision_no:currentWO.wo.quote_revision_no,
    category, description, item_name:category, hours, rate:sell, actual_rate:actual,
    amount:hours*sell, cost_amount:hours*actual, flat_rate:flat
  });
  if(error) return toast('Could not add labour: '+error.message+(/flat_rate/.test(error.message)?' — run sql/51.':''));
  await loadWoBundle(currentWO.wo.id); await recalcAndSaveQuoteTotals(); render();
}
async function updateLabourFlatRate(id, on){
  if(!quoteEditable(currentWO.wo)) return toast('Worksheet is locked at this stage.');
  const {error}=await sb.from('quote_labour_lines').update({flat_rate:!!on}).eq('id',id);
  if(error) return toast('Could not update: '+error.message+(/flat_rate/.test(error.message)?' — run sql/51.':''));
  await loadWoBundle(currentWO.wo.id); await recalcAndSaveQuoteTotals(); render();
}
async function submitCustomLabourCategory(){
  if(!quoteEditable(currentWO.wo)) return toast('Not editable at this stage.');
  const name=document.getElementById('cusLabName').value.trim();
  const amt=num(document.getElementById('cusLabAmt').value);
  if(!name) return toast('Name the custom category.');
  if(amt<=0) return toast('Enter a positive amount.');
  const {error}=await sb.from('quote_labour_lines').insert({
    work_order_id:currentWO.wo.id, revision_no:currentWO.wo.quote_revision_no,
    category:name, item_name:name, description:'Custom line (manual amount)',
    hours:null, rate:0, actual_rate:0, amount:amt, cost_amount:0
  });
  if(error) return toast('Could not add: '+error.message);
  await loadWoBundle(currentWO.wo.id); await recalcAndSaveQuoteTotals(); render();
  toast('Custom line added — no cost estimate attached, so watch the margin on this one.');
}
async function submitDarPart(){
  if(!quoteEditable(currentWO.wo)) return toast('Not editable at this stage.');
  const itemId=document.getElementById('darPartItem').value;
  const qty=num(document.getElementById('darPartQty').value);
  const flat=document.getElementById('darPartFlat').checked;
  const item=inventory.find(i=>String(i.id)===String(itemId));
  if(!item||qty<=0) return toast('Choose a part and quantity.');
  const markup=num(currentWO.wo.parts_markup_pct);
  const unit_sell=num(item.unit_cost)*(1+markup/100);
  const {error}=await sb.from('quote_parts_lines').insert({
    work_order_id:currentWO.wo.id, revision_no:currentWO.wo.quote_revision_no, inventory_item_id:item.id,
    part_no:item.sku||'', description:item.description, qty, unit_cost:item.unit_cost, markup_pct:markup,
    unit_sell_price:unit_sell, line_total:qty*unit_sell, flat_rate:flat, qty_available_at_pick:item.qty_on_hand
  });
  if(error) return toast('Could not add part: '+error.message);
  await loadWoBundle(currentWO.wo.id); await recalcAndSaveQuoteTotals(); render();
}

/* ---------------------- Quote lines ---------------------- */
function onLabItemSelect(){
  const sel=document.getElementById('labItemSelect'); const opt=sel.options[sel.selectedIndex];
  if(opt && opt.value){
    document.getElementById('labItemName').value = opt.getAttribute('data-name')||'';
    document.getElementById('labRate').value = opt.getAttribute('data-rate')||'';
  }
}
async function submitAddLabourLine(){
  const itemName=document.getElementById('labItemName').value.trim();
  const hours=document.getElementById('labHours').value;
  const rate=document.getElementById('labRate').value;
  const darFindingId=document.getElementById('labFinding').value||null;
  const note=document.getElementById('labNote').value.trim();
  if(!itemName) return toast('Enter or select a labour item.');
  if(!hours||num(hours)<=0) return toast('Enter hours.');
  const amount=num(hours)*num(rate);
  const {error}=await sb.from('quote_labour_lines').insert({
    work_order_id: currentWO.wo.id, revision_no: currentWO.wo.quote_revision_no,
    item_name:itemName, hours:num(hours), rate:num(rate), amount, dar_finding_id:darFindingId, note
  });
  if(error) return toast('Could not add line: '+error.message);
  await loadWoBundle(currentWO.wo.id); await recalcAndSaveQuoteTotals(); render();
}
async function removeLabourLineDb(id){
  await sb.from('quote_labour_lines').delete().eq('id', id);
  await loadWoBundle(currentWO.wo.id); await recalcAndSaveQuoteTotals(); render();
}
async function updateLabourLineDb(id, field, value){
  const line = currentWO.labourLines.find(l=>l.id==id);
  const patch={}; patch[field] = (field==='hours'||field==='rate'||field==='actual_rate') ? num(value) : value;
  if(field==='hours') patch.hrs_overridden=true;
  const hours = field==='hours'? num(value): num(line.hours);
  const rate = field==='rate'? num(value): num(line.rate);
  const actual = field==='actual_rate'? num(value): num(line.actual_rate);
  patch.amount = hours*rate; patch.cost_amount = hours*actual;
  await sb.from('quote_labour_lines').update(patch).eq('id', id);
  await loadWoBundle(currentWO.wo.id); await recalcAndSaveQuoteTotals(); render();
}
async function submitAddFlatFee(){
  const description=document.getElementById('feeDesc').value.trim();
  const amount=document.getElementById('feeAmount').value;
  if(!description||!amount) return toast('Description and amount are required.');
  const {error}=await sb.from('quote_flat_fees').insert({work_order_id:currentWO.wo.id, revision_no:currentWO.wo.quote_revision_no, description, amount:num(amount)});
  if(error) return toast('Could not add fee: '+error.message);
  await loadWoBundle(currentWO.wo.id); await recalcAndSaveQuoteTotals(); render();
}
async function removeFlatFeeDb(id){
  await sb.from('quote_flat_fees').delete().eq('id', id);
  await loadWoBundle(currentWO.wo.id); await recalcAndSaveQuoteTotals(); render();
}
async function updateFlatFeeDb(id, field, value){
  const patch={}; patch[field]= field==='amount'?num(value):value;
  await sb.from('quote_flat_fees').update(patch).eq('id', id);
  await loadWoBundle(currentWO.wo.id); await recalcAndSaveQuoteTotals(); render();
}
async function submitAddPartLine(){
  const inventoryItemId=document.getElementById('partItemSelect').value;
  const qty=document.getElementById('partQty').value;
  const markupPct=document.getElementById('partMarkup').value;
  if(!inventoryItemId||!qty||num(qty)<=0) return toast('Choose an item and quantity.');
  const item = inventory.find(i=>String(i.id)===String(inventoryItemId));
  if(!item) return toast('Item not found.');
  const unit_sell_price = num(item.unit_cost)*(1+num(markupPct)/100);
  const line_total = num(qty)*unit_sell_price;
  const {error}=await sb.from('quote_parts_lines').insert({
    work_order_id:currentWO.wo.id, revision_no:currentWO.wo.quote_revision_no, inventory_item_id:item.id,
    part_no:item.sku||'', description:item.description, qty:num(qty), unit_cost:item.unit_cost, markup_pct:num(markupPct),
    unit_sell_price, line_total, flat_rate:false, qty_available_at_pick:item.qty_on_hand
  });
  if(error) return toast('Could not add part: '+error.message);
  await loadWoBundle(currentWO.wo.id); await recalcAndSaveQuoteTotals(); render();
}
async function removePartLineDb(id){
  await sb.from('quote_parts_lines').delete().eq('id', id);
  await loadWoBundle(currentWO.wo.id); await recalcAndSaveQuoteTotals(); render();
}
async function updatePartLineDb(id, field, value){
  const line = currentWO.partsLines.find(p=>p.id==id);
  const patch={};
  if(field==='flat_rate'){ patch.flat_rate = !!value; }
  else patch[field] = (field==='qty'||field==='markup_pct'||field==='unit_cost') ? num(value) : value;
  if(field==='qty') patch.qty_overridden=true;
  const qty = field==='qty'? num(value): num(line.qty);
  const unitCost = field==='unit_cost'? num(value): num(line.unit_cost);
  const markupPct = field==='markup_pct'? num(value): num(line.markup_pct);
  patch.unit_sell_price = unitCost*(1+markupPct/100);
  patch.line_total = qty*patch.unit_sell_price;
  await sb.from('quote_parts_lines').update(patch).eq('id', id);
  await loadWoBundle(currentWO.wo.id); await recalcAndSaveQuoteTotals(); render();
}
async function updateCustomerPODb(field, value){ await updateWoFieldDb(currentWO.wo.id, field, value); }
async function updateVendorPODb(field, value){
  if(!canRaiseVendorPO()){ toast('Only Purchasing Officer (or Admin) can update the Vendor PO reference.'); render(); return; }
  await sb.from('work_orders').update({ [field]:value, vendor_po_raised_by:authUser.email, vendor_po_date: currentWO.wo.vendor_po_date||todayISO(), updated_at:nowISO() }).eq('id', currentWO.wo.id);
  await loadWoBundle(currentWO.wo.id);
}
async function submitExtend(){
  const d=document.getElementById('extendDate').value;
  if(!d) return toast('Choose a new validity date.');
  if(!canExtendValidity()) return toast('Only the acting sales person or Admin can extend validity.');
  await sb.from('work_orders').update({quote_extended_until:d, updated_at:nowISO()}).eq('id', currentWO.wo.id);
  await loadWoBundle(currentWO.wo.id); render(); toast('Validity extended.');
}
async function setQuoteCurrencyDb(currency){
  await sb.from('work_orders').update({currency, updated_at:nowISO()}).eq('id', currentWO.wo.id);
  await loadWoBundle(currentWO.wo.id); render();
}
function quoteValidUntil(wo){
  if(wo.quote_extended_until) return wo.quote_extended_until;
  if(wo.quote_approved_at){ const d=new Date(wo.quote_approved_at); d.setDate(d.getDate()+num(wo.quote_validity_days)); return d.toISOString().slice(0,10); }
  return null;
}

/* ---------------------- Approval workflow ---------------------- */
async function logApproval(action, from, to, reason){
  await sb.from('quote_approvals').insert({ work_order_id: currentWO.wo.id, revision_no: currentWO.wo.quote_revision_no,
    actor_email: authUser.email, actor_role: effectiveRole(), action, from_status: from, to_status: to, reason: reason||null });
}
async function submitForApproval(){
  if(!canBuildQuote()) return toast('Only Workshop Manager / Assistant Workshop Manager can submit.');
  if(currentWO.labourLines.length===0 && currentWO.flatFees.length===0) return toast('Add at least one labour line or flat fee first.');
  let quotation_no = currentWO.wo.quotation_no;
  if(!quotation_no) quotation_no = await nextQuotationNo();
  const fromStatus = currentWO.wo.quote_status;
  await sb.from('work_orders').update({ quote_status:'PendingODApproval', quotation_no, date_quoted: todayISO(), updated_at:nowISO() }).eq('id', currentWO.wo.id);
  await logApproval('Submitted for Operations Director approval', fromStatus, 'PendingODApproval', null);
  await loadWoBundle(currentWO.wo.id); render(); toast('Sent for Operations Director approval.');
}
async function approveQuoteDb(){
  if(!canApproveReject()) return toast('Only Operations Director (or Admin) can approve.');
  const ok = await confirmModal('Approve this quote? All rates and totals will be locked once approved.');
  if(!ok) return;
  const fromStatus = currentWO.wo.quote_status;
  await sb.from('work_orders').update({ quote_status:'Approved', quote_locked:true, quote_approved_at: nowISO(), updated_at:nowISO() }).eq('id', currentWO.wo.id);
  await logApproval('Approved', fromStatus, 'Approved', null);
  await loadWoBundle(currentWO.wo.id); render(); toast('Quote approved and locked.');
}
async function rejectQuoteDb(){
  if(!canApproveReject()) return toast('Only Operations Director (or Admin) can reject.');
  const reason = await promptModal({title:'Reject quote', label:'Reason for rejection', required:false, placeholder:'Optional — e.g. margin too low, revise labour hours on Welding'});
  if(reason===null) return;
  await sb.from('work_orders').update({ quote_status:'Rejected', updated_at:nowISO() }).eq('id', currentWO.wo.id);
  await logApproval('Rejected by Operations Director', 'PendingODApproval', 'Rejected', reason);
  await loadWoBundle(currentWO.wo.id); render(); toast('Sent back to Workshop Manager.');
}
async function resumeEditingDb(){
  if(!canBuildQuote()) return toast('Only Workshop Manager / Assistant Workshop Manager can resume editing.');
  await sb.from('work_orders').update({ quote_status:'Draft', updated_at:nowISO() }).eq('id', currentWO.wo.id);
  await logApproval('Resumed editing after rejection', 'Rejected', 'Draft', null);
  await loadWoBundle(currentWO.wo.id); render();
}
async function reopenApprovedDb(){
  if(!canApproveReject()) return toast('Only Operations Director (or Admin) can reopen an approved quote.');
  const reason = await promptModal({title:'Reopen approved quote', label:'Reason for reopening', required:false, placeholder:'Optional — e.g. customer negotiated price, correcting an error'});
  if(reason===null) return;
  const wo = currentWO.wo;
  const snapshot = {
    labourLines: currentWO.labourLines, flatFees: currentWO.flatFees, partsLines: currentWO.partsLines,
    subtotalLabour: wo.quote_subtotal_labour, subtotalFlatFees: wo.quote_subtotal_flatfees,
    subtotalParts: wo.quote_subtotal_parts, gstAmount: wo.quote_gst_amount, grandTotal: wo.quoted_amount, currency: wo.currency
  };
  await sb.from('quote_revisions').insert({ work_order_id: wo.id, revision_no: wo.quote_revision_no, snapshot, approved_at: wo.quote_approved_at });
  const newRev = wo.quote_revision_no + 1;
  await sb.from('work_orders').update({ quote_status:'Draft', quote_locked:false, quote_approved_at:null, quote_revision_no:newRev, updated_at:nowISO() }).eq('id', wo.id);
  await logApproval('Reopened approved quote — new revision R'+newRev, 'Approved', 'Draft', reason);
  await loadWoBundle(wo.id); render(); toast('Quote reopened as revision R'+newRev+'.');
}
async function markInvoicedModal(){
  if(!canMarkInvoiced()) return toast('Only Warehouse Manager, Operations Director, Accounting or Admin can mark a job invoiced.');
  if(!repairComplete()) return toast('Gate 3: every repair stage (Chroming through Final Inspection) must be Done or N/A before invoicing.');
  // Sales: warn (but allow) if no cost has been captured — invoicing locks stock.
  {
    const _wo=currentWO && currentWO.wo;
    if(_wo && isSalesWO(_wo)){
      const issued=(currentWO.materialsIssued||[]).some(r=>num(r.qty)>0);
      const manual=num(_wo.sale_qty)>0 && num(_wo.sale_unit_cost)>0;
      if(!issued && !manual){
        const ok=await confirmModal('No cost recorded for this sale — no stock issued and no manual COGS entered, so margin will show the full sale as profit. Invoicing also LOCKS this job, so stock cannot be issued to it afterwards. Invoice anyway?');
        if(!ok) return;
      }
    }
  }
  const backdrop=document.createElement('div'); backdrop.className='modal-backdrop';
  backdrop.innerHTML=`<div class="modal"><h2>Mark Invoiced</h2>
    <div class="field"><label>Invoice number</label><input id="mInvNo" type="text"></div>
    <div class="field"><label>Invoice date</label><input id="mInvDate" type="date" value="${todayISO()}"></div>
    <div class="field"><label>Invoice amount</label><input id="mInvAmt" type="number" step="0.01" value="${currentWO.wo.quoted_amount||0}"></div>
    <div class="field"><label>Attach invoice (from NetSuite — PDF/image)</label><input id="mInvFile" type="file" accept="application/pdf,image/*"></div>
    <div class="btn-row"><button class="btn success" id="mOk">Record &amp; attach invoice</button><button class="btn ghost" id="mCancel">Cancel</button></div></div>`;
  document.body.appendChild(backdrop);
  backdrop.querySelector('#mCancel').onclick=()=>backdrop.remove();
  backdrop.querySelector('#mOk').onclick=async ()=>{
    const invoice_no=backdrop.querySelector('#mInvNo').value.trim();
    const invoice_date=backdrop.querySelector('#mInvDate').value;
    const invoice_amount=num(backdrop.querySelector('#mInvAmt').value);
    const fileInput=backdrop.querySelector('#mInvFile'); const invFiles=(fileInput&&fileInput.files)?fileInput.files:null;
    if(!invoice_no){ toast('Enter the invoice number.'); return; }
    backdrop.remove();
    const fromStatus = currentWO.wo.wo_status;
    const _invErr=(await sb.from('work_orders').update({ wo_status:'COMPLETED', invoice_no, invoice_date, invoice_amount, updated_at:nowISO() }).eq('id', currentWO.wo.id)).error;
    if(_invErr){ toast('Could not invoice: '+_invErr.message); return; }
    // Freeze what the job actually cost (labour + materials) for margin reporting.
    { const {error}=await sb.rpc('fn_freeze_production_cost',{p_wo:currentWO.wo.id});
      if(error) toast('Invoiced, but production cost not captured: '+error.message); }
    if(invFiles && invFiles.length){ await uploadWoDocs(currentWO.wo.id, invFiles, 'Invoice (NetSuite) '+invoice_no); }
    await logApproval('Marked Invoiced — job complete', fromStatus, 'COMPLETED', null);
    await loadWoBundle(currentWO.wo.id); render(); toast('Invoice recorded'+(invFiles&&invFiles.length?' & attached.':'.'));
  };
}
/* ---- Internal reman: close the job and receive the finished unit to stock ---- */
function openCompleteToStockModal(woId){
  const wo=workOrders.find(w=>w.id===woId)||(currentWO&&currentWO.wo); if(!wo) return;
  const bd=document.createElement('div'); bd.className='modal-backdrop';
  bd.innerHTML=`<div class="modal" style="max-width:620px"><h2>Complete to Stock</h2>
    <p class="sub">${esc(wo.wo_number)} — the finished unit is received into inventory at what this job actually cost (labour + materials). The work order then closes.</p>
    <div class="grid grid-2">
      <div class="field"><label>Finished item *</label>
        <select id="ctsItem" style="width:100%"><option value="">— choose the item it becomes —</option>${invItemOptions()}</select></div>
      <div class="field"><label>Quantity *</label><input id="ctsQty" type="number" step="any" min="0" value="1"></div>
    </div>
    <div class="note">Not in the catalogue yet? Add it first in <b>Inventory ▸ Items</b>, then come back.</div>
    <div class="btn-row" style="margin-top:12px;justify-content:flex-end">
      <button class="btn ghost" onclick="this.closest('.modal-backdrop').remove()">Cancel</button>
      <button class="btn success" onclick="submitCompleteToStock(${wo.id})">Receive to stock &amp; close</button>
    </div></div>`;
  document.body.appendChild(bd);
}
async function submitCompleteToStock(woId){
  const bd=document.querySelector('.modal-backdrop'); if(!bd) return;
  const item=bd.querySelector('#ctsItem').value;
  const qty=num(bd.querySelector('#ctsQty').value);
  if(!item) return toast('Choose the finished item.');
  if(qty<=0) return toast('Enter a quantity.');
  const {data,error}=await sb.rpc('fn_complete_to_stock',{p_wo:Number(woId), p_item_id:Number(item), p_qty:qty});
  if(error) return toast('Could not complete: '+error.message);
  bd.remove();
  await Promise.all([loadWorkOrders(), loadInventory()]);
  await loadWoBundle(woId);
  toast('Received to stock at '+fmtMoney(data&&data.unit_cost)+' each ('+((data&&data.ref_no)||'GRN')+') — job closed.');
  render();
}

async function markDeliveredModal(){
  if(!canMarkInvoiced()) return toast('Not permitted.');
  const wo=currentWO.wo;
  if(wo.wo_status!=='COMPLETED'){ return toast('Gate 3b: the unit can only be released after it is invoiced.'); }
  const backdrop=document.createElement('div'); backdrop.className='modal-backdrop';
  backdrop.innerHTML=`<div class="modal"><h2>Mark Delivered / Released</h2>
    <p class="sub">Unit released to the customer against a signed delivery note (invoice already raised).</p>
    <div class="field"><label>Delivery / dispatch date</label><input id="dlvDate" type="date" value="${todayISO()}"></div>
    <div class="btn-row"><button class="btn success" id="dlvOk">Confirm release</button><button class="btn ghost" id="dlvCancel">Cancel</button></div></div>`;
  document.body.appendChild(backdrop);
  backdrop.querySelector('#dlvCancel').onclick=()=>backdrop.remove();
  backdrop.querySelector('#dlvOk').onclick=async()=>{
    const d=backdrop.querySelector('#dlvDate').value; backdrop.remove();
    await sb.from('work_orders').update({delivery_date:d, updated_at:nowISO()}).eq('id',wo.id);
    await loadWoBundle(wo.id); render(); toast('Unit released — delivery date recorded.');
  };
}

/* ---------------------- Documents ---------------------- */
async function submitAttachDoc(){
  const label=document.getElementById('docLabel').value.trim();
  const file=document.getElementById('docFile').files[0];
  if(!file) return toast('Choose a file.');
  if(file.size > 25*1024*1024) return toast('File is larger than 25MB — please compress it first.');
  toast('Uploading…');
  const storage_path = await uploadFile(file, 'wo/'+currentWO.wo.id);
  if(!storage_path) return;
  const {error} = await sb.from('documents').insert({ work_order_id:currentWO.wo.id, label:label||file.name, file_name:file.name, storage_path, uploaded_by:authUser.email, status:'active' });
  if(error) return toast('Could not attach: '+error.message);
  await loadWoBundle(currentWO.wo.id); render(); toast('Document attached.');
}
async function voidDocumentDb(docId){
  if(!isGatekeeper()) return toast('You do not hold approval authority at this stage — cannot void this document.');
  const reason = await promptModal({title:'Void document', label:'Reason (required)', required:true, placeholder:'e.g. wrong receiving report attached, replaced with correct copy'});
  if(reason===null) return;
  await sb.from('documents').update({ status:'void', void_reason:reason, voided_by:authUser.email, voided_at:nowISO() }).eq('id', docId);
  await loadWoBundle(currentWO.wo.id); render(); toast('Document voided.');
}

/* ---------------------- Actuals + Variance ---------------------- */
async function submitAddActualLabour(){
  if(!canEnterActualLabour()) return toast('Only Workshop Assistant (or Admin) can enter actual labour.');
  const category=document.getElementById('actLabCategory').value;
  const actualHours=document.getElementById('actLabHours').value;
  const actualCost=document.getElementById('actLabCost').value;
  if(!actualHours && !actualCost) return toast('Enter hours or cost.');
  const {error}=await sb.from('actuals_labour').insert({ work_order_id:currentWO.wo.id, category, actual_hours:num(actualHours), actual_cost:num(actualCost), entered_by:authUser.email });
  if(error) return toast('Could not save: '+error.message);
  await loadWoBundle(currentWO.wo.id); render();
}
async function removeActualLabourDb(id){
  if(!canEnterActualLabour()) return toast('Not permitted.');
  await sb.from('actuals_labour').delete().eq('id', id);
  await loadWoBundle(currentWO.wo.id); render();
}
async function submitAddActualParts(){
  if(!canEnterActualParts()) return toast('Only Warehouse Manager (or Admin) can issue parts.');
  const _w=currentWO.wo;
  if(_w.quote_status!=='Approved' || !_w.po_number){ return toast('Gate 2: parts can only be issued after the quote is Approved and the customer PO is received.'); }
  const invId=document.getElementById('actPartItem').value;
  const qty=num(document.getElementById('actPartQty').value);
  const item=inventory.find(i=>String(i.id)===String(invId));
  if(!item||qty<=0) return toast('Choose a part and quantity.');
  const cost=qty*num(item.unit_cost);
  const {error}=await sb.from('actuals_parts').insert({ work_order_id:currentWO.wo.id, inventory_item_id:item.id, description:item.description, actual_qty:qty, actual_cost:cost, entered_by:authUser.email });
  if(error) return toast('Could not issue: '+error.message);
  await sb.from('inventory_items').update({qty_on_hand: num(item.qty_on_hand)-qty}).eq('id', item.id);
  await loadInventory(); await loadWoBundle(currentWO.wo.id); render();
  toast('Issued '+qty+' x '+item.description+' — stock decremented.');
}
async function removeActualPartsDb(id){
  if(!canEnterActualParts()) return toast('Not permitted.');
  const {data:row}=await sb.from('actuals_parts').select('inventory_item_id,actual_qty').eq('id',id).maybeSingle();
  await sb.from('actuals_parts').delete().eq('id', id);
  if(row && row.inventory_item_id){ const it=inventory.find(i=>i.id===row.inventory_item_id); if(it){ await sb.from('inventory_items').update({qty_on_hand:num(it.qty_on_hand)+num(row.actual_qty)}).eq('id',it.id); await loadInventory(); } }
  await loadWoBundle(currentWO.wo.id); render();
  toast('Parts issue reversed — stock returned.');
}
function computeLabourVariance(){
  const estByCat={};
  currentWO.labourLines.forEach(l=>{ const k=l.category||l.item_name||'—'; (estByCat[k]=estByCat[k]||{hours:0,cost:0}); estByCat[k].hours+=num(l.hours); estByCat[k].cost+=num(l.cost_amount); });
  const actByCat={};
  (currentWO.jobCards||[]).forEach(c=>{ if(c.status==='NA') return; const k=c.stage; (actByCat[k]=actByCat[k]||{hours:0,cost:0}); actByCat[k].hours+=num(c.hours); actByCat[k].cost+=num(c.cost); });
  // Disassembly & Inspection are finalized from the DAT/DAR (no separate stage card),
  // so their actual equals the finalized hours/cost (= estimate).
  // Mirror finalized DAT/DAR into actuals — but only where the stage applies.
  ['Disassembly','Inspection'].forEach(c=>{ if(!stageApplies(currentWO&&currentWO.wo, c)) return;
    if(estByCat[c] && (!actByCat[c] || num(actByCat[c].cost)===0)) actByCat[c]={hours:estByCat[c].hours, cost:estByCat[c].cost}; });
  const cats=Array.from(new Set([...Object.keys(estByCat),...Object.keys(actByCat)]));
  return cats.map(c=>{
    const est=estByCat[c]||{hours:0,cost:0}, act=actByCat[c]||{hours:0,cost:0};
    const varCost=act.cost-est.cost; const varPct=est.cost?(varCost/est.cost*100):(act.cost?100:0);
    return {category:c, estHours:est.hours, actHours:act.hours, estCost:est.cost, actCost:act.cost, varCost, varPct};
  });
}
function computePartsVariance(){
  const estByDesc={};
  currentWO.partsLines.forEach(p=>{ estByDesc[p.description]=estByDesc[p.description]||{qty:0,cost:0}; estByDesc[p.description].qty+=num(p.qty); estByDesc[p.description].cost+=num(p.qty)*num(p.unit_cost); });
  const actByDesc={};
  (currentWO.materialsIssued||[]).forEach(a=>{ actByDesc[a.description]=actByDesc[a.description]||{qty:0,cost:0}; actByDesc[a.description].qty+=num(a.qty); actByDesc[a.description].cost+=num(a.line_total); });
  const descs=Array.from(new Set([...Object.keys(estByDesc),...Object.keys(actByDesc)]));
  return descs.map(d=>{
    const est=estByDesc[d]||{qty:0,cost:0}, act=actByDesc[d]||{qty:0,cost:0};
    const varCost=act.cost-est.cost; const varPct=est.cost?(varCost/est.cost*100):(act.cost?100:0);
    return {description:d, estQty:est.qty, actQty:act.qty, estCost:est.cost, actCost:act.cost, varCost, varPct};
  });
}

/* ===================== Rendering ===================== */
function quoteBadge(status){ return `<span class="badge st-${status}">${esc(QUOTE_STATUS_LABEL[status]||status)}</span>`; }
function woBadge(status){ const cls='wo-'+String(status).replace(/\s+/g,''); return `<span class="badge ${cls}">${esc(status)}</span>`; }
function docBadge(status){ return `<span class="badge ${status}">${status==='void'?'VOID':'ACTIVE'}</span>`; }

async function goView(v){
  if(!(await verifyStillActive())) return;
  state.view=v; state.woId=null;
  if(v==='dashboard'||v==='register'||v==='leadtime'||v==='production'||v==='repair') await loadWorkOrders();
  if(v==='dashboard'){ state.qaOpen=false; await loadAwaitingJobOrders(); }
  if(v==='inventory'){ await Promise.all([loadInventory(), loadCostCentres(), loadInvTxns(), loadWorkOrders(), loadSuppliers(), loadGrns(), loadMivs()]); }
  if(v==='settings'){ await Promise.all([loadCustomers(), loadSuppliers()]); }
  if(v==='customers'){ state.view='settings'; state.settingsTab='customers'; await Promise.all([loadCustomers(), loadSuppliers()]); }
  if(v==='repair'){ await loadJobCards(); await loadCrfs(); await loadDats(); await loadDars(); }
  render();
}
async function openWo(id, tab){ await loadWoBundle(id); state.view='wo-detail'; state.woId=id; state.tab=tab||'overview'; render(); }
function setTab(tab){ state.tab=tab; render(); }
function setRegisterFilter(f){ state.registerFilter=f; render(); }
function filterWoTable(){
  const q=(document.getElementById('woSearch')?.value||'').trim().toLowerCase();
  const c=(document.getElementById('woCustomer')?.value||'').toLowerCase();
  const fl=!!(document.getElementById('woFlagOnly')||{}).checked;
  const rows=document.querySelectorAll('#woRegTable tbody tr');
  let shown=0;
  rows.forEach(tr=>{
    const sd=tr.getAttribute('data-s')||''; const cu=tr.getAttribute('data-cust')||'';
    const ok=(!q||sd.includes(q)) && (!c||cu===c) && (!fl||tr.getAttribute('data-flag')==='1');
    tr.style.display=ok?'':'none'; if(ok) shown++;
  });
  const cnt=document.getElementById('woCount'); if(cnt) cnt.textContent='Showing '+shown+' of '+rows.length;
}
function clearWoFilter(){ const s=document.getElementById('woSearch'); const c=document.getElementById('woCustomer'); const fl=document.getElementById('woFlagOnly'); if(s)s.value=''; if(c)c.value=''; if(fl)fl.checked=false; filterWoTable(); }
async function goReg(f){ state.registerFilter=f; state.view='register'; state.woId=null; render(); }

function toggleNav(g){ state.navOpen[g]=!state.navOpen[g]; render(); }
function render(){
  const nav=document.getElementById('topnav');
  const A=c=>c?'active':'';
  const reg=f=>state.view==='register'&&state.registerFilter===f;
  const repOpen = state.navOpen.reports || state.view==='leadtime' || state.view==='production';
  const helpOpen = state.navOpen.help || state.view==='help';
  nav.innerHTML = `
    <button class="${A(state.view==='dashboard')}" onclick="goView('dashboard')">Dashboard</button>
    <button class="${A(state.view==='register')}" onclick="goView('register')">WIP Register</button>
    <button class="${A(state.view==='repair')}" onclick="goView('repair')">Repair Process</button>
    <div class="nav-group ${repOpen?'open':''}" onclick="toggleNav('reports')"><span class="nav-caret">${repOpen?'▾':'▸'}</span> Reports</div>
    ${repOpen?`<button class="nav-sub ${A(state.view==='leadtime')}" onclick="goView('leadtime')">Lead Time</button>
    <button class="nav-sub ${A(state.view==='production')}" onclick="goView('production')">Production Summary</button>`:''}
    ${canInventory()?`<button class="${A(state.view==='inventory')}" onclick="goView('inventory')">Inventory</button>`:''}
    ${(canManageSettings()||canMasterData()||canManageIdentity())?`<button class="${A(state.view==='settings')}" onclick="goView('settings')">Settings</button>`:''}
    <div class="nav-group ${helpOpen?'open':''}" onclick="toggleNav('help')"><span class="nav-caret">${helpOpen?'▾':'▸'}</span> Help</div>
    ${helpOpen?`<button class="nav-sub ${A(state.view==='help')}" onclick="goView('help')">Help &amp; Guide</button>`:''}`;
  const main=document.getElementById('main');
  if(state.view==='wo-detail' && !(currentWO && currentWO.wo)) state.view='dashboard';
  if(state.view==='dashboard') main.innerHTML = renderDashboardHTML();
  else if(state.view==='register') main.innerHTML = renderRegisterHTML();
  else if(state.view==='wo-detail') main.innerHTML = renderWoDetailHTML();
  else if(state.view==='settings') main.innerHTML = renderSettingsHTML();
  else if(state.view==='help') main.innerHTML = renderHelpHTML();
  else if(state.view==='inventory') main.innerHTML = renderInventoryHTML();
  else if(state.view==='leadtime') main.innerHTML = renderLeadTimeHTML();
  else if(state.view==='production') main.innerHTML = renderProductionHTML();
  else if(state.view==='repair') main.innerHTML = renderRepairHTML();
  const nol = document.getElementById('labItemSelect'); // no-op guard, kept for symmetry
}

function isSalesWO(wo){ return wo && ['NEW CYLINDER','REMAN CYLINDER','PARTS','SCRAP'].includes(wo.wo_type); }
function filteredWorkOrders(filter){
  const workOrders = scopedWorkOrders();   // workshop switch (RRSC)
  switch(filter){
    // Status tabs are status-only: every job type appears (standard, warranty,
    // internal, fabrication and sales). The type tabs below are the type views.
    case 'INPROGRESS': return workOrders.filter(w=>w.wo_status==='IN PROGRESS');
    case 'COMPLETED':  return workOrders.filter(w=>w.wo_status==='COMPLETED');
    case 'ONHOLD':     return workOrders.filter(w=>w.wo_status==='ON HOLD');
    case 'WARRANTY':   return workOrders.filter(w=>w.wo_type==='WARRANTY');
    case 'INTERNAL':   return workOrders.filter(w=>w.wo_type==='INTERNAL');
    case 'SALES':      return workOrders.filter(w=>isSalesWO(w));
    // Gate 3 queue: invoiced but not yet confirmed delivered.
    case 'PENDINGDEL': return workOrders.filter(w=>w.wo_status==='COMPLETED' && !w.delivery_date);
    default: return workOrders;
  }
}

function formRowsHTML(list, includeCompletedCols){
  return list.map(w=>{
    const age = w.date_received ? daysBetween(w.date_received, nowISO()) : null;
    const _sblob = ((w.wo_number||'')+' '+(w.customer||'')+' '+(w.description||'')+' '+(w.component||'')+' '+(w.serial_no||'')+' '+(w.unit||'')+' '+(w.part_number||'')+' '+(w.quotation_no||'')+' '+(w.po_number||'')+' '+(w.oem_part_no||'')+' '+(w.product_sn||'')+' '+(w.machine_sn||'')+' '+(w.fleet_no||'')).toLowerCase().replace(/"/g,'');
    const _tShort={'STANDARD':'Standard','WARRANTY':'Warranty','INTERNAL':'Internal','FABRICATION':'Fabrication',
      'NEW CYLINDER':'Sale · New','REMAN CYLINDER':'Sale · Reman','PARTS':'Sale · Parts','SCRAP':'Sale · Scrap'}[w.wo_type]||w.wo_type||'—';
    const _tCls=isSalesWO(w)?'b-gold':(w.wo_type==='FABRICATION'?'b-blue':(w.wo_type==='STANDARD'?'b-green':'b-grey'));
    return `<tr data-s="${esc(_sblob)}" data-cust="${esc((w.customer||'').toLowerCase().replace(/"/g,''))}" data-flag="${w.destination_changed?'1':''}">
      <td><button class="link" onclick="openWo(${w.id})">${esc(w.wo_number)}</button>${w.no_core?' <span class="badge b-grey" title="No core or material received">NO CORE</span>':''}</td>
      <td><span class="badge ${_tCls}">${esc(_tShort)}</span></td>
      <td style="white-space:nowrap">${rrscPill(w)}</td>
      <td>${esc(w.description||'—')}</td>
      <td>${fmtDate(w.date_received)}</td>
      <td>${esc(w.customer||'—')}</td>
      <td>${esc(w.unit||'—')}</td>
      <td>${esc(w.component||'—')}</td>
      <td>${esc(w.oem_part_no||w.part_number||'—')}</td>
      <td>${esc(w.material_no||'—')}</td>
      <td>${esc(w.rfq_no||'—')}</td>
      <td>${fmtDate(w.date_disassembly)}</td>
      <td>${fmtDate(w.date_inspection)}</td>
      <td>${fmtDate(w.date_dar_received)}</td>
      <td>${esc(w.quotation_no||'—')}</td>
      <td>${fmtDate(w.date_quoted)}</td>
      <td>${w.quoted_amount!=null? fmtMoney(w.quoted_amount, w.currency): '—'}</td>
      <td>${esc(w.po_number||'—')}</td>
      <td>${fmtDate(w.po_date)}</td>
      <td><span class="badge">${esc(jobProgressLadder(w))}</span></td>
      ${includeCompletedCols? `
      <td>${fmtDate(w.invoice_date)}</td>
      <td>${esc(w.invoice_no||'—')}</td>
      <td>${w.invoice_amount!=null? fmtMoney(w.invoice_amount, w.currency):'—'}</td>
      <td>${w.production_cost!=null? fmtMoney(w.production_cost, w.currency):'—'}</td>
      <td>${w.invoice_amount!=null && w.production_cost!=null? fmtMoney(w.invoice_amount-w.production_cost, w.currency):'—'}</td>` : ''}
      <td>${esc(w.comments||'')}</td>
    </tr>`;
  }).join('');
}

/* ===================== "What needs you" quick actions =====================
   Built only from data the Dashboard already has (work orders + inventory)
   plus a small query for Job Orders awaiting a WO. Visibility follows the same
   permission helpers as the rest of the app, so it always agrees with the
   Repair Permissions matrix (and Admin sees everything).                    */
// Collapsed by default, and re-collapses every time you land on the Dashboard.
function qaOpen(){ return !!state.qaOpen; }
function toggleQuickActions(){ state.qaOpen=!state.qaOpen; render(); }
async function refreshQuickActions(){ await Promise.all([loadWorkOrders(), loadInventory(), loadAwaitingJobOrders()]); render(); toast('Refreshed.'); }
function goReceiving(){ state.repairStage='Receiving'; goView('repair'); }
function goInventoryItems(){ state.invTab='items'; goView('inventory'); }

function buildQuickActions(){
  const A=[]; const inProg=w=>w.wo_status==='IN PROGRESS';
  const chip=(w,tab)=>({text:w.wo_number||('#'+w.id), sub:w.customer||'', go:`openWo(${w.id},'${tab}')`});
  const add=(key,label,tone,items,allGo)=>{ if(items.length) A.push({key,label,tone,items,allGo}); };

  if(canApproveReject()){
    add('appr','Costing awaiting approval','b-gold',
      workOrders.filter(w=>w.quote_status==='PendingODApproval').map(w=>chip(w,'quote')));
  }
  if(canBuildQuote()){
    add('rej','Costing rejected — revise','b-gold',
      workOrders.filter(w=>!isSalesWO(w) && w.quote_status==='Rejected').map(w=>chip(w,'quote')));
    add('draft','Costing to build','b-blue',
      workOrders.filter(w=>!isSalesWO(w) && inProg(w) && (!w.quote_status || w.quote_status==='Draft')).map(w=>chip(w,'quote')));
  }
  if(canCreateWO() && awaitingJos.length){
    add('jo','Job Orders awaiting a Work Order','b-blue',
      awaitingJos.map(c=>({text:c.job_order_no||c.crf_no||('#'+c.id), sub:c.customer||c.core_description||'', go:'goReceiving()'})),
      'goReceiving()');
  }
  if(canMarkInvoiced()){
    add('inv','Ready to invoice','b-green',
      workOrders.filter(w=>w.wo_status!=='COMPLETED' && (isSalesWO(w) || w.quote_status==='Approved')).map(w=>chip(w,'overview')));
  }
  if(canEditDispatch()){
    add('disp','Invoiced — ready to dispatch (generate docket)','b-blue',
      workOrders.filter(w=>w.wo_status==='COMPLETED' && !w.dispatched_at && !w.delivery_date).map(w=>chip(w,'overview')));
    add('pod','Dispatched — awaiting signed docket','b-grey',
      workOrders.filter(w=>w.wo_status==='COMPLETED' && w.dispatched_at && !w.delivery_date).map(w=>chip(w,'overview')));
  }
  if(canInventory()){
    const low=inventory.filter(i=>num(i.min_level)>0 && num(i.qty_on_hand)<=num(i.min_level));
    add('low','Low stock — at or below minimum','b-gold',
      low.map(i=>({text:i.sku||i.description, sub:'on hand '+num(i.qty_on_hand), go:'goInventoryItems()'})),
      'goInventoryItems()');
  }
  return A;
}

function renderQuickActionsHTML(){
  const acts=buildQuickActions();
  const total=acts.reduce((s,a)=>s+a.items.length,0);
  const open=qaOpen();
  const head=`<div class="card-title" style="display:flex;align-items:center;gap:8px;cursor:pointer;margin:0" onclick="toggleQuickActions()">
      <span style="font-size:11px">${open?'▾':'▸'}</span> What needs you
      ${total?`<span class="badge b-gold">${total}</span>`:''}
      <span class="small-text" style="font-weight:400">— for your role${hasRole('Admin')?' (Admin: all roles)':''}</span>
      <span style="margin-left:auto;font-weight:400;font-size:11px;color:var(--gray-500)">${open?'click to collapse':'click to expand'}</span>
    </div>`;
  if(!total){
    return `<div class="card" style="border-left:4px solid var(--green,#2e7d32)">${head}
      ${open?'<div class="note" style="margin-top:6px">All clear — nothing is waiting on you right now.</div>':''}</div>`;
  }
  const rows=acts.map(a=>{
    const shown=a.items.slice(0,10);
    const more=a.items.length-shown.length;
    return `<div style="padding:9px 0;border-top:1px solid var(--line)">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:5px">
        <span class="badge ${a.tone}">${a.items.length}</span>
        <b>${esc(a.label)}</b>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px">
        ${shown.map(it=>`<button class="btn sm ghost" onclick="${it.go}" title="${esc(it.sub||'')}" style="margin:0">${esc(it.text)}</button>`).join('')}
        ${more>0?`<span class="small-text" style="align-self:center">+${more} more${a.allGo?'':' — open the WIP Register'}</span>`:''}
      </div></div>`;
  }).join('');
  return `<div class="card" style="border-left:4px solid var(--orange)">
    ${head}
    ${open?`${rows}
      <div class="btn-row" style="margin-top:10px"><button class="btn ghost sm" onclick="refreshQuickActions()">Refresh</button></div>
      <div class="note" style="margin-top:4px">Counts are from the data loaded when this page opened — press Refresh if someone else has just actioned something.</div>`:''}
  </div>`;
}

function renderDashboardHTML(){
  const inProgress = filteredWorkOrders('INPROGRESS');
  const count = f => filteredWorkOrders(f).length;
  return `
  <div class="page-header">
    <div><h2 class="page">Command Center Dashboard</h2><div class="sub">Live data — every in-progress job (repair, fabrication and sales).</div></div>
    <div class="btn-row">
      ${workshopSwitchHTML()}
      <button class="btn ghost sm" onclick="exportRegisterToExcel('INPROGRESS')">Export</button>
    </div>
  </div>
  ${renderQuickActionsHTML()}
  <div class="kpi-row">
    <div class="kpi k-orange"><div class="num">${scopedWorkOrders().length}</div><div class="lbl">Total Work Orders</div></div>
    <div class="kpi k-blue"><div class="num">${count('INPROGRESS')}</div><div class="lbl">In Progress</div></div>
    <div class="kpi k-gold"><div class="num">${count('ONHOLD')}</div><div class="lbl">On Hold</div></div>
    <div class="kpi k-green"><div class="num">${count('COMPLETED')}</div><div class="lbl">Completed</div></div>
    <div class="kpi k-red"><div class="num">${scopedWorkOrders().filter(w=>w.quote_status==='PendingODApproval').length}</div><div class="lbl">Pending OD Approval</div></div>
  </div>
  <div class="card">
    <div class="card-title">In-Progress Work Orders</div>
    ${inProgress.length===0? '<div class="empty">Nothing in progress. Start a job in Repair Process ▸ Receiving.</div>' : `
    <div class="table-wrap"><table>
      <thead><tr><th>WO #</th><th>Type</th><th>Work → Destination</th><th>Description</th><th>Date Recv'd</th><th>Customer</th><th>Unit</th><th>Component</th><th>Part No.</th><th>Material No.</th><th>RFQ #</th><th>Disassembly</th><th>Inspection</th><th>DAR Rec'd</th><th>Quotation No.</th><th>Date Quoted</th><th>Quoted Amount</th><th>PO #</th><th>PO Date</th><th>Job In Progress</th><th>Comments</th></tr></thead>
      <tbody>${formRowsHTML(inProgress,false)}</tbody>
    </table></div>`}
  </div>`;
}

function renderRegisterHTML(){
  const f = state.registerFilter;
  const list = filteredWorkOrders(f);
  const isCompleted = f==='COMPLETED';
  const tabs = [['INPROGRESS','In Progress'],['ONHOLD','On Hold'],['PENDINGDEL','Pending Delivery'],['COMPLETED','Completed'],['SALES','Sales'],['WARRANTY','Warranty'],['INTERNAL','Internal']];
  const custs = [...new Set(list.map(w=>w.customer).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  return `
  <div class="page-header">
    <div><h2 class="page">WIP Register</h2><div class="sub">One register, many views — every row below is the same work_orders table, just filtered.</div></div>
    <div class="btn-row">
      ${workshopSwitchHTML()}
      <button class="btn ghost sm" onclick="exportRegisterToExcel('${f}')">Export this view</button>
    </div>
  </div>
  <div class="tabs">${tabs.map(([k,l])=>`<button class="${f===k?'active':''}" onclick="setRegisterFilter('${k}')">${esc(l)} (${filteredWorkOrders(k).length})</button>`).join('')}</div>
  ${list.length? `<div class="filter-bar" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0 4px">
    <input id="woSearch" type="text" placeholder="Search WO #, customer, description, serial, OEM part no, PO…" oninput="filterWoTable()" style="flex:1;min-width:240px;padding:7px 10px;border:1px solid var(--line,#ccc);border-radius:6px">
    <select id="woCustomer" onchange="filterWoTable()" style="padding:7px 10px;border-radius:6px"><option value="">All customers</option>${custs.map(c=>`<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select>
    ${rrscRegisterFiltersHTML()}
    <button class="btn ghost sm" onclick="clearWoFilter()">Clear</button>
    <span id="woCount" class="sub"></span>
  </div>`:''}
  <div class="card">
    ${f==='PENDINGDEL' ? renderPendingDeliveryTable(list) :
      (list.length===0? '<div class="empty">No work orders in this view.</div>' : `
    <div class="table-wrap"><table id="woRegTable">
      <thead><tr><th>WO #</th><th>Type</th><th>Work → Destination</th><th>Description</th><th>Date Recv'd</th><th>Customer</th><th>Unit</th><th>Component</th><th>Part No.</th><th>Material No.</th><th>RFQ #</th><th>Disassembly</th><th>Inspection</th><th>DAR Rec'd</th><th>Quotation No.</th><th>Date Quoted</th><th>Quoted Amount</th><th>PO #</th><th>PO Date</th><th>Job In Progress</th>
      ${isCompleted? '<th>Invoice Date</th><th>Invoice No.</th><th>Invoice Amount</th><th>Production Cost</th><th>Margin</th>':''}
      <th>Comments</th></tr></thead>
      <tbody>${formRowsHTML(list, isCompleted)}</tbody>
    </table></div>`)}
  </div>`;
}

// Gate 3 queue — invoiced jobs waiting to be released, then confirmed delivered.
function renderPendingDeliveryTable(list){
  if(!list.length) return '<div class="empty">Nothing awaiting delivery — every invoiced job has been delivered.</div>';
  const canD=canEditDispatch(), canM=canMarkInvoiced();
  const rows=list.map(w=>{
    const dispatched=!!w.dispatched_at;
    return `<tr>
      <td><button class="link" onclick="openWo(${w.id})">${esc(w.wo_number)}</button></td>
      <td>${esc(w.customer||'—')}</td>
      <td>${esc(w.description||w.component||'—')}</td>
      <td>${esc(w.invoice_no||'—')}</td>
      <td>${fmtDate(w.invoice_date)}</td>
      <td>${dispatched?`<span class="badge b-blue">DISPATCHED</span> <span class="small-text">${fmtDate(w.dispatched_at)}</span>`:'<span class="badge b-gold">AWAITING DISPATCH</span>'}</td>
      <td class="right">
        ${canD?`<button class="btn sm ${dispatched?'ghost':'success'}" onclick="openDispatchModal(${w.id},'dispatch')">${dispatched?'Reprint docket':'Delivery Docket'}</button>`:''}
        ${(dispatched&&canM)?` <button class="btn sm" onclick="openWo(${w.id})">Mark Delivered</button>`:''}
      </td></tr>`;
  }).join('');
  return `<div class="note" style="margin-bottom:8px">Gate 3 — these jobs are <b>invoiced</b> and cleared to leave. Generate the Delivery Docket to release them, then record <b>Mark Delivered</b> when the signed docket comes back.</div>
  <div class="table-wrap"><table><thead><tr><th>WO #</th><th>Customer</th><th>Item</th><th>Invoice No.</th><th>Invoice Date</th><th>Status</th><th></th></tr></thead>
  <tbody>${rows}</tbody></table></div>`;
}

function showNewWoModal(prefill){
  prefill = prefill || null;
  const v = f => prefill && prefill[f]!=null ? String(prefill[f]).replace(/"/g,'&quot;') : '';
  const backdrop=document.createElement('div'); backdrop.className='modal-backdrop';
  backdrop.innerHTML = `<div class="modal wide"><h2>New Work Order</h2>
    ${prefill? `<p class="sub">Prefilled from Job Order <b>${esc(prefill.crf_no||'')}</b>.</p>` : `<p class="sub">Start this from a Job Order Record in Receiving.</p>`}
    ${(prefill&&prefill.record_type==='NOCORE')?`<div style="background:#fdecea;border:1px solid #f5c2bd;color:#a3271b;font-weight:800;letter-spacing:.5px;padding:9px 12px;border-radius:6px;margin:8px 0;text-align:center">NO CORE OR MATERIAL RECEIVED${prefill.no_core_reason?`<div style="font-weight:400;letter-spacing:0;font-size:12px;margin-top:3px">${esc(prefill.no_core_reason)}</div>`:''}</div>`:''}
    <div class="field"><label>Job type</label>
      <select id="nwType">${(prefill&&prefill.record_type==='NOCORE')? '<option value="FABRICATION">Fabrication (built from scratch — quoted job)</option><option value="INTERNAL">Internal (reman for stock)</option><option value="NEW CYLINDER">Sale - New Cylinder</option><option value="REMAN CYLINDER">Sale - Reman Cylinder</option><option value="PARTS">Sale - Parts</option><option value="SCRAP">Sale - Scrap</option>' : '<option value="STANDARD">Standard (customer job)</option><option value="WARRANTY">Warranty (no-charge rework)</option>'}</select>
      <div class="note" style="margin-top:4px">Fabrication skips Disassembly &amp; Inspection but still needs a Costing Worksheet and OD approval. Sales skip the repair route entirely.</div>
    </div>
    <div class="field"><label>Work Order Number *</label><input id="nwWoNo" type="text" value="${v('wo_number')}" placeholder="Enter your Work Order Number"></div>
    <div class="grid grid-2">
      <div class="field"><label>Description</label><input id="nwDesc" type="text" value="${v('description')}" placeholder="e.g. Cylinder rebuild"></div>
      <div class="field"><label>Customer</label><input id="nwCustomer" list="custDatalist" type="text" value="${v('customer')}"></div>
      <div class="field"><label>Unit (machine/equipment)</label><input id="nwUnit" type="text" value="${v('unit')}"></div>
      <div class="field"><label>Component</label><input id="nwComponent" type="text" value="${v('component')}"></div>
      <div class="field"><label>Part number</label><input id="nwPartNo" type="text"></div>
      <div class="field"><label>Material no.</label><input id="nwMatNo" type="text"></div>
      <div class="field"><label>RFQ #</label><input id="nwRfq" type="text"></div>
      <div class="field"><label>Model</label><input id="nwModel" type="text" value="${v('model')}"></div>
      <div class="field"><label>OEM / Customer Serial (optional)</label><input id="nwSerial" type="text" value="${v('serial_no')}"></div>
      <div class="field"><label>Warranty against Sale WO # (optional)</label><input id="nwWarranty" type="text" placeholder="original sale WO for a warranty claim"></div>
      <div class="field"><label>Contact person / phone</label><input id="nwContact" type="text" value="${v('contact')}"></div>
      <div class="field"><label>Date received</label><input id="nwDateRecv" type="date" value="${prefill&&prefill.date_received?prefill.date_received:todayISO()}"></div>
      <div class="field"><label>Quantity</label><input id="nwQty" type="number" min="1" value="${prefill&&prefill.quantity?prefill.quantity:1}"></div>
    </div>
    ${rrscNewWoHTML(prefill)}
    ${customersDatalist()}
    <div class="btn-row"><button class="btn" id="nwCreate">Create Work Order</button><button class="btn ghost" id="nwCancel">Cancel</button></div>
  </div>`;
  document.body.appendChild(backdrop);
  if(prefill && prefill.wo_type){ backdrop.querySelector('#nwType').value=prefill.wo_type; }
  rrscNewWoInit(backdrop);
  backdrop.querySelector('#nwCancel').onclick=()=>backdrop.remove();
  backdrop.querySelector('#nwCreate').onclick=async ()=>{
    const d = {
      wo_type: backdrop.querySelector('#nwType').value,
      wo_number: backdrop.querySelector('#nwWoNo').value.trim(),
      warranty_against_wo: (backdrop.querySelector('#nwWarranty')&&backdrop.querySelector('#nwWarranty').value.trim())||null,
      description: backdrop.querySelector('#nwDesc').value.trim(),
      customer: backdrop.querySelector('#nwCustomer').value.trim(),
      unit: backdrop.querySelector('#nwUnit').value.trim(),
      component: backdrop.querySelector('#nwComponent').value.trim(),
      part_number: backdrop.querySelector('#nwPartNo').value.trim(),
      material_no: backdrop.querySelector('#nwMatNo').value.trim(),
      rfq_no: backdrop.querySelector('#nwRfq').value.trim(),
      model: backdrop.querySelector('#nwModel').value.trim(),
      serial_no: backdrop.querySelector('#nwSerial').value.trim(),
      contact: backdrop.querySelector('#nwContact').value.trim(),
      date_received: backdrop.querySelector('#nwDateRecv').value,
      quantity: parseInt(backdrop.querySelector('#nwQty').value)||1
    };
    if(!d.wo_number){ toast('Please enter the Work Order Number first.'); backdrop.querySelector('#nwWoNo').focus(); return; }
    if(d.wo_type==='STANDARD' && !d.customer){ toast('Customer is required for a standard job.'); return; }
    if(!rrscNewWoCollect(d, prefill)) return;
    if(prefill){
      d.crf_id=prefill.crf_id; d.crf_no=prefill.crf_no; d.crf_na=false;
      d.no_core = prefill.record_type==='NOCORE';
      d.no_core_reason = prefill.no_core_reason||null;
    } else {
      toast('Start this from a Job Order Record in Receiving.'); return;
    }
    const wo = await createWorkOrderDb(d);
    if(!wo) return;
    if(prefill && prefill.crf_id){
      await sb.from('crf').update({status:'Converted', work_order_id:wo.id}).eq('id', prefill.crf_id);
      await copyCrfPhotosToWo(prefill.crf_id, wo.id);
    }
    backdrop.remove();
    await openWo(wo.id,'overview');
    toast('Work Order '+wo.wo_number+' created'+(d.crf_no?' (from '+d.crf_no+')':'')+'.');
  };
}

// A sale's lines ARE the stock issued to it. Qty + COGS come from the ledger
// (weighted-average cost); only the sell price is entered here. Sales with no
// stock movement (scrap, direct-ship) fall back to the manual fields.
// Built straight from the ledger by item_id (never by description — two items
// can share a description and the price would attach to the wrong one).
function saleLinesFor(wo){
  const prices={}; (currentWO.saleLines||[]).forEach(l=>{ prices[l.item_id]=num(l.unit_sell); });
  const by={};
  (currentWO.invTxns||[]).forEach(t=>{
    if(!['ISSUE','RETURN'].includes(t.txn_type)) return;
    const sign=(t.txn_type==='ISSUE')?1:-1;
    const k=t.item_id;
    by[k]=by[k]||{item_id:k, qty:0, cogs:0};
    by[k].qty  += sign*num(t.qty);
    by[k].cogs += sign*num(t.line_value);
  });
  return Object.values(by).filter(r=>Math.abs(r.qty)>1e-9).map(r=>{
    const it=_invItem(r.item_id);
    const sell=num(prices[r.item_id]||0);
    return {item_id:r.item_id, pn:(it&&it.sku)||'', description:(it&&it.description)||('Item #'+r.item_id),
            qty:r.qty, unit_cost: r.qty? round2(r.cogs/r.qty):0, cogs:round2(r.cogs),
            unit_sell:sell, total:round2(r.qty*sell)};
  });
}
async function updateSaleLinePrice(woId, itemId, value){
  if(!canBuildQuote()) return toast('You do not have permission to set the sell price.');
  const unit_sell=num(value);
  const {error}=await sb.from('wo_sale_lines')
    .upsert({work_order_id:Number(woId), item_id:Number(itemId), unit_sell, created_by:authUser.email, updated_at:nowISO()},
            {onConflict:'work_order_id,item_id'});
  if(error) return toast('Could not save price: '+error.message);
  await loadWoBundle(woId); render();
}

function renderSaleTab(){
  const wo=currentWO.wo; const m=v=>fmtMoney(v,wo.currency);
  const editable = canBuildQuote() && wo.wo_status!=='COMPLETED';
  const lines=saleLinesFor(wo);
  const fromStock=lines.length>0;

  // Totals: from the ledger when stock was issued, otherwise the manual fields.
  const mQty=num(wo.sale_qty)||0, mCost=num(wo.sale_unit_cost)||0, mSell=num(wo.sale_unit_sell)||0;
  const total = fromStock? lines.reduce((s,l)=>s+l.total,0) : mQty*mSell;
  const cogs  = fromStock? lines.reduce((s,l)=>s+l.cogs,0)  : mQty*mCost;
  const margin= total-cogs;
  const pct   = total>0? (margin/total*100):0;

  const rows=lines.map(l=>`<tr>
    <td>${esc(l.pn||'')}</td><td>${esc(l.description)}</td>
    <td class="right">${l.qty}</td>
    <td class="right">${m(l.unit_cost)}</td>
    <td class="right">${m(l.cogs)}</td>
    <td class="right">${(editable&&l.item_id!=null)?`<input ${MONEY_IN} style="width:110px;text-align:right" value="${fmtNum(l.unit_sell)}" onchange="updateSaleLinePrice(${wo.id},${l.item_id},this.value)">`:m(l.unit_sell)}</td>
    <td class="right">${m(l.total)}</td>
    <td class="right ${l.total-l.cogs<0?'neg':''}">${m(l.total-l.cogs)}</td>
  </tr>`).join('');

  return `
  <div class="card"><div class="card-title">Sale — ${esc(wo.wo_type)} ${fromStock?'<span class="badge b-green">FROM STOCK</span>':'<span class="badge b-grey">manual</span>'}</div>
    <div class="grid grid-2">
      <div class="field"><label>Sale description</label><input type="text" value="${esc(wo.sale_description||wo.description||'')}" ${editable?'':'disabled'} onchange="updateWoFieldDb(${wo.id},'sale_description',this.value)"></div>
      <div class="field"><label>Serial No. (warranty trace)</label><input type="text" value="${esc(wo.serial_no||'')}" ${editable?'':'disabled'} onchange="updateWoFieldDb(${wo.id},'serial_no',this.value)"></div>
    </div>
  </div>

  <div class="card"><div class="card-title">Items from stock <span class="small-text">— issued against this sale; cost is the weighted-average at issue</span></div>
    <div class="table-wrap"><table>
      <thead><tr><th>PN</th><th>Description</th><th class="right">Qty</th><th class="right">Unit cost</th><th class="right">COGS</th><th class="right">Unit sell</th><th class="right">Line total</th><th class="right">Margin</th></tr></thead>
      <tbody>${rows||'<tr><td colspan="8" class="note">No stock issued to this sale yet.</td></tr>'}</tbody>
    </table></div>
    <div class="btn-row" style="margin-top:10px">
      ${(canInventory() && wo.wo_status!=='COMPLETED')?`<button class="btn sm" onclick="goInventoryIssue(${wo.id})">Issue from stock →</button>`:''}
      ${lines.length?`<button class="btn ghost sm" onclick="exportMaterialsIssued(${wo.id})">Print issued list</button>`:''}
    </div>
    <div class="note" style="margin-top:6px">Pull the unit from <b>Inventory ▸ Issue</b> against this Work Order — that decrements stock, prints a Material Issue Voucher and sets the COGS here automatically. ${wo.wo_status==='COMPLETED'?'<b>This sale is invoiced — stock movements are locked.</b>':'Issue the stock <b>before</b> invoicing; invoiced jobs are locked.'}</div>
  </div>

  ${!fromStock?`<div class="card"><div class="card-title">Manual sale <span class="small-text">— for scrap or items not held in stock</span></div>
    <div class="grid grid-2">
      <div class="field"><label>Quantity</label><input type="number" step="1" value="${mQty}" ${editable?'':'disabled'} onchange="updateWoFieldDb(${wo.id},'sale_qty',this.value)"></div>
      <div class="field"><label>Unit Cost (COGS)</label><input ${MONEY_IN} value="${fmtNum(mCost)}" ${editable?'':'disabled'} onchange="updateWoFieldDb(${wo.id},'sale_unit_cost',this.value)"></div>
      <div class="field"><label>Unit Sell Price</label><input ${MONEY_IN} value="${fmtNum(mSell)}" ${editable?'':'disabled'} onchange="updateWoFieldDb(${wo.id},'sale_unit_sell',this.value)"></div>
    </div>
    <div class="note" style="margin-top:6px">Use this only when nothing is pulled from inventory. As soon as stock is issued, these fields are ignored and the ledger becomes the source of truth.</div>
  </div>`:''}

  <div class="kpi-row" style="margin-top:12px;">
    <div class="kpi k-blue"><div class="num">${m(total)}</div><div class="lbl">Sale Total</div></div>
    <div class="kpi k-gold"><div class="num">${m(cogs)}</div><div class="lbl">COGS</div></div>
    <div class="kpi k-green"><div class="num">${m(margin)}</div><div class="lbl">Margin (${pct.toFixed(1)}%)</div></div>
  </div>`;
}
/* ===================== Work Order Detail ===================== */
function renderWoDetailHTML(){
  const wo = currentWO.wo;
  let actions = (canCreateWO() && wo.wo_status!=='COMPLETED') ? `<button class="btn ghost" onclick="showEditWoModal(${wo.id})">Edit WO</button> ` : '';
  if(!isSalesWO(wo) && wo.quote_status==='Draft' && canBuildQuote()) actions+=`<button class="btn" onclick="submitForApproval()">Submit for OD Approval</button>`;
  if(!isSalesWO(wo) && wo.quote_status==='Rejected' && canBuildQuote()) actions+=`<button class="btn" onclick="resumeEditingDb()">Resume Editing</button>`;
  if(!isSalesWO(wo) && wo.quote_status==='PendingODApproval' && canApproveReject()) actions+=`<button class="btn success" onclick="approveQuoteDb()">Approve</button> <button class="btn danger" onclick="rejectQuoteDb()">Reject</button>`;
  if(!isSalesWO(wo) && wo.quote_status==='Approved' && canApproveReject()) actions+=`<button class="btn ghost" onclick="reopenApprovedDb()">Reopen (new revision)</button>`;
  if((isSalesWO(wo) || wo.quote_status==='Approved') && wo.wo_status!=='COMPLETED' && canMarkInvoiced()) actions+=`<button class="btn" onclick="markInvoicedModal()">Mark Invoiced</button>`;
  // Internal reman: no customer, no invoice — it closes by going INTO stock.
  if(wo.wo_type==='INTERNAL' && wo.wo_status!=='COMPLETED' && hasRole('Admin','Workshop Manager','Warehouse Manager','Accounting'))
    actions+=`<button class="btn success" onclick="openCompleteToStockModal(${wo.id})">Complete to Stock</button>`;
  // Gate 3 — dispatch is an action on an INVOICED job (it is not a repair stage).
  if(wo.wo_status==='COMPLETED' && !wo.delivery_date && canEditDispatch())
    actions+=`<button class="btn ${wo.dispatched_at?'ghost':'success'}" onclick="openDispatchModal(${wo.id},'dispatch')">${wo.dispatched_at?'Reprint Delivery Docket':'DISPATCH — Delivery Docket'}</button>`;
  if(wo.wo_status==='COMPLETED' && !wo.delivery_date && canMarkInvoiced()) actions+=`<button class="btn" onclick="markDeliveredModal()">Mark Delivered</button>`;
  const tabs = isSalesWO(wo) ? [['overview','Overview'],['sale','Sale'],['documents','Documents'],['history','History']] : [['overview','Overview'],['quote','Costing Worksheet'],['documents','Documents'],['actuals','Actuals & Variance'],['history','History']];
  return `
  <div class="page-header">
    <div><h2 class="page">${esc(wo.wo_number)} ${quoteBadge(wo.quote_status)} ${woBadge(wo.wo_status)} ${(function(){const s=materialsIssuedStatus(wo);return s==='DONE'?'<span class="badge b-green" title="materials imported">MAT DONE</span>':s==='PENDING'?'<span class="badge b-gold" title="built before import">MAT PENDING</span>':s==='N/A'?'<span class="badge b-grey">MAT N/A</span>':'';})()} <span class="sub" style="display:inline">R${wo.quote_revision_no}</span></h2>
      <div class="sub">${esc(wo.customer||'No customer')} — ${esc(wo.description||'No description')} · ${wo.no_core?'raised':'received'} ${fmtDate(wo.date_received)} &middot; Job Order ${esc(wo.crf_no||'-')} &middot; Serial ${esc(wo.serial_no||wo.wo_number)}${wo.quantity&&wo.quantity>1?' &middot; Qty '+wo.quantity:''}</div>
      ${wo.no_core?`<div style="background:#fdecea;border:1px solid #f5c2bd;color:#a3271b;font-weight:800;letter-spacing:.5px;padding:7px 12px;border-radius:6px;margin-top:8px;display:inline-block">NO CORE OR MATERIAL RECEIVED${wo.no_core_reason?` <span style="font-weight:400;letter-spacing:0">— ${esc(wo.no_core_reason)}</span>`:''}</div>`:''}
      ${rrscWoHeaderHTML(wo)}</div>
    <div class="btn-row"><button class="btn ghost sm" onclick="goView('register')">&larr; Back to register</button><button class="btn ghost sm" onclick="showDarModal(${wo.id})">Open DAR</button>${actions}</div>
  </div>
  <div class="tabs">${tabs.map(([k,l])=>`<button class="${state.tab===k?'active':''}" onclick="setTab('${k}')">${esc(l)}</button>`).join('')}</div>
  <div>
    ${state.tab==='overview'? renderOverviewTab(): ''}
    ${state.tab==='sale'? renderSaleTab(): ''}
    ${state.tab==='quote'? renderQuoteTab(): ''}
    ${state.tab==='documents'? renderDocumentsTab(): ''}
    ${state.tab==='actuals'? renderActualsTab(): ''}
    ${state.tab==='history'? renderHistoryTab(): ''}
  </div>`;
}

function renderOverviewTab(){
  const wo = currentWO.wo;
  const editable = quoteEditable(wo);
  const crf=currentWO.crf, dar=currentWO.dar, dat=currentWO.dat;
  const money=v=>fmtMoney(v,wo.currency);

  // ---- Process timeline: CRF -> invoice ----
  const steps=[];
  const naTag='<span class="badge b-grey">N/A for this job type</span>';
  steps.push({name:'Receiving'+(crf&&crf.crf_no?(' ('+crf.crf_no+')'):''), start:(crf&&crf.date_received)||wo.date_received, end:wo.date_received, detail:crf?('Job Order '+(crf.status||'')):'—'});
  steps.push({name:'Disassembly (DAT)', na:!stageApplies(wo,'Disassembly'), start:wo.date_disassembly, end:wo.date_disassembly, detail:!stageApplies(wo,'Disassembly')?naTag:(dat?(((dat.hdr.no_of_hours||0))+' h · '+(dat.hdr.status||'Draft')):'—')});
  steps.push({name:'Inspection (DAR)', na:!stageApplies(wo,'Inspection'), start:wo.date_inspection, end:wo.date_dar_received, detail:!stageApplies(wo,'Inspection')?naTag:(dar?(dar.hdr.status||'Draft'):'—')});
  (currentWO.jobCards||[]).slice().sort((a,b)=>REPAIR_STAGES.indexOf(a.stage)-REPAIR_STAGES.indexOf(b.stage)).forEach(c=>{
    if(['Receiving','Disassembly','Inspection','Invoicing'].includes(c.stage)) return;
    steps.push({name:c.stage, start:c.date_in, end:c.date_out, detail:(c.status||'')+(c.hours?(' · '+c.hours+'h · '+money(c.cost)):'')});
  });
  steps.push({name:'Invoicing', start:wo.invoice_date, end:wo.invoice_date, detail:wo.invoice_no?('Inv '+wo.invoice_no):'—'});
  if(wo.dispatched_at) steps.push({name:'Dispatched (docket issued)', start:wo.dispatched_at, end:wo.dispatched_at, detail:esc(wo.dispatched_by||'—')});
  if(wo.delivery_date) steps.push({name:'Delivered (signed docket)', start:wo.delivery_date, end:wo.delivery_date, detail:'—'});
  const tlRows=steps.map(x=>`<tr${x.na?' style="opacity:.55;background:#f6f7f9"':''}><td>${esc(x.name)}</td><td>${x.start?fmtDate(x.start):'—'}</td><td>${x.end?fmtDate(x.end):'—'}</td><td class="small-text">${x.na?x.detail:esc(x.detail||'')}</td></tr>`).join('');
  // Stages skipped for this job type — the Workshop Manager can pull any back in.
  const skipped=REPAIR_STAGES.filter(st=>!stageApplies(wo,st));
  const overridden=Array.isArray(wo.stage_overrides)?wo.stage_overrides:[];
  const routeCard=(skipped.length||overridden.length)?`<div class="card"><div class="card-title">Route for this job type <span class="small-text">— ${esc(wo.wo_type||'STANDARD')}</span></div>
    ${skipped.length?`<div class="note" style="margin-bottom:8px">These stages do not apply and are skipped: <b>${skipped.map(esc).join(', ')}</b>.</div>`:''}
    ${overridden.length?`<div class="note" style="margin-bottom:8px">Pulled back in by the Workshop Manager: <b>${overridden.map(esc).join(', ')}</b>.</div>`:''}
    ${canOverrideStage()?`<div class="btn-row" style="flex-wrap:wrap">
      ${skipped.map(st=>`<button class="btn sm ghost" onclick="toggleStageOverride(${wo.id},'${esc(st)}',true)">Apply ${esc(st)}</button>`).join('')}
      ${overridden.map(st=>`<button class="btn sm ghost" style="color:var(--danger)" onclick="toggleStageOverride(${wo.id},'${esc(st)}',false)">Remove ${esc(st)}</button>`).join('')}
    </div><div class="note" style="margin-top:6px">Changing the route is recorded in the audit log.</div>`:'<div class="note">Only the Workshop Manager can change which stages apply.</div>'}
  </div>`:'';

  // ---- Job cards ----
  const jc=(currentWO.jobCards||[]).filter(c=>!['Receiving','Disassembly','Inspection','Invoicing'].includes(c.stage))
    .sort((a,b)=>REPAIR_STAGES.indexOf(a.stage)-REPAIR_STAGES.indexOf(b.stage));
  const jcRows=jc.map(c=>{ const wkr=(Array.isArray(c.workers)?c.workers:[]).map(w=>w.name).filter(Boolean).join(', ');
    return `<tr><td>${esc(c.stage)}</td><td class="small-text">${esc(wkr||'—')}</td><td>${c.hours!=null?c.hours:'—'}</td><td>${c.cost!=null?money(c.cost):'—'}</td><td class="small-text">${esc(c.qc_signoff||'—')}</td><td>${stageBadge(c)}</td>
      <td><button class="btn sm ghost" onclick="openJobCard(${wo.id},${REPAIR_STAGES.indexOf(c.stage)})">Open</button></td></tr>`;
  }).join('');

  // ---- Documents & photos ----
  const docRows=(currentWO.documents||[]).map(d=>`<div class="doc-row ${d.status==='void'?'void':''}" style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--line)">
    <div><strong>${esc(d.label)}</strong> <span class="small-text">(${esc(d.file_name)})</span> ${d.status==='void'?'<span class="badge void">void</span>':''}
      <div class="small-text">by ${esc(d.uploaded_by||'')} · ${fmtDateTime(d.uploaded_at)}</div></div>
    <button class="btn sm ghost" onclick="downloadDocument(${d.id})">View</button></div>`).join('');
  const photos=(dar&&dar.photos)||[];
  const photoThumbs=photos.map(pp=>`<span style="display:inline-block;text-align:center;margin:3px"><img src="${pp._url||pp.data_url||''}" style="width:84px;height:62px;object-fit:cover;border:1px solid var(--line);border-radius:4px"><div class="small-text">${esc(pp.component)}${pp.area==='eye'?' eye':''}</div></span>`).join('');

  // ---- DAR subprocess ----
  const darSum=((dar&&dar.summary)||[]).filter(l=>l.repair_recommendation||l.part_no||l.hours!=null);
  const darSumRows=darSum.map(l=>`<tr><td>${esc(l.component||'')}</td><td>${esc(l.part_no||'')}</td><td>${l.qty!=null?l.qty:''}</td><td>${esc(l.repair_recommendation||'')}</td><td>${l.hours!=null?l.hours:''}</td></tr>`).join('');
  const darComps=(dar&&dar.components)||[];
  const darCompRows=darComps.map(c=>`<tr><td>${esc(c.component)}</td><td>${c.applicable===false?'N/A':'Yes'}</td><td>${c.inspection_hours!=null?c.inspection_hours:''}</td><td class="small-text">${esc(c.inspection||'')}</td><td class="small-text">${esc(c.remedy||'')}</td><td>${(c.detail&&Object.keys(c.detail||{}).length)?'<span class="badge active">detail</span>':''}</td></tr>`).join('');

  // ---- DAT subprocess ----
  const datLines=((dat&&dat.lines)||[]).filter(l=>l.part_no||l.condition||l.availability||l.qty_available!=null||l.component);
  const datRows=datLines.map(l=>`<tr><td>${esc(l.component||l.part_no||'')}</td><td style="text-align:center">${l.qty_available!=null?l.qty_available:''}</td><td style="text-align:center">${l.qty_missing!=null?l.qty_missing:''}</td><td>${esc(l.availability||'')}</td><td class="small-text">${esc(l.condition||'')}</td></tr>`).join('');

  return `
  <div class="card"><div class="card-title">Job / Customer</div>
    <div class="grid grid-2">
      <div class="field"><label>Customer</label><input type="text" value="${esc(wo.customer)}" ${editable?'':'disabled'} onchange="updateWoFieldDb(${wo.id},'customer',this.value)"></div>
      <div class="field"><label>Unit</label><input type="text" value="${esc(wo.unit)}" ${editable?'':'disabled'} onchange="updateWoFieldDb(${wo.id},'unit',this.value)"></div>
      <div class="field"><label>Component</label><input type="text" value="${esc(wo.component)}" ${editable?'':'disabled'} onchange="updateWoFieldDb(${wo.id},'component',this.value)"></div>
      <div class="field"><label>Part number</label><input type="text" value="${esc(wo.part_number)}" ${editable?'':'disabled'} onchange="updateWoFieldDb(${wo.id},'part_number',this.value)"></div>
      <div class="field"><label>Material no.</label><input type="text" value="${esc(wo.material_no)}" ${editable?'':'disabled'} onchange="updateWoFieldDb(${wo.id},'material_no',this.value)"></div>
      <div class="field"><label>Model</label><input type="text" value="${esc(wo.model)}" ${editable?'':'disabled'} onchange="updateWoFieldDb(${wo.id},'model',this.value)"></div>
    </div>
  </div>

  <div class="card"><div class="card-title">Milestones</div>
    <div class="grid grid-2">
      ${isSalesWO(wo)?'':`<div class="field"><label>Date received</label><input type="date" value="${esc(wo.date_received||'')}" ${editable?'':'disabled'} onchange="updateWoFieldDb(${wo.id},'date_received',this.value)"></div>`}
      <div class="field"><label>Date of disassembly</label><input type="date" value="${esc(wo.date_disassembly||'')}" ${editable?'':'disabled'} onchange="updateWoFieldDb(${wo.id},'date_disassembly',this.value)"></div>
      <div class="field"><label>Date of inspection</label><input type="date" value="${esc(wo.date_inspection||'')}" ${editable?'':'disabled'} onchange="updateWoFieldDb(${wo.id},'date_inspection',this.value)"></div>
      <div class="field"><label>Date DAR received</label><input type="date" value="${esc(wo.date_dar_received||'')}" ${editable?'':'disabled'} onchange="updateWoFieldDb(${wo.id},'date_dar_received',this.value)"></div>
      <div class="field"><label>Invoice date</label><input type="date" value="${esc(wo.invoice_date||'')}" disabled></div>
      <div class="field"><label>Delivery / dispatch</label><input type="date" value="${esc(wo.delivery_date||'')}" disabled></div>
    </div>
    <div class="btn-row" style="margin-top:8px"><button class="btn ghost sm" onclick="showDarModal(${wo.id})">Open DAR document</button></div>
  </div>

  <div class="card"><div class="card-title">Process Timeline — Job Order to Invoice</div>
    <div class="table-wrap"><table><thead><tr><th>Step</th><th>Date Started</th><th>Date Finished</th><th>Detail</th></tr></thead>
    <tbody>${tlRows}</tbody></table></div>
  </div>
  ${routeCard}

  <div class="card"><div class="card-title">Repair Job Cards</div>
    <div class="table-wrap"><table><thead><tr><th>Stage</th><th>Workers</th><th>Hrs</th><th>Cost</th><th>QC</th><th>Status</th><th></th></tr></thead>
    <tbody>${jcRows||'<tr><td colspan="7" class="note">No repair stage cards yet.</td></tr>'}</tbody></table></div>
  </div>

  <div class="card"><div class="card-title">Documents &amp; Attachments (${(currentWO.documents||[]).length})</div>
    ${docRows||'<div class="note">No documents attached yet.</div>'}
    ${photoThumbs?`<div class="card-title" style="font-size:13px;margin-top:12px;">DAR Photos (${photos.length})</div><div>${photoThumbs}</div>`:''}
  </div>

  <div class="card"><div class="card-title">DAR — Damage Summary &amp; Component Detail</div>
    ${dar?`
    <div class="card-title" style="font-size:13px">Damage Summary &amp; Repair Recommendation</div>
    <div class="table-wrap"><table><thead><tr><th>Component</th><th>Part No</th><th>Qty</th><th>Recommendation</th><th>Hours</th></tr></thead>
    <tbody>${darSumRows||'<tr><td colspan="5" class="note">—</td></tr>'}</tbody></table></div>
    <div class="card-title" style="font-size:13px;margin-top:12px">Component Inspections (Summary · Rod · Barrel · Gland · Piston · Bolts)</div>
    <div class="table-wrap"><table><thead><tr><th>Component</th><th>Applicable</th><th>Insp. hrs</th><th>Inspection</th><th>Remedy</th><th>Detail</th></tr></thead>
    <tbody>${darCompRows||'<tr><td colspan="6" class="note">—</td></tr>'}</tbody></table></div>
    `:'<div class="note">No DAR yet.</div>'}
  </div>

  <div class="card"><div class="card-title">DAT — Disassembly Checklist</div>
    ${dat?`<div class="table-wrap"><table><thead><tr><th>Component / Part</th><th>Qty avail.</th><th>Qty missing</th><th>Availability</th><th>Condition</th></tr></thead>
    <tbody>${datRows||'<tr><td colspan="5" class="note">—</td></tr>'}</tbody></table></div>`:'<div class="note">No DAT yet.</div>'}
  </div>`;
}

/* Actual cost so far — used by the realised-margin panel on manual quotes.
   Labour = finalized DAT/DAR + stage job cards; materials = inventory ledger. */
function _actLabourTotal(){
  const wo=currentWO&&currentWO.wo;
  let t=0;
  ['Disassembly','Inspection'].forEach(cat=>{
    if(!stageApplies(wo,cat)) return;
    t+=(currentWO.labourLines||[]).filter(x=>(x.category||x.item_name)===cat)
        .reduce((a,x)=>a+num(x.cost_amount),0);
  });
  t+=(currentWO.jobCards||[]).filter(c=>c.status!=='NA').reduce((a,c)=>a+num(c.cost),0);
  return round2(t);
}
function _actMaterialTotal(){
  return round2((currentWO.materialsIssued||[]).reduce((a,r)=>a+num(r.line_total),0));
}

/* ---- Costing method: ITEMISED (DAR-driven) or MANUAL (typed by hand) ----
   Manual is still itemised — it simply is not linked to the DAR, to labour
   rates or to inventory. Lines carry a price but no cost basis, so there is no
   estimated margin; actual cost comes from the stage cards and the ledger.  */
function isManualCosting(wo){ return !!wo && wo.costing_method==='MANUAL'; }

async function submitManualLabour(){
  const description=(document.getElementById('mLabDesc').value||'').trim();
  const qty=num(document.getElementById('mLabQty').value);
  const unit=num(document.getElementById('mLabUnit').value);
  if(!description) return toast('Enter a description.');
  if(qty<=0) return toast('Enter a quantity.');
  if(unit<=0) return toast('Enter a unit price.');
  const amount=round2(qty*unit);
  const wo=currentWO.wo;
  const {error}=await sb.from('quote_labour_lines').insert({
    work_order_id:wo.id, revision_no:wo.quote_revision_no||0, source:'MANUAL',
    item_name:description, category:description, description,
    hours:qty, rate:unit, amount, actual_rate:0, cost_amount:0, locked:false});
  if(error) return toast('Could not add: '+error.message);
  await loadWoBundle(wo.id); render();
}
async function updateManualLabour(id, field, value){
  if(!canBuildQuote()) return toast('Not permitted.');
  const patch={};
  if(field==='amount'){ patch.amount=num(value); patch.cost_amount=0; }
  else if(field==='qty'||field==='unit'){
    const l=(currentWO.labourLines||[]).find(x=>x.id===id)||{};
    const qty = field==='qty' ? num(value) : num(l.hours);
    const unit= field==='unit'? num(value) : num(l.rate);
    if(field==='qty') patch.hours=qty; else patch.rate=unit;
    if(qty>0 && unit>0) patch.amount=round2(qty*unit); // qty × unit price drives the amount
    patch.cost_amount=0;
  }
  else { patch.description=value; patch.item_name=value; patch.category=value; }
  const {error}=await sb.from('quote_labour_lines').update(patch).eq('id',id);
  if(error) return toast('Could not save: '+error.message);
  await loadWoBundle(currentWO.wo.id); render();
}
async function fixManualLabourAmount(id){
  if(!canBuildQuote()) return toast('Not permitted.');
  const l=(currentWO.labourLines||[]).find(x=>x.id===id); if(!l) return;
  const amt=round2(num(l.hours)*num(l.rate));
  const {error}=await sb.from('quote_labour_lines').update({amount:amt, cost_amount:0}).eq('id',id);
  if(error) return toast('Could not fix: '+error.message);
  await loadWoBundle(currentWO.wo.id); render();
  toast('Amount corrected to '+fmtMoney(amt)+'.');
}
async function submitManualPart(){
  const part_no=(document.getElementById('mPartNo').value||'').trim();
  const description=(document.getElementById('mPartDesc').value||'').trim();
  const qty=num(document.getElementById('mPartQty').value);
  const unit=num(document.getElementById('mPartPrice').value);
  if(!description) return toast('Enter a description.');
  if(qty<=0) return toast('Enter a quantity.');
  const wo=currentWO.wo;
  const {error}=await sb.from('quote_parts_lines').insert({
    work_order_id:wo.id, revision_no:wo.quote_revision_no||0, source:'MANUAL',
    part_no, description, qty, unit_cost:0, markup_pct:0,
    unit_sell_price:unit, line_total:round2(qty*unit), flat_rate:false});
  if(error) return toast('Could not add: '+error.message);
  await loadWoBundle(wo.id); render();
}
async function updateManualPart(id, field, value){
  if(!canBuildQuote()) return toast('Not permitted.');
  const line=(currentWO.partsLines||[]).find(x=>x.id===id); if(!line) return;
  const patch={};
  if(field==='qty'||field==='unit_sell_price'){
    const qty=field==='qty'?Math.max(0,num(value)):num(line.qty);
    const unit=field==='unit_sell_price'?Math.max(0,num(value)):num(line.unit_sell_price);
    patch.qty=qty; patch.unit_sell_price=unit; patch.line_total=round2(qty*unit);
  } else { patch[field]=value; }
  const {error}=await sb.from('quote_parts_lines').update(patch).eq('id',id);
  if(error) return toast('Could not save: '+error.message);
  await loadWoBundle(currentWO.wo.id); render();
}

async function setCostingMethod(woId, method){
  if(!canBuildQuote()) return toast('You do not have permission to change the costing method.');
  const hasLines=(currentWO.labourLines.length+currentWO.partsLines.length)>0;
  if(method==='MANUAL' && hasLines){
    const ok=await confirmModal('Switching to MANUAL costing. Existing DAR-seeded lines are kept and their amounts still count, but hours, rates and inventory costs no longer apply — so there will be no estimated margin. You can edit or delete any line by hand. Continue?');
    if(!ok){ render(); return; }
  }
  const {error}=await sb.rpc('fn_set_costing_method',{p_wo:Number(woId), p_method:method});
  if(error){ toast('Could not change method: '+error.message); render(); return; }
  await loadWorkOrders(); await loadWoBundle(woId);
  toast(method==='MANUAL'?'Manual costing — enter the price below.':'Itemised costing — the DAR lines count again.');
  render();
}

function renderQuoteTab(){
  const wo = currentWO.wo;
  const editable = quoteEditable(wo);
  const validUntil = quoteValidUntil(wo);
  const money=(v)=>fmtMoney(v, wo.currency);

  const labourRows = currentWO.labourLines.map(l=>{
    const cost=num(l.cost_amount), sell=l.flat_rate?0:num(l.amount);
    const src = l.locked? ' <span class="badge active">LOCKED</span>' : (l.source==='DAR'?' <span class="small-text">DAR</span>':'');
    const hint = (!l.locked && l.hrs_overridden && num(l.dar_hours)!==num(l.hours))? ` <span class="small-text">(DAR ${l.dar_hours})</span>`:'';
    const lockHint = l.locked? ' <span class="small-text">('+(String(l.category).toLowerCase()==='disassembly'?'DAT':'DAR')+')</span>':'';
    return `<tr>
      <td>${esc(l.category||l.item_name||'—')}${src}${l.flat_rate?' <span class="small-text">(flat)</span>':''}</td>
      <td class="small-text">${esc(l.description||l.note||'')}</td>
      <td>${(editable&&!l.locked)?`<input type="number" step="0.25" style="width:70px" value="${l.hours}" onchange="updateLabourLineDb(${l.id},'hours',this.value)">`:l.hours}${hint}${lockHint}</td>
      <td style="text-align:center">${editable?`<input type="checkbox" ${l.flat_rate?'checked':''} onchange="updateLabourFlatRate(${l.id},this.checked)" title="Covered by the flat fee — excluded from the quoted price, cost still counted">`:(l.flat_rate?'✔':'')}</td>
      <td>${money(l.actual_rate)}</td>
      <td>${money(l.rate)}</td>
      <td>${money(cost)}</td>
      <td>${money(sell)}</td>
      <td class="${sell-cost<0?'neg':''}">${money(sell-cost)}</td>
      <td>${(editable&&!l.locked)?`<button class="link" style="color:var(--danger)" onclick="removeLabourLineDb(${l.id})">remove</button>`:''}</td>
    </tr>`;
  }).join('');

  const partRows = currentWO.partsLines.map(p=>{
    const cost=num(p.qty)*num(p.unit_cost);
    const sell=p.flat_rate?0:num(p.line_total);
    return `<tr>
      <td>${esc(p.part_no||'—')}</td>
      <td class="small-text">${esc(p.description)}</td>
      <td>${editable?`<input type="number" style="width:60px" value="${p.qty}" onchange="updatePartLineDb(${p.id},'qty',this.value)">`:p.qty}</td>
      <td style="text-align:center">${editable?`<input type="checkbox" ${p.flat_rate?'checked':''} onchange="updatePartLineDb(${p.id},'flat_rate',this.checked)">`:(p.flat_rate?'Yes':'No')}</td>
      <td>${money(p.unit_cost)}</td>
      <td>${p.flat_rate?'<span class="badge void">FLAT</span>':money(p.unit_sell_price)}</td>
      <td>${money(cost)}</td>
      <td>${p.flat_rate?'—':money(sell)}</td>
      <td class="${(sell-cost)<0?'neg':''}">${p.flat_rate?money(-cost):money(sell-cost)}</td>
      <td>${editable?`<button class="link" style="color:var(--danger)" onclick="removePartLineDb(${p.id})">remove</button>`:''}</td>
    </tr>`;
  }).join('');

  const feeRows = currentWO.flatFees.map(f=>`<tr>
    <td>${esc(f.description)}</td>
    <td>${money(f.amount)}</td>
    <td>${editable?`<button class="link" style="color:var(--danger)" onclick="removeFlatFeeDb(${f.id})">remove</button>`:''}</td>
  </tr>`).join('');


  const labourCost = currentWO.labourLines.reduce((s,l)=>s+num(l.cost_amount),0);
  const partsCost  = currentWO.partsLines.reduce((s,p)=>s+num(p.qty)*num(p.unit_cost),0);
  const totalCost = num(wo.quote_total_cost);
  const totalSell = num(wo.quote_subtotal_labour)+num(wo.quote_subtotal_parts)+num(wo.quote_subtotal_flatfees);
  const margin = num(wo.quote_margin);
  const marginPct = totalSell>0? (margin/totalSell*100):0;

  const manual = isManualCosting(wo);
  const hasItemised = (currentWO.labourLines.length + currentWO.partsLines.length) > 0;

  return `
  <div class="card" style="border-left:4px solid var(--orange);margin-bottom:10px">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
      <div>
        <b>Costing method:</b>
        ${editable?`<select style="margin-left:6px" onchange="setCostingMethod(${wo.id}, this.value)">
            <option value="ITEMISED" ${manual?'':'selected'}>Itemised — built from the DAR</option>
            <option value="MANUAL" ${manual?'selected':''}>Manual — flat price, not linked to the DAR</option>
          </select>`:`<span class="badge ${manual?'b-gold':'b-blue'}">${manual?'MANUAL':'ITEMISED'}</span>`}
      </div>
      ${(editable && !manual)?`<button class="btn sm ghost" style="white-space:nowrap" onclick="resyncCostingFromDar()">&#8635; Re-sync from DAR</button>`:''}
    </div>
    <div class="note" style="margin-top:8px">
      ${manual
        ? 'Everything below is <b>typed by hand</b> and linked to nothing — no hours, no labour rates, no inventory. Enter labour/services and parts with your own prices; their sum plus other charges is the quoted price. Actual hours and actual materials are tracked separately and appear in <b>Actuals &amp; Variance</b>.'
        : 'Seeded once from the DAR, then freely amendable (negotiation stage). Disassembly &amp; Inspection are auto-captured and locked. Parts marked REPLACE on the DAR come in as parts.'}
    </div>
    ${(manual && hasItemised)?`<div class="note" style="background:#fff7ec;border:1px solid #f0d3a8;color:#8a5a12;padding:8px 10px;border-radius:6px;margin-top:8px">
      <b>Note:</b> ${currentWO.labourLines.length} labour and ${currentWO.partsLines.length} parts line(s) came from the DAR. Their amounts still count toward the price — edit or delete any of them by hand.</div>`:''}
  </div>

  ${manual? `
  <div class="card"><div class="card-title">Part 1 — Labour / Services <span class="small-text">— typed by hand; Qty &times; Unit price = Amount, calculated automatically</span></div>
    <div class="table-wrap"><table style="table-layout:fixed">
    <colgroup><col><col style="width:64px"><col style="width:135px"><col style="width:150px"><col style="width:30px"></colgroup>
    <thead><tr><th>Description</th><th class="right">Qty</th><th class="right">Unit price</th><th class="right">Amount</th><th></th></tr></thead>
    <tbody>${currentWO.labourLines.map(l=>{
      const lQty=num(l.hours), lUnit=num(l.rate), hasBasis=lQty>0&&lUnit>0;
      const calcAmt=round2(lQty*lUnit), mismatch=hasBasis&&Math.abs(calcAmt-num(l.amount))>0.01;
      const amountCell = hasBasis
        ? `${money(calcAmt)}${mismatch&&editable?`<br><button class="link" style="color:var(--danger);font-size:10.5px;white-space:normal" onclick="fixManualLabourAmount(${l.id})" title="Saved amount is ${money(l.amount)} — click to correct to Qty &times; Unit price">&#9888; was ${money(l.amount)} — fix</button>`:''}`
        : (editable?`<input ${MONEY_IN} class="tdw" value="${fmtNum(l.amount)}" onchange="updateManualLabour(${l.id},'amount',this.value)">`:money(l.amount));
      return `<tr>
      <td>${editable?`<input type="text" class="tdw" value="${esc(l.description||l.item_name||l.category||'')}" onchange="updateManualLabour(${l.id},'description',this.value)">`:esc(l.description||l.item_name||'')}</td>
      <td class="right">${editable?`<input type="number" step="any" min="0" class="tdw" style="text-align:right" value="${l.hours!=null&&num(l.hours)!==0?num(l.hours):''}" onchange="updateManualLabour(${l.id},'qty',this.value)">`:(l.hours!=null&&num(l.hours)!==0?num(l.hours):'')}</td>
      <td class="right">${editable?`<input ${MONEY_IN} class="tdw" value="${l.rate!=null&&num(l.rate)!==0?fmtNum(l.rate):''}" onchange="updateManualLabour(${l.id},'unit',this.value)">`:(l.rate!=null&&num(l.rate)!==0?money(l.rate):'')}</td>
      <td class="right">${amountCell}</td>
      <td class="right">${editable?`<button class="link" style="color:var(--danger)" onclick="removeLabourLineDb(${l.id})">✕</button>`:''}</td>
    </tr>`;}).join('')||'<tr><td colspan="5" class="note">No labour lines yet.</td></tr>'}</tbody>
    <tfoot><tr><td colspan="3" style="font-weight:700">Subtotal</td><td class="right" style="font-weight:700">${money(wo.quote_subtotal_labour)}</td><td></td></tr></tfoot></table></div>
    ${editable?`
    <div class="inline-fields" style="margin-top:10px;background:var(--panel2);padding:10px;border-radius:6px;flex-wrap:wrap;gap:8px;">
      <div class="field" style="min-width:280px;"><label>Description</label><input id="mLabDesc" type="text" placeholder="e.g. Strip, repair and rebuild 150mm cylinder"></div>
      <div class="field" style="width:80px;"><label>Qty</label><input id="mLabQty" type="number" step="any" min="0" value="1"></div>
      <div class="field" style="width:120px;"><label>Unit price</label><input id="mLabUnit" ${MONEY_IN}></div>
      <button class="btn sm" onclick="submitManualLabour()">+ Add line</button>
    </div>
    <div class="note" style="margin-top:6px;">Amount = Qty &times; Unit price, calculated automatically once both are entered — the Amount box locks and can't be typed over. Leave Qty or Unit price blank to type a flat lump-sum Amount instead.</div>`:''}
  </div>` : `
  <div class="card"><div class="card-title">Part 1 — Labour</div>
    <div class="table-wrap"><table><thead><tr><th>Category</th><th>Description</th><th>Hrs</th><th>Flat</th><th>Cost rate</th><th>Sell rate</th><th>Cost</th><th>Sell</th><th>Margin</th><th></th></tr></thead>
    <tbody>${labourRows||'<tr><td colspan="10" class="note">No labour yet.</td></tr>'}</tbody>
    <tfoot><tr><td colspan="6">Subtotal Labour (charged only)</td><td>${money(labourCost)}</td><td>${money(wo.quote_subtotal_labour)}</td><td>${money(wo.quote_subtotal_labour-labourCost)}</td><td></td></tr></tfoot></table></div>
    ${editable?`
    <div class="inline-fields" style="margin-top:10px;background:var(--panel2);padding:10px;border-radius:6px;">
      <div class="field" style="min-width:180px;"><label>Category</label><select id="darLabItem">${labourItems.filter(i=>!['disassembly','inspection'].includes((i.name||'').toLowerCase())).map(i=>`<option value="${i.id}" data-name="${esc(i.name)}" data-sell="${i.sell_rate!=null?i.sell_rate:(i.default_rate||0)}" data-actual="${i.actual_rate!=null?i.actual_rate:0}">${esc(i.name)}</option>`).join('')}</select></div>
      <div class="field" style="min-width:220px;"><label>Description</label><input id="darLabDesc" type="text" placeholder="e.g. Chroming OD service"></div>
      <div class="field" style="width:110px;"><label>Hours</label><input id="darLabHours" type="number" step="0.25"></div>
      <label style="align-self:flex-end;margin-bottom:10px;font-size:12px;"><input id="darLabFlat" type="checkbox"> Flat-rate</label>
      <button class="btn sm" onclick="submitDarLabour()">+ Add labour</button>
    </div>
    <div class="inline-fields" style="margin-top:8px;background:var(--panel2);padding:10px;border-radius:6px;">
      <div class="field" style="min-width:260px;"><label>Custom category (manual amount — no hours/rate)</label><input id="cusLabName" type="text" placeholder="e.g. Site callout / Specialist subcontract"></div>
      <div class="field" style="width:140px;"><label>Amount</label><input id="cusLabAmt" ${MONEY_IN}></div>
      <button class="btn sm ghost" onclick="submitCustomLabourCategory()">+ Add custom line</button>
    </div>
    <div class="note" style="margin-top:6px;">Flat-rate labour shows cost only — excluded from the quoted price (covered by the flat fee) but included in production cost, same as flat-rate parts. Custom lines carry no cost estimate, so they add to sell and margin until actuals land.</div>`:''}
  </div>`}

  ${manual? `
  <div class="card"><div class="card-title">Part 2 — Parts, Materials &amp; Components <span class="small-text">— typed by hand; not linked to inventory</span></div>
    <div class="table-wrap"><table><thead><tr><th>Part No.</th><th>Description</th><th class="right">Qty</th><th class="right">Unit price</th><th class="right">Amount</th><th></th></tr></thead>
    <tbody>${currentWO.partsLines.map(pl=>`<tr>
      <td>${editable?`<input type="text" style="width:110px" value="${esc(pl.part_no||'')}" onchange="updateManualPart(${pl.id},'part_no',this.value)">`:esc(pl.part_no||'')}</td>
      <td>${editable?`<input type="text" style="width:100%" value="${esc(pl.description||'')}" onchange="updateManualPart(${pl.id},'description',this.value)">`:esc(pl.description||'')}</td>
      <td class="right">${editable?`<input type="number" step="any" min="0" style="width:70px;text-align:right" value="${num(pl.qty)}" onchange="updateManualPart(${pl.id},'qty',this.value)">`:num(pl.qty)}</td>
      <td class="right">${editable?`<input ${MONEY_IN} style="width:110px;text-align:right" value="${fmtNum(pl.unit_sell_price)}" onchange="updateManualPart(${pl.id},'unit_sell_price',this.value)">`:money(pl.unit_sell_price)}</td>
      <td class="right">${money(pl.line_total)}</td>
      <td class="right">${editable?`<button class="link" style="color:var(--danger)" onclick="removePartLineDb(${pl.id})">✕</button>`:''}</td>
    </tr>`).join('')||'<tr><td colspan="6" class="note">No parts lines yet.</td></tr>'}</tbody>
    <tfoot><tr><td colspan="4" style="font-weight:700">Subtotal</td><td class="right" style="font-weight:700">${money(wo.quote_subtotal_parts)}</td><td></td></tr></tfoot></table></div>
    ${editable?`
    <div class="inline-fields" style="margin-top:10px;background:var(--panel2);padding:10px;border-radius:6px;">
      <div class="field" style="width:130px;"><label>Part No.</label><input id="mPartNo" type="text"></div>
      <div class="field" style="min-width:250px;"><label>Description</label><input id="mPartDesc" type="text" placeholder="e.g. Seal kit 150mm bore"></div>
      <div class="field" style="width:80px;"><label>Qty</label><input id="mPartQty" type="number" step="any" min="0" value="1"></div>
      <div class="field" style="width:130px;"><label>Unit price</label><input id="mPartPrice" ${MONEY_IN}></div>
      <button class="btn sm" onclick="submitManualPart()">+ Add line</button>
    </div>`:''}
    <div class="note" style="margin-top:6px;">These are the prices you are <b>charging</b>. Nothing here touches stock — the parts actually consumed are issued in <b>Inventory ▸ Issue</b> and appear in <b>Actuals &amp; Variance</b> as cost.</div>
  </div>` : `
  <div class="card"><div class="card-title">Part 2 — Parts, Materials &amp; Components</div>
    <div class="table-wrap"><table><thead><tr><th>Part No.</th><th>Description</th><th>Qty</th><th>Flat</th><th>Carrying cost</th><th>Unit sell</th><th>Cost</th><th>Sell</th><th>Margin</th><th></th></tr></thead>
    <tbody>${partRows||'<tr><td colspan="10" class="note">No parts yet.</td></tr>'}</tbody>
    <tfoot><tr><td colspan="6">Subtotal Parts (charged only)</td><td>${money(partsCost)}</td><td>${money(wo.quote_subtotal_parts)}</td><td>${money(wo.quote_subtotal_parts-partsCost)}</td><td></td></tr></tfoot></table></div>
    ${editable?`
    <div class="inline-fields" style="margin-top:10px;background:var(--panel2);padding:10px;border-radius:6px;">
      <div class="field" style="min-width:260px;"><label>Part (from inventory)</label><select id="darPartItem">${inventory.map(i=>`<option value="${i.id}">${esc(i.sku||'')} — ${esc(i.description)} (stock ${num(i.qty_on_hand)} @ ${fmtMoney(i.unit_cost)})</option>`).join('')}</select></div>
      <div class="field" style="width:80px;"><label>Qty</label><input id="darPartQty" type="number" value="1"></div>
      <label style="align-self:flex-end;margin-bottom:10px;font-size:12px;"><input id="darPartFlat" type="checkbox"> Flat-rate</label>
      <button class="btn sm" onclick="submitDarPart()">+ Add part</button>
    </div>`:''}
    <div class="note" style="margin-top:6px;">Flat-rate parts show cost only — excluded from the quoted price (covered by the flat fee) but included in production cost (Option A).</div>
  </div>`}

  <div class="card"><div class="card-title">Part 3 — Other Charges &amp; Flat Fees</div>
    <div class="table-wrap"><table><thead><tr><th>Description</th><th>Amount</th><th></th></tr></thead>
    <tbody>${feeRows||'<tr><td colspan="3" class="note">No flat fee applied.</td></tr>'}</tbody>
    <tfoot><tr><td>Subtotal Flat Fees</td><td colspan="2">${money(wo.quote_subtotal_flatfees)}</td></tr></tfoot></table></div>
    ${editable? `
    <div class="inline-fields" style="margin-top:10px;background:var(--panel2);padding:10px;border-radius:6px;">
      <div class="field" style="min-width:300px;"><label>Description</label><input id="feeDesc" type="text" placeholder="e.g. Rockbreaker cylinder flat rate"></div>
      <div class="field" style="width:130px;"><label>Amount</label><input id="feeAmount" ${MONEY_IN}></div>
      <button class="btn sm" onclick="submitAddFlatFee()">+ Add</button>
    </div>`:''}
  </div>

  <div class="grid grid-2">
    <div class="card"><div class="card-title">Cost / Sell / Margin</div>
      <table class="plain">
        <tr><td>TOTAL COST (production)</td><td class="right">${money(totalCost)}</td></tr>
        <tr><td>TOTAL SELL (ex-GST)</td><td class="right">${money(totalSell)}</td></tr>
        <tr><td style="font-weight:800;">MARGIN</td><td class="right ${margin<0?'neg':''}" style="font-weight:800;">${money(margin)} <span class="small-text">(${marginPct.toFixed(1)}%)</span></td></tr>
        <tr><td>GST (${(num(wo.gst_pct)*100).toFixed(0)}%)</td><td class="right">${money(wo.quote_gst_amount)}</td></tr>
        <tr><td>Grand Total (incl GST)</td><td class="right">${money(wo.quoted_amount)}</td></tr>
      </table>
      <div class="field" style="margin-top:10px;"><label>Currency</label>
        <select ${editable?'':'disabled'} onchange="setQuoteCurrencyDb(this.value)">
          ${['PGK','AUD','USD','EUR'].map(c=>`<option ${c===wo.currency?'selected':''}>${c}</option>`).join('')}</select></div>
      <div class="sub" style="margin-top:8px;">Valid until: ${validUntil? fmtDate(validUntil): '— (set once approved, '+wo.quote_validity_days+' days validity)'} ${wo.quote_extended_until? '<span class="badge active">EXTENDED</span>':''}</div>
      ${canExtendValidity()? `
      <div class="inline-fields" style="margin-top:8px;">
        <div class="field" style="width:160px;"><label>Extend validity to</label><input id="extendDate" type="date"></div>
        <button class="btn sm ghost" onclick="submitExtend()">Extend</button>
      </div>`:''}
    </div>
    <div class="card"><div class="card-title">References</div>
      <div class="field"><label>Customer PO number</label><input type="text" value="${esc(wo.po_number)}" onchange="updateCustomerPODb('po_number',this.value)"></div>
      <div class="field"><label>Customer PO date</label><input type="date" value="${esc(wo.po_date||'')}" onchange="updateCustomerPODb('po_date',this.value)"></div>
      <div class="field"><label>Vendor PO reference (Purchasing Officer) <span class="small-text">— sourced only after customer PO received</span></label>
        <input type="text" value="${esc(wo.vendor_po_reference)}" placeholder="Vendor PO #" ${canRaiseVendorPO()?'':'disabled'} onchange="updateVendorPODb('vendor_po_reference',this.value)"></div>
      <div class="small-text">${wo.vendor_po_raised_by? 'Raised by '+esc(wo.vendor_po_raised_by)+' on '+fmtDate(wo.vendor_po_date) : 'Not yet raised.'}</div>
    </div>
  </div>
  <div class="btn-row"><button class="btn sm" onclick="exportCostingTemplate()">Download Costing Worksheet (Excel)</button> <button class="btn ghost sm" onclick="exportVarianceReport()">Download Actual vs Estimate (Excel)</button></div>`;
}

function renderDocumentsTab(){
  const gate = isGatekeeper(currentWO.wo);
  const rows = currentWO.documents.length===0? '<div class="empty">No documents attached yet.</div>' : currentWO.documents.map(d=>`
    <div class="doc-row ${d.status==='void'?'void':''}">
      <div><strong>${esc(d.label)}</strong> <span class="small-text">(${esc(d.file_name)})</span> ${docBadge(d.status)}
        <div class="small-text">Uploaded by ${esc(d.uploaded_by)} on ${fmtDateTime(d.uploaded_at)}</div>
        ${d.status==='void'? `<div class="small-text" style="color:var(--red)">Voided by ${esc(d.voided_by)} on ${fmtDateTime(d.voided_at)} — reason: ${esc(d.void_reason)}</div>`:''}
      </div>
      <div class="btn-row">
        <button class="btn sm ghost" onclick="downloadDocument(${d.id})">View / Download</button>
        ${d.status==='active' && gate? `<button class="btn sm danger" onclick="voidDocumentDb(${d.id})">Void</button>`:''}
      </div>
    </div>`).join('');
  return `<div class="card"><div class="card-title">Attached Documents</div>
    <p class="sub">Quote, customer PO, vendor PO, receiving report — anything the approver should see. Never deleted, only voided with a reason.</p>
    ${rows}<hr class="divider"><h3 style="font-size:12.5px;color:var(--orange2);">Attach a document</h3>
    <div class="inline-fields">
      <div class="field" style="min-width:220px;"><label>Label</label><input id="docLabel" type="text" placeholder="e.g. Receiving Report"></div>
      <div class="field"><label>File</label><input id="docFile" type="file"></div>
      <button class="btn sm" onclick="submitAttachDoc()">Attach</button>
    </div></div>`;
}

function renderActualsTab(){
  const wo = currentWO.wo;
  const canParts=canEnterActualParts();
  const finRows=['Disassembly','Inspection'].map(cat=>{
    const ll=(currentWO.labourLines||[]).filter(x=>(x.category||x.item_name)===cat);
    const hrs=ll.reduce((a,x)=>a+num(x.hours),0), cost=ll.reduce((a,x)=>a+num(x.cost_amount),0);
    if(!(hrs>0||cost>0)) return '';
    return `<tr><td>${cat}</td><td>${hrs}</td><td>${fmtMoney(cost,wo.currency)}</td><td><span class="badge b-blue">Finalized (DAT/DAR)</span></td></tr>`;
  }).join('');
  const jcRows=(currentWO.jobCards||[]).filter(c=>c.status!=='NA' && (num(c.hours)>0||num(c.cost)>0))
    .map(c=>`<tr><td>${esc(c.stage)}</td><td>${num(c.hours)}</td><td>${fmtMoney(c.cost,wo.currency)}</td><td>${stageBadge(c)}</td></tr>`).join('');
  const mi = currentWO.materialsIssued||[];
  const miRows = mi.map(a=>`<tr><td>${esc(a.pn||'')}</td><td>${esc(a.description)}</td><td class="right">${a.qty}</td><td class="right">${fmtMoney(a.unit_cost,wo.currency)}</td><td class="right">${fmtMoney(a.line_total,wo.currency)}</td></tr>`).join('');
  const miStat = mi.length? 'DONE' : (wo.materials_issued_na? 'N/A' : 'awaiting');
  const miChip = miStat==='DONE'?'<span class="badge b-green">ISSUED</span>':miStat==='N/A'?'<span class="badge b-grey">N/A</span>':'<span class="badge b-grey">none yet</span>';
  const canImp = canInventory();
  const invoiced = wo.wo_status==='COMPLETED';
  const labVar=computeLabourVariance(), partVar=computePartsVariance();
  const vs = v => v.varCost>0? 'color:var(--danger);font-weight:700;' : (v.varCost<0? 'color:var(--green);font-weight:700;' : '');
  return `
  <div class="note" style="margin-bottom:10px;">Actual labour comes from the Repair Process stage cards; actual materials come live from the Inventory ledger (parts issued to this Work Order). Variance = Actual − Estimate (cost basis).</div>
  <div class="grid grid-2">
    <div class="card"><div class="card-title">Actual Labour <span class="small-text">— from Repair Process stage cards</span></div>
      <div class="table-wrap"><table><thead><tr><th>Stage</th><th>Hours</th><th>Cost</th><th>Status</th></tr></thead>
      <tbody>${(finRows+jcRows)||'<tr><td colspan="4" class="note">No labour yet — finalize the DAT/DAR or log Repair Process stage cards.</td></tr>'}</tbody></table></div>
    </div>
    <div class="card"><div class="card-title">Materials Issued ${miChip} <span class="small-text">— live from the Inventory ledger (issues − returns)</span></div>
      <div class="table-wrap"><table><thead><tr><th>PN</th><th>Description</th><th class="right">Qty</th><th class="right">Unit Cost</th><th class="right">Total</th></tr></thead>
      <tbody>${miRows||'<tr><td colspan="5" class="note">No parts issued to this Work Order yet.</td></tr>'}</tbody></table></div>
      <div class="btn-row" style="margin-top:10px;">
        ${(canImp && !invoiced)?`<button class="btn sm" onclick="goInventoryIssue(${wo.id})">Issue parts →</button>`:''}
        ${canEditStage()?(wo.materials_issued_na?`<button class="btn sm ghost" onclick="markMaterialsNA(${wo.id},false)">Un-mark N/A</button>`:`<button class="btn sm ghost" onclick="markMaterialsNA(${wo.id},true)">Mark N/A (no materials)</button>`):''}
        ${mi.length?`<button class="btn sm ghost" onclick="exportMaterialsIssued(${wo.id})">Print summary</button>`:''}
      </div>
      <div class="note" style="margin-top:6px;">Parts are issued in <b>Inventory ▸ Issue</b> against this WO number; they appear here automatically and value at weighted-average cost. Returns reverse the cost. ${invoiced?'This WO is invoiced — the ledger is locked.':'Once invoiced, it locks.'}</div>
    </div>
  </div>
  ${isManualCosting(wo)? `
  <div class="card" style="border-left:4px solid var(--orange)"><div class="card-title">Realised margin <span class="small-text">— manual costing: there is no estimate, so this compares ACTUAL cost against the quoted price</span></div>
    <div class="table-wrap"><table><tbody>
      <tr><td>Quoted price (excl. GST)</td><td class="right">${fmtMoney(num(wo.quote_subtotal_flatfees), wo.currency)}</td></tr>
      <tr><td>Actual labour <span class="small-text">(stage cards)</span></td><td class="right">${fmtMoney(_actLabourTotal(), wo.currency)}</td></tr>
      <tr><td>Actual materials <span class="small-text">(inventory ledger)</span></td><td class="right">${fmtMoney(_actMaterialTotal(), wo.currency)}</td></tr>
      <tr style="border-top:2px solid var(--line)"><td style="font-weight:700">Actual cost</td><td class="right" style="font-weight:700">${fmtMoney(_actLabourTotal()+_actMaterialTotal(), wo.currency)}</td></tr>
      <tr><td style="font-weight:800">Realised margin</td><td class="right" style="font-weight:800;${(num(wo.quote_subtotal_flatfees)-(_actLabourTotal()+_actMaterialTotal()))<0?'color:var(--danger)':'color:var(--green)'}">${fmtMoney(num(wo.quote_subtotal_flatfees)-(_actLabourTotal()+_actMaterialTotal()), wo.currency)}${num(wo.quote_subtotal_flatfees)>0?' ('+(((num(wo.quote_subtotal_flatfees)-(_actLabourTotal()+_actMaterialTotal()))/num(wo.quote_subtotal_flatfees))*100).toFixed(1)+'%)':''}</td></tr>
    </tbody></table></div>
    <div class="note" style="margin-top:8px">This job was quoted as a flat price with no itemised estimate, so a line-by-line variance is not meaningful. What matters is what it actually cost against what you charged.</div>
    <div class="btn-row"><button class="btn ghost sm" onclick="exportVarianceToExcel()">Export to Excel</button></div>
  </div>` : `
  <div class="card"><div class="card-title">Variance — Labour <span class="small-text">(Actual = stage cards, at actual cost rate)</span></div>
    <div class="table-wrap"><table><thead><tr><th>Category</th><th>Est. Hours</th><th>Actual Hours</th><th>Est. Cost</th><th>Actual Cost</th><th>Variance</th><th>Variance %</th></tr></thead>
    <tbody>${labVar.length? labVar.map(v=>`<tr><td>${esc(v.category)}</td><td>${v.estHours.toFixed(2)}</td><td>${v.actHours.toFixed(2)}</td>
      <td>${fmtMoney(v.estCost,wo.currency)}</td><td>${fmtMoney(v.actCost,wo.currency)}</td>
      <td style="${vs(v)}">${fmtMoney(v.varCost,wo.currency)}</td><td style="${vs(v)}">${v.varPct.toFixed(1)}%</td></tr>`).join(''):'<tr><td colspan="7" class="note">No data yet.</td></tr>'}</tbody></table></div>
  </div>
  <div class="card"><div class="card-title">Variance — Parts</div>
    <div class="table-wrap"><table><thead><tr><th>Item</th><th>Est. Qty</th><th>Actual Qty</th><th>Est. Cost</th><th>Actual Cost</th><th>Variance</th><th>Variance %</th></tr></thead>
    <tbody>${partVar.length? partVar.map(v=>`<tr><td>${esc(v.description)}</td><td>${v.estQty}</td><td>${v.actQty}</td>
      <td>${fmtMoney(v.estCost,wo.currency)}</td><td>${fmtMoney(v.actCost,wo.currency)}</td>
      <td style="${vs(v)}">${fmtMoney(v.varCost,wo.currency)}</td><td style="${vs(v)}">${v.varPct.toFixed(1)}%</td></tr>`).join(''):'<tr><td colspan="7" class="note">No data yet.</td></tr>'}</tbody></table></div>
    <div class="btn-row"><button class="btn ghost sm" onclick="exportVarianceToExcel()">Export Variance to Excel</button></div>
  </div>`}`;
}

function renderHistoryTab(){
  const logRows = currentWO.approvals.map(l=>`<div class="log-item"><div><strong>${esc(l.action)}</strong> — ${esc(l.actor_role)} (${esc(l.actor_email)})</div>
    ${l.reason? `<div>Reason: ${esc(l.reason)}</div>`:''}<div class="when">${fmtDateTime(l.at)}</div></div>`).join('') || '<div class="empty">No approval activity yet.</div>';
  const revRows = currentWO.revisions.map(rv=>{
    const s = rv.snapshot||{};
    return `<div class="log-item"><div><strong>Revision R${rv.revision_no}</strong> — Grand Total ${fmtMoney(s.grandTotal, s.currency)}</div>
    <div class="small-text">${(s.labourLines||[]).length} labour line(s), ${(s.partsLines||[]).length} part(s)${rv.approved_at? ', approved '+fmtDate(rv.approved_at):''}</div></div>`;
  }).join('') || '<div class="empty">No prior revisions.</div>';
  return `<div class="grid grid-2"><div class="card"><div class="card-title">Approval History</div>${logRows}</div><div class="card"><div class="card-title">Revision History</div>${revRows}</div></div>`;
}

/* ===================== Settings & Inventory ===================== */
/* ROLE_GUIDE reflects the actual permission gates in code (repairPerms() areas:
   crf/quote/approve/wo/dat/dar/stage/dispatch/parts/invoice, plus the hard-coded
   canX() functions). Defaults shown below; Admin can reassign any of the ten
   repairPerms areas in Settings &rarr; Repair Permissions, which changes who
   gets each capability without touching this list. */
const ROLE_GUIDE={
    'Storeman/Receiving':['Log every job: Repair Process &rarr; Receiving &rarr; <b>+ New Job Order</b>. Pick the type: <b>Core received</b> (normal repair) or <b>No core</b> (sale / internal / fabrication).','For a received core, print the Job Order Record and tag the core.','You can also <b>edit Work Order header fields</b> and <b>Packing/Dispatch</b> records by default &mdash; not just log the Job Order Record.','Hand over to the Workshop Assistant to create the Work Order (or create it yourself &mdash; you both hold that permission).'],
    'Workshop Assistant':['Create the Work Order: Repair Process &rarr; Receiving &rarr; <b>Create WO</b> on the Job Order row. Every WO starts from a Job Order Record.','If the record is marked <b>NO CORE</b>, pick the right job type (sale / internal / fabrication) &mdash; the warning carries onto the Work Order.','Type the Work Order Number (required &mdash; use your own numbering).','You can also edit <b>Disassembly (DAT)</b>.','You (with Admin) are the only role who can add or remove a manual <b>actual labour</b> line in Actuals &amp; Variance &mdash; this is separate from hours logged on the stage cards themselves.'],
    'Production Technician':['Disassembly (DAT): open the WO &rarr; Disassembly, enter hours, mark Complete. Component list is editable &mdash; rename or add lines to match the cylinder.','As you work each stage (Chroming, Honing, Welding&hellip;), open the stage card and log your hours &mdash; this becomes the actual cost.','On every job card record <b>Time in / Time out</b> and write <b>Work performed / findings</b>.','List <b>consumables</b> on the job card: stock items appear automatically from the MIV; add non-stock items (gas, shared supplies) with qty + cost &mdash; they go straight to the job&rsquo;s ACTUAL cost.','Note: the separate Actuals &amp; Variance &rarr; manual "add actual labour" override is Workshop Assistant/Admin only &mdash; your hours are captured through the stage/job cards.'],
    'Quality & Inspection':['Inspection (DAR): fill each component tab (Summary / Rod / Barrel / Gland / Piston / Bolts), tick Applicable or mark N/A, then Complete. The Summary uses <b>Sub Component</b> rows (e.g. Rod / Rod eye) grouped under the main component.','Every change autosaves &mdash; watch for <b>Saved &#10003;</b> in the footer. <b>Mark Complete locks the DAR</b>; click Edit to unlock, re-lock when done.','You can also edit <b>Disassembly (DAT)</b> and other <b>production stage cards</b>.','<b>Hydraulic Test</b>: optional stage card after Assembly &mdash; fill it when the job needs a pressure test (the F-PRO-022 report prints from the card). It never blocks Painting unless started.','Final Inspection before dispatch.'],
    'Workshop Manager':['Choose the <b>costing method</b> on the worksheet: <b>Itemised</b> (from the DAR) or <b>Manual</b> (flat price) when the work cannot be structured.','Set the route: stages that don&rsquo;t apply to a job type show greyed as <b>N/A</b>. On the WO Overview you can <b>Apply</b> any skipped stage if a job genuinely needs it (recorded in the audit log) &mdash; Assistant Workshop Manager cannot do this.','Build the Costing Worksheet (it seeds from the DAR). Add labour &amp; parts and set the sell price. Tick <b>Flat</b> on labour or parts covered by a flat fee &mdash; excluded from the quoted price but their cost stays in production cost. Other Charges are typed directly (description + amount).','Custom labour lines (manual amount) carry <b>no cost estimate</b> &mdash; the margin on those is claimed, not computed, until actuals land.','Submit for OD Approval. After approval, drive the repair stages.','Mark Materials Issued as N/A if a job used no materials.','You also hold <b>Receiving/Job Order Record</b> and <b>Packing/Dispatch</b> by default &mdash; you can log a Job Order Record and edit dispatch records, not just build quotes and run stages.','On an <b>Internal reman</b> job (no customer, no invoice) you can Complete it to Stock.'],
    'Assistant Workshop Manager':['Same as Workshop Manager for building/submitting quotes, editing the Work Order, Disassembly (DAT), Inspection (DAR) and running the repair stages.','Two things Workshop Manager holds by default that you don&rsquo;t: creating/editing the Receiving Job Order Record and editing Packing/Dispatch records &mdash; and only Workshop Manager can Apply a skipped stage back onto a job.'],
    'Operations Director':['Review submitted quotes: open the WO &rarr; Approve or Reject &mdash; the money gate; no repair proceeds without it.','By default you also hold <b>Mark Invoiced</b> and <b>Mark Delivered</b> (Settings &rarr; Repair Permissions can change this).'],
    'Warehouse Manager':['<b>Receive stock:</b> Inventory &rarr; Receive &mdash; fill the GRN (supplier, PO no., delivery date, bill/DN), add a line per item, Post. The GRN prints to Excel.','<b>Issue stock:</b> Inventory &rarr; Issue &mdash; pick the Work Order (or a cost-centre), add the items, Post. The Material Issue Voucher prints to Excel.','Take back unused parts: Inventory &rarr; Returns (against the WO). You are the only role besides Admin who can issue/return actual parts against a job in Actuals &amp; Variance.','Add new items and import opening stock in Inventory &rarr; Items, and maintain Customers &amp; Suppliers in Settings. <b>Editing or deleting an existing inventory item is Admin-only</b> &mdash; you can still add new items.','You also hold <b>Receiving/Job Order Record</b> and <b>Packing/Dispatch</b> by default, can extend a quote&rsquo;s validity date, Mark Invoiced, import legacy materials, and Complete an Internal reman job to Stock.'],
    'Accounting':['You have full inventory access &mdash; receive, issue and return stock (Inventory) &mdash; and maintain Customers &amp; Suppliers.','Check job cost: open the WO &rarr; Actuals &amp; Variance (materials come straight from the inventory ledger).','Record invoicing details when the NetSuite invoice is raised (Mark Invoiced) &mdash; this locks the job&rsquo;s stock movements.','Use Inventory &rarr; Movements &rarr; Item history for a full transaction record of any part.','You can also import legacy materials and Complete an Internal reman job (no customer/invoice) to Stock.'],
    'Purchasing Officer':['Maintain the supplier list: Settings &rarr; Suppliers (add, import, export) and Customers.','Raise vendor POs; the PO number is captured on the GRN when the goods arrive.'],
    'Warehouse - Dispatch':['<b>Packing</b> stage: pack the unit and print the <b>Packing Slip</b> (after Final Inspection). Both the Packing Slip and Delivery Docket now print on the company letterhead forms.','<b>DISPATCH</b> happens only after invoicing: WIP Register &rarr; <b>Pending Delivery</b> &rarr; generate the <b>Delivery Docket</b>. This marks the job DISPATCHED.','When the signed docket comes back, attach it with <b>PROOF OF DELIVERY</b> on the DISPATCH card, then use <b>Mark Delivered</b> with the real delivery date.','Packing/Dispatch is your only system permission &mdash; everything above lives under that one gate.'],
    'Sales/Estimating':['Today your only system permission is <b>extending a quote&rsquo;s validity date</b>. Support quoting/estimates informally, and know the process, but you cannot build the Costing Worksheet yourself unless Admin adds you in Settings &rarr; Repair Permissions.','Outright sales go through a Job Order Record marked <b>No core</b> (sale / internal / fabrication) &mdash; created by Workshop Assistant, Storeman/Receiving or Admin.'],
    'Admin':['You can do everything listed for every role above, plus:','Settings &rarr; <b>Users &amp; Access</b> (activate users, assign roles) and <b>Repair Permissions</b> (which roles hold each of the ten areas: Job Order Record, quote, approve, WO, DAT, DAR, stage, dispatch, parts, invoice).','Only Admin can <b>edit or delete an existing Inventory item</b> (Inventory &rarr; Items) and edit Settings &rarr; Labour rates.','Only Admin can <b>unlock a Converted Job Order Record</b> for correction.','Run the go-live reset (sql/99) when testing ends.'],
    'Viewer':['You have read-only access &mdash; open and view everything, but you cannot edit, post, approve or delete anything anywhere in the app.']
};
const ROLE_WHY={
  'Storeman/Receiving':'The Job Order Record is Gate 1 &mdash; nothing can be worked or billed until the core is logged and tagged.',
  'Workshop Assistant':'The Work Order is the spine every later step hangs off.',
  'Production Technician':'Your logged hours ARE the actual labour cost and the variance.',
  'Quality & Inspection':'The DAR drives the quote; Final Inspection is the last gate before dispatch.',
  'Workshop Manager':'The costing worksheet sets the price and the margin the business runs on.',
  'Assistant Workshop Manager':'You keep jobs moving when the Workshop Manager is away.',
  'Operations Director':'Approval is the money gate &mdash; no repair proceeds without it.',
  'Warehouse Manager':'You now own the stock ledger. Every receipt and issue you post is the company&rsquo;s stock record and the job&rsquo;s material cost.',
  'Accounting':'Costing integrity and the invoice record depend on you.',
  'Warehouse - Dispatch':'The paperwork you print is the proof the unit shipped.',
  'Purchasing Officer':'Timely POs keep repairs from stalling on parts.',
  'Sales/Estimating':'Good estimates win work and protect margin.',
  'Admin':'You hold the keys &mdash; roles, permissions, and go-live.',
  'Viewer':'You need visibility across the business without the ability to change numbers other roles are accountable for.'
};
const ROLE_REMEMBER={
  'Storeman/Receiving':'One Job Order Record per core. Print it and attach the tag before it leaves your bench.',
  'Workshop Assistant':'The WO Number is yours to assign and must be unique. Blank or duplicate is refused.',
  'Production Technician':'Log hours on every stage card as you finish. Machining stages run in parallel.',
  'Quality & Inspection':'Fill every DAR tab &mdash; tick Applicable or mark N/A. Completing the DAR LOCKS it (Edit reopens). Hydraulic Test has its own stage card when required.',
  'Workshop Manager':'Submit for OD approval before repair. Mark Materials Issued N/A only when a job truly used none.',
  'Assistant Workshop Manager':'Same rules apply &mdash; quote, submit, drive stages.',
  'Operations Director':'Check the sell and margin before you Approve. Reject sends it back for revision.',
  'Warehouse Manager':'Always issue against the Work Order number. Stock can&rsquo;t go negative, invoiced jobs are locked, and mistakes are fixed by <b>reversing</b> — never by deleting.',
  'Accounting':'Record the NetSuite invoice no./date/amount. Invoicing locks that job&rsquo;s stock movements.',
  'Purchasing Officer':'Give the storeman the PO number — it is captured on the GRN and ties the delivery back to your order.',
  'Warehouse - Dispatch':'Gate 3 &mdash; nothing leaves without an invoice. The Delivery Docket stays locked until the job is invoiced.',
  'Sales/Estimating':'Support quoting; for outright sales use a Job Order Record marked No core.',
  'Admin':'Back up before the go-live reset (sql/99). Repair Permissions controls who edits what.',
  'Viewer':'Everything is read-only — if something needs to change, flag it to the role that owns it.'
};
const GOLDEN_RULES=[
  'Every Work Order starts from a Job Order Record &mdash; no exceptions.',
  'The Work Order Number is required, must be unique, and is typed by you.',
  'Log hours on every stage card &mdash; that is the actual cost.',
  'Parts reach a job only by being issued in Inventory against its Work Order number.',
  'Nothing leaves the yard without an invoice &mdash; the Delivery Docket is locked until the job is invoiced.'
];
const HELP_FLOW=['Job Order Record (Receiving)','Work Order','Disassembly (DAT)','Inspection (DAR)','Costing Worksheet','OD Approval','Repair Stages','Hydraulic Test (if required)','Materials Issued','Final Inspection','Packing','Invoicing','Dispatch','Delivered'];

// Role-aware printable station sheet (opens a clean print window for the signed-in user's role/s).
function printMyCheatSheet(){
  const roles=[..._roleSet()];
  const secs=roles.map(r=>{
    const steps=ROLE_GUIDE[r]||[];
    if(!steps.length) return '';
    return `<section class="role">
      <h2>${esc(r)}</h2>
      <h3>Your steps</h3>
      <ol>${steps.map(s=>`<li>${s}</li>`).join('')}</ol>
      ${ROLE_WHY[r]?`<h3>Why it matters</h3><p>${ROLE_WHY[r]}</p>`:''}
      ${ROLE_REMEMBER[r]?`<h3>Remember</h3><p>${ROLE_REMEMBER[r]}</p>`:''}
    </section>`;
  }).filter(Boolean).join('');
  const body = secs || `<section class="role"><h2>Viewer</h2><p>You have read-only access &mdash; open and view everything, but you cannot edit. Ask an Admin if you need edit rights.</p></section>`;
  const flowChips=HELP_FLOW.map((f,i)=>`<span class="chip">${i+1}. ${f}</span>`).join(' ');
  const rules=GOLDEN_RULES.map(x=>`<li>${x}</li>`).join('');
  const who=roles.join(', ')||'Viewer';
  const doc=`<!doctype html><html><head><meta charset="utf-8"><title>Cheat Sheet &mdash; ${esc(who)}</title>
  <style>
    *{box-sizing:border-box} body{font-family:Arial,Helvetica,sans-serif;color:#1c2530;margin:0;padding:26px 30px}
    .hdr{background:#0e2439;color:#fff;padding:16px 20px;border-radius:8px;margin-bottom:16px}
    .hdr h1{margin:0;font-size:19px} .hdr .brand{color:#e07b1a;font-weight:700;font-size:12px;letter-spacing:.5px;text-transform:uppercase}
    .hdr .who{margin-top:4px;font-size:13px;color:#cdd7e2}
    section.role{border:1px solid #d7dee6;border-radius:8px;padding:14px 16px;margin-bottom:14px;page-break-inside:avoid}
    section.role h2{margin:0 0 8px;font-size:16px;color:#0e2439;border-bottom:2px solid #e07b1a;padding-bottom:6px}
    h3{margin:12px 0 4px;font-size:12px;text-transform:uppercase;letter-spacing:.4px;color:#e07b1a}
    ol,ul{margin:4px 0 0 20px;padding:0;line-height:1.6;font-size:13px}
    p{margin:2px 0 0;font-size:13px;line-height:1.5}
    .chips{margin:6px 0 0;line-height:2}
    .chip{display:inline-block;background:#eaf0f7;color:#123;border:1px solid #cdd9e6;border-radius:12px;padding:2px 9px;font-size:11px;margin:2px}
    .rules{background:#fff7ec;border:1px solid #f0d3a8;border-radius:8px;padding:12px 16px;page-break-inside:avoid}
    .foot{margin-top:18px;font-size:10px;color:#8090a0;text-align:center}
    @media print{.noprint{display:none}body{padding:12px}}
  </style></head><body>
    <div class="hdr"><div class="brand">Akaliko PNG Limited &middot; WIP Command Center</div>
      <h1>Your role cheat sheet</h1><div class="who">Prepared for: ${esc(who)}</div></div>
    <div class="noprint" style="margin-bottom:14px"><button onclick="window.print()" style="background:#e07b1a;color:#fff;border:0;border-radius:6px;padding:8px 16px;font-size:13px;cursor:pointer">Print this sheet</button></div>
    ${body}
    <section class="role"><h2>The workflow, start to finish</h2><div class="chips">${flowChips}</div>
      <p style="margin-top:8px">Machining stages (Chroming, Honing, Polishing, Welding, Machining, Line Boring) run <b>in parallel</b>. Hydraulic Test (after Assembly) is optional. Sales work orders skip the repair path (only Final Inspection, Packing, Invoicing).</p></section>
    <div class="rules"><h3 style="margin-top:0">Five golden rules</h3><ol>${rules}</ol></div>
    <div class="foot">WIP Command Center &middot; Version 1.0 (Beta) &middot; Designed &amp; developed by Danilo M. Magbual</div>
  </body></html>`;
  const w=window.open('','_blank');
  if(!w){ toast('Please allow pop-ups to print your cheat sheet.'); return; }
  w.document.open(); w.document.write(doc); w.document.close();
  w.focus(); setTimeout(()=>{ try{ w.print(); }catch(e){} }, 400);
}

function renderHelpHTML(){
  const roles=_roleSet();
  const GUIDE=ROLE_GUIDE;
  const mySteps=[]; roles.forEach(r=>{ (GUIDE[r]||[]).forEach(st=>{ if(!mySteps.includes(st)) mySteps.push(st); }); });
  const flow=HELP_FLOW;
  const flowChips=flow.map((f,i)=>`<span class="badge b-blue" style="margin:2px">${i+1}. ${f}</span>`).join(' <span class="muted">&rarr;</span> ');
  const glossary=[
    ['Job Order Record','Gate 1 &mdash; every job starts with one, whether or not a core was received. Numbered JO-00001.'],
    ['WO','Work Order &mdash; the repair job record.'],
    ['DAT','Disassembly Assessment / tear-down &mdash; records disassembly hours & parts condition.'],
    ['DAR','Damage Assessment Report &mdash; per-component inspection & repair recommendation; feeds the quote.'],
    ['Costing Worksheet','The quote/estimate. <b>Itemised</b> builds it from the DAR (labour + parts + fees); <b>Manual</b> is a flat price not linked to the DAR. Either way it is an estimate and never touches stock.'],
    ['Materials Issued','The actual parts issued to the WO from the store (issues minus returns). Feeds job cost &amp; variance.'],
    ['GRN','Goods Receiving Notice &mdash; the document raised when a supplier delivers. Brings stock in and sets cost.'],
    ['MIV','Material Issue Voucher &mdash; the document raised when parts leave the store for a job or a cost-centre.'],
    ['Cost-centre','Where a non-job issue is charged (Consumables, Rework, R&amp;D, Damaged). Tracks stock but never touches job cost.'],
    ['Ledger / Movements','The permanent record of every stock movement. Nothing is deleted &mdash; corrections are posted as reversals.'],
    ['Actuals &amp; Variance','Actual cost (labour from stage cards + imported materials) vs the estimate.'],
    ['COGS','Cost of Goods Sold &mdash; the cost side (for sales margin).'],
    ['Weighted-Avg Cost','The inventory valuation method used by the Inventory app for issued materials.']
  ];
  const faq=[
    ['How do I start a job?','Storeman logs a Job Order Record in Receiving; the Workshop Assistant then creates the Work Order from it.'],
    ['The Work Order Number won&rsquo;t save.','It&rsquo;s required and must be unique &mdash; type your own number; duplicates are refused.'],
    ['How do I quote a job that cannot be itemised?','Open the WO &rarr; Costing Worksheet &rarr; set <b>Costing method</b> to <b>Manual</b>. Enter description + amount lines; their sum is the quoted price. Any existing DAR lines are kept but excluded. Actuals &amp; Variance then shows <b>realised margin</b> (actual cost vs the price) instead of a line-by-line variance.'],
    ['Why is Actual Cost zero for Disassembly/Inspection?','It isn&rsquo;t anymore &mdash; those use the finalized DAT/DAR hours (Actual = Estimate). Machining stages show hours as you log them.'],
    ['How do parts get onto a job?','Inventory &rarr; Issue: choose the Work Order, add the item lines, Post. They appear instantly under that WO&rsquo;s Actuals &amp; Variance. There is no import &mdash; issuing IS the record.'],
    ['How do I receive a delivery?','Inventory &rarr; Receive: fill the GRN header (supplier, PO no., date, bill/DN), add a line per item with qty, UoM and unit cost, then Post. The GRN prints to Excel.'],
    ['I can&rsquo;t issue to a job.','If the WO is already invoiced it&rsquo;s locked. Otherwise check your role (Warehouse Manager / Accounting / Admin), or the item may have insufficient stock.'],
    ['What do I do about a wrong receipt or issue?','Never delete it. Inventory &rarr; Movements &rarr; <b>reverse</b> the entry; a mirror line is posted and the balances correct themselves.'],
    ['What are the items issued for a particular Work Order?','Open the WO &rarr; Actuals &amp; Variance (net totals), or Inventory &rarr; Issue &rarr; search the WO number for the vouchers, or Inventory &rarr; Movements filtered by Work Order.'],
    ['How do I see everything that happened to one part?','Inventory &rarr; Movements &rarr; pick the Item (and dates) &rarr; <b>Item history (Excel)</b>. Shows beginning balance, receipts and issuances.'],
    ['What is a cost-centre issue?','Stock used for consumables/rework/damage rather than a customer job. It reduces stock but does not add cost to any Work Order.'],
    ['How do I record a cylinder sale?','Receiving &rarr; <b>+ New Job Order</b> &rarr; type <b>No core or material received</b>, reason "Cylinder sale from stock". Then <b>Create WO</b> and pick Sale &ndash; New/Reman Cylinder or Scrap. Fill the Sale tab (COGS/Sell = margin), then Mark Invoiced.'],
    ['Why are Disassembly and Inspection greyed out?','They don&rsquo;t apply to that job type &mdash; fabrication has nothing to tear down, and sales skip the repair route entirely. They never block progress. The Workshop Manager can <b>Apply</b> a stage on the WO Overview if a job needs it.'],
    ['Which stages apply to which job type?','Standard &amp; Warranty: the full route (incl. the optional Hydraulic Test after Assembly). Fabrication: skips Disassembly &amp; Inspection but still needs a Costing Worksheet and OD approval. Sales (new/reman cylinder): Final Inspection, Packing, Invoicing. Parts &amp; Scrap: Packing then Invoicing. Internal reman: no dispatch or invoice.'],
    ['Where do consumables go?','Two pipes, on purpose. Stock consumables are issued via the <b>MIV</b> (warehouse) and appear on the job card automatically. Non-stock items (gas, shared supplies) are typed on the <b>job card</b> with qty + cost. Both land in ACTUAL cost; estimated consumables from the DAR repair plan sit in estimated cost only.'],
    ['What if nothing was physically received?','Still raise a Job Order Record &mdash; choose <b>No core or material received</b> and give the reason. The record, the Work Order and the printout are all stamped <b>NO CORE OR MATERIAL RECEIVED</b>.'],
    ['How do I change my password?','Top bar &rarr; Change password.'],
    ['I can view but not edit.','You&rsquo;re a Viewer (or your role isn&rsquo;t allowed for that area). Ask the Admin.']
  ];
  return `
  <div class="page-header"><div><h2 class="page">Help &amp; Guide</h2>
    <div class="sub">You are signed in as: <b>${esc(roles.join(', ')||'&mdash;')}</b>. This guide is tailored to your role.</div></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <button class="btn" onclick="printMyCheatSheet()">Print my cheat sheet</button>
      <a class="btn" href="role-cheat-sheets.pdf" target="_blank" rel="noopener">All role cheat sheets (PDF)</a>
    </div></div>

  <div class="card"><div class="card-title">Your quick start</div>
    ${mySteps.length?`<ol style="margin:6px 0 0 18px;line-height:1.8">${mySteps.map(st=>`<li>${st}</li>`).join('')}</ol>`
      :'<div class="note">No role-specific steps &mdash; you likely have view access. Explore using the workflow below.</div>'}
  </div>

  <div class="card"><div class="card-title">The workflow, start to finish</div>
    <div style="line-height:2.4">${flowChips}</div>
    <div class="note" style="margin-top:8px;">Machining stages (Chroming, Honing, Polishing, Welding, Machining, Line Boring) run <b>in parallel</b> &mdash; none waits on another. <b>Hydraulic Test</b> (after Assembly) is optional and never blocks unless started. Sales work orders skip the repair path (only Final Inspection, Packing, Invoicing apply).</div>
  </div>

  <div class="card"><div class="card-title">Full step-by-step (a normal repair)</div>
    <ol style="margin:6px 0 0 18px;line-height:1.9">
      <li><b>Receiving</b> &mdash; Storeman raises a <b>Job Order Record</b> (JO-00001): type <b>Core received</b>, or <b>No core</b> for a sale/internal job (reason required, stamped NO CORE OR MATERIAL RECEIVED).</li>
      <li><b>Create Work Order</b> &mdash; Workshop Assistant creates the WO from the Job Order Record and types the WO number.</li>
      <li><b>Disassembly (DAT)</b> &mdash; enter disassembly hours; complete.</li>
      <li><b>Inspection (DAR)</b> &mdash; fill each component tab, tick Applicable / mark N/A; complete.</li>
      <li><b>Costing Worksheet</b> &mdash; review the seeded labour/parts, set the sell; export if needed.</li>
      <li><b>Submit for OD Approval</b> &rarr; Operations Director <b>Approves</b> (or Rejects).</li>
      <li><b>Repair stages</b> &mdash; technicians open each stage card, log hours, time in/out, work performed and consumables (parallel machining allowed).</li>
      <li><b>Hydraulic Test</b> (optional) &mdash; after Assembly, when the job needs a pressure test; the F-PRO-022 report prints from the card. Never blocks Painting unless started.</li>
      <li><b>Materials Issued</b> &mdash; the store issues parts against this WO (Inventory &rarr; Issue &rarr; Material Issue Voucher). They appear automatically under Actuals &amp; Variance at weighted-average cost; returns reverse them.</li>
      <li><b>Packing</b> &mdash; pack the unit and print the <b>Packing Slip</b> (packing only &mdash; no docket here).</li>
      <li><b>Final Inspection</b> &mdash; QC (Hydraulic Test Report if applicable).</li>
      <li><b>Invoicing</b> &mdash; record the NetSuite invoice no./date/amount and attach the invoice. <b>This locks materials issued</b> and unlocks dispatch.</li>
      <li><b>Dispatch</b> &mdash; WIP Register &rarr; <b>Pending Delivery</b> &rarr; generate the <b>Delivery Docket</b> (only possible once invoiced). The job becomes DISPATCHED.</li>
      <li><b>Mark Delivered</b> &mdash; when the signed docket returns, record the true delivery date.</li>
    </ol>
    <div class="note" style="margin-top:8px;">Selling a cylinder or scrap? Receiving &rarr; <b>+ New Job Order</b> &rarr; <b>No core or material received</b>, then Create WO and pick a <b>Sale</b> type. It goes straight to Sale &rarr; Dispatch &rarr; Invoice (no repair, no approval). Enter the serial for warranty trace.</div>
  </div>

  ${canInventory()?`<div class="card"><div class="card-title">Inventory &mdash; how stock works</div>
    <div class="note" style="margin-bottom:8px;">Stock is tracked inside WIP. Every movement is a permanent ledger entry, and issuing to a Work Order is what puts material cost on that job.</div>
    <div class="table-wrap"><table><tbody>
      <tr><td style="width:150px;font-weight:700">Receive</td><td>Inventory &rarr; <b>Receive</b>. Fill the GRN (supplier, PO no., delivery date, bill/DN), add a line per item with qty, UoM and unit cost, then <b>Post GRN</b>. Stock goes up and the item&rsquo;s weighted-average cost is recalculated. The GRN prints to Excel and is numbered GRN-YY-MM-0000.</td></tr>
      <tr><td style="font-weight:700">Issue</td><td>Inventory &rarr; <b>Issue</b>. Choose the <b>Work Order</b> (or a cost-centre for consumables), add the item lines, then <b>Post voucher</b>. Lines are valued at the current average cost. Prints the Material Issue Voucher (MIV-YY-MM-0000).</td></tr>
      <tr><td style="font-weight:700">Return</td><td>Inventory &rarr; <b>Returns</b>. Unused parts go back to store against the WO, and the job&rsquo;s cost is reduced.</td></tr>
      <tr><td style="font-weight:700">Find a document</td><td>Search any GRN or voucher by number, supplier, PO or WO number in the Receive / Issue tabs &mdash; then re-print to Excel.</td></tr>
      <tr><td style="font-weight:700">Item history</td><td>Inventory &rarr; <b>Movements</b> &rarr; pick an item (and dates) &rarr; <b>Item history (Excel)</b> for beginning balance, receipts and issuances.</td></tr>
      <tr><td style="font-weight:700">Job&rsquo;s materials</td><td>Movements can also be filtered by <b>Work Order</b>; or open the WO &rarr; Actuals &amp; Variance for the net totals.</td></tr>
      <tr><td style="font-weight:700">Mistakes</td><td>Never delete. Movements &rarr; <b>reverse</b> posts a mirror entry and self-corrects the balances.</td></tr>
    </tbody></table></div>
    <div class="note" style="margin-top:8px;">Stock can never go negative, and once a Work Order is <b>invoiced</b> its stock movements are locked.</div>
  </div>`:''}

  <div class="card"><div class="card-title">Status &amp; badge legend</div>
    <div style="line-height:2">
      <span class="badge b-green">DONE</span> imported / finished &nbsp;
      <span class="badge b-grey">N/A</span> not applicable &nbsp;
      <span class="badge b-gold">PENDING</span> building started before materials import &nbsp;
      <span class="badge b-blue">MAT</span> materials status on the WO header &nbsp;
      <span class="badge active">Approved</span> / <span class="badge void">Draft</span> quote states
    </div>
  </div>

  <div class="card"><div class="card-title">Glossary</div>
    <div class="table-wrap"><table><tbody>
      ${glossary.map(g=>`<tr><td style="width:170px;font-weight:700">${g[0]}</td><td>${g[1]}</td></tr>`).join('')}
    </tbody></table></div>
  </div>

  <div class="card"><div class="card-title">Common questions</div>
    <div class="table-wrap"><table><tbody>
      ${faq.map(f=>`<tr><td style="width:280px;font-weight:700">${f[0]}</td><td>${f[1]}</td></tr>`).join('')}
    </tbody></table></div>
  </div>

  <div class="card"><div class="card-title">Good to know</div>
    <ul style="margin:6px 0 0 18px;line-height:1.8">
      <li>Everyone can <b>view</b> everything; <b>editing</b> depends on your role (Settings &rarr; Repair Permissions, Admin-controlled).</li>
      <li><b>Stock lives here in WIP</b> (Inventory). Receiving sets the weighted-average cost; issuing values at it. The Costing Worksheet is only an <i>estimate</i> and never moves stock.</li>
      <li>The stock ledger is permanent &mdash; nothing is edited or deleted. Corrections are posted as <b>reversals</b>, so the trail always adds up.</li>
      <li>Once a WO is <b>invoiced</b>, its costing and materials are locked.</li>
      <li>Deactivated users are blocked; ask the Admin to reactivate.</li>
      <li>Something looks wrong? Press the browser refresh, then tell the Admin the screen + what you did.</li>
    </ul>
    <div class="note" style="margin-top:8px;">WIP Command Center &middot; Version 1.0 (Beta) &middot; Designed &amp; developed by Danilo M. Magbual. Questions &rarr; contact your Admin.</div>
  </div>`;
}
function renderSettingsHTML(){
  const isAdmin=canManageSettings();
  if(!isAdmin && !canMasterData() && !canManageIdentity()){
    return `<div class="card"><div class="empty">Settings are Admin-only. ${profile.role==='Admin'? 'Turn off "Preview as" to edit.' : 'Ask an Admin to change these.'}</div></div>`;
  }
  const itemRows = labourItems.map(i=>`<tr>
    <td><input type="text" value="${esc(i.name)}" onchange="renameLabourItemDb(${i.id},this.value)"></td>
    <td><input ${MONEY_IN} style="width:95px" value="${fmtNum(i.actual_rate)}" onchange="updateLabourItemFieldDb(${i.id},'actual_rate',this.value)"></td>
    <td><input ${MONEY_IN} style="width:95px" value="${fmtNum(i.sell_rate!=null?i.sell_rate:(i.default_rate||0))}" onchange="updateLabourItemFieldDb(${i.id},'sell_rate',this.value)"></td>
    <td><button class="link" style="color:var(--red)" onclick="removeLabourItemDb(${i.id})">remove</button></td>
  </tr>`).join('');
  const custRows = customers.map(c=>`<tr>
    <td><input type="text" value="${esc(c.name)}" onchange="updateCustomerFieldDb(${c.id},'name',this.value)"></td>
    <td><input type="text" value="${esc(c.contact_person||'')}" onchange="updateCustomerFieldDb(${c.id},'contact_person',this.value)"></td>
    <td><input type="text" style="width:110px" value="${esc(c.phone||'')}" onchange="updateCustomerFieldDb(${c.id},'phone',this.value)"></td>
    <td><input type="text" value="${esc(c.email||'')}" onchange="updateCustomerFieldDb(${c.id},'email',this.value)"></td>
    <td><button class="link" style="color:var(--red)" onclick="removeCustomerDb(${c.id})">remove</button></td>
  </tr>`).join('');
  const stab = state.settingsTab||'company';
  const companyCard = `<div class="card"><div class="card-title">Company Profile</div>
      <div class="field"><label>Company name</label><input type="text" value="${esc(settings.company_name||'')}" onchange="saveSetting('company_name',this.value)"></div>
      <div class="field"><label>Address</label><input type="text" value="${esc(settings.company_address||'')}" onchange="saveSetting('company_address',this.value)"></div>
      <div class="grid grid-2">
        <div class="field"><label>Default currency</label>
          <select onchange="saveSetting('default_currency',this.value)">${['PGK','AUD','USD','EUR'].map(c=>`<option ${c===settings.default_currency?'selected':''}>${c}</option>`).join('')}</select></div>
        <div class="field"><label>GST %</label><input type="number" value="${settings.default_gst_pct||10}" onchange="saveSetting('default_gst_pct',this.value)"></div>
        <div class="field"><label>Parts markup %</label><input type="number" value="${settings.default_parts_markup_pct||20}" onchange="saveSetting('default_parts_markup_pct',this.value)"></div>
        <div class="field"><label>Quote validity (days)</label><input type="number" value="${settings.default_quote_validity_days||30}" onchange="saveSetting('default_quote_validity_days',this.value)"></div>
      </div>
      <div class="note" style="margin-top:8px;">Defaults apply to new work orders only.</div></div>`;
  const labourCard = `<div class="card"><div class="card-title">Labour Items — Actual cost &amp; Sell price</div>
      <div class="table-wrap"><table><thead><tr><th>Item</th><th>Actual Cost</th><th>Sell Price</th><th></th></tr></thead><tbody>${itemRows}</tbody></table></div>
      <div class="inline-fields" style="margin-top:10px;">
        <div class="field"><label>New item name</label><input id="newLabName" type="text"></div>
        <div class="field" style="width:95px;"><label>Actual cost</label><input id="newLabActual" type="number"></div>
        <div class="field" style="width:95px;"><label>Sell price</label><input id="newLabSell" type="number"></div>
        <button class="btn sm" onclick="submitAddLabourItem()">+ Add</button>
      </div>
      <div class="note" style="margin-top:8px;">Quote uses Sell price; Repair Process costing uses Actual cost.</div></div>`;
  const custCard = renderCustomersTab();
  const supCard  = renderSuppliersTab();
  const userRows=profiles.map(u=>`<tr>
    <td>${esc(u.email)}</td>
    <td><input type="text" value="${esc(u.full_name||'')}" onchange="updateProfileFieldDb('${u.id}','full_name',this.value)"></td>
    <td><div style="display:flex;flex-wrap:wrap;gap:3px 10px;max-width:440px">${ROLES.map(r=>{ const on=(Array.isArray(u.roles)&&u.roles.length)? u.roles.includes(r) : (u.role===r); return `<label style="font-size:11px;white-space:nowrap;font-weight:400"><input type="checkbox" ${on?'checked':''} onchange="toggleUserRole('${u.id}','${r}',this.checked)"> ${esc(r)}</label>`; }).join('')}</div></td>
    <td style="text-align:center"><input type="checkbox" ${u.is_active!==false?'checked':''} onchange="updateProfileFieldDb('${u.id}','is_active',this.checked)"></td>
  </tr>`).join('');
  const usersCard=`<div class="card"><div class="card-title">Users &amp; Access <span class="small-text">— set each person's role and activation</span></div>
      <div class="table-wrap"><table><thead><tr><th>Email</th><th>Name</th><th>Roles (tick all that apply)</th><th>Active</th></tr></thead><tbody>${userRows||'<tr><td colspan="4" class="note">No users yet.</td></tr>'}</tbody></table></div>
      <div class="note" style="margin-top:8px;">To add a team member: send them the app link. They choose <b>Create an account</b> on the sign-in page; their profile appears here as <i>Workshop Assistant</i>, <b>not active</b>. Tick their roles and <b>Active</b> to let them in. Untick Active to remove access.</div></div>`;
  const PERM_AREAS=[['crf','Receiving / Job Order Record'],['wo','Work Order fields'],['quote','Costing Worksheet (build)'],['approve','Quote approve/reject'],['dat','Disassembly (DAT)'],['dar','Inspection (DAR)'],['stage','Production stages'],['dispatch','Packing / Dispatch'],['parts','Parts issue (actuals)'],['invoice','Invoicing']];
  const permCfg=repairPerms();
  const permRoles=ROLES.filter(r=>r!=='Admin' && r!=='Viewer');
  const permRows=permRoles.map(role=>`<tr><td>${esc(role)}</td>${PERM_AREAS.map(([k,l])=>`<td style="text-align:center"><input type="checkbox" ${(permCfg[k]||[]).includes(role)?'checked':''} onchange="saveRepairPerm('${k}','${esc(role)}',this.checked)"></td>`).join('')}</tr>`).join('');
  const permCard=`<div class="card"><div class="card-title">Repair Process — Edit Permissions <span class="small-text">— tick which roles can EDIT each area (everyone can still view)</span></div>
      <div class="table-wrap"><table><thead><tr><th>Role</th>${PERM_AREAS.map(([k,l])=>`<th>${esc(l)}</th>`).join('')}</tr></thead><tbody>${permRows}</tbody></table></div>
      <div class="note" style="margin-top:8px;">Admin always has full edit access; Viewer is always read-only. Changes apply immediately (users may need to refresh). Receiving/Job Order Record, parts-issue and invoicing have their own role rules.</div></div>`;
  const measRows=darMeasItems.map(m=>`<tr>
    <td class="small-text">${esc(m.component)}</td>
    <td><input type="text" value="${esc(m.title)}" onchange="updateDarMeasItemDb(${m.id},'title',this.value)"></td>
    <td><input type="number" style="width:60px" value="${m.sort_order||0}" onchange="updateDarMeasItemDb(${m.id},'sort_order',this.value)"></td>
    <td><button class="link" style="color:var(--red)" onclick="removeDarMeasItemDb(${m.id})">remove</button></td>
  </tr>`).join('');
  const measCard=`<div class="card"><div class="card-title">DAR Measurement Items <span class="small-text">— default checklist per component page; these print on the DAR form</span></div>
      <div class="table-wrap"><table><thead><tr><th>Component</th><th>Item</th><th>Order</th><th></th></tr></thead><tbody>${measRows||'<tr><td colspan="4" class="note">No items yet — run sql/49 to seed defaults (Gland, Piston, Bolts).</td></tr>'}</tbody></table></div>
      <div class="inline-fields" style="margin-top:10px;">
        <div class="field" style="width:130px"><label>Component</label><select id="newDmiComp">${['Gland','Piston','Bolts'].map(c=>`<option>${c}</option>`).join('')}</select></div>
        <div class="field"><label>Item name</label><input id="newDmiTitle" type="text" placeholder="e.g. Bleeder"></div>
        <button class="btn sm" onclick="submitAddDarMeasItem()">+ Add</button>
      </div>
      <div class="note" style="margin-top:8px;">The printed form has fixed slots (Gland 3, Piston 2, Bolts 4). Items beyond the slots still save and print inside Others/Comments. Extra one-off items can also be added on a single DAR without changing these defaults.</div></div>`;
  const sections = { company:companyCard, labour:labourCard, users:usersCard, perms:permCard, customers:custCard, suppliers:supCard, darmeas:measCard };
  const adminTabs=[['company','Company Profile'],['labour','Labour Items'],['darmeas','DAR Measurements'],['perms','Repair Permissions'],['users','Users & Access']];
  const dataTabs=canMasterData()?[['customers','Customers'],['suppliers','Suppliers']]:[];
  const idTabs=canManageIdentity()?[['identity','Unit Identity']]:[];
  const stabs = isAdmin ? adminTabs.concat([['workshops','Workshops']], idTabs, [['history','ERP History']], dataTabs) : idTabs.concat(dataTabs);
  const allowed = stabs.map(t=>t[0]);
  const curTab = allowed.includes(stab) ? stab : (allowed[0]||'customers');
  return `
  <div class="page-header"><div><h2 class="page">Settings</h2><div class="sub">${isAdmin?'Company defaults, labour rates, permissions, users, and master data (customers &amp; suppliers).':'Maintain customers &amp; suppliers.'}</div></div></div>
  <div class="tabs">${stabs.map(([k,l])=>`<button class="${curTab===k?'active':''}" onclick="setSettingsTab('${k}')">${esc(l)}</button>`).join('')}</div>
  ${curTab==='identity'?renderIdentityTab():curTab==='workshops'?renderWorkshopsTab():curTab==='history'?renderHistoryTab():(sections[curTab]||sections[allowed[0]]||'')}`;
}

/* ---- Settings tabs: Customers & Suppliers (master data) ---- */
function renderCustomersTab(){
  const canEdit=canManageCustomers();
  const rows=customers.map(c=>`<tr>
    <td>${esc(c.name)}</td>
    <td class="small-text">${esc(c.account_no||'')}</td>
    <td class="small-text">${esc(c.contact_person||'')}</td>
    <td class="small-text">${esc(c.phone||'')}</td>
    <td class="small-text">${esc(c.email||'')}</td>
    <td class="small-text">${esc((c.address||'').slice(0,40))}</td>
    <td>${canEdit?`<button class="btn sm ghost" onclick="openCustomerModal(${c.id})">Edit</button> <button class="link" style="color:var(--danger)" onclick="removeCustomerDb(${c.id})">remove</button>`:''}</td>
  </tr>`).join('');
  return `<div class="card"><div class="card-title">Customers <span class="small-text">— used across work orders, quotes, invoices &amp; delivery</span></div>
    <div class="btn-row" style="margin-bottom:8px">
      ${canEdit?`<button class="btn sm" onclick="openCustomerModal(0)">+ New customer</button>`:''}
      <button class="btn ghost sm" onclick="downloadCustomerTemplate()">Upload template</button>
      ${canEdit?`<label class="btn ghost sm" style="cursor:pointer;margin:0">Import Excel/CSV<input type="file" accept=".xlsx,.csv" style="display:none" onchange="importCustomers(this)"></label>`:''}
      <button class="btn ghost sm" onclick="exportCustomersToExcel()">Export to Excel</button>
    </div>
    <div class="table-wrap"><table><thead><tr><th>Name</th><th>Account</th><th>Contact</th><th>Phone</th><th>Email</th><th>Address</th><th></th></tr></thead>
    <tbody>${rows||'<tr><td colspan="7" class="note">No customers yet.</td></tr>'}</tbody></table></div>
    ${canEdit?'':'<div class="note" style="margin-top:10px;">You do not have permission to edit customers.</div>'}
  </div>`;
}
function renderSuppliersTab(){
  const canEdit=canManageSuppliers();
  const rows=suppliers.map(s=>`<tr>
    <td>${esc(s.name)}</td>
    <td class="small-text">${esc(s.contact_person||'')}</td>
    <td class="small-text">${esc(s.phone||'')}</td>
    <td class="small-text">${esc(s.email||'')}</td>
    <td class="small-text">${esc((s.address||'').slice(0,40))}</td>
    <td>${canEdit?`<button class="btn sm ghost" onclick="openSupplierModal(${s.id})">Edit</button> <button class="link" style="color:var(--danger)" onclick="removeSupplierDb(${s.id})">remove</button>`:''}</td>
  </tr>`).join('');
  return `<div class="card"><div class="card-title">Suppliers <span class="small-text">— picked on the Inventory ▸ Receive form (GRN)</span></div>
    <div class="btn-row" style="margin-bottom:8px">
      ${canEdit?`<button class="btn sm" onclick="openSupplierModal(0)">+ New supplier</button>`:''}
      <button class="btn ghost sm" onclick="downloadSupplierTemplate()">Upload template</button>
      ${canEdit?`<label class="btn ghost sm" style="cursor:pointer;margin:0">Import Excel/CSV<input type="file" accept=".xlsx,.csv" style="display:none" onchange="importSuppliers(this)"></label>`:''}
      <button class="btn ghost sm" onclick="exportSuppliersToExcel()">Export to Excel</button>
    </div>
    <div class="table-wrap"><table><thead><tr><th>Name</th><th>Contact</th><th>Phone</th><th>Email</th><th>Address</th><th></th></tr></thead>
    <tbody>${rows||'<tr><td colspan="6" class="note">No suppliers yet.</td></tr>'}</tbody></table></div>
    ${canEdit?'':'<div class="note" style="margin-top:10px;">You do not have permission to edit suppliers.</div>'}
  </div>`;
}
function openSupplierModal(id){
  const s = id? (suppliers.find(x=>x.id===id)||{}) : {};
  window._sup={id:id||null};
  const bd=document.createElement('div'); bd.className='modal-backdrop';
  bd.innerHTML=`<div class="modal" style="max-width:660px;max-height:90vh;overflow:auto">
    <h2>${id?'Edit':'New'} Supplier</h2>
    <div class="grid grid-2">
      <div class="field"><label>Name *</label><input id="suName" value="${esc(s.name||'')}"></div>
      <div class="field"><label>Contact person</label><input id="suContact" value="${esc(s.contact_person||'')}"></div>
      <div class="field"><label>Phone</label><input id="suPhone" value="${esc(s.phone||'')}"></div>
      <div class="field"><label>Email</label><input id="suEmail" value="${esc(s.email||'')}"></div>
    </div>
    <div class="field"><label>Address</label><input id="suAddress" value="${esc(s.address||'')}"></div>
    <div class="btn-row" style="margin-top:12px;justify-content:flex-end">
      <button class="btn ghost" onclick="this.closest('.modal-backdrop').remove()">Cancel</button>
      <button class="btn" onclick="submitSupplier()">${id?'Save':'Add'}</button>
    </div></div>`;
  document.body.appendChild(bd);
}
async function submitSupplier(){
  if(!canManageSuppliers()) return toast('Not permitted.');
  const bd=document.querySelector('.modal-backdrop'); if(!bd) return; const g=id=>(bd.querySelector('#'+id).value||'').trim();
  const id=window._sup&&window._sup.id;
  const rec={ name:g('suName'), contact_person:g('suContact'), phone:g('suPhone'), email:g('suEmail'), address:g('suAddress') };
  if(!rec.name) return toast('Enter a supplier name.');
  let error;
  if(id){ rec.updated_at=nowISO(); ({error}=await sb.from('suppliers').update(rec).eq('id',id)); }
  else { ({error}=await sb.from('suppliers').insert(rec)); }
  if(error) return toast('Save failed: '+error.message);
  bd.remove(); await loadSuppliers(); toast('Supplier saved.'); render();
}
async function removeSupplierDb(id){
  if(!canManageSuppliers()) return toast('Not permitted.');
  if(!confirm('Remove this supplier?')) return;
  const {error}=await sb.from('suppliers').delete().eq('id',id);
  if(error) return toast('Remove failed: '+error.message);
  await loadSuppliers(); render();
}

function renderCustomersHTML(){
  const canEdit=canManageCustomers();
  const rows=customers.map(c=>`<tr>
    <td>${esc(c.name)}</td>
    <td class="small-text">${esc(c.account_no||'')}</td>
    <td class="small-text">${esc(c.contact_person||'')}</td>
    <td class="small-text">${esc(c.phone||'')}</td>
    <td class="small-text">${esc(c.email||'')}</td>
    <td class="small-text">${esc((c.address||'').slice(0,40))}</td>
    <td>${canEdit?`<button class="btn sm ghost" onclick="openCustomerModal(${c.id})">Edit</button> <button class="link" style="color:var(--danger)" onclick="removeCustomerDb(${c.id})">remove</button>`:''}</td>
  </tr>`).join('');
  return `
  <div class="page-header"><div><h2 class="page">Customers</h2><div class="sub">Add and maintain customers — used across work orders, quotes, invoices and delivery.</div></div>
    <div class="btn-row">
      ${canEdit?`<button class="btn sm" onclick="openCustomerModal(0)">+ New customer</button>`:''}
      <button class="btn ghost sm" onclick="downloadCustomerTemplate()">Download upload template</button>
      ${canEdit?`<label class="btn ghost sm" style="cursor:pointer;margin:0">Import from Excel/CSV<input type="file" accept=".xlsx,.csv" style="display:none" onchange="importCustomers(this)"></label>`:''}
    </div></div>
  <div class="card">
    <div class="table-wrap"><table><thead><tr><th>Name</th><th>Account</th><th>Contact</th><th>Phone</th><th>Email</th><th>Address</th><th></th></tr></thead>
    <tbody>${rows||'<tr><td colspan="7" class="note">No customers yet.</td></tr>'}</tbody></table></div>
    ${canEdit?'':'<div class="note" style="margin-top:10px;">You do not have permission to edit customers.</div>'}
  </div>`;
}
function openCustomerModal(id){
  const c = id? (customers.find(x=>x.id===id)||{}) : {};
  window._cust={id: id||null};
  const bd=document.createElement('div'); bd.className='modal-backdrop';
  bd.innerHTML=`<div class="modal" style="max-width:660px;max-height:90vh;overflow:auto">
    <h2>${id?'Edit':'New'} Customer</h2>
    <div class="grid grid-2">
      <div class="field"><label>Name *</label><input id="cuName" value="${esc(c.name||'')}"></div>
      <div class="field"><label>Account / Customer No.</label><input id="cuAcct" value="${esc(c.account_no||'')}"></div>
      <div class="field"><label>Contact person</label><input id="cuContact" value="${esc(c.contact_person||'')}"></div>
      <div class="field"><label>Phone</label><input id="cuPhone" value="${esc(c.phone||'')}"></div>
      <div class="field"><label>Email</label><input id="cuEmail" type="email" value="${esc(c.email||'')}"></div>
      <div class="field"><label>TIN / Tax ID</label><input id="cuTin" value="${esc(c.tin||'')}"></div>
      <div class="field"><label>Payment terms</label><input id="cuTerms" value="${esc(c.payment_terms||'')}" placeholder="e.g. 30 days"></div>
    </div>
    <div class="field"><label>Address</label><textarea id="cuAddr" rows="2">${esc(c.address||'')}</textarea></div>
    <div class="field"><label>Notes</label><textarea id="cuNotes" rows="2">${esc(c.notes||'')}</textarea></div>
    <div class="btn-row"><button class="btn" onclick="saveCustomerModal()">Save</button><button class="btn ghost" onclick="this.closest('.modal-backdrop').remove()">Cancel</button></div>
  </div>`;
  document.body.appendChild(bd);
}
async function saveCustomerModal(){
  if(!canManageCustomers()) return toast('Not permitted.');
  const bd=document.querySelector('.modal-backdrop'); if(!bd) return; const g=id=>bd.querySelector('#'+id).value.trim();
  const name=g('cuName'); if(!name) return toast('Name is required.');
  const rec={ name, account_no:g('cuAcct'), contact_person:g('cuContact'), phone:g('cuPhone'), email:g('cuEmail'), tin:g('cuTin'), payment_terms:g('cuTerms'), address:g('cuAddr'), notes:g('cuNotes') };
  let error;
  if(window._cust.id){ ({error}=await sb.from('customers').update(rec).eq('id',window._cust.id)); }
  else { ({error}=await sb.from('customers').insert(rec)); }
  if(error) return toast('Could not save: '+error.message);
  bd.remove(); await loadCustomers(); render(); toast('Customer saved.');
}
/* ===================== INVENTORY (app-within-an-app) ===================== */
function setInvTab(t){ state.invTab=t; if(t!=='issue') invIssuePrefillWo=null; render(); }
function goInventoryIssue(woId){ invIssuePrefillWo=woId; state.view='inventory'; state.invTab='issue'; state.woId=null;
  Promise.all([loadInventory(),loadCostCentres(),loadInvTxns(),loadWorkOrders()]).then(render); }
function _invItem(id){ return inventory.find(i=>i.id==id); }
function _invWo(id){ return workOrders.find(w=>w.id==id); }
function _invCc(id){ return costCentres.find(c=>c.id==id); }
function invItemOptions(sel){ return inventory.map(i=>`<option value="${i.id}" ${sel==i.id?'selected':''}>${esc(i.sku?i.sku+' · ':'')}${esc(i.description)} — on hand ${num(i.qty_on_hand)} ${esc(i.uom||'')}</option>`).join(''); }
function invWoOptions(sel){ return workOrders.filter(w=>w.wo_status!=='COMPLETED').map(w=>`<option value="${w.id}" ${sel==w.id?'selected':''}>${esc(w.wo_number)} — ${esc(w.customer||w.description||'')}</option>`).join(''); }
// All work orders, including invoiced/completed — used for history filters.
function invWoOptionsAll(sel){ return workOrders.map(w=>`<option value="${w.id}" ${sel==w.id?'selected':''}>${esc(w.wo_number)} — ${esc(w.customer||w.description||'')}${w.wo_status==='COMPLETED'?' (invoiced)':''}</option>`).join(''); }
function invCcOptions(){ return costCentres.map(c=>`<option value="${c.id}">${esc(c.name)}</option>`).join(''); }

function renderInventoryHTML(){
  if(!canInventory()) return `<div class="card"><div class="empty">Inventory is for Warehouse Manager, Accounting and Admin.</div></div>`;
  const t = state.invTab||'items';
  const totalVal = inventory.reduce((s,i)=>s+num(i.qty_on_hand)*num(i.unit_cost),0);
  const low = inventory.filter(i=>num(i.min_level)>0 && num(i.qty_on_hand)<=num(i.min_level)).length;
  const today = new Date().toISOString().slice(0,10);
  const movesToday = invTxns.filter(x=>String(x.created_at||'').slice(0,10)===today).length;
  const tab=(id,label)=>`<button class="${t===id?'active':''}" onclick="setInvTab('${id}')">${label}</button>`;
  let body='';
  if(t==='items') body=renderInvItems();
  else if(t==='receive') body=renderInvReceive();
  else if(t==='issue') body=renderInvIssue();
  else if(t==='returns') body=renderInvReturns();
  else if(t==='movements') body=renderInvMovements();
  return `
  <div class="page-header"><div><h2 class="page">Inventory</h2>
    <div class="sub">Stock is tracked here in WIP. Issue parts to a Work Order (feeds job cost &amp; variance) or to a cost-centre (pure tracking). Every move is a permanent ledger entry.</div></div></div>
  <div class="kpi-row" style="grid-template-columns:repeat(4,1fr)">
    <div class="kpi k-blue"><div class="num">${inventory.length}</div><div class="lbl">Items</div></div>
    <div class="kpi k-green"><div class="num">${fmtMoney(totalVal)}</div><div class="lbl">Stock value</div></div>
    <div class="kpi ${low?'k-red':'k-gold'}"><div class="num">${low}</div><div class="lbl">Low stock</div></div>
    <div class="kpi k-orange"><div class="num">${movesToday}</div><div class="lbl">Moves today</div></div>
  </div>
  <div class="tabs" style="margin-bottom:12px">${tab('items','Items')}${tab('receive','Receive')}${tab('issue','Issue')}${tab('returns','Returns')}${tab('movements','Movements')}</div>
  ${body}`;
}

function renderInvItems(){
  const canMaster = canManageInventory();  // add new item / import opening stock = WM/Admin
  const canEdit = canEditInventoryItems();  // edit an existing item / delete it = Admin only
  const rows = inventory.map(i=>{
    const val=num(i.qty_on_hand)*num(i.unit_cost);
    const lowB=(num(i.min_level)>0 && num(i.qty_on_hand)<=num(i.min_level))?' <span class="badge b-gold">LOW</span>':'';
    return `<tr>
      <td>${canEdit?`<input type="text" class="tdw" value="${esc(i.sku||'')}" onchange="updateInventoryFieldDb(${i.id},'sku',this.value)">`:esc(i.sku||'')}</td>
      <td>${canEdit?`<input type="text" class="tdw" value="${esc(i.description||'')}" onchange="updateInventoryFieldDb(${i.id},'description',this.value)">`:esc(i.description)}${lowB}</td>
      <td>${canEdit?`<input type="text" class="tdw" style="width:70px" value="${esc(i.uom||'')}" onchange="updateInventoryFieldDb(${i.id},'uom',this.value)">`:esc(i.uom||'')}</td>
      <td class="right">${num(i.qty_on_hand)}</td>
      <td class="right">${fmtMoney(i.unit_cost)}</td>
      <td class="right">${fmtMoney(val)}</td>
      <td class="right">${canEdit?`<input type="number" style="width:80px" value="${num(i.min_level)}" onchange="updateInventoryFieldDb(${i.id},'min_level',this.value)">`:num(i.min_level)}</td>
      <td class="right">${canEdit?`<button class="link" style="color:var(--danger)" onclick="removeInventoryItemDb(${i.id})" title="Delete item (Admin only)">✕</button>`:''}</td>
    </tr>`;
  }).join('');
  return `
  <div class="card"><div class="card-title">Stock on hand
    <span class="small-text">— On hand qty &amp; Avg cost are system-derived from Receive/Issue/Returns postings; other fields ${canEdit?'are editable below (Admin)':'can only be edited by Admin'}</span></div>
    <div class="btn-row" style="margin-bottom:8px">
      <button class="btn ghost sm" onclick="downloadInventoryTemplate()">Opening-stock template</button>
      ${canMaster?`<label class="btn sm" style="cursor:pointer;margin:0">Import opening stock<input type="file" accept=".xlsx,.csv" style="display:none" onchange="importOpeningStock(this)"></label>`:''}
      <button class="btn ghost sm" onclick="exportInventoryToExcel()">Export to Excel</button>
    </div>
    <div class="table-wrap"><table><thead><tr><th>SKU</th><th>Description</th><th>UoM</th><th class="right">On hand</th><th class="right">Avg cost</th><th class="right">Value</th><th class="right">Min level</th><th></th></tr></thead>
    <tbody>${rows||'<tr><td colspan="8" class="note">No items yet. Import your opening stock to begin.</td></tr>'}</tbody></table></div>
    ${canMaster?`<div class="card" style="margin-top:12px;background:var(--panel-2,#f7f9fb)"><div class="card-title">Add a new item</div>
      <div class="form-row" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">
        <div><label class="lbl">SKU</label><input id="invSku" type="text" style="width:130px"></div>
        <div><label class="lbl">Description *</label><input id="invDesc" type="text" style="width:240px"></div>
        <div><label class="lbl">UoM</label><input id="invUom" type="text" style="width:70px" value="pc"></div>
        <div><label class="lbl">Opening qty</label><input id="invQty" type="number" style="width:100px" value="0"></div>
        <div><label class="lbl">Unit cost</label><input id="invCost" ${MONEY_IN} style="width:110px" value="0.00"></div>
        <button class="btn sm" onclick="submitAddInventoryItem()">Add item</button>
      </div>
      <div class="note" style="margin-top:6px">A new item with an opening quantity posts an OPENING movement at the cost you enter.</div></div>`:''}
  </div>`;
}

function renderInvReceive(){
  const grnRows = grns.map(g=>`<tr>
    <td><b>${esc(g.grn_no||'')}</b></td>
    <td>${fmtDate(g.delivery_date||g.created_at)}</td>
    <td>${esc(g.supplier_name||'—')}</td>
    <td>${esc(g.po_no||'')}</td>
    <td>${esc(g.bill_no||'')}</td>
    <td class="right">${fmtMoney(g.total_value)}</td>
    <td class="right"><button class="link" onclick="exportGrnToExcel(${g.id})">Excel</button></td>
  </tr>`).join('');
  return `
  <div class="card"><div class="card-title">Goods Receiving Notice <span class="small-text">— capture the whole delivery, then post it as one GRN</span></div>
    <div class="grid grid-3" style="gap:10px">
      <div class="field"><label>Supplier *</label>
        <select id="grnSupplier" onchange="grnSupplierPicked()"><option value="">— choose —</option>${suppliers.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Contact person</label><input id="grnContact" type="text"></div>
      <div class="field"><label>Email address</label><input id="grnEmail" type="email"></div>
      <div class="field"><label>PO No.</label><input id="grnPo" type="text"></div>
      <div class="field"><label>Date of delivery</label><input id="grnDate" type="date" value="${todayISO()}"></div>
      <div class="field"><label>Bill No. / Delivery Note</label><input id="grnBill" type="text"></div>
    </div>
    <div class="field" style="margin-top:6px"><label>Note (optional)</label><input id="grnNote" type="text"></div>

    <div class="card-title" style="margin-top:14px">Items received</div>
    <div class="table-wrap"><table id="grnTable"><thead><tr>
      <th style="width:22%">PN No.</th><th>Description</th><th class="right" style="width:90px">Qty</th>
      <th style="width:110px">UoM</th><th class="right" style="width:120px">Unit cost</th>
      <th class="right" style="width:130px">Line total</th><th style="width:36px"></th>
    </tr></thead><tbody id="grnLinesBody">${grnLinesHTML()}</tbody>
    <tfoot><tr><td colspan="5" class="right" style="font-weight:700">TOTAL</td>
      <td class="right" style="font-weight:800" id="grnGrand">${fmtMoney(grnTotal())}</td><td></td></tr></tfoot>
    </table></div>
    <div class="btn-row" style="margin-top:10px">
      <button class="btn ghost sm" onclick="grnAddLine()">+ Add line</button>
      <button class="btn ghost sm" onclick="openQuickItemModal()">+ New item</button>
      <button class="btn" onclick="postGrn()">Post GRN</button>
      <button class="btn ghost sm" onclick="grnClear()">Clear</button>
    </div>
    <div class="note" style="margin-top:8px">Posting updates stock and the weighted-average cost of every line, then the GRN can be printed to Excel. Suppliers are maintained in <b>Settings ▸ Suppliers</b>.</div>
  </div>

  <div class="card"><div class="card-title">${state.grnSearch?'GRN search results':'Recent GRNs'}
    <span class="small-text">— ${state.grnSearch?('matching "'+esc(state.grnSearch)+'"'):'latest 100; search to find any GRN ever posted'}</span></div>
    <div class="form-row" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:10px">
      <div><label class="lbl">Search</label><input type="text" id="grnQ" value="${esc(state.grnSearch||'')}" placeholder="GRN no., supplier, PO no., bill/DN"
        style="min-width:300px" onkeydown="if(event.key==='Enter')searchGrns(this.value)"></div>
      <button class="btn sm" onclick="searchGrns(document.getElementById('grnQ').value)">Search</button>
      ${state.grnSearch?`<button class="btn ghost sm" onclick="clearGrnSearch()">Clear</button>`:''}
    </div>
    <div class="table-wrap"><table><thead><tr><th>GRN No.</th><th>Delivered</th><th>Supplier</th><th>PO No.</th><th>Bill / DN</th><th class="right">Total</th><th></th></tr></thead>
    <tbody>${grnRows||`<tr><td colspan="7" class="note">${state.grnSearch?'No GRN matches that search.':'No GRNs yet.'}</td></tr>`}</tbody></table></div>
  </div>`;
}

function grnLinesHTML(){
  return grnLines.map((l,i)=>{
    const it=_invItem(l.item_id);
    const total=num(l.qty)*num(l.unit_cost);
    return `<tr>
      <td><select onchange="grnSetLine(${i},'item_id',this.value)" style="width:100%">
        <option value="">— choose item —</option>
        ${inventory.map(x=>`<option value="${x.id}" ${x.id==l.item_id?'selected':''}>${esc(x.sku||('#'+x.id))}</option>`).join('')}
      </select></td>
      <td class="small-text">${esc(it?it.description:'')}</td>
      <td><input type="number" min="0" step="any" style="width:100%;text-align:right" value="${l.qty}" oninput="grnSetLine(${i},'qty',this.value)"></td>
      <td><select onchange="grnSetLine(${i},'uom',this.value)" style="width:100%">${uomOptions(l.uom||(it?it.uom:'')||'pc')}</select></td>
      <td><input ${MONEY_IN} style="width:100%;text-align:right" value="${l.unit_cost===''?'':fmtNum(l.unit_cost)}" onfocus="moneyFocus(this)" onblur="moneyBlur(this);grnSetLine(${i},'unit_cost',this.value)" onchange="grnSetLine(${i},'unit_cost',this.value)"></td>
      <td class="right" id="grnLt${i}">${fmtMoney(total)}</td>
      <td class="right">${grnLines.length>1?`<button class="link" style="color:var(--danger)" onclick="grnRemoveLine(${i})">✕</button>`:''}</td>
    </tr>`;
  }).join('');
}
function grnTotal(){ return grnLines.reduce((s,l)=>s+num(l.qty)*num(l.unit_cost),0); }
function grnRefreshTotals(){
  grnLines.forEach((l,i)=>{ const c=document.getElementById('grnLt'+i); if(c) c.textContent=fmtMoney(num(l.qty)*num(l.unit_cost)); });
  const g=document.getElementById('grnGrand'); if(g) g.textContent=fmtMoney(grnTotal());
}
function grnRedrawLines(){
  const b=document.getElementById('grnLinesBody'); if(b) b.innerHTML=grnLinesHTML();
  grnRefreshTotals();
}
function grnSetLine(i, field, value){
  if(!grnLines[i]) return;
  grnLines[i][field]=value;
  if(field==='item_id'){
    const it=_invItem(value);
    if(it){ if(!grnLines[i].uom) grnLines[i].uom=it.uom||'pc';
            if(!grnLines[i].unit_cost) grnLines[i].unit_cost=num(it.unit_cost)||''; }
    grnRedrawLines(); return;   // refresh description / uom / cost
  }
  grnRefreshTotals();
}
function grnAddLine(){ grnLines.push({item_id:'',qty:'',uom:'',unit_cost:''}); grnRedrawLines(); }
function grnRemoveLine(i){ grnLines.splice(i,1); if(!grnLines.length) grnLines=[{item_id:'',qty:'',uom:'',unit_cost:''}]; grnRedrawLines(); }
function grnClear(){ grnLines=[{item_id:'',qty:'',uom:'',unit_cost:''}]; render(); }
function grnSupplierPicked(){
  const id=document.getElementById('grnSupplier').value;
  const s=suppliers.find(x=>x.id==id); if(!s) return;
  const c=document.getElementById('grnContact'), e=document.getElementById('grnEmail');
  if(c && !c.value) c.value=s.contact_person||'';
  if(e && !e.value) e.value=s.email||'';
}

function openQuickItemModal(){
  const bd=document.createElement('div'); bd.className='modal-backdrop';
  bd.innerHTML=`<div class="modal" style="max-width:560px">
    <h2>New Item</h2>
    <div class="grid grid-2">
      <div class="field"><label>PN / SKU</label><input id="qiSku"></div>
      <div class="field"><label>UoM</label><select id="qiUom">${uomOptions('pc')}</select></div>
    </div>
    <div class="field"><label>Description *</label><input id="qiDesc"></div>
    <div class="note">Creates the item with zero stock — receive it on the GRN below to bring stock in.</div>
    <div class="btn-row" style="margin-top:12px;justify-content:flex-end">
      <button class="btn ghost" onclick="this.closest('.modal-backdrop').remove()">Cancel</button>
      <button class="btn" onclick="submitQuickItem()">Create</button>
    </div></div>`;
  document.body.appendChild(bd);
}
async function submitQuickItem(){
  if(!canManageInventory()) return toast('Only Warehouse Manager (or Admin) can add items.');
  const bd=document.querySelector('.modal-backdrop'); if(!bd) return;
  const g=id=>(bd.querySelector('#'+id).value||'').trim();
  const description=g('qiDesc'); if(!description) return toast('Enter a description.');
  const {data,error}=await sb.from('inventory_items')
    .insert({sku:g('qiSku'), description, uom:g('qiUom')||'pc', qty_on_hand:0, unit_cost:0}).select().single();
  if(error) return toast('Could not add: '+error.message);
  bd.remove(); await loadInventory(); toast('Item created — now add it to a GRN line.'); render();
}

async function postGrn(){
  const gv=id=>{ const el=document.getElementById(id); return el?(el.value||'').trim():''; };
  const supplier_id=gv('grnSupplier');
  if(!supplier_id) return toast('Choose the supplier.');
  const lines=grnLines.filter(l=>l.item_id && num(l.qty)>0);
  if(!lines.length) return toast('Add at least one item line with a quantity.');
  const header={ supplier_id, po_no:gv('grnPo'), delivery_date:gv('grnDate'),
                 contact_person:gv('grnContact'), email:gv('grnEmail'),
                 bill_no:gv('grnBill'), note:gv('grnNote') };
  const payload=lines.map(l=>({item_id:Number(l.item_id), qty:num(l.qty), unit_cost:num(l.unit_cost), uom:l.uom||null}));
  const {data,error}=await sb.rpc('fn_grn_post',{p_header:header,p_lines:payload});
  if(error) return toast('GRN failed: '+error.message);
  grnLines=[{item_id:'',qty:'',uom:'',unit_cost:''}];
  await Promise.all([loadInventory(),loadInvTxns(),loadGrns()]);
  toast('Posted '+((data&&data.grn_no)||'GRN')+' — '+((data&&data.lines)||0)+' line(s).');
  render();
  if(data&&data.id) exportGrnToExcel(data.id);
}

async function exportGrnToExcel(grnId){
  if(typeof JSZip==='undefined'){ toast('Zip engine not loaded (refresh).'); return; }
  if(!await ensureTemplate('GRN_B64')) return;
  toast('Building GRN...');
  try{
    const g=grns.find(x=>x.id==grnId) || (await sb.from('inv_grn').select('*').eq('id',grnId).single()).data;
    if(!g) return toast('GRN not found.');
    const {data:lines}=await sb.from('inv_txn').select('*').eq('grn_id',grnId).order('id');
    const E=[
      ['B8',g.supplier_name||''],  ['D8',g.contact_person||''],
      ['B9',g.po_no||''],          ['D9',g.email||''],
      ['B10',g.delivery_date||''], ['D10',g.bill_no||''],
      ['A11','GRN No.'],           ['B11',g.grn_no||''],
      ['B12','DESCRIPTION']
    ];
    let total=0;
    (lines||[]).forEach((t,i)=>{
      const it=_invItem(t.item_id); const r=13+i; const lt=num(t.line_value); total+=lt;
      E.push(['A'+r, (it&&it.sku)||''], ['B'+r, (it&&it.description)||''],
             ['C'+r, num(t.qty)], ['D'+r, (it&&it.uom)||''],
             ['E'+r, num(t.unit_cost)], ['F'+r, lt]);
    });
    const tr=13+((lines||[]).length)+1;
    E.push(['E'+tr,'TOTAL'], ['F'+tr, round2(total)]);
    const blob=await fillTemplateSurgical(window.GRN_B64,{CostingWorksheet:E});
    dlBlob(blob,(g.grn_no||'GRN')+'.xlsx');
    toast('GRN exported.');
  }catch(e){ toast('Export failed: '+e.message); }
}

function renderInvIssue(){
  const pre = invIssuePrefillWo;
  const woName = pre? (_invWo(pre)?('WO '+_invWo(pre).wo_number):'') : '';
  const mivRows = mivs.map(m=>{
    const w=m.work_order_id?_invWo(m.work_order_id):null;
    const c=m.cost_centre_id?_invCc(m.cost_centre_id):null;
    return `<tr>
      <td><b>${esc(m.miv_no||'')}</b></td>
      <td>${fmtDate(m.date_of_issue||m.created_at)}</td>
      <td>${esc(w?('WO '+w.wo_number):(c?c.name:'—'))}</td>
      <td>${esc(m.issued_to||'')}</td>
      <td class="right">${fmtMoney(m.total_value)}</td>
      <td class="right"><button class="link" onclick="exportMivToExcel(${m.id})">Excel</button></td>
    </tr>`;
  }).join('');
  return `
  <div class="card"><div class="card-title">Material Issue Voucher ${woName?`<span class="badge b-blue">${esc(woName)}</span>`:''}
    <span class="small-text">— issue the whole picking list, then post it as one voucher</span></div>
    <div class="grid grid-3" style="gap:10px">
      <div class="field"><label>Issue to *</label>
        <select id="mivMode" onchange="mivToggleMode()">
          <option value="wo" ${pre?'selected':''}>Work Order</option>
          <option value="cc">Cost-centre (no job cost)</option>
        </select></div>
      <div class="field" id="mivWoWrap"><label>Work Order No. *</label>
        <select id="mivWo"><option value="">— choose —</option>${invWoOptions(pre)}</select></div>
      <div class="field" id="mivCcWrap" style="display:none"><label>Cost-centre *</label>
        <select id="mivCc">${invCcOptions()}</select></div>
      <div class="field"><label>Issued to (person / section)</label><input id="mivIssuedTo" type="text"></div>
      <div class="field"><label>Date of issuance</label><input id="mivDate" type="date" value="${todayISO()}"></div>
      <div class="field"><label>Note (optional)</label><input id="mivNote" type="text"></div>
    </div>

    <div class="card-title" style="margin-top:14px">Items issued</div>
    <div class="table-wrap"><table><thead><tr>
      <th style="width:22%">PN No.</th><th>Description</th><th class="right" style="width:90px">Qty</th>
      <th style="width:110px">UoM</th><th class="right" style="width:120px">Average cost</th>
      <th class="right" style="width:130px">Line total</th><th style="width:36px"></th>
    </tr></thead><tbody id="mivLinesBody">${mivLinesHTML()}</tbody>
    <tfoot><tr><td colspan="5" class="right" style="font-weight:700">TOTAL</td>
      <td class="right" style="font-weight:800" id="mivGrand">${fmtMoney(mivTotal())}</td><td></td></tr></tfoot>
    </table></div>
    <div class="btn-row" style="margin-top:10px">
      <button class="btn ghost sm" onclick="mivAddLine()">+ Add line</button>
      <button class="btn" onclick="postMiv()">Post voucher</button>
      <button class="btn ghost sm" onclick="mivClear()">Clear</button>
    </div>
    <div class="note" style="margin-top:8px">Lines are valued at the item's current weighted-average cost. Stock cannot go negative, and invoiced Work Orders are locked.</div>
  </div>

  <div class="card"><div class="card-title">${state.mivSearch?'Voucher search results':'Recent vouchers'}
    <span class="small-text">— ${state.mivSearch?('matching "'+esc(state.mivSearch)+'"'):'latest 100; search to find any voucher ever posted'}</span></div>
    <div class="form-row" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:10px">
      <div><label class="lbl">Search</label><input type="text" id="mivQ" value="${esc(state.mivSearch||'')}" placeholder="MIV no., WO no., issued to"
        style="min-width:300px" onkeydown="if(event.key==='Enter')searchMivs(this.value)"></div>
      <button class="btn sm" onclick="searchMivs(document.getElementById('mivQ').value)">Search</button>
      ${state.mivSearch?`<button class="btn ghost sm" onclick="clearMivSearch()">Clear</button>`:''}
    </div>
    <div class="table-wrap"><table><thead><tr><th>MIV No.</th><th>Date</th><th>Issued for</th><th>Issued to</th><th class="right">Total</th><th></th></tr></thead>
    <tbody>${mivRows||`<tr><td colspan="6" class="note">${state.mivSearch?'No voucher matches that search.':'No vouchers yet.'}</td></tr>`}</tbody></table></div>
  </div>`;
}

function mivLinesHTML(){
  return mivLines.map((l,i)=>{
    const it=_invItem(l.item_id);
    const cost=it?num(it.unit_cost):0;
    const total=num(l.qty)*cost;
    const oh=it?num(it.qty_on_hand):0;
    const over=num(l.qty)>oh;
    return `<tr>
      <td><select onchange="mivSetLine(${i},'item_id',this.value)" style="width:100%">
        <option value="">— choose item —</option>
        ${inventory.map(x=>`<option value="${x.id}" ${x.id==l.item_id?'selected':''}>${esc(x.sku||('#'+x.id))}</option>`).join('')}
      </select></td>
      <td class="small-text">${esc(it?it.description:'')}${it?` <span class="small-text" style="color:var(--gray-500)">(on hand ${oh})</span>`:''}</td>
      <td><input type="number" min="0" step="any" style="width:100%;text-align:right;${over?'border-color:var(--danger);color:var(--danger)':''}" value="${l.qty}" oninput="mivSetLine(${i},'qty',this.value)"></td>
      <td><select onchange="mivSetLine(${i},'uom',this.value)" style="width:100%">${uomOptions(l.uom||(it?it.uom:'')||'pc')}</select></td>
      <td class="right">${fmtMoney(cost)}</td>
      <td class="right" id="mivLt${i}">${fmtMoney(total)}</td>
      <td class="right">${mivLines.length>1?`<button class="link" style="color:var(--danger)" onclick="mivRemoveLine(${i})">✕</button>`:''}</td>
    </tr>`;
  }).join('');
}
function mivTotal(){ return mivLines.reduce((s,l)=>{ const it=_invItem(l.item_id); return s+num(l.qty)*(it?num(it.unit_cost):0); },0); }
function mivRefreshTotals(){
  mivLines.forEach((l,i)=>{ const it=_invItem(l.item_id); const c=document.getElementById('mivLt'+i);
    if(c) c.textContent=fmtMoney(num(l.qty)*(it?num(it.unit_cost):0)); });
  const g=document.getElementById('mivGrand'); if(g) g.textContent=fmtMoney(mivTotal());
}
function mivRedrawLines(){ const b=document.getElementById('mivLinesBody'); if(b) b.innerHTML=mivLinesHTML(); mivRefreshTotals(); }
function mivSetLine(i, field, value){
  if(!mivLines[i]) return;
  mivLines[i][field]=value;
  if(field==='item_id'){ const it=_invItem(value); if(it && !mivLines[i].uom) mivLines[i].uom=it.uom||'pc'; mivRedrawLines(); return; }
  if(field==='qty'){ mivRedrawLines(); return; }   // redraw to flag over-issue
  mivRefreshTotals();
}
function mivAddLine(){ mivLines.push({item_id:'',qty:'',uom:''}); mivRedrawLines(); }
function mivRemoveLine(i){ mivLines.splice(i,1); if(!mivLines.length) mivLines=[{item_id:'',qty:'',uom:''}]; mivRedrawLines(); }
function mivClear(){ mivLines=[{item_id:'',qty:'',uom:''}]; render(); }
function mivToggleMode(){
  const m=document.getElementById('mivMode')?.value;
  const w=document.getElementById('mivWoWrap'), c=document.getElementById('mivCcWrap');
  if(w) w.style.display = m==='wo'?'':'none';
  if(c) c.style.display = m==='cc'?'':'none';
}

async function postMiv(){
  const gv=id=>{ const el=document.getElementById(id); return el?(el.value||'').trim():''; };
  const mode=gv('mivMode');
  const wo=gv('mivWo'), cc=gv('mivCc');
  if(mode==='wo' && !wo) return toast('Choose the Work Order.');
  if(mode==='cc' && !cc) return toast('Choose a cost-centre.');
  const lines=mivLines.filter(l=>l.item_id && num(l.qty)>0);
  if(!lines.length) return toast('Add at least one item line with a quantity.');
  const header={ work_order_id: mode==='wo'?wo:null, cost_centre_id: mode==='cc'?cc:null,
                 issued_to:gv('mivIssuedTo'), date_of_issue:gv('mivDate'), note:gv('mivNote') };
  const payload=lines.map(l=>({item_id:Number(l.item_id), qty:num(l.qty), uom:l.uom||null}));
  const {data,error}=await sb.rpc('fn_miv_post',{p_header:header,p_lines:payload});
  if(error) return toast('Issue failed: '+error.message);
  mivLines=[{item_id:'',qty:'',uom:''}];
  invIssuePrefillWo=null;
  await Promise.all([loadInventory(),loadInvTxns(),loadMivs()]);
  toast('Posted '+((data&&data.miv_no)||'MIV')+' — '+((data&&data.lines)||0)+' line(s).');
  render();
  if(data&&data.id) exportMivToExcel(data.id);
}

async function exportMivToExcel(mivId){
  if(typeof JSZip==='undefined'){ toast('Zip engine not loaded (refresh).'); return; }
  if(!await ensureTemplate('MIV_B64')) return;
  toast('Building voucher...');
  try{
    const m=mivs.find(x=>x.id==mivId) || (await sb.from('inv_miv').select('*').eq('id',mivId).single()).data;
    if(!m) return toast('Voucher not found.');
    const {data:lines}=await sb.from('inv_txn').select('*').eq('miv_id',mivId).order('id');
    const w=m.work_order_id?_invWo(m.work_order_id):null;
    const c=m.cost_centre_id?_invCc(m.cost_centre_id):null;
    const E=[
      ['B8', m.issued_to || (c?c.name:'') || ''],
      ['B9', w? (w.wo_number||'') : (c? ('Cost-centre: '+c.name) : '')],
      ['B10', m.date_of_issue||''],
      ['A11','MIV No.'], ['B11', m.miv_no||'']
    ];
    let total=0;
    (lines||[]).forEach((t,i)=>{
      const it=_invItem(t.item_id); const r=13+i; const lt=num(t.line_value); total+=lt;
      E.push(['A'+r,(it&&it.sku)||''], ['B'+r,(it&&it.description)||''],
             ['D'+r,num(t.qty)], ['E'+r,(it&&it.uom)||''],
             ['F'+r,num(t.unit_cost)], ['G'+r,lt]);
    });
    E.push(['G45', round2(total)]);   // template already labels Total at F45
    const blob=await fillTemplateSurgical(window.MIV_B64,{CostingWorksheet:E});
    dlBlob(blob,(m.miv_no||'MIV')+'.xlsx');
    toast('Voucher exported.');
  }catch(e){ toast('Export failed: '+e.message); }
}

function renderInvReturns(){
  return `
  <div class="card"><div class="card-title">Return stock to store</div>
    <div class="form-row" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">
      <div><label class="lbl">Item *</label><select id="retItem" style="min-width:280px"><option value="">— choose —</option>${invItemOptions()}</select></div>
      <div><label class="lbl">Quantity *</label><input id="retQty" type="number" style="width:110px" min="0"></div>
      <div><label class="lbl">From Work Order *</label><select id="retWo" style="min-width:220px"><option value="">— choose —</option>${invWoOptions()}</select></div>
      <div><label class="lbl">Note</label><input id="retNote" type="text" style="width:200px"></div>
      <button class="btn" onclick="invReturn()">Post return</button>
    </div>
    <div class="note" style="margin-top:8px">Returns add stock back and reverse that Work Order's parts cost.</div>
  </div>
  ${renderInvRecent(['RETURN'],'Recent returns')}`;
}

function invTargetLabel(x){
  if(x.work_order_id){ const w=_invWo(x.work_order_id); return w?('WO '+w.wo_number):('WO #'+x.work_order_id); }
  if(x.cost_centre_id){ const c=_invCc(x.cost_centre_id); return c?c.name:'Cost-centre'; }
  return '—';
}
function renderInvRecent(types, title){
  const rows=invTxns.filter(x=>types.includes(x.txn_type)).slice(0,12).map(x=>{
    const it=_invItem(x.item_id);
    return `<tr><td>${fmtDate(x.created_at)}</td><td>${esc(x.ref_no||'')}</td><td>${esc(it?it.description:('#'+x.item_id))}</td><td class="right">${num(x.qty)}</td><td class="right">${fmtMoney(x.unit_cost)}</td><td>${esc(invTargetLabel(x))}</td></tr>`;
  }).join('');
  return `<div class="card"><div class="card-title">${title}</div>
    <div class="table-wrap"><table><thead><tr><th>Date</th><th>Ref</th><th>Item</th><th class="right">Qty</th><th class="right">Unit cost</th><th>To / from</th></tr></thead>
    <tbody>${rows||'<tr><td colspan="6" class="note">Nothing yet.</td></tr>'}</tbody></table></div></div>`;
}

function renderInvMovements(){
  const canRev = canManageInventory();
  const reversed = new Set(invTxns.filter(x=>x.reversal_of).map(x=>x.reversal_of));
  const fItem=state.invItemFilter||'', fFrom=state.invFrom||'', fTo=state.invTo||'', fWo=state.invWoFilter||'';
  const inRange=x=>{ const d=String(x.created_at||'').slice(0,10);
    return (!fFrom||d>=fFrom) && (!fTo||d<=fTo) && (!fItem||String(x.item_id)===String(fItem))
        && (!fWo||String(x.work_order_id)===String(fWo)); };
  const list=invTxns.filter(inRange);
  const filterBar=`<div class="form-row" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:10px">
      <div><label class="lbl">Item</label><select id="mvItem" onchange="setInvFilter('invItemFilter',this.value)" style="min-width:260px">
        <option value="">— all items —</option>${invItemOptions(fItem)}</select></div>
      <div><label class="lbl">Work Order</label><select id="mvWo" onchange="setInvFilter('invWoFilter',this.value)" style="min-width:230px">
        <option value="">— all work orders —</option>${invWoOptionsAll(fWo)}</select></div>
      <div><label class="lbl">From</label><input type="date" id="mvFrom" value="${fFrom}" onchange="setInvFilter('invFrom',this.value)"></div>
      <div><label class="lbl">To</label><input type="date" id="mvTo" value="${fTo}" onchange="setInvFilter('invTo',this.value)"></div>
      <button class="btn ghost sm" onclick="clearInvFilter()">Clear</button>
      <button class="btn sm" onclick="exportItemHistory()">Item history (Excel)</button>
    </div>`;
  const rows=list.map(x=>{
    const it=_invItem(x.item_id);
    const signed=num(x.direction)*num(x.qty);
    const isRev=!!x.reversal_of, already=reversed.has(x.id);
    const rev=(canRev && !isRev && !already)?`<button class="link" onclick="invReverse(${x.id})">reverse</button>`:(already?'<span class="small-text">reversed</span>':(isRev?'<span class="small-text">reversal</span>':''));
    return `<tr>
      <td>${fmtDateTime(x.created_at)}</td>
      <td>${esc(x.ref_no||'')}</td>
      <td>${esc(x.txn_type)}</td>
      <td>${esc(it?it.description:('#'+x.item_id))}</td>
      <td class="right" style="${signed<0?'color:var(--danger)':'color:var(--green)'}">${signed>0?'+':''}${signed}</td>
      <td class="right">${fmtMoney(x.unit_cost)}</td>
      <td class="right">${fmtMoney(x.line_value)}</td>
      <td>${esc(invTargetLabel(x))}</td>
      <td>${esc(x.created_by||'')}</td>
      <td class="right"><button class="link" onclick="printInvVoucher(${x.id})">print</button> ${rev}</td>
    </tr>`;
  }).join('');
  return `<div class="card"><div class="card-title">Movement ledger <span class="small-text">— newest first (last 500) · showing ${list.length}</span></div>
    ${filterBar}
    <div class="table-wrap"><table><thead><tr><th>When</th><th>Ref</th><th>Type</th><th>Item</th><th class="right">Qty</th><th class="right">Unit cost</th><th class="right">Value</th><th>To / from</th><th>By</th><th></th></tr></thead>
    <tbody>${rows||'<tr><td colspan="10" class="note">No movements match this filter.</td></tr>'}</tbody></table></div>
    <div class="note" style="margin-top:8px">Pick an item (and optionally a date range) then press <b>Item history</b> to export its full transaction record — beginning balance, receipts and issuances.</div></div>`;
}
async function setInvFilter(key, val){ state[key]=val; await loadInvTxns(); render(); }
async function clearInvFilter(){ state.invItemFilter=''; state.invWoFilter=''; state.invFrom=''; state.invTo=''; await loadInvTxns(); render(); }

/* ---- Item Transaction History (Excel) ---- */
async function exportItemHistory(){
  if(typeof JSZip==='undefined'){ toast('Zip engine not loaded (refresh).'); return; }
  if(!await ensureTemplate('ITEM_HISTORY_B64')) return;
  const itemId=state.invItemFilter;
  if(!itemId) return toast('Choose an item first (Item filter above).');
  const it=_invItem(itemId); if(!it) return toast('Item not found.');
  const from=state.invFrom||'', to=state.invTo||'';
  toast('Building item history...');
  try{
    const {data:all}=await sb.from('inv_txn').select('*').eq('item_id',Number(itemId)).order('id');
    const txns=all||[];
    const dOf=x=>String(x.created_at||'').slice(0,10);
    const before = from? txns.filter(x=>dOf(x)<from) : [];
    const inRange= txns.filter(x=>(!from||dOf(x)>=from) && (!to||dOf(x)<=to));

    // Beginning balance = position just before the From date (or zero if no From)
    const begQty = before.reduce((s,x)=>s+num(x.direction)*num(x.qty),0);
    const begCost= before.length? num(before[before.length-1].wac_after) : 0;

    // Pull the GRN / MIV headers referenced in range
    const grnIds=[...new Set(inRange.filter(x=>x.grn_id).map(x=>x.grn_id))];
    const mivIds=[...new Set(inRange.filter(x=>x.miv_id).map(x=>x.miv_id))];
    const gMap={}, mMap={};
    if(grnIds.length){ const {data}=await sb.from('inv_grn').select('*').in('id',grnIds); (data||[]).forEach(g=>gMap[g.id]=g); }
    if(mivIds.length){ const {data}=await sb.from('inv_miv').select('*').in('id',mivIds); (data||[]).forEach(m=>mMap[m.id]=m); }

    const receipts=inRange.filter(x=>['RECEIPT','OPENING','RETURN'].includes(x.txn_type));
    const issues  =inRange.filter(x=>x.txn_type==='ISSUE');

    const E=[
      ['B8', it.sku||''], ['F8', from||'(beginning)'],
      ['B9', it.description||''], ['F9', to||todayISO()],
      ['B12', from||'(beginning)'],
      ['E12', begQty], ['F12', it.uom||''], ['G12', begCost], ['H12', round2(begQty*begCost)]
    ];

    const MAX_R=15, MAX_I=25;   // template row capacity (17-31 and 36-60)
    let rTot=0, rQty=0;
    receipts.slice(0,MAX_R).forEach((x,i)=>{
      const r=17+i; const g=x.grn_id?gMap[x.grn_id]:null;
      const who = g? (g.supplier_name||'') : (x.txn_type==='RETURN'? ('Return — '+invTargetLabel(x)) : (x.txn_type==='OPENING'?'Opening balance':''));
      E.push(['A'+r, dOf(x)], ['B'+r, who], ['C'+r, g?(g.po_no||''):''], ['D'+r, x.ref_no||''],
             ['E'+r, num(x.qty)], ['F'+r, it.uom||''], ['G'+r, num(x.unit_cost)], ['H'+r, num(x.line_value)]);
    });
    receipts.slice(0,MAX_R).forEach(x=>{ rTot+=num(x.line_value); rQty+=num(x.qty); });
    E.push(['E32', rQty], ['H32', round2(rTot)]);

    let iTot=0, iQty=0;
    issues.slice(0,MAX_I).forEach((x,i)=>{
      const r=36+i; const m=x.miv_id?mMap[x.miv_id]:null;
      const w=x.work_order_id?_invWo(x.work_order_id):null;
      const c=x.cost_centre_id?_invCc(x.cost_centre_id):null;
      E.push(['A'+r, dOf(x)], ['B'+r, (m&&m.issued_to)||(c?c.name:'')||''],
             ['C'+r, w?(w.wo_number||''):(c?('CC: '+c.name):'')], ['D'+r, x.ref_no||''],
             ['E'+r, num(x.qty)], ['F'+r, it.uom||''], ['G'+r, num(x.unit_cost)], ['H'+r, num(x.line_value)]);
    });
    issues.slice(0,MAX_I).forEach(x=>{ iTot+=num(x.line_value); iQty+=num(x.qty); });
    E.push(['E61','TOTAL'], ['H61', round2(iTot)]);

    const blob=await fillTemplateSurgical(window.ITEM_HISTORY_B64,{CostingWorksheet:E});
    dlBlob(blob,'Item_History_'+((it.sku||it.description||'item').replace(/[^\w-]+/g,'_'))+'.xlsx');
    if(receipts.length>MAX_R || issues.length>MAX_I){
      toast('Exported — note: the form fits '+MAX_R+' receipts / '+MAX_I+' issues. Narrow the date range to see the rest.');
    } else { toast('Item history exported.'); }
  }catch(e){ toast('Export failed: '+e.message); }
}

function invToggleIssueMode(){
  const m=document.getElementById('issMode')?.value;
  const w=document.getElementById('issWoWrap'), c=document.getElementById('issCcWrap');
  if(w) w.style.display = m==='wo'?'':'none';
  if(c) c.style.display = m==='cc'?'':'none';
}

async function submitAddInventoryItem(){
  if(!canManageInventory()) return toast('Only Warehouse Manager (or Admin) can add items.');
  const sku=(document.getElementById('invSku').value||'').trim();
  const description=(document.getElementById('invDesc').value||'').trim();
  const uom=(document.getElementById('invUom').value||'pc').trim()||'pc';
  const qty=num(document.getElementById('invQty').value);
  const cost=num(document.getElementById('invCost').value);
  if(!description) return toast('Enter a description.');
  const {data,error}=await sb.from('inventory_items').insert({sku, description, uom, qty_on_hand:0, unit_cost:0}).select().single();
  if(error) return toast('Could not add: '+error.message);
  if(qty>0){ const {error:e2}=await sb.rpc('fn_inv_post',{p_type:'OPENING',p_item_id:data.id,p_qty:qty,p_unit_cost:cost,p_note:'Opening balance'}); if(e2){ await loadInventory(); toast('Item added, but opening stock failed: '+e2.message); render(); return; } }
  await Promise.all([loadInventory(),loadInvTxns()]); toast('Item added.'); render();
}

async function invReceive(){
  const item=document.getElementById('rcvItem').value;
  const qty=num(document.getElementById('rcvQty').value);
  const cost=num(document.getElementById('rcvCost').value);
  const supEl=document.getElementById('rcvSupplier'); const sup=supEl&&supEl.value?Number(supEl.value):null;
  const note=(document.getElementById('rcvNote').value||'').trim();
  if(!item) return toast('Choose an item.');
  if(qty<=0) return toast('Enter a quantity.');
  const {data,error}=await sb.rpc('fn_inv_post',{p_type:'RECEIPT',p_item_id:Number(item),p_qty:qty,p_unit_cost:cost,p_supplier_id:sup,p_note:note||null});
  if(error) return toast('Receipt failed: '+error.message);
  await Promise.all([loadInventory(),loadInvTxns()]);
  toast('Received — '+(data&&data.ref_no||'GRN posted')); render();
}

async function invIssue(){
  const item=document.getElementById('issItem').value;
  const qty=num(document.getElementById('issQty').value);
  const mode=document.getElementById('issMode').value;
  const wo=document.getElementById('issWo')?.value;
  const cc=document.getElementById('issCc')?.value;
  const note=(document.getElementById('issNote').value||'').trim();
  if(!item) return toast('Choose an item.');
  if(qty<=0) return toast('Enter a quantity.');
  const args={p_type:'ISSUE',p_item_id:Number(item),p_qty:qty,p_note:note||null};
  if(mode==='wo'){ if(!wo) return toast('Choose the Work Order.'); args.p_work_order_id=Number(wo); }
  else { if(!cc) return toast('Choose a cost-centre.'); args.p_cost_centre_id=Number(cc); }
  const {data,error}=await sb.rpc('fn_inv_post',args);
  if(error) return toast('Issue failed: '+error.message);
  await Promise.all([loadInventory(),loadInvTxns()]);
  invIssuePrefillWo=null;
  toast('Issued — '+(data&&data.ref_no||'MIV posted')+'. Use the "print" link on the transaction to print the voucher.');
  render();
}

async function invReturn(){
  const item=document.getElementById('retItem').value;
  const qty=num(document.getElementById('retQty').value);
  const wo=document.getElementById('retWo').value;
  const note=(document.getElementById('retNote').value||'').trim();
  if(!item) return toast('Choose an item.');
  if(qty<=0) return toast('Enter a quantity.');
  if(!wo) return toast('Choose the Work Order the parts came from.');
  const {data,error}=await sb.rpc('fn_inv_post',{p_type:'RETURN',p_item_id:Number(item),p_qty:qty,p_work_order_id:Number(wo),p_note:note||null});
  if(error) return toast('Return failed: '+error.message);
  await Promise.all([loadInventory(),loadInvTxns()]);
  toast('Returned — '+(data&&data.ref_no||'posted')); render();
}

async function invReverse(txnId){
  if(!canManageInventory()) return toast('Only Warehouse Manager (or Admin) can reverse.');
  if(!confirm('Reverse this movement? A mirror entry will be posted.')) return;
  const {error}=await sb.rpc('fn_inv_reverse',{p_txn_id:Number(txnId),p_note:null});
  if(error) return toast('Reverse failed: '+error.message);
  await Promise.all([loadInventory(),loadInvTxns()]); toast('Movement reversed.'); render();
}

async function importOpeningStock(inputEl){
  if(!canManageInventory()) return toast('Only Warehouse Manager (or Admin) can import.');
  const f=inputEl && inputEl.files && inputEl.files[0]; if(!f) return;
  toast('Reading file...');
  try{
    let rows=[]; const nm=(f.name||'').toLowerCase();
    if(nm.endsWith('.csv')){ const text=await f.text(); rows=text.split(/\r?\n/).filter(l=>l.trim()).map(l=>l.split(',').map(c=>c.replace(/^"|"$/g,'').trim())); }
    else { const buf=await f.arrayBuffer(); const wb=new ExcelJS.Workbook(); await wb.xlsx.load(buf); const ws=wb.worksheets[0]; if(!ws){ toast('No sheet found.'); return; } ws.eachRow(r=>{ const v=r.values.slice(1).map(c=> (c&&c.text!=null)?c.text:(c!=null?c:'')); rows.push(v); }); }
    if(!rows.length){ toast('File is empty.'); return; }
    let hi=rows.findIndex(r=>r.map(c=>String(c||'').toLowerCase()).some(c=>c.includes('sku')||c.includes('desc'))); if(hi<0) hi=0;
    const header=rows[hi].map(c=>String(c||'').toLowerCase().trim());
    const find=(...keys)=>{ for(const k of keys){ const idx=header.findIndex(h=>h.includes(k)); if(idx>=0) return idx; } return -1; };
    const ci={ sku:find('sku'), desc:find('desc'), uom:find('uom','unit of measure','unit'), qty:find('qty','on hand','stock'), cost:find('carrying','unit cost','cost') };
    if(ci.sku<0 && ci.desc<0){ toast('Could not find SKU/Description columns. Use the template.'); return; }
    let created=0, opened=0, skipped=0;
    for(let i=hi+1;i<rows.length;i++){ const r=rows[i]||[];
      const sku=String(ci.sku>=0?(r[ci.sku]||''):'').trim();
      const desc=String(ci.desc>=0?(r[ci.desc]||''):'').trim();
      if(!sku && !desc) continue;
      const uom=ci.uom>=0?String(r[ci.uom]||'').trim():'pc';
      const qty=num(r[ci.qty]); const cost=num(r[ci.cost]);
      let ex=sku? inventory.find(x=>String(x.sku||'').toLowerCase()===sku.toLowerCase()) : inventory.find(x=>String(x.description||'').toLowerCase()===desc.toLowerCase());
      if(ex){ skipped++; continue; }  // existing item -> don't double-post opening stock
      const {data,error}=await sb.from('inventory_items').insert({sku, description:desc||sku, uom:uom||'pc', qty_on_hand:0, unit_cost:0}).select().single();
      if(error){ continue; } created++;
      inventory.push(data);
      if(qty>0){ const {error:e2}=await sb.rpc('fn_inv_post',{p_type:'OPENING',p_item_id:data.id,p_qty:qty,p_unit_cost:cost,p_note:'Opening balance (import)'}); if(!e2) opened++; }
    }
    await Promise.all([loadInventory(),loadInvTxns()]); render();
    toast('Opening stock: '+created+' items added, '+opened+' with stock'+(skipped?', '+skipped+' existing skipped':'')+'.');
  }catch(e){ toast('Import failed: '+e.message); }
}

function printInvVoucher(txnId, row){
  const x = row || invTxns.find(t=>t.id==txnId); if(!x){ toast('Voucher not found.'); return; }
  // Multi-line documents print from their own template
  if(x.miv_id){ return exportMivToExcel(x.miv_id); }
  if(x.grn_id){ return exportGrnToExcel(x.grn_id); }
  const it=_invItem(x.item_id);
  const isGRN=['RECEIPT','OPENING'].includes(x.txn_type);
  const title=isGRN?'Goods Received Note':'Material Issue Voucher';
  const co=(settings&&settings.company_name)||'Akaliko PNG Limited';
  const rowsHtml=`<tr><td>${esc(it?(it.sku?it.sku+' · ':'')+it.description:('#'+x.item_id))}</td><td style="text-align:right">${num(x.qty)} ${esc(it?it.uom:'')}</td><td style="text-align:right">${fmtMoney(x.unit_cost)}</td><td style="text-align:right">${fmtMoney(x.line_value)}</td></tr>`;
  const doc=`<!doctype html><html><head><meta charset="utf-8"><title>${title} ${esc(x.ref_no||'')}</title>
  <style>*{box-sizing:border-box}body{font-family:Arial,Helvetica,sans-serif;color:#1c2530;margin:0;padding:28px 32px}
  .hd{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #e07b1a;padding-bottom:10px;margin-bottom:16px}
  .hd h1{margin:0;font-size:18px;color:#0e2439}.hd .co{font-weight:700;color:#0e2439}.hd .ref{font-size:13px;color:#555;text-align:right}
  table{width:100%;border-collapse:collapse;margin-top:8px}th,td{border:1px solid #ccd5df;padding:7px 9px;font-size:13px}
  th{background:#0e2439;color:#fff;text-align:left}.meta{font-size:13px;line-height:1.7;margin:8px 0}
  .sign{margin-top:46px;display:flex;justify-content:space-between}.sign div{width:45%;border-top:1px solid #333;padding-top:6px;font-size:12px;text-align:center}
  @media print{.noprint{display:none}}</style></head><body>
  <div class="hd"><div><div class="co">${esc(co)}</div><h1>${title}</h1></div>
    <div class="ref"><b>${esc(x.ref_no||'')}</b><br>${fmtDateTime(x.created_at)}</div></div>
  <div class="meta"><b>Type:</b> ${esc(x.txn_type)} &nbsp; <b>${isGRN?'Supplier':'Issued to'}:</b> ${esc(isGRN?((x.supplier_id&&(suppliers.find(s=>s.id==x.supplier_id)||{}).name)||x.note||'—'):invTargetLabel(x))}<br>
    <b>Posted by:</b> ${esc(x.created_by||'—')}${x.note?` &nbsp; <b>Note:</b> ${esc(x.note)}`:''}</div>
  <table><thead><tr><th>Item</th><th style="text-align:right">Qty</th><th style="text-align:right">Unit cost</th><th style="text-align:right">Value</th></tr></thead>
  <tbody>${rowsHtml}</tbody></table>
  <div class="sign"><div>Issued / Received by</div><div>Authorised / Collected by</div></div>
  <div class="noprint" style="margin-top:20px"><button onclick="window.print()" style="background:#e07b1a;color:#fff;border:0;border-radius:6px;padding:8px 16px;cursor:pointer">Print</button></div>
  </body></html>`;
  const w=window.open('','_blank'); if(!w){ toast('Allow pop-ups to print the voucher.'); return; }
  w.document.open(); w.document.write(doc); w.document.close(); w.focus(); setTimeout(()=>{try{w.print();}catch(e){}},400);
}

/* ===================== Excel exports (ExcelJS) ===================== */
const HEADER_FILL={type:'pattern',pattern:'solid',fgColor:{argb:'FF14497A'}};
const HEADER_FONT={bold:true,color:{argb:'FFFFFFFF'}};
const THIN_BORDER={top:{style:'thin'},left:{style:'thin'},bottom:{style:'thin'},right:{style:'thin'}};
function styleHeaderRow(row){ row.eachCell(cell=>{ cell.fill=HEADER_FILL; cell.font=HEADER_FONT; cell.border=THIN_BORDER; cell.alignment={vertical:'middle'}; }); }
function borderAllUsed(ws){ ws.eachRow(row=>{ row.eachCell(cell=>{ if(!cell.border) cell.border=THIN_BORDER; }); }); }
function setColumnWidths(ws, width){ const c=ws.columnCount||10; for(let i=1;i<=c;i++) ws.getColumn(i).width=width; }
// Every number in these workbooks is money, hours or a quantity — all of which
// must read as 1,000.00 rather than 1000. Applied centrally so no export can
// forget it. (Dates and text are left alone.)
const MONEY_FMT='#,##0.00';
function applyNumberFormats(wb){
  wb.eachSheet(ws=>{
    ws.eachRow(row=>{
      row.eachCell({includeEmpty:false}, cell=>{
        const v=cell.value;
        if(typeof v==='number' && isFinite(v)){ cell.numFmt=MONEY_FMT; cell.alignment={...(cell.alignment||{}), horizontal:'right'}; }
        else if(v && typeof v==='object' && typeof v.result==='number'){ cell.numFmt=MONEY_FMT; }  // formula cells
      });
    });
  });
}
async function downloadWorkbook(wb, filename){
  try{ applyNumberFormats(wb); }catch(e){ console.error('[numfmt]', e); }
  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], {type:'application/octet-stream'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href=url; a.download=filename; a.click();
  URL.revokeObjectURL(url);
}
async function exportRegisterToExcel(filter){
  const list = filteredWorkOrders(filter);
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('WIP Register');
  ws.addRow([settings.company_name||'Akaliko PNG Limited']).font={bold:true,size:14};
  ws.addRow(['as of', new Date().toLocaleString()]);
  ws.addRow([]);
  const isCompleted = filter==='COMPLETED';
  const headers = ['WO #','Description',"Date Recv'd",'Customer','Unit','Component','Part No.','Material No.','RFQ #','Disassembly','Inspection',"DAR Rec'd",'Quotation No.','Date Quoted','Quoted Amount','PO #','PO Date','Job In Progress'];
  if(isCompleted) headers.push('Invoice Date','Invoice No.','Invoice Amount','Production Cost','Margin');
  headers.push('Comments');
  if(rrsc.ready) headers.push(...RRSC_EXPORT_HEADERS);
  styleHeaderRow(ws.addRow(headers));
  list.forEach(w=>{
    const row=[w.wo_number,w.description,w.date_received,w.customer,w.unit,w.component,w.part_number,w.material_no,w.rfq_no,w.date_disassembly,w.date_inspection,w.date_dar_received,w.quotation_no,w.date_quoted,w.quoted_amount,w.po_number,w.po_date,jobProgressLadder(w)];
    if(isCompleted) row.push(w.invoice_date,w.invoice_no,w.invoice_amount,w.production_cost,(w.invoice_amount!=null&&w.production_cost!=null)?(w.invoice_amount-w.production_cost):null);
    row.push(w.comments);
    if(rrsc.ready) row.push(...rrscExportCells(w));
    ws.addRow(row);
  });
  setColumnWidths(ws, 18); borderAllUsed(ws);
  await downloadWorkbook(wb, 'WIP_Register_'+filter+'.xlsx');
}
async function exportQuoteToExcel(){
  const wo=currentWO.wo; const n=v=>num(v);
  const labourCost=currentWO.labourLines.reduce((s,l)=>s+n(l.cost_amount),0);
  const partsCost =currentWO.partsLines.reduce((s,p)=>s+n(p.qty)*n(p.unit_cost),0);
  const totalCost =n(wo.quote_total_cost);
  const totalSell =n(wo.quote_subtotal_labour)+n(wo.quote_subtotal_parts)+n(wo.quote_subtotal_flatfees);
  const margin    =n(wo.quote_margin);
  const marginPct =totalSell>0? (margin/totalSell*100):0;
  const wb=new ExcelJS.Workbook(); const ws=wb.addWorksheet('Costing Worksheet');
  ws.addRow([settings.company_name||'Akaliko PNG Limited']).font={bold:true,size:14};
  ws.addRow([settings.company_address||'']);
  ws.addRow(['COSTING WORKSHEET — INTERNAL']).font={bold:true,size:12};
  ws.addRow(['Basis for the final quote raised in NetSuite. Not for the customer.']).font={italic:true,size:9};
  ws.addRow([]);
  ws.addRow(['Work Order', wo.wo_number, '', 'Customer', wo.customer]);
  ws.addRow(['Component', wo.component||'', '', 'Unit', wo.unit||'']);
  ws.addRow(['Currency', wo.currency, '', 'Revision', 'R'+wo.quote_revision_no]);
  ws.addRow(['Status', QUOTE_STATUS_LABEL[wo.quote_status]||wo.quote_status, '', 'Customer PO', (wo.po_number||'—')+(wo.po_date?('  '+fmtDate(wo.po_date)):'')]);
  ws.addRow([]);
  ws.addRow(['PART 1 — LABOUR']).font={bold:true};
  styleHeaderRow(ws.addRow(['Category','Description','Hrs','Flat','Cost rate','Sell rate','Cost','Sell','Margin']));
  currentWO.labourLines.forEach(l=>{ const cost=n(l.cost_amount), sell=l.flat_rate?0:n(l.amount);
    ws.addRow([(l.category||l.item_name||'')+(l.locked?' [LOCKED]':''), l.description||l.note||'', n(l.hours), l.flat_rate?'YES':'', n(l.actual_rate), n(l.rate), cost, sell, sell-cost]); });
  ws.addRow(['','','','','Subtotal Labour', labourCost, n(wo.quote_subtotal_labour), n(wo.quote_subtotal_labour)-labourCost]).font={bold:true};
  ws.addRow([]);
  ws.addRow(['PART 2 — PARTS, MATERIALS & COMPONENTS']).font={bold:true};
  styleHeaderRow(ws.addRow(['Part No.','Description','Qty','Flat','Carrying cost','Unit sell','Cost','Sell','Margin']));
  currentWO.partsLines.forEach(p=>{ const cost=n(p.qty)*n(p.unit_cost); const sell=p.flat_rate?0:n(p.line_total);
    ws.addRow([p.part_no||'', p.description||'', n(p.qty), p.flat_rate?'Yes':'No', n(p.unit_cost), p.flat_rate?0:n(p.unit_sell_price), cost, sell, p.flat_rate? -cost : sell-cost]); });
  ws.addRow(['','','','','','Subtotal Parts (charged)', partsCost, n(wo.quote_subtotal_parts), n(wo.quote_subtotal_parts)-partsCost]).font={bold:true};
  ws.addRow(['','','','','','','',' *Flat-rate parts: cost only (covered by the flat fee), excluded from sell.','']).font={italic:true,size:9};
  ws.addRow([]);
  ws.addRow(['PART 3 — OTHER CHARGES & FLAT FEES']).font={bold:true};
  styleHeaderRow(ws.addRow(['Description','Amount']));
  currentWO.flatFees.forEach(f=> ws.addRow([f.description, n(f.amount)]));
  ws.addRow(['Subtotal Flat Fees', n(wo.quote_subtotal_flatfees)]).font={bold:true};
  ws.addRow([]);
  ws.addRow(['COST / SELL / MARGIN']).font={bold:true};
  ws.addRow(['TOTAL COST (production)', totalCost]);
  ws.addRow(['TOTAL SELL (ex-GST)', totalSell]);
  ws.addRow(['MARGIN', margin, marginPct.toFixed(1)+'%']).font={bold:true};
  ws.addRow(['GST ('+(n(wo.gst_pct)*100).toFixed(0)+'%)', n(wo.quote_gst_amount)]);
  ws.addRow(['GRAND TOTAL (incl GST)', n(wo.quoted_amount)]).font={bold:true,size:12};
  setColumnWidths(ws,20); borderAllUsed(ws);
  await downloadWorkbook(wb, wo.wo_number+'_Costing_Worksheet_R'+wo.quote_revision_no+'.xlsx');
}

async function exportCostingTemplate(){
  if(typeof JSZip==='undefined'){ toast('Zip engine not loaded (refresh).'); return; }
  if(!await ensureTemplate('CW_TEMPLATE_B64')) return;
  const wo=currentWO.wo; toast('Building Costing Worksheet from template...');
  try{
    const validUntil=quoteValidUntil(wo);
    const E=[['B8',wo.quotation_no],['F8',wo.customer],['B9',wo.date_quoted],['F9',''],
      ['B10',validUntil],['F10',wo.po_number||wo.rfq_no],['B11',wo.wo_number],['F11',wo.model],
      ['B12',wo.component],['F12',wo.serial_no||wo.wo_number],['B13',wo.currency]];
    let lr=17; currentWO.labourLines.forEach(l=>{ if(lr>27) return; E.push(['A'+lr,l.category||l.item_name||''],['C'+lr,l.description||l.note||''],['E'+lr,num(l.hours)],['F'+lr,num(l.rate)],['G'+lr,num(l.amount)]); lr++; });
    let pr=32; currentWO.partsLines.filter(p=>!p.flat_rate).forEach(p=>{ if(pr>37) return; E.push(['A'+pr,p.part_no||''],['B'+pr,p.description||''],['E'+pr,num(p.qty)],['F'+pr,num(p.unit_sell_price)],['G'+pr,num(p.line_total)]); pr++; });
    let fr=42; currentWO.flatFees.forEach(f=>{ if(fr>44) return; E.push(['A'+fr,f.description||''],['G'+fr,num(f.amount)]); fr++; });
    const subL=num(wo.quote_subtotal_labour), subP=num(wo.quote_subtotal_parts), subF=num(wo.quote_subtotal_flatfees);
    const excl=subL+subP+subF;
    E.push(['G28',subL],['G38',subP],['G45',subF],['G47',excl],['G48',num(wo.quote_gst_amount)],['G49',num(wo.quoted_amount)]);
    const over=(currentWO.labourLines.length>11)||(currentWO.partsLines.filter(p=>!p.flat_rate).length>6)||(currentWO.flatFees.length>3);
    const blob=await fillTemplateSurgical(window.CW_TEMPLATE_B64,{CostingWorksheet:E});
    dlBlob(blob, wo.wo_number+'_Costing_Worksheet.xlsx');
    toast(over? 'Exported — note: some lines exceeded the template rows (11 labour / 6 parts / 3 fees).' : 'Costing Worksheet exported.');
  }catch(e){ toast('Export failed: '+e.message); }
}

async function exportVarianceReport(){
  const wo=currentWO.wo; const wb=new ExcelJS.Workbook(); const ws=wb.addWorksheet('Actual vs Estimate');
  ws.addRow([settings.company_name||'Akaliko PNG Limited']).font={bold:true,size:14};
  ws.addRow(['ACTUAL vs ESTIMATE — Cost Variance']).font={bold:true,size:12};
  ws.addRow([]);
  ws.addRow(['Work Order', wo.wo_number, '', 'Customer', wo.customer]);
  ws.addRow(['Component', wo.component||'', '', 'Currency', wo.currency]);
  ws.addRow([]);
  const pct=(v,base)=> base? (v/base*100).toFixed(1)+'%':'—';
  const estL={}, actL={};
  currentWO.labourLines.forEach(l=>{ const k=l.category||l.item_name||'—'; (estL[k]=estL[k]||{h:0,c:0}); estL[k].h+=num(l.hours); estL[k].c+=num(l.cost_amount); });
  (currentWO.jobCards||[]).forEach(c=>{ if(c.status==='NA') return; const k=c.stage; (actL[k]=actL[k]||{h:0,c:0}); actL[k].h+=num(c.hours); actL[k].c+=num(c.cost); });
  ['Disassembly','Inspection'].forEach(k=>{ if(!stageApplies(currentWO&&currentWO.wo, k)) return;
    if(estL[k] && (!actL[k] || num(actL[k].c)===0)) actL[k]={h:estL[k].h, c:estL[k].c}; });
  ws.addRow(['PART 1 — LABOUR']).font={bold:true};
  styleHeaderRow(ws.addRow(['Category','Est Hrs','Est Cost','Act Hrs','Act Cost','Variance','Var %']));
  let eLc=0,aLc=0;
  Array.from(new Set([...Object.keys(estL),...Object.keys(actL)])).forEach(k=>{ const e=estL[k]||{h:0,c:0}, a=actL[k]||{h:0,c:0}; const v=a.c-e.c; eLc+=e.c; aLc+=a.c; ws.addRow([k,e.h,e.c,a.h,a.c,v,pct(v,e.c)]); });
  ws.addRow(['Subtotal Labour','',eLc,'',aLc,aLc-eLc,pct(aLc-eLc,eLc)]).font={bold:true};
  ws.addRow([]);
  const estP={}, actP={};
  currentWO.partsLines.forEach(p=>{ const k=(p.part_no?p.part_no+' ':'')+(p.description||'—'); (estP[k]=estP[k]||{q:0,c:0}); estP[k].q+=num(p.qty); estP[k].c+=num(p.qty)*num(p.unit_cost); });
  (currentWO.materialsIssued||[]).forEach(a=>{ const k=(a.pn?a.pn+' ':'')+(a.description||'—'); (actP[k]=actP[k]||{q:0,c:0}); actP[k].q+=num(a.qty); actP[k].c+=num(a.line_total); });
  ws.addRow(['PART 2 — PARTS & MATERIALS']).font={bold:true};
  styleHeaderRow(ws.addRow(['Item','Est Qty','Est Cost','Act Qty','Act Cost','Variance','Var %']));
  let ePc=0,aPc=0;
  Array.from(new Set([...Object.keys(estP),...Object.keys(actP)])).forEach(k=>{ const e=estP[k]||{q:0,c:0}, a=actP[k]||{q:0,c:0}; const v=a.c-e.c; ePc+=e.c; aPc+=a.c; ws.addRow([k,e.q,e.c,a.q,a.c,v,pct(v,e.c)]); });
  ws.addRow(['Subtotal Parts','',ePc,'',aPc,aPc-ePc,pct(aPc-ePc,ePc)]).font={bold:true};
  ws.addRow([]);
  const estCost=num(wo.quote_total_cost), actCost=aLc+aPc, estSell=num(wo.quote_subtotal_labour)+num(wo.quote_subtotal_parts)+num(wo.quote_subtotal_flatfees);
  ws.addRow(['SUMMARY']).font={bold:true};
  ws.addRow(['Estimated production cost', estCost]);
  ws.addRow(['Actual production cost', actCost]);
  ws.addRow(['Cost variance (Act − Est)', actCost-estCost, pct(actCost-estCost,estCost)]).font={bold:true};
  ws.addRow(['Quoted sell (ex-GST)', estSell]);
  ws.addRow(['Estimated margin', num(wo.quote_margin)]);
  ws.addRow(['Realized margin (Sell − Actual cost)', estSell-actCost]).font={bold:true,size:12};
  setColumnWidths(ws,22); borderAllUsed(ws);
  await downloadWorkbook(wb, wo.wo_number+'_Actual_vs_Estimate.xlsx');
}
async function exportVarianceToExcel(){
  const wo=currentWO.wo; const wb=new ExcelJS.Workbook(); const ws=wb.addWorksheet('Variance');
  ws.addRow([settings.company_name||'Akaliko PNG Limited', wo.wo_number, wo.customer]).font={bold:true};
  ws.addRow([]);
  ws.addRow(['LABOUR VARIANCE']).font={bold:true};
  styleHeaderRow(ws.addRow(['Category','Est. Hours','Actual Hours','Est. Cost','Actual Cost','Variance ($)','Variance (%)']));
  computeLabourVariance().forEach(v=> ws.addRow([v.category,v.estHours,v.actHours,v.estCost,v.actCost,v.varCost,v.varPct.toFixed(1)+'%']));
  ws.addRow([]);
  ws.addRow(['PARTS VARIANCE']).font={bold:true};
  styleHeaderRow(ws.addRow(['Item','Est. Qty','Actual Qty','Est. Cost','Actual Cost','Variance ($)','Variance (%)']));
  computePartsVariance().forEach(v=> ws.addRow([v.description,v.estQty,v.actQty,v.estCost,v.actCost,v.varCost,v.varPct.toFixed(1)+'%']));
  setColumnWidths(ws,20); borderAllUsed(ws);
  await downloadWorkbook(wb, wo.wo_number+'_Variance.xlsx');
}
async function exportInventoryToExcel(){
  const wb=new ExcelJS.Workbook(); const ws=wb.addWorksheet('Inventory');
  styleHeaderRow(ws.addRow(['SKU','Description','UoM','Qty on Hand','Unit Cost']));
  inventory.forEach(i=> ws.addRow([i.sku,i.description,i.uom,i.qty_on_hand,i.unit_cost]));
  setColumnWidths(ws,22); borderAllUsed(ws);
  await downloadWorkbook(wb, 'Inventory.xlsx');
}

/* ===================== Reports: Lead Time ===================== */
function renderLeadTimeHTML(){
  const done = workOrders.filter(w=> w.wo_type==='STANDARD' && (w.wo_status==='COMPLETED' || w.invoice_date));
  const hold = w => daysBetween(w.on_hold_date, w.on_hold_return_date) || 0;
  const rows = done.map(w=>{
    const endDate = w.delivery_date || w.invoice_date;
    const gross = daysBetween(w.date_received, endDate);
    return { w,
      dis:daysBetween(w.date_received,w.date_disassembly),
      insp:daysBetween(w.date_disassembly,w.date_inspection),
      dar:daysBetween(w.date_inspection,w.date_dar_received),
      quote:daysBetween(w.date_dar_received,w.date_quoted),
      po:daysBetween(w.date_quoted,w.po_date),
      asm:daysBetween(w.po_date,w.date_assembly),
      inv:daysBetween(w.date_assembly,w.invoice_date),
      del:daysBetween(w.invoice_date,w.delivery_date),
      gross, workshop: gross==null? null : (gross - hold(w)) };
  });
  const c = v => v==null?'—':v;
  const avg = k => { const xs=rows.map(r=>r[k]).filter(x=>x!=null); return xs.length? Math.round(xs.reduce((a,b)=>a+b,0)/xs.length):'—'; };
  const body = rows.length ? rows.map(r=>`<tr>
    <td>${esc(r.w.wo_number)}</td><td>${esc(r.w.customer||'—')}</td><td>${esc(r.w.component||'—')}</td>
    <td class="right">${c(r.dis)}</td><td class="right">${c(r.insp)}</td><td class="right">${c(r.dar)}</td><td class="right">${c(r.quote)}</td>
    <td class="right">${c(r.po)}</td><td class="right">${c(r.asm)}</td><td class="right">${c(r.inv)}</td><td class="right">${c(r.del)}</td>
    <td class="right"><b>${c(r.gross)}</b></td><td class="right"><b>${c(r.workshop)}</b></td></tr>`).join('')
    : '<tr><td colspan="13"><div class="empty">No completed work orders yet.</div></td></tr>';
  return `
  <div class="page-header"><div><h2 class="page">Lead Time of Completed Work Orders</h2>
    <div class="sub">Calendar days per stage. Workshop lead time = gross minus on-hold days. Fully derived — no data entry.</div></div>
    <div class="btn-row"><button class="btn ghost sm" onclick="exportLeadTimeToExcel()">Export</button></div></div>
  <div class="card"><div class="table-wrap"><table>
    <thead><tr><th>WO #</th><th>Customer</th><th>Component</th><th class="right">Disasm</th><th class="right">Insp</th><th class="right">DAR</th><th class="right">Quote</th><th class="right">PO</th><th class="right">Assy</th><th class="right">Invoice</th><th class="right">Deliv</th><th class="right">Gross</th><th class="right">Workshop</th></tr></thead>
    <tbody>${body}</tbody>
    ${rows.length?`<tfoot><tr><td colspan="3"><b>AVERAGE (days)</b></td><td class="right">${avg('dis')}</td><td class="right">${avg('insp')}</td><td class="right">${avg('dar')}</td><td class="right">${avg('quote')}</td><td class="right">${avg('po')}</td><td class="right">${avg('asm')}</td><td class="right">${avg('inv')}</td><td class="right">${avg('del')}</td><td class="right"><b>${avg('gross')}</b></td><td class="right"><b>${avg('workshop')}</b></td></tr></tfoot>`:''}
  </table></div></div>`;
}
async function exportLeadTimeToExcel(){
  const wb=new ExcelJS.Workbook(); const ws=wb.addWorksheet('Lead Time');
  ws.addRow([settings.company_name||'Akaliko PNG Limited']).font={bold:true,size:14};
  ws.addRow(['Lead Time of Completed Work Orders — as of', new Date().toLocaleDateString()]);
  ws.addRow([]);
  styleHeaderRow(ws.addRow(['WO #','Customer','Component','Disassembly','Inspection','DAR','Quote','PO','Assembly','Invoice','Delivery','Gross','Workshop']));
  const done=workOrders.filter(w=>w.wo_type==='STANDARD'&&(w.wo_status==='COMPLETED'||w.invoice_date));
  const hold=w=>daysBetween(w.on_hold_date,w.on_hold_return_date)||0;
  done.forEach(w=>{ const endDate=w.delivery_date||w.invoice_date; const gross=daysBetween(w.date_received,endDate);
    ws.addRow([w.wo_number,w.customer,w.component,
      daysBetween(w.date_received,w.date_disassembly),daysBetween(w.date_disassembly,w.date_inspection),
      daysBetween(w.date_inspection,w.date_dar_received),daysBetween(w.date_dar_received,w.date_quoted),
      daysBetween(w.date_quoted,w.po_date),daysBetween(w.po_date,w.date_assembly),
      daysBetween(w.date_assembly,w.invoice_date),daysBetween(w.invoice_date,w.delivery_date),
      gross, gross==null?null:gross-hold(w)]); });
  setColumnWidths(ws,14); borderAllUsed(ws);
  await downloadWorkbook(wb,'Lead_Time.xlsx');
}

/* ===================== Reports: Production Summary ===================== */
function renderProductionHTML(){
  const std=workOrders.filter(w=>w.wo_type==='STANDARD');
  const inProg=std.filter(w=>w.wo_status==='IN PROGRESS');
  const onHold=std.filter(w=>w.wo_status==='ON HOLD');
  const completed=std.filter(w=>w.wo_status==='COMPLETED');
  const sum=(arr,f)=>arr.reduce((a,w)=>a+(Number(f(w))||0),0);
  const pipeline=sum(inProg.filter(w=>w.quotation_no&&!w.po_number),w=>w.quoted_amount);
  const orderBook=sum(std.filter(w=>w.po_number&&!w.invoice_date),w=>w.quoted_amount);
  const invoiced=sum(completed,w=>w.invoice_amount);
  const quoted=std.filter(w=>w.quotation_no);
  const won=quoted.filter(w=>w.po_number);
  const winRate=quoted.length? Math.round(won.length/quoted.length*100):0;
  const custs=[...new Set(std.filter(w=>w.customer).map(w=>w.customer))].sort();
  const matrix=custs.map(cn=>{ const list=std.filter(w=>w.customer===cn);
    return `<tr><td>${esc(cn)}</td>
      <td class="right">${list.filter(w=>w.wo_status==='IN PROGRESS').length}</td>
      <td class="right">${list.filter(w=>w.wo_status==='ON HOLD').length}</td>
      <td class="right">${list.filter(w=>w.wo_status==='COMPLETED').length}</td>
      <td class="right"><b>${list.length}</b></td></tr>`; }).join('');
  const m=n=>fmtMoney(n,'PGK');
  return `
  <div class="page-header"><div><h2 class="page">Production Summary</h2>
    <div class="sub">Live rollup of the work_orders register.</div></div></div>
  <div class="kpi-row">
    <div class="kpi"><div class="num">${std.length}</div><div class="lbl">Total work orders</div></div>
    <div class="kpi"><div class="num">${inProg.length}</div><div class="lbl">In progress</div></div>
    <div class="kpi"><div class="num">${onHold.length}</div><div class="lbl">On hold</div></div>
    <div class="kpi"><div class="num">${completed.length}</div><div class="lbl">Completed</div></div>
  </div>
  <div class="kpi-row">
    <div class="kpi"><div class="num">${m(pipeline)}</div><div class="lbl">Pipeline (quoted, awaiting PO)</div></div>
    <div class="kpi"><div class="num">${m(orderBook)}</div><div class="lbl">Order book (PO, not invoiced)</div></div>
    <div class="kpi"><div class="num">${m(invoiced)}</div><div class="lbl">Invoiced</div></div>
    <div class="kpi"><div class="num">${winRate}%</div><div class="lbl">Quote-to-order win rate</div></div>
  </div>
  <div class="card"><div class="card-title">By customer</div>
    <div class="table-wrap"><table>
    <thead><tr><th>Customer</th><th class="right">In Progress</th><th class="right">On Hold</th><th class="right">Completed</th><th class="right">Total</th></tr></thead>
    <tbody>${matrix||'<tr><td colspan="5"><div class="empty">No data.</div></td></tr>'}</tbody>
    </table></div>
  </div>`;
}

/* ===================== Repair Process (WO Traveler) ===================== */
const REPAIR_STAGES = ['Receiving','Disassembly','Inspection','Chroming','Honing','Polishing','Welding','Machining','Line Boring','Assembly','Hydraulic Test','Painting','Final Inspection','Packing','Invoicing'];
function jobCardFor(woId, stage){ return jobCards.find(c=>c.work_order_id===woId && c.stage===stage); }
// Older data named some labour items differently from the repair stage, which
// silently produced a zero rate (and therefore zero cost). Accept the aliases.
const STAGE_RATE_ALIASES={
  'Packing':['Packing & Dispatch','Packing and Dispatch','Packing &amp; Dispatch'],
  'Final Inspection':['Final Insp.','Final Insp','QC Final']
};
function stageRate(stage){
  const pick=nm=>{ const li=labourItems.find(i=>i.name===nm); return (li && li.actual_rate!=null && li.actual_rate!=='') ? (parseFloat(li.actual_rate)||0) : null; };
  let v=pick(stage);
  if(v==null){ for(const alt of (STAGE_RATE_ALIASES[stage]||[])){ v=pick(alt); if(v!=null) break; } }
  if(v!=null) return v;
  const r=parseFloat(settings['rate_'+stage]); return isNaN(r)?0:r;
}
// True when no labour rate is configured for this stage — hours would cost zero.
function stageRateMissing(stage){ return !(stageRate(stage)>0); }
function setRepairStageIdx(i){ state.repairStage=REPAIR_STAGES[i]; render(); }
async function setStage(woId, stage, patch){ if(!canEditStage()) return toast('You do not have permission to update repair stages.');
  patch.updated_at=nowISO(); patch.filled_by=authUser.email;
  const existing=jobCardFor(woId,stage);
  const {error}= existing ? await sb.from('job_cards').update(patch).eq('id',existing.id)
                          : await sb.from('job_cards').insert(Object.assign({work_order_id:woId, stage}, patch));
  if(_dberr(error,'Could not update stage')) { return; }
  await loadJobCards(); render();
}
function stageComplete(woId, stage){
  if(stage==='Receiving') return true;
  // Stages that don't apply to this job type count as complete so they never block.
  if(!stageAppliesWoId(woId, stage)) return true;
  // Hydraulic Test is optional: it never blocks Painting unless someone has
  // actually started it — then it must be finished (or marked N/A).
  if(stage==='Hydraulic Test'){ const c=jobCardFor(woId,stage); return !c || c.status==='Done' || c.status==='NA' || c.status==='NotStarted'; }
  if(stage==='Disassembly'){ const d=dats.find(x=>x.work_order_id===woId); return !!(d && d.status==='Complete'); }
  if(stage==='Inspection'){ const d=dars.find(x=>x.work_order_id===woId); return !!(d && d.status==='Complete'); }
  const c=jobCardFor(woId,stage); return !!(c && (c.status==='Done'||c.status==='NA'));
}
const PARALLEL_STAGES = ['Chroming','Honing','Polishing','Welding','Machining','Line Boring'];

/* ---- Which repair stages apply to which job type --------------------------
   'ALL' = the full repair route. Anything else lists the stages that apply;
   the rest show greyed as N/A and never block progress. The Workshop Manager
   can pull a skipped stage back in per job (fn_stage_override).            */
const MACHINING = ['Chroming','Honing','Polishing','Welding','Machining','Line Boring'];
const STAGE_MAP = {
  'STANDARD':       'ALL',
  'WARRANTY':       'ALL',
  // Built from scratch: nothing to tear down or inspect on arrival, but it is
  // still a priced customer job (keeps Costing Worksheet + OD approval).
  'FABRICATION':    ['Receiving',...MACHINING,'Assembly','Hydraulic Test','Painting','Final Inspection','Packing','Invoicing'],
  // Reman for our own stock: no customer dispatch, no invoice.
  'INTERNAL':       ['Receiving','Disassembly','Inspection',...MACHINING,'Assembly','Hydraulic Test','Painting','Final Inspection','Packing'],
  // Outright sales - no repair at all.
  'NEW CYLINDER':   ['Receiving','Final Inspection','Packing','Invoicing'],
  'REMAN CYLINDER': ['Receiving','Final Inspection','Packing','Invoicing'],
  'PARTS':          ['Receiving','Packing','Invoicing'],
  'SCRAP':          ['Receiving','Packing','Invoicing']
};
function stageApplies(wo, stage){
  if(!wo) return true;
  const ov = Array.isArray(wo.stage_overrides)? wo.stage_overrides : [];
  if(ov.includes(stage)) return true;              // Workshop Manager pulled it back in
  const m = STAGE_MAP[wo.wo_type];
  if(!m || m==='ALL') return true;
  return m.includes(stage);
}
function stageAppliesWoId(woId, stage){
  const wo = (currentWO && currentWO.wo && currentWO.wo.id===woId) ? currentWO.wo : workOrders.find(w=>w.id===woId);
  return stageApplies(wo, stage);
}
function canOverrideStage(){ return hasRole('Admin','Workshop Manager'); }
async function toggleStageOverride(woId, stage, on){
  if(!canOverrideStage()) return toast('Only the Workshop Manager (or an Admin) can change which stages apply.');
  const {error}=await sb.rpc('fn_stage_override',{p_wo:Number(woId), p_stage:stage, p_on:!!on});
  if(error) return toast('Could not change: '+error.message);
  await loadWorkOrders();
  if(currentWO && currentWO.wo && currentWO.wo.id===woId) await loadWoBundle(woId);
  toast(on? (stage+' now applies to this job.') : (stage+' set back to not applicable.'));
  render();
}
function prevStageComplete(woId, stageIdx){
  if(stageIdx<=0) return true;
  const stage = REPAIR_STAGES[stageIdx];
  // The machining group runs in parallel: each opens once Inspection is complete,
  // and does NOT wait for the others.
  if(PARALLEL_STAGES.includes(stage)) return stageComplete(woId, 'Inspection');
  const prev = REPAIR_STAGES[stageIdx-1];
  // The stage right after the group (Assembly) waits for ALL applicable group stages (Done or N/A).
  if(PARALLEL_STAGES.includes(prev)) return PARALLEL_STAGES.every(st=>stageComplete(woId, st));
  return stageComplete(woId, prev);
}
// Only stages that APPLY to this job type are required. Without this, sales
// (which skip the whole repair route) could never be invoiced.
function repairComplete(){
  const wo=(currentWO&&currentWO.wo)||null;
  const cards=(currentWO&&currentWO.jobCards)||[];
  const a=REPAIR_STAGES.indexOf('Chroming'), b=REPAIR_STAGES.indexOf('Invoicing');
  return REPAIR_STAGES.slice(a,b)
    .filter(st=>stageApplies(wo, st))
    .every(st=>{ const c=cards.find(x=>x.stage===st);
      if(st==='Hydraulic Test') return !c || c.status==='Done' || c.status==='NA' || c.status==='NotStarted'; // optional
      return c && (c.status==='Done'||c.status==='NA'); });
}
function markStage(woId,i,status){ const stage=REPAIR_STAGES[i];
  if(status!=='NA' && !prevStageComplete(woId,i)){ toast('Locked - finish the previous stage ('+(REPAIR_STAGES[i-1]||'')+') first, or mark it N/A.'); return; }
  const p={status, applicable: status!=='NA', section_rate:stageRate(stage)};
  if(status==='InProgress') p.date_in=todayISO(); if(status==='Done') p.date_out=todayISO(); setStage(woId,stage,p); }
async function setStageHours(woId,i,hours){ const stage=REPAIR_STAGES[i]; await setStage(woId,stage,{hours:parseFloat(hours)||0, section_rate:stageRate(stage)}); }

/* ---- Job card modal (multi-worker, sequence-locked) ---- */
async function _jcConsumables(woId){
  // Stock consumables: aggregated MIV issues for this WO (read-only here — one pipe).
  let miv=[];
  try{
    const {data:led}=await sb.from('inv_txn').select('*').eq('work_order_id',woId).in('txn_type',['ISSUE','RETURN']).order('id');
    const by={};
    (led||[]).forEach(t=>{ const sign=(t.txn_type==='ISSUE')?1:-1; const it=(typeof _invItem==='function')?_invItem(t.item_id):null;
      const k=t.item_id; by[k]=by[k]||{sku:(it&&it.sku)||'',description:(it&&it.description)||('Item #'+t.item_id),qty:0,value:0,ref:t.ref_no||''};
      by[k].qty+=sign*num(t.qty); by[k].value+=sign*num(t.line_value); if(t.ref_no) by[k].ref=t.ref_no; });
    miv=Object.values(by).filter(r=>Math.abs(r.qty)>1e-9);
  }catch(_e){}
  // Non-stock consumables recorded on job cards (gas, shared supplies).
  let nonstock=[];
  try{ const {data}=await sb.from('actuals_parts').select('*').eq('work_order_id',woId).is('inventory_item_id',null).order('id'); nonstock=data||[]; }catch(_e){}
  return {miv, nonstock};
}
function _jcConsumHtml(cons){
  const mivRows=cons.miv.map(r=>`<tr><td class="small-text">${esc(r.sku)}</td><td>${esc(r.description)} <span class="small-text">[whole WO]</span></td><td class="right">${r.qty}</td><td class="right">${fmtMoney(r.value)}</td><td class="small-text">${esc(r.ref||'MIV')}</td></tr>`).join('');
  const nsRows=cons.nonstock.map(r=>`<tr><td class="small-text">—</td><td>${esc(r.description)}${r.stage?` <span class="small-text">[${esc(r.stage)}]</span>`:''}</td><td class="right">${r.actual_qty}</td><td class="right">${fmtMoney(r.actual_cost)}</td><td><button class="link" style="color:var(--danger)" onclick="jcRemoveConsumable(${r.id})">✕</button></td></tr>`).join('');
  const total=cons.miv.reduce((a,r)=>a+num(r.value),0)+cons.nonstock.reduce((a,r)=>a+num(r.actual_cost),0);
  return `<div class="table-wrap"><table>
    <thead><tr><th>Code</th><th>Consumable / Part</th><th class="right">Qty</th><th class="right">Cost</th><th></th></tr></thead>
    <tbody>${mivRows}${nsRows}${(mivRows||nsRows)?'':'<tr><td colspan="5" class="note">Nothing issued yet. Stock items are issued via the MIV; non-stock items can be added below.</td></tr>'}</tbody>
    <tfoot><tr><td colspan="3" class="right" style="font-weight:700">Total consumed (actual cost)</td><td class="right" style="font-weight:800">${fmtMoney(total)}</td><td></td></tr></tfoot></table></div>`;
}
async function openJobCard(woId, stageIdx){
  const stage=REPAIR_STAGES[stageIdx]; const wo=workOrders.find(w=>w.id===woId); if(!wo) return;
  const c=jobCardFor(woId,stage)||{};
  const rate=(c.section_rate!=null&&c.section_rate!=='')?c.section_rate:stageRate(stage);
  const locked=!prevStageComplete(woId,stageIdx);
  const roStage=!canEditStage();
  window._jc={woId,stage,stageIdx};
  const cons=await _jcConsumables(woId);
  const docs=JC_DOC_STAGES.includes(stage) ? await _jcDocsFetch(woId, stage) : null;
  let workers=(Array.isArray(c.workers)&&c.workers.length)? c.workers : (c.hours? [{name:'',hours:c.hours}] : [{name:'',hours:''}]);
  const wrow=(w)=>`<tr>
    <td><input class="jcw-name" value="${esc(w.name||'')}" placeholder="Worker name"></td>
    <td><input class="jcw-hrs" type="number" step="0.25" style="width:70px" value="${w.hours!=null?w.hours:''}" oninput="jcRecalc()"></td>
    <td><button class="link" style="color:var(--danger)" onclick="this.closest('tr').remove();jcRecalc()">remove</button></td></tr>`;
  const bd=document.createElement('div'); bd.className='modal-backdrop';
  bd.innerHTML=`<div class="modal wide" style="max-width:820px;max-height:92vh;overflow:auto">
    <h2>${esc(stage)} - Job Card</h2>
    <p class="sub">${esc(wo.wo_number)} &middot; ${esc(wo.customer||'')} &middot; ${esc(wo.component||'')}</p>
    ${locked?`<div class="note" style="color:var(--danger)">Locked - finish the previous stage (${esc(REPAIR_STAGES[stageIdx-1]||'')}) first, or mark this stage N/A.</div>`:''}
    ${roStage?`<div class="note" style="color:var(--danger)">View-only — your role cannot edit this stage.</div>`:''}
    ${(!(num(rate)>0))?`<div class="note" style="background:#fff7ec;border:1px solid #f0d3a8;color:#8a5a12;padding:8px 10px;border-radius:6px">
      <b>No labour rate set for “${esc(stage)}”.</b> Hours logged here will cost <b>PGK 0.00</b> and the variance will be understated.
      Enter a rate below, or set it permanently in <b>Settings ▸ Labour Items</b>.</div>`:''}
    <div class="card" style="background:var(--panel2)"><div class="card-title">Workers &amp; hours <span class="small-text">- total hours &times; section rate = cost</span></div>
      <div class="table-wrap"><table><thead><tr><th>Worker</th><th>Hours</th><th></th></tr></thead>
      <tbody id="jcWorkers">${workers.map(wrow).join('')}</tbody></table></div>
      <button class="btn sm ghost" onclick="jcAddWorker()">+ Add worker</button>
    </div>
    <div class="inline-fields" style="flex-wrap:wrap;gap:8px">
      <div class="field" style="width:120px"><label>Rate (PGK/hr)</label><input id="jcRate" type="number" step="0.01" value="${rate}" oninput="jcRecalc()"></div>
      <div class="field" style="width:90px"><label>Total hrs</label><input id="jcTotHrs" type="text" value="0" readonly></div>
      <div class="field" style="width:130px"><label>Cost (PGK)</label><input id="jcCost" type="text" value="0" readonly></div>
      <div class="field" style="min-width:160px"><label>QC sign-off (name)</label><input id="jcQc" type="text" value="${esc(c.qc_signoff||'')}"></div>
    </div>
    <div class="inline-fields" style="flex-wrap:wrap;gap:8px">
      <div class="field" style="width:140px"><label>Date in</label><input id="jcDin" type="date" value="${esc(c.date_in||'')}"></div>
      <div class="field" style="width:110px"><label>Time in</label><input id="jcTin" type="time" value="${esc(c.time_in||'')}"></div>
      <div class="field" style="width:140px"><label>Date out</label><input id="jcDout" type="date" value="${esc(c.date_out||'')}"></div>
      <div class="field" style="width:110px"><label>Time out</label><input id="jcTout" type="time" value="${esc(c.time_out||'')}"></div>
    </div>
    ${stage==='Hydraulic Test'?`<div class="inline-fields" style="flex-wrap:wrap;gap:8px">
      <div class="field" style="width:150px"><label>Test pressure (bar)</label><input id="jcHtP" type="number" min="0" step="0.1" value="${c.ht_pressure!=null?c.ht_pressure:''}"></div>
      <div class="field" style="width:150px"><label>Holding time (min)</label><input id="jcHtH" type="number" min="0" step="1" value="${c.ht_hold_min!=null?c.ht_hold_min:''}"></div>
      <div class="field" style="width:120px"><label>Result</label><select id="jcHtR"><option value=""></option><option ${c.ht_result==='PASS'?'selected':''}>PASS</option><option ${c.ht_result==='FAIL'?'selected':''}>FAIL</option></select></div>
    </div>`:''}
    <div class="field"><label>Work performed / findings</label><textarea id="jcNotes" rows="3">${esc(c.notes||'')}</textarea></div>
    <div class="card" style="background:var(--panel2)"><div class="card-title">Parts &amp; Consumables Used <span class="small-text">— goes to ACTUAL cost. Stock items come from the MIV (issued by the warehouse); add non-stock items (gas, shared supplies) below.</span></div>
      <div id="jcConsum">${_jcConsumHtml(cons)}</div>
      ${roStage?'':`<div class="inline-fields" style="margin-top:8px;flex-wrap:wrap;gap:8px">
        <div class="field" style="min-width:220px"><label>Non-stock item description</label><input id="jcNsDesc" type="text" placeholder="e.g. Oxy-acetylene gas"></div>
        <div class="field" style="width:80px"><label>Qty</label><input id="jcNsQty" type="number" min="0" value="1"></div>
        <div class="field" style="width:120px"><label>Cost (PGK)</label><input id="jcNsCost" type="number" min="0" step="0.01"></div>
        <button class="btn sm" onclick="jcAddConsumable()">+ Add</button>
      </div>`}
    </div>
    ${docs!==null?`<div class="card" style="background:var(--panel2)"><div class="card-title">Attached Documents <span class="small-text">— certificates, inspection reports, plating/coating records for this stage</span></div>
      <div id="jcDocs">${_jcDocsRowsHtml(docs,stage)}</div>
      ${roStage?'':`<div class="inline-fields" style="margin-top:8px;flex-wrap:wrap;gap:8px">
        <div class="field" style="min-width:220px"><label>Label</label><input id="jcDocLabel" type="text" placeholder="e.g. Chrome plating certificate"></div>
        <div class="field"><label>File</label><input id="jcDocFile" type="file" multiple></div>
        <button class="btn sm" onclick="jcAttachDoc()">Attach</button>
      </div>`}
    </div>`:''}
    <div class="btn-row">
      <button class="btn" ${roStage?'disabled':''} onclick="jcSave(false)">Save</button>
      <button class="btn success" ${(locked||roStage)?'disabled':''} onclick="jcSetStatus('Done')">Save &amp; Done</button>
      <button class="btn ghost" ${roStage?'disabled':''} onclick="jcSetStatus('NA')">Mark N/A</button>
      ${stage==='Assembly'?`<button class="btn ghost" onclick="exportStageForm(window._jc.woId, window._jc.stage)">Export Assembly form</button>`:''}
      ${(stage==='Hydraulic Test'||stage==='Assembly')?`<button class="btn ghost" onclick="exportHydraulicTest(window._jc.woId)">Hydraulic Test Report</button>`:''}
      ${(STAGE_FORM_NAMES.includes(stage)&&stage!=='Final Inspection'&&stage!=='Assembly')?`<button class="btn ghost" onclick="exportStageForm(window._jc.woId, window._jc.stage)">Export form</button>`:''}
      <button class="btn ghost" onclick="this.closest('.modal-backdrop').remove()">Close</button>
    </div></div>`;
  document.body.appendChild(bd); jcRecalc();
}
async function jcRefreshConsumables(){ const {woId}=window._jc||{}; if(!woId) return; const cons=await _jcConsumables(woId); const el=document.getElementById('jcConsum'); if(el) el.innerHTML=_jcConsumHtml(cons); }
async function jcAddConsumable(){
  const {woId}=window._jc||{}; if(!woId) return;
  if(!canEditStage()) return toast('Your role cannot edit stages.');
  const desc=document.getElementById('jcNsDesc').value.trim();
  const qty=num(document.getElementById('jcNsQty').value);
  const cost=num(document.getElementById('jcNsCost').value);
  if(!desc) return toast('Describe the consumable.');
  if(qty<=0||cost<0) return toast('Enter a positive qty and cost.');
  const _row={work_order_id:woId, description:desc+' (non-stock)', actual_qty:qty, actual_cost:cost, entered_by:authUser.email, stage:(window._jc&&window._jc.stage)||null};
  let {error}=await sb.from('actuals_parts').insert(_row);
  if(error && /stage/.test(error.message)){ delete _row.stage; ({error}=await sb.from('actuals_parts').insert(_row)); } // pre-sql/52 fallback
  if(error) return toast('Could not add: '+error.message+(/policy/i.test(error.message)?' — run sql/50.':''));
  document.getElementById('jcNsDesc').value=''; document.getElementById('jcNsCost').value='';
  await jcRefreshConsumables(); toast('Consumable added to actual cost.');
}
async function jcRemoveConsumable(id){
  if(!canEditStage() && !canEnterActualParts()) return toast('Not permitted.');
  const ok=await confirmModal('Remove this non-stock consumable from actual cost?'); if(!ok) return;
  const {error}=await sb.from('actuals_parts').delete().eq('id',id);
  if(error) return toast('Could not remove: '+error.message);
  await jcRefreshConsumables(); toast('Removed.');
}
function _jcCollect(){
  const bd=document.querySelector('.modal-backdrop'); if(!bd||!bd.querySelector('#jcRate')) return null;
  const names=[...bd.querySelectorAll('.jcw-name')], hrs=[...bd.querySelectorAll('.jcw-hrs')];
  const workers=names.map((n,i)=>({name:n.value.trim(), hours:parseFloat(hrs[i].value)||0})).filter(w=>w.name||w.hours);
  const rate=parseFloat(bd.querySelector('#jcRate').value)||0;
  const total=workers.reduce((s,w)=>s+(w.hours||0),0);
  const _g=id=>{ const el=bd.querySelector('#'+id); return el? (el.value||null) : undefined; };
  return {workers,rate,total,notes:bd.querySelector('#jcNotes').value,qc:bd.querySelector('#jcQc').value,din:bd.querySelector('#jcDin').value||null,dout:bd.querySelector('#jcDout').value||null,tin:_g('jcTin'),tout:_g('jcTout'),htp:_g('jcHtP'),hth:_g('jcHtH'),htr:_g('jcHtR')};
}
function jcRecalc(){ const d=_jcCollect(); if(!d) return; const bd=document.querySelector('.modal-backdrop');
  bd.querySelector('#jcTotHrs').value=d.total; bd.querySelector('#jcCost').value=fmtMoney(d.total*d.rate,'PGK'); }
function jcAddWorker(){ const tb=document.querySelector('#jcWorkers'); if(!tb) return; const tr=document.createElement('tr');
  tr.innerHTML=`<td><input class="jcw-name" placeholder="Worker name"></td><td><input class="jcw-hrs" type="number" step="0.25" style="width:90px" oninput="jcRecalc()"></td><td><button class="link" style="color:var(--danger)" onclick="this.closest('tr').remove();jcRecalc()">remove</button></td>`;
  tb.appendChild(tr); }
async function jcSave(closeAfter){
  const d=_jcCollect(); if(!d) return; const {woId,stage}=window._jc;
  const _p={workers:d.workers, hours:d.total, section_rate:d.rate, notes:d.notes, qc_signoff:d.qc, date_in:d.din, date_out:d.dout, time_in:d.tin, time_out:d.tout};
  if(d.htp!==undefined){ _p.ht_pressure=(d.htp===null?null:num(d.htp)); _p.ht_hold_min=(d.hth===null?null:num(d.hth)); _p.ht_result=d.htr; }
  await setStage(woId,stage,_p);
  toast('Job card saved.'); if(closeAfter){ const bd=document.querySelector('.modal-backdrop'); if(bd) bd.remove(); }
}
async function jcSetStatus(status){
  const {woId,stage,stageIdx}=window._jc;
  if(status!=='NA' && !prevStageComplete(woId,stageIdx)){ toast('Locked - finish the previous stage first, or mark N/A.'); return; }
  const d=_jcCollect()||{workers:[],total:0,rate:stageRate(stage),notes:'',qc:'',din:null,dout:null,tin:null,tout:null};
  const _p={status, applicable: status!=='NA', workers:d.workers, hours:d.total, section_rate:d.rate, notes:d.notes, qc_signoff:d.qc, date_in:d.din, date_out:d.dout||(status==='Done'?todayISO():null), time_in:d.tin, time_out:d.tout};
  if(d.htp!==undefined){ _p.ht_pressure=(d.htp===null?null:num(d.htp)); _p.ht_hold_min=(d.hth===null?null:num(d.hth)); _p.ht_result=d.htr; }
  await setStage(woId,stage,_p);
  const bd=document.querySelector('.modal-backdrop'); if(bd) bd.remove(); toast(stage+' -> '+status);
}
// Stages with a printable form in stage-forms.js. Kept as a static list (not
// "whatever keys window.STAGE_FORMS happens to have") because that file is
// lazy-loaded on first export click — checking window.STAGE_FORMS[stage] to
// decide whether to SHOW the button is a chicken-and-egg deadlock: the file
// never loads because the button that would trigger the load never appears.
const STAGE_FORM_NAMES=['Chroming','Honing','Polishing','Welding','Machining','Line Boring','Assembly','Painting','Packing','Final Inspection'];
// stage-forms.js stores Packing under its full name; every other UI label
// calls it just "Packing" (see STAGE_RATE_ALIASES above) — same mismatch, same fix.
const STAGE_FORM_ALIASES={'Packing':['Packing & Dispatch']};
function stageFormEntry(stage){
  if(!window.STAGE_FORMS) return null;
  if(window.STAGE_FORMS[stage]) return window.STAGE_FORMS[stage];
  for(const alt of (STAGE_FORM_ALIASES[stage]||[])){ if(window.STAGE_FORMS[alt]) return window.STAGE_FORMS[alt]; }
  return null;
}
async function exportStageForm(woId, stage){
  if(typeof JSZip==='undefined'){ toast('Zip engine not loaded (refresh).'); return; }
  if(!await ensureTemplate('STAGE_FORMS')) return;
  const f=stageFormEntry(stage);
  if(!f){ toast('No form template for '+stage+'.'); return; }
  const wo=workOrders.find(w=>w.id===woId); if(!wo) return;
  const card=jobCardFor(woId,stage)||{};
  toast('Building '+stage+' form...');
  try{
    const cons=(stage==='Final Inspection')?null:await _jcConsumables(woId);
    const edits=(stage==='Final Inspection')? _htrEdits(wo,card) : _commonStageEdits(wo,card,cons,stage);
    const blob=await fillTemplateSurgical(f.b64, {[f.sheet]: edits});
    dlBlob(blob, wo.wo_number+'_'+stage.replace(/[^A-Za-z0-9]+/g,'_')+'.xlsx');
    toast(stage+' form exported.');
  }catch(e){ toast('Export failed: '+e.message); }
}
function _commonStageEdits(wo, card, cons){
  const workers=(card&&Array.isArray(card.workers))?card.workers:[];
  const techs=workers.map(w=>w.name).filter(Boolean).join(', ');
  const edits=[
    ['B9',wo.customer],['F9',wo.component],['B10',wo.wo_number],['F10',wo.part_number],
    ['B11',wo.po_number],['F11',wo.model],['B12',wo.date_received],['F12',wo.serial_no||wo.wo_number],
    ['B13',(card&&card.date_out)||todayISO()],['F13',card?num(card.hours):0],
    ['B14',card&&card.date_in],['E14',card&&card.date_out],
    ['B16',card&&card.time_in],['E16',card&&card.time_out],['H15',techs],
    ['A19',card&&card.notes],['A50',card&&card.filled_by],['E50',card&&card.qc_signoff]
  ];
  // Parts / Consumables Used table: rows 26–48 (A=code, C=description, H=qty, I=MRS/MIV ref).
  // MIV issues are WO-level (the MIV doesn't know the stage) — labelled honestly.
  // Non-stock lines print only on the stage that recorded them (untagged = legacy, printed everywhere).
  if(cons){
    const ns=cons.nonstock.filter(r=>!r.stage || !stage || r.stage===stage);
    const rows=[...cons.miv.map(r=>({code:r.sku, desc:r.description, qty:r.qty, ref:(r.ref||'MIV')+' (WO)'})),
                ...ns.map(r=>({code:'', desc:r.description, qty:r.actual_qty, ref:'JC'}))];
    rows.forEach((r,i)=>{ const row=26+i; if(row>48) return; edits.push(['A'+row,r.code],['C'+row,r.desc],['H'+row,r.qty],['I'+row,r.ref]); });
    if(rows.length>23) toast('Warning: '+(rows.length-23)+' consumable line(s) did not fit the printed form.');
  }
  return edits;
}
function _htrEdits(wo, card){
  return [
    ['E5',': '+(wo.customer||'')],['E6',': '+(wo.rfq_no||wo.po_number||'')],['E7',': '+(wo.wo_number||'')],
    ['E8',': '+(wo.component||'')],['E9',': '+(wo.model||'')],['E10',': '+(wo.serial_no||wo.wo_number||'')],
    ['R5',': '+((card&&card.date_out)||todayISO())]
  ];
}
async function exportHydraulicTest(woId){
  if(typeof JSZip==='undefined'){ toast('Zip engine not loaded (refresh).'); return; }
  if(!await ensureTemplate('STAGE_FORMS')) return;
  const f=window.STAGE_FORMS && window.STAGE_FORMS['Final Inspection'];  // F-PRO-022 HTR asset
  if(!f){ toast('Hydraulic Test Report template not loaded (refresh).'); return; }
  const wo=workOrders.find(w=>w.id===woId); if(!wo) return;
  const card=jobCardFor(woId,'Hydraulic Test')||jobCardFor(woId,'Assembly')||{};
  toast('Building Hydraulic Test Report...');
  try{
    const edits=_htrEdits(wo,card);
    if(card.ht_pressure!=null) edits.push(['E12',': '+card.ht_pressure+' bar']);
    if(card.ht_hold_min!=null) edits.push(['I25',card.ht_hold_min]);
    if(card.ht_result) edits.push(['N25',card.ht_result]);
    if(card.notes) edits.push(['D44',': '+card.notes]);
    const blob=await fillTemplateSurgical(f.b64, {[f.sheet]: edits});
    dlBlob(blob, wo.wo_number+'_Hydraulic_Test_Report.xlsx');
    toast('Hydraulic Test Report exported.');
  }catch(e){ toast('Export failed: '+e.message); }
}
async function exportCrf(crfId){
  if(typeof JSZip==='undefined'){ toast('Zip engine not loaded (refresh).'); return; }
  if(!await ensureTemplate('CRF_TEMPLATE_B64')) return;
  const c=crfs.find(x=>x.id===crfId); if(!c){ toast('Job Order Record not found.'); return; }
  toast('Building Job Order Record...');
  try{
    const noCore=c.record_type==='NOCORE';
    const jo=c.job_order_no||c.crf_no;
    const E=[['A1',settings.company_name||'Akaliko PNG Limited'],['A2',settings.company_address||''],
      // Retitle the sheet as a Job Order Record
      ['A4', noCore? 'JOB ORDER RECORD — NO CORE OR MATERIAL RECEIVED' : 'JOB ORDER RECORD (CORE RECEIVED)'],
      ['A6','Job Order No.'],
      ['B6',jo],['D6',c.date_received],['B7',noCore?'':c.time_received],['D7',noCore?'N/A':(c.core_tagged?'Yes':'No')],
      ['B8',c.customer],['B9',c.contact],['B10',c.core_description],['B11',c.model],['D11',c.serial_no],
      ['A15',noCore?('NO CORE OR MATERIAL RECEIVED — '+(c.no_core_reason||'')):c.accessories],
      ['A19',noCore?'NO CORE OR MATERIAL RECEIVED':c.condition_on_arrival],
      ['B34',c.received_by],['D34',noCore?'N/A':c.verified_by]];
    const blob=await fillTemplateSurgical(window.CRF_TEMPLATE_B64,{CRF:E});
    dlBlob(blob,(jo||'JobOrder')+'_Job_Order_Record.xlsx');
    toast('Job Order Record exported.');
  }catch(e){ toast('Export failed: '+e.message); }
}
async function exportMaterialsIssued(woId){
  if(typeof JSZip==='undefined'){ toast('Zip engine not loaded (refresh).'); return; }
  if(!await ensureTemplate('MATERIALS_ISSUED_B64')) return;
  const open = currentWO && currentWO.wo && currentWO.wo.id===woId;
  const wo = open ? currentWO.wo : workOrders.find(w=>w.id===woId);
  const mi = open ? (currentWO.materialsIssued||[]) : [];
  if(!wo) return toast('WO not found.');
  toast('Building Materials Issued...');
  try{
    const E=[['B8',wo.customer||''],['B9',wo.wo_number||''],['F8',todayISO()]];
    mi.forEach((a,i)=>{ const r=12+i; E.push(['A'+r,a.pn||''],['B'+r,a.description||''],['E'+r,num(a.qty)],['F'+r,num(a.unit_cost)],['G'+r,num(a.line_total)]); });
    const blob=await fillTemplateSurgical(window.MATERIALS_ISSUED_B64,{CostingWorksheet:E});
    dlBlob(blob,(wo.wo_number||'WO')+'_Materials_Issued.xlsx');
    toast('Materials Issued exported.');
  }catch(e){ toast('Export failed: '+e.message); }
}

/* ---- Packing (stage) / DISPATCH (delivery docket): one data record, two doors ---- */
async function openDispatchModal(woId, mode){
  const wo=workOrders.find(w=>w.id===woId); if(!wo) return;
  mode = mode || (wo.wo_status==='COMPLETED' ? 'dispatch' : 'packing');
  const {data:d}=await sb.from('dispatch').select('*').eq('work_order_id',woId).maybeSingle();
  const disp=d||{}; window._disp={woId,mode}; const roDisp=!canEditDispatch();
  const {data:_podDocs}=await sb.from('documents').select('id,file_name,uploaded_at,uploaded_by,status').eq('work_order_id',woId).ilike('label','Proof of Delivery%').order('uploaded_at',{ascending:false});
  const podDocs=(_podDocs||[]).filter(x=>x.status!=='VOID');
  let items=(Array.isArray(disp.items)&&disp.items.length)?disp.items:[{part_no:wo.part_number||'', description:wo.component||'', qty:wo.quantity||1, remarks:''}];
  const irow=(it)=>`<tr>
    <td><input class="di-pn" value="${esc(it.part_no||'')}" style="width:90px"></td>
    <td><input class="di-desc" value="${esc(it.description||'')}" style="width:100%"></td>
    <td><input class="di-qtyo" type="number" min="0" style="width:70px" value="${it.qty_ord!=null?it.qty_ord:(it.qty!=null?it.qty:1)}"></td>
    <td><input class="di-qty" type="number" min="0" style="width:70px" value="${it.qty!=null?it.qty:1}"></td>
    <td><input class="di-rem" value="${esc(it.remarks||'')}"></td>
    <td><button class="link" style="color:var(--danger)" onclick="this.closest('tr').remove()">remove</button></td></tr>`;
  const method=disp.delivery_method||'delivered';
  const bd=document.createElement('div'); bd.className='modal-backdrop';
  bd.innerHTML=`<div class="modal wide" style="max-width:840px;max-height:90vh;overflow:auto">
    <h2>${mode==='dispatch'?'DISPATCH — Delivery Docket':'Packing'} — ${esc(wo.wo_number)}</h2>
    <p class="sub">${esc(wo.customer||'')} &middot; ${esc(wo.component||'')} &middot; ${wo.wo_status==='COMPLETED'?'<span class="badge active">INVOICED</span>':'<span class="badge void">not invoiced</span>'}</p>
    ${roDisp?`<div class="note" style="color:var(--danger)">View-only — your role cannot edit packing &amp; dispatch (you can still print).</div>`:''}
    <div class="card" style="background:var(--panel2)"><div class="card-title">Items packed</div>
      <div class="table-wrap"><table><thead><tr><th>Part No</th><th>Description</th><th>Qty Ordered</th><th>Qty Delivered</th><th>Remarks</th><th></th></tr></thead>
      <tbody id="diItems">${items.map(irow).join('')}</tbody></table></div>
      <button class="btn sm ghost" onclick="dispAddItem()">+ Add item</button>
      <div class="note" style="margin-top:6px">Qty Delivered &lt; Qty Ordered = partial delivery — both print on the Packing Slip and Delivery Docket.</div>
    </div>
    <div class="grid grid-2">
      <div class="field"><label>Packing Slip No.</label><input id="diPsNo" value="${esc(disp.packing_slip_no||('PS-'+wo.wo_number))}"></div>
      <div class="field"><label>Packing date</label><input id="diPackDate" type="date" value="${esc(disp.packing_date||todayISO())}"></div>
      <div class="field"><label>Packed by</label><input id="diPackedBy" value="${esc(disp.packed_by||'')}"></div>
      <div class="field"><label>Delivery Docket No.</label><input id="diDdNo" value="${esc(disp.delivery_docket_no||('DD-'+wo.wo_number))}"></div>
      <div class="field"><label>Dispatch date</label><input id="diDispDate" type="date" value="${esc(disp.dispatch_date||todayISO())}"></div>
      <div class="field" style="grid-column:1/-1"><label>Delivery address</label><textarea id="diAddr" rows="2">${esc(disp.delivery_address || ((customers.find(x=>x.name===wo.customer)||{}).address) || '')}</textarea></div>
      <div class="field"><label>Released by (Akaliko) *</label><input id="diReleased" value="${esc(disp.released_by||'')}"></div>
      <div class="field"><label>Received by (Customer) *</label><input id="diReceived" value="${esc(disp.received_by||'')}"></div>
      <div class="field"><label>Delivery method</label><select id="diMethod" onchange="dispToggleMethod()">
        <option value="delivered" ${method==='delivered'?'selected':''}>Delivered by Akaliko</option>
        <option value="pickup" ${method==='pickup'?'selected':''}>Picked up by customer</option></select></div>
      <div class="field" id="diPlateWrap" style="${method==='pickup'?'':'display:none'}"><label>Vehicle plate no. *</label><input id="diPlate" value="${esc(disp.vehicle_plate||'')}"></div>
      <div class="field" id="diDriverWrap" style="${method==='pickup'?'':'display:none'}"><label>Driver name *</label><input id="diDriver" value="${esc(disp.driver_name||'')}"></div>
    </div>
    <div class="field"><label>Remarks</label><textarea id="diRemarks" rows="2">${esc(disp.remarks||'')}</textarea></div>
    ${mode==='dispatch'?`<div class="card" style="background:var(--panel2)"><div class="card-title">Proof of Delivery <span class="small-text">— attach the SIGNED Delivery Docket when it comes back</span></div>
      ${podDocs.length?`<div>${podDocs.map(x=>`<div class="small-text">✔ ${esc(x.file_name)} — ${fmtDate(x.uploaded_at)} by ${esc(x.uploaded_by||'')}</div>`).join('')}</div>`
        :'<div class="note">No signed docket attached yet.</div>'}
      ${roDisp?'':`<label class="btn sm ghost" style="cursor:pointer;margin-top:6px;display:inline-block">PROOF OF DELIVERY — attach signed docket<input type="file" accept="image/*,.pdf" style="display:none" onchange="uploadProofOfDelivery(this,${woId})"></label>`}
    </div>`:''}
    <div class="btn-row">
      <button class="btn" ${roDisp?'disabled':''} onclick="saveDispatch()">Save</button>
      <button class="btn ghost" onclick="exportPackingSlip()">Download Packing Slip</button>
      ${wo.wo_status==='COMPLETED'
        ? `<button class="btn success" onclick="exportDeliveryDocket()">Download Delivery Docket</button>`
        : `<button class="btn success" disabled title="Gate 3: invoice this Work Order first">Delivery Docket — locked</button>`}
      <button class="btn ghost" onclick="this.closest('.modal-backdrop').remove()">Close</button>
    </div></div>`;
  document.body.appendChild(bd);
}
async function uploadProofOfDelivery(inp, woId){
  if(!canEditDispatch()) return toast('You do not have permission.');
  if(!inp.files || !inp.files.length) return;
  toast('Uploading signed docket...');
  await uploadWoDocs(woId, inp.files, 'Proof of Delivery — signed Delivery Docket');
  toast('Proof of delivery attached.');
  const bd=inp.closest('.modal-backdrop'); if(bd){ bd.remove(); openDispatchModal(woId,'dispatch'); }
}
function dispToggleMethod(){ const m=document.getElementById('diMethod').value; const show=m==='pickup'?'':'none';
  document.getElementById('diPlateWrap').style.display=show; document.getElementById('diDriverWrap').style.display=show; }
function dispAddItem(){ const tb=document.getElementById('diItems'); if(!tb) return; const tr=document.createElement('tr');
  tr.innerHTML=`<td><input class="di-pn" style="width:90px"></td><td><input class="di-desc" style="width:100%"></td><td><input class="di-qtyo" type="number" min="0" style="width:70px" value="1"></td><td><input class="di-qty" type="number" min="0" style="width:70px" value="1"></td><td><input class="di-rem"></td><td><button class="link" style="color:var(--danger)" onclick="this.closest('tr').remove()">remove</button></td>`;
  tb.appendChild(tr); }
function _dispCollect(){
  const bd=document.querySelector('.modal-backdrop'); if(!bd||!bd.querySelector('#diPsNo')) return null;
  const pn=[...bd.querySelectorAll('.di-pn')], de=[...bd.querySelectorAll('.di-desc')], qo=[...bd.querySelectorAll('.di-qtyo')], qt=[...bd.querySelectorAll('.di-qty')], rm=[...bd.querySelectorAll('.di-rem')];
  const items=de.map((d,i)=>({part_no:pn[i].value.trim(), description:d.value.trim(), qty_ord:num(qo[i]?qo[i].value:0)||0, qty:num(qt[i].value)||0, remarks:rm[i].value.trim()})).filter(it=>it.description||it.part_no);
  const g=id=>bd.querySelector('#'+id).value;
  return { packing_slip_no:g('diPsNo'), packing_date:g('diPackDate')||null, packed_by:g('diPackedBy'),
    delivery_docket_no:g('diDdNo'), dispatch_date:g('diDispDate')||null, delivery_address:g('diAddr'),
    released_by:g('diReleased'), received_by:g('diReceived'), delivery_method:g('diMethod'),
    vehicle_plate:g('diPlate'), driver_name:g('diDriver'), remarks:g('diRemarks'), items };
}
async function saveDispatch(silent){ if(!canEditDispatch()) return toast('You do not have permission to edit packing & dispatch.');
  const d=_dispCollect(); if(!d) return; const woId=window._disp.woId;
  const {data:ex}=await sb.from('dispatch').select('id').eq('work_order_id',woId).maybeSingle();
  if(ex){ await sb.from('dispatch').update(Object.assign({updated_at:nowISO()},d)).eq('id',ex.id); }
  else { await sb.from('dispatch').insert(Object.assign({work_order_id:woId},d)); }
  if(!silent) toast('Packing & dispatch saved.');
}
async function exportPackingSlip(){
  const d=_dispCollect(); if(!d) return; if(!d.items.length) return toast('Add at least one item.');
  await saveDispatch(true);
  const wo=workOrders.find(w=>w.id===window._disp.woId);
  if(typeof JSZip==='undefined'){ toast('Zip engine not loaded (refresh).'); return; }
  if(!await ensureTemplate('PACKING_SLIP_B64')) return;
  const cust=customers.find(x=>x.name===wo.customer)||{};
  const E=[['B8',d.packing_slip_no],['E8',wo.customer],['B9',d.packing_date],['E9',cust.contact_person||''],
    ['B10',wo.po_number],['E10',cust.phone||''],['B11',wo.wo_number],['E11',(d.delivery_address||'').replace(/\s*\n+\s*/g,', ')]];
  d.items.forEach((it,i)=>{ const r=14+i; if(r>26) return; E.push(['A'+r,it.qty_ord!=null&&it.qty_ord!==0?it.qty_ord:it.qty],['B'+r,it.qty],['C'+r,it.part_no],['D'+r,it.description+(it.remarks?(' — '+it.remarks):'')]); });
  if(d.items.length>13) toast('Warning: '+(d.items.length-13)+' item(s) did not fit the Packing Slip (13 rows).');
  E.push(['A29',d.packed_by]); // name goes on the row below the label, matching the other forms
  const blob=await fillTemplateSurgical(window.PACKING_SLIP_B64, {[window.PS_DD_SHEET||'LINE BORING']: E});
  dlBlob(blob, wo.wo_number+'_Packing_Slip.xlsx');
  toast('Packing Slip exported — matches your form.');
}
async function exportDeliveryDocket(){
  // Gate 3 — no goods leave without an invoice. (Also enforced in the database.)
  const _w = (window._disp && workOrders.find(x=>x.id===window._disp.woId)) || (currentWO&&currentWO.wo);
  if(!_w || _w.wo_status!=='COMPLETED'){
    return toast('Gate 3: invoice this Work Order before generating the Delivery Docket.');
  }
  const d=_dispCollect(); if(!d) return;
  if(!d.items.length) return toast('Add at least one item.');
  if(!d.released_by || !d.received_by) return toast('Delivery Docket: "Released by" and "Received by" are required.');
  if(d.delivery_method==='pickup' && (!d.vehicle_plate || !d.driver_name)) return toast('Customer pickup: vehicle plate no. and driver name are required.');
  await saveDispatch(true);
  const wo=workOrders.find(w=>w.id===window._disp.woId);
  if(typeof JSZip==='undefined'){ toast('Zip engine not loaded (refresh).'); return; }
  if(!await ensureTemplate('DELIVERY_DOCKET_B64')) return;
  const cust=customers.find(x=>x.name===wo.customer)||{};
  const E=[['B8',d.delivery_docket_no],['E8',wo.customer],['B9',d.dispatch_date],['E9',cust.contact_person||''],
    ['B10',wo.po_number],['E10',cust.phone||''],['B11',wo.wo_number],['E11',(d.delivery_address||'').replace(/\s*\n+\s*/g,', ')],
    ['B14',d.delivery_method==='pickup'?'Customer pickup':'Akaliko delivery'],
    ['B15',d.vehicle_plate],['B16',d.driver_name]];
  d.items.forEach((it,i)=>{ const r=19+i; if(r>31) return; E.push(['A'+r,it.qty_ord!=null&&it.qty_ord!==0?it.qty_ord:it.qty],['B'+r,it.qty],['C'+r,it.part_no],['D'+r,it.description+(it.remarks?(' — '+it.remarks):'')]); });
  if(d.items.length>13) toast('Warning: '+(d.items.length-13)+' item(s) did not fit the Delivery Docket (13 rows).');
  E.push(['A34',d.released_by],['D34',d.received_by]); // names below the labels, matching the other forms
  const blob=await fillTemplateSurgical(window.DELIVERY_DOCKET_B64, {[window.PS_DD_SHEET||'LINE BORING']: E});
  dlBlob(blob, wo.wo_number+'_Delivery_Docket.xlsx');
  // Two-step release: the docket marks the job DISPATCHED (awaiting the signed
  // copy). Mark Delivered then records the true date from that signed docket.
  const {error}=await sb.rpc('fn_mark_dispatched',{p_wo:wo.id});
  if(error){ toast('Docket downloaded, but could not mark dispatched: '+error.message); return; }
  await loadWorkOrders();
  if(currentWO && currentWO.wo && currentWO.wo.id===wo.id) await loadWoBundle(wo.id);
  toast('Docket generated — job marked DISPATCHED. Record Mark Delivered once the signed docket is back.');
  render();
}
function stageBadge(c){ if(!c) return colorBadge('Not started');
  if(c.status==='NA') return '<span class="badge b-grey">N/A</span>';
  if(c.status==='Done') return colorBadge('Done');
  if(c.status==='InProgress') return colorBadge('In progress');
  return colorBadge('Not started'); }
function canImportMaterials(){ return hasRole('Admin','Warehouse Manager','Accounting'); }
async function loadWmiSummary(){
  try{
    const {data}=await sb.from('wo_materials_issued').select('work_order_id,line_total');
    wmiByWo={}; (data||[]).forEach(r=>{ const w=wmiByWo[r.work_order_id]||{count:0,total:0}; w.count++; w.total+=num(r.line_total); wmiByWo[r.work_order_id]=w; });
  }catch(e){ wmiByWo={}; }
}
function materialsIssuedStatus(wo){
  if(wo.materials_issued_na) return 'N/A';
  if(wo.materials_issued_at) return 'DONE';
  const later=['Assembly','Painting','Final Inspection','Packing'];
  const started=(jobCards||[]).some(c=>c.work_order_id===wo.id && later.includes(c.stage) && (c.status==='InProgress'||c.status==='Done'));
  return started ? 'PENDING' : '-';
}
async function markMaterialsNA(woId, on){
  if(!canEditStage()) return toast('You do not have permission to update this step.');
  const wo=workOrders.find(w=>w.id===woId); if(!wo) return;
  if(wo.wo_status==='COMPLETED') return toast('This WO is invoiced - locked.');
  const {error}=await sb.from('work_orders').update({materials_issued_na:on, updated_at:nowISO()}).eq('id',woId);
  if(_dberr(error,'Could not update')) return;
  wo.materials_issued_na=on; render();
}
async function importMaterialsIssued(inputEl){
  if(!canImportMaterials()) return toast('Only Warehouse Manager, Accounting or Admin can import.');
  const f=inputEl && inputEl.files && inputEl.files[0]; if(!f) return;
  toast('Reading file...');
  try{
    let rows=[]; const nm=(f.name||'').toLowerCase();
    if(nm.endsWith('.csv')){
      const text=await f.text();
      rows=text.split(/\r?\n/).filter(l=>l.trim()).map(l=>l.split(',').map(c=>c.replace(/^"|"$/g,'').trim()));
    } else {
      const buf=await f.arrayBuffer(); const wb=new ExcelJS.Workbook(); await wb.xlsx.load(buf);
      const ws=wb.worksheets[0]; if(!ws){ toast('No sheet found.'); return; }
      ws.eachRow(r=>{ const v=r.values.slice(1).map(c=> (c&&c.text!=null)?c.text:(c!=null?c:'')); rows.push(v); });
    }
    if(!rows.length){ toast('File is empty.'); return; }
    let hi=rows.findIndex(r=>r.map(c=>String(c||'').toLowerCase()).some(c=>c.includes('work order')||(c.includes('wo')&&(c.includes('no')||c.includes('#')||c.includes('number')))));
    if(hi<0) hi=0;
    const header=rows[hi].map(c=>String(c||'').toLowerCase().trim());
    const find=(...keys)=>{ for(const k of keys){ const idx=header.findIndex(h=>h.includes(k)); if(idx>=0) return idx; } return -1; };
    const ci={ wo:find('work order','wo no','wo #','wo number','wo'), pn:find('pn','sku','part'), desc:find('desc','item'), qty:find('qty','quantity'), cost:find('unit cost','cost','price') };
    if(ci.wo<0){ toast('Could not find a Work Order No. column. Use the export format.'); return; }
    const groups={};
    for(let i=hi+1;i<rows.length;i++){ const r=rows[i]||[];
      const won=String(r[ci.wo]||'').trim(); if(!won) continue;
      const desc=String(ci.desc>=0?(r[ci.desc]||''):'').trim();
      const pn=String(ci.pn>=0?(r[ci.pn]||''):'').trim();
      if(!desc && !pn) continue;
      (groups[won]=groups[won]||[]).push({ pn, description:desc||pn, qty:num(r[ci.qty]), unit_cost:num(r[ci.cost]) });
    }
    const wonums=Object.keys(groups); if(!wonums.length){ toast('No issuance rows found.'); return; }
    let done=0; const errs=[];
    for(const won of wonums){
      const wo=workOrders.find(w=>String(w.wo_number||'').toLowerCase()===won.toLowerCase());
      if(!wo){ errs.push(won+': WO not found'); continue; }
      if(wo.wo_status==='COMPLETED'){ errs.push(won+': invoiced - locked'); continue; }
      await sb.from('wo_materials_issued').delete().eq('work_order_id', wo.id);
      const payload=groups[won].map(g=>({ work_order_id:wo.id, pn:g.pn||null, description:g.description, qty:g.qty, unit_cost:g.unit_cost, imported_by:authUser.email }));
      const {error}=await sb.from('wo_materials_issued').insert(payload);
      if(error){ errs.push(won+': '+error.message); continue; }
      await sb.from('work_orders').update({materials_issued_na:false, materials_issued_at:nowISO(), updated_at:nowISO()}).eq('id', wo.id);
      done++;
    }
    await loadWorkOrders(); await loadWmiSummary(); if(currentWO && currentWO.wo){ await loadWoBundle(currentWO.wo.id); } render();
    toast('Materials Issued: '+done+' WO(s) updated'+(errs.length?(' - '+errs.length+' skipped'):'.'));
    if(errs.length) alert('Some rows were skipped:\n\n'+errs.join('\n'));
  }catch(e){ toast('Import failed: '+e.message); }
  if(inputEl) inputEl.value='';
}
function renderRepairHTML(){
  const stage=state.repairStage||'Receiving';
  if(stage==='Receiving') return renderReceivingHTML();
  if(stage==='Disassembly') return renderDisassemblyHTML();
  if(stage==='Inspection') return renderInspectionHTML();
  if(stage==='Invoicing') return renderInvoicingHTML();
  const si=REPAIR_STAGES.indexOf(stage);
  const subtabs=REPAIR_STAGES.map((st,i)=>`<button class="${st===stage?'active':''}" onclick="setRepairStageIdx(${i})">${esc(st)}</button>`).join('');
  const active=workOrders.filter(w=>w.wo_status==='IN PROGRESS' && stageApplies(w, stage));
  const rows=active.map(w=>{ const c=jobCardFor(w.id,stage); const locked=!prevStageComplete(w.id,si);
    return `<tr>
      <td><button class="link" onclick="openWo(${w.id})">${esc(w.wo_number)}</button></td>
      <td>${esc(w.customer||'—')}</td><td>${esc(w.component||'—')}</td>
      <td>${stageBadge(c)}${locked?' <span class="badge b-grey" title="finish previous stage first">LOCKED</span>':''}</td>
      <td class="right">${c&&c.hours!=null?c.hours:'—'}</td>
      <td class="right">${c&&c.cost!=null?fmtMoney(c.cost,'PGK'):'—'}</td>
      <td>
        <button class="btn sm ghost" onclick="openJobCard(${w.id},${si})">Open card</button>
        ${stage==='Packing'?`<button class="btn sm ghost" onclick="openDispatchModal(${w.id},'packing')">Packing Slip</button>`:''}
        <button class="btn sm" ${(locked||!canEditStage())?'disabled':''} onclick="markStage(${w.id},${si},'Done')">Done</button>
        <button class="btn sm ghost" ${!canEditStage()?'disabled':''} onclick="markStage(${w.id},${si},'NA')">N/A</button>
      </td></tr>`;
  }).join('');
  return `
  <div class="page-header"><div><h2 class="page">Repair Process</h2>
    <div class="sub">Each stage is a station queue and is <b>sequence-locked</b> - a stage cannot be worked until the previous one is Done or N/A. Open a card to log workers &amp; hours (total hours &times; section rate from Settings = actual cost, feeding the variance report).</div></div></div>
  <div class="tabs" style="flex-wrap:wrap">${subtabs}</div>
  <div class="card"><div class="card-title">${esc(stage)} — active work orders (${active.length})</div>
    <div class="table-wrap"><table>
    <thead><tr><th>WO #</th><th>Customer</th><th>Component</th><th>Status</th><th class="right">Hours</th><th class="right">Cost</th><th>Action</th></tr></thead>
    <tbody>${rows||'<tr><td colspan="7"><div class="empty">No active work orders.</div></td></tr>'}</tbody>
    </table></div>
  </div>`;
}

function renderInvoicingHTML(){
  const stage='Invoicing';
  const subtabs=REPAIR_STAGES.map((st,i)=>`<button class="${st===stage?'active':''}" onclick="setRepairStageIdx(${i})">${esc(st)}</button>`).join('');
  const active=workOrders.filter(w=>w.wo_status==='IN PROGRESS' || (w.wo_status==='COMPLETED' && !w.delivery_date));
  const rows=active.map(w=>{
    const ready=(w.quote_status==='Approved') && stageComplete(w.id,'Final Inspection');
    const invoiced=w.wo_status==='COMPLETED';
    const status=invoiced?`<span class="badge active">INVOICED ${esc(w.invoice_no||'')}</span>`
      :(ready?'<span class="badge void">ready to invoice</span>':'<span class="badge b-grey">not ready</span>');
    const action=invoiced?`<button class="btn sm ghost" onclick="openWo(${w.id})">View / docs</button>`
      :(ready?`<button class="btn sm" onclick="invoiceFromStage(${w.id})">Record invoice &amp; attach</button>`:`<button class="btn sm ghost" onclick="openWo(${w.id})">Open</button>`);
    return `<tr>
      <td><button class="link" onclick="openWo(${w.id})">${esc(w.wo_number)}</button></td>
      <td>${esc(w.customer||'—')}</td><td>${esc(w.component||'—')}</td>
      <td class="right">${w.quoted_amount!=null?fmtMoney(w.quoted_amount,w.currency):'—'}</td>
      <td>${status}</td><td>${action}</td></tr>`;
  }).join('');
  return `
  <div class="page-header"><div><h2 class="page">Repair Process</h2>
    <div class="sub">Invoicing — the invoice is raised in <b>NetSuite</b>. Here you only record the invoice number/date/amount and attach the NetSuite invoice file. No job card at this stage. (Requires Final Inspection done.)</div></div></div>
  <div class="tabs" style="flex-wrap:wrap">${subtabs}</div>
  <div class="card"><div class="card-title">Invoicing (${active.length})</div>
    <div class="table-wrap"><table>
    <thead><tr><th>WO #</th><th>Customer</th><th>Component</th><th class="right">Quoted</th><th>Status</th><th>Action</th></tr></thead>
    <tbody>${rows||'<tr><td colspan="6"><div class="empty">Nothing to invoice.</div></td></tr>'}</tbody>
    </table></div></div>`;
}
async function invoiceFromStage(woId){ await loadWoBundle(woId); if(currentWO && currentWO.wo) markInvoicedModal(); }

/* ===================== CRF (Receiving) ===================== */
function canCreateCrf(){ return hasRole('Admin') || repairPerms().crf.some(_r=>userRoles().includes(_r)); }
function canEditCrf(c){
  if(hasRole('Admin')) return true;                 // Admin can always edit
  if(!repairPerms().crf.some(_r=>userRoles().includes(_r))) return false;
  if(c && c.status==='Converted') return !!c.edit_unlocked;  // converted -> needs Admin unlock
  return true;                                       // not yet converted -> allowed role can edit
}
async function toggleCrfUnlock(crfId,on){
  if(!hasRole('Admin')) return toast('Only Admin can unlock a converted Job Order Record.');
  const {error}=await sb.from('crf').update({edit_unlocked:on}).eq('id',crfId);
  if(error) return toast('Could not update: '+error.message);
  await loadCrfs(); render(); toast(on?'Job Order Record unlocked — an allowed role can now fix it.':'Job Order Record re-locked.');
}
function renderReceivingHTML(){
  const awaiting=crfs.filter(c=>c.status!=='Converted');
  const rows=crfs.map(c=>{ const noCore=c.record_type==='NOCORE';
    return `<tr${noCore?' style="background:#fff7f6"':''}>
      <td>${esc(c.job_order_no||c.crf_no||'—')}</td>
      <td>${noCore?'<span class="badge b-gold" title="'+esc(c.no_core_reason||'')+'">NO CORE</span>':'<span class="badge b-green">CORE</span>'}</td>
      <td>${fmtDate(c.date_received)}</td><td>${esc(c.customer||'—')}</td>
      <td>${esc(c.core_description||'—')}</td><td>${esc(c.model||'—')}</td><td>${esc(c.serial_no||'—')}</td>
      <td>${c.status==='Converted'? colorBadge('Converted') : colorBadge('Awaiting WO')}</td>
      <td>${c.status==='Converted'? ('WO #'+esc(''+(c.work_order_id||''))) : (canCreateWO()?`<button class="btn sm" onclick="createWoFromCrf(${c.id})">Create WO</button>`:'<span class="muted">awaiting WA</span>')} <button class="btn sm ghost" onclick="exportCrf(${c.id})">Print</button>${canEditCrf(c)?` <button class="btn sm ghost" onclick="editCrfModal(${c.id})">Edit</button>`:''}${(hasRole('Admin')&&c.status==='Converted')?(c.edit_unlocked?` <button class="btn sm ghost" style="color:var(--danger)" onclick="toggleCrfUnlock(${c.id},false)">Lock</button>`:` <button class="btn sm ghost" onclick="toggleCrfUnlock(${c.id},true)">Unlock</button>`):''}${(c.status==='Converted'&&c.edit_unlocked)?' <span class="badge active">unlocked</span>':''}</td>
    </tr>`;}).join('');
  return `
  <div class="page-header"><div><h2 class="page">Repair Process</h2>
    <div class="sub">Receiving — every job starts with a <b>Job Order Record</b> (Gate 1), whether or not a core was received. The Workshop Assistant then creates the Work Order from it.</div></div>
    <div class="btn-row">
      ${canCreateCrf()?'<button class="btn" onclick="showNewCrfModal()">+ New Job Order</button>':''}
    </div></div>
  <div class="tabs" style="flex-wrap:wrap">${REPAIR_STAGES.map((st,i)=>`<button class="${st===state.repairStage?'active':''}" onclick="setRepairStageIdx(${i})">${esc(st)}</button>`).join('')}</div>
  <div class="card"><div class="card-title">Job Order Records (${awaiting.length} awaiting Work Order)</div>
    <div class="table-wrap"><table>
    <thead><tr><th>Job Order No.</th><th>Type</th><th>Date</th><th>Customer</th><th>Item / Job</th><th>Model</th><th>Serial</th><th>Status</th><th>Action</th></tr></thead>
    <tbody>${rows||'<tr><td colspan="9"><div class="empty">No Job Order Records yet. Click + New Job Order to start one.</div></td></tr>'}</tbody>
    </table></div></div>`;
}
const NO_CORE_REASONS=['Cylinder sale from stock','Internal reman for stock','Fabrication — no core','Customer core to follow','Other (state below)'];
function crToggleType(){
  const t=document.getElementById('crType')?.value;
  const no=(t==='NOCORE');
  const show=(id,on)=>{ const el=document.getElementById(id); if(el) el.style.display=on?'':'none'; };
  show('crCoreFields',!no); show('crNoCoreFields',no); show('crNoCoreBanner',no);
}
function showNewCrfModal(){
  const backdrop=document.createElement('div'); backdrop.className='modal-backdrop';
  backdrop.innerHTML=`<div class="modal wide"><h2>New Job Order Record</h2>
    <p class="sub">Gate 1 — every job starts here. The Job Order No. is issued automatically.</p>
    <div class="field"><label>Record type *</label>
      <select id="crType" onchange="crToggleType()">
        <option value="CORE">Core / material received</option>
        <option value="NOCORE">No core or material received (sale / internal / fabrication)</option>
      </select></div>
    <div id="crNoCoreBanner" style="display:none;background:#fdecea;border:1px solid #f5c2bd;color:#a3271b;font-weight:800;letter-spacing:.5px;padding:9px 12px;border-radius:6px;margin:8px 0;text-align:center">
      NO CORE OR MATERIAL RECEIVED
    </div>
    <div id="crNoCoreFields" style="display:none">
      <div class="grid grid-2">
        <div class="field"><label>Reason *</label><select id="crNoCoreReason">${NO_CORE_REASONS.map(r=>`<option>${esc(r)}</option>`).join('')}</select></div>
        <div class="field"><label>Details / notes</label><input id="crNoCoreNote" type="text" placeholder="e.g. PO 4512 — sale of 1 new cylinder"></div>
      </div>
    </div>
    <div class="grid grid-2">
      <div class="field"><label id="crDateLbl">Date received</label><input id="crDate" type="date" value="${todayISO()}"></div>
      <div class="field"><label>Customer</label><input id="crCustomer" list="custDatalist" type="text"></div>
      <div class="field"><label>Contact person / phone</label><input id="crContact" type="text"></div>
      <div class="field"><label id="crCoreLbl">Core description (type, size)</label><input id="crCore" type="text"></div>
      <div class="field"><label>Model</label><input id="crModel" type="text"></div>
      <div class="field"><label>OEM / Customer Serial (optional)</label><input id="crSerial" type="text"></div>
      <div class="field"><label>Quantity</label><input id="crQty" type="number" min="1" value="1"></div>
      <div class="field"><label>Logged by</label><input id="crRecv" type="text"></div>
    </div>
    <div id="crCoreFields">
      <div class="grid grid-2">
        <div class="field"><label>Time received</label><input id="crTime" type="time"></div>
        <div class="field"><label>Accessories / items received</label><input id="crAcc" type="text"></div>
        <div class="field"><label>Verified by (Warehouse Officer)</label><input id="crVer" type="text"></div>
        <div class="field"><label>Core tagged?</label><select id="crTagged"><option value="false">No</option><option value="true">Yes</option></select></div>
      </div>
      <div class="field"><label>Visible condition on arrival (damage, leaks, missing parts)</label><textarea id="crCond" rows="2"></textarea></div>
      <div class="field"><label>Photos (select one or more)</label><input id="crPhotos" type="file" accept="image/*" multiple></div>
    </div>
    ${customersDatalist()}
    <div class="btn-row"><button class="btn" id="crSave">Save Job Order</button><button class="btn ghost" id="crCancel">Cancel</button></div>
  </div>`;
  document.body.appendChild(backdrop);
  backdrop.querySelector('#crCancel').onclick=()=>backdrop.remove();
  backdrop.querySelector('#crSave').onclick=async ()=>{ await submitNewCrf(backdrop); };
}
async function submitNewCrf(backdrop){
  const q=id=>backdrop.querySelector('#'+id);
  const record_type=q('crType').value;
  const noCore=(record_type==='NOCORE');
  if(!q('crCore').value.trim()) return toast(noCore?'Describe what the job is for.':'Enter the core description.');
  const job_order_no=await nextJobOrderNo();
  if(!job_order_no) return;
  let no_core_reason=null;
  if(noCore){
    const r=q('crNoCoreReason').value, n=q('crNoCoreNote').value.trim();
    no_core_reason = n? (r+' — '+n) : r;
  }
  const payload={ crf_no:job_order_no, job_order_no, record_type, no_core_reason,
    date_received: q('crDate').value,
    time_received: noCore?null:q('crTime').value,
    customer: q('crCustomer').value.trim(),
    contact: q('crContact').value.trim(),
    core_description: q('crCore').value.trim(),
    model: q('crModel').value.trim(),
    serial_no: q('crSerial').value.trim(),
    quantity: parseInt(q('crQty').value)||1,
    accessories: noCore?null:q('crAcc').value.trim(),
    received_by: q('crRecv').value.trim(),
    verified_by: noCore?null:q('crVer').value.trim(),
    core_tagged: noCore?false:(q('crTagged').value==='true'),
    condition_on_arrival: noCore?'NO CORE OR MATERIAL RECEIVED':q('crCond').value.trim(),
    status:'AwaitingWO', created_by: authUser.email };
  const {data,error}=await sb.from('crf').insert(payload).select().single();
  if(error){ toast('Could not save Job Order: '+error.message); return; }
  if(!noCore){ const files=q('crPhotos').files; if(files && files.length) await uploadCrfPhotos(data.id, files); }
  backdrop.remove(); await loadCrfs(); render(); toast('Job Order '+job_order_no+' saved.');
}
function editCrfModal(crfId){
  const c=crfs.find(x=>x.id===crfId); if(!c) return toast('Job Order Record not found.');
  if(!canEditCrf(c)) return toast(c.status==='Converted' ? 'This Job Order Record is converted to a WO — ask an Admin to Unlock it first.' : 'You do not have permission to edit this Job Order Record.');
  const backdrop=document.createElement('div'); backdrop.className='modal-backdrop';
  const yn=v=>v?'true':'false';
  backdrop.innerHTML=`<div class="modal wide"><h2>Edit Job Order Record — ${esc(c.crf_no||'')}</h2>
    <p class="sub">${c.status==='Converted'?'Converted to WO — editing here fixes the Job Order Record/printout only. Correct the Work Order fields separately if needed.':'Correcting the received-core record.'}</p>
    <div class="grid grid-2">
      <div class="field"><label>Date received</label><input id="crDate" type="date" value="${esc(c.date_received||'')}"></div>
      <div class="field"><label>Time received</label><input id="crTime" type="time" value="${esc(c.time_received||'')}"></div>
      <div class="field"><label>Customer</label><input id="crCustomer" list="custDatalist" type="text" value="${esc(c.customer||'')}"></div>
      <div class="field"><label>Contact person / phone</label><input id="crContact" type="text" value="${esc(c.contact||'')}"></div>
      <div class="field"><label>Core description (type, size)</label><input id="crCore" type="text" value="${esc(c.core_description||'')}"></div>
      <div class="field"><label>Model</label><input id="crModel" type="text" value="${esc(c.model||'')}"></div>
      <div class="field"><label>OEM / Customer Serial (optional)</label><input id="crSerial" type="text" value="${esc(c.serial_no||'')}"></div>
      <div class="field"><label>Quantity</label><input id="crQty" type="number" min="1" value="${esc(''+(c.quantity||1))}"></div>
      <div class="field"><label>Accessories / items received</label><input id="crAcc" type="text" value="${esc(c.accessories||'')}"></div>
      <div class="field"><label>Received by</label><input id="crRecv" type="text" value="${esc(c.received_by||'')}"></div>
      <div class="field"><label>Verified by (Warehouse Officer)</label><input id="crVer" type="text" value="${esc(c.verified_by||'')}"></div>
      <div class="field"><label>Core tagged?</label><select id="crTagged"><option value="false" ${yn(c.core_tagged)==='false'?'selected':''}>No</option><option value="true" ${yn(c.core_tagged)==='true'?'selected':''}>Yes</option></select></div>
    </div>
    <div class="field"><label>Visible condition on arrival (damage, leaks, missing parts)</label><textarea id="crCond" rows="2">${esc(c.condition_on_arrival||'')}</textarea></div>
    <div class="field"><label>Add more photos (optional)</label><input id="crPhotos" type="file" accept="image/*" multiple></div>
    ${customersDatalist()}
    <div class="btn-row"><button class="btn" id="crSave">Save changes</button><button class="btn ghost" id="crCancel">Cancel</button></div>
  </div>`;
  document.body.appendChild(backdrop);
  backdrop.querySelector('#crCancel').onclick=()=>backdrop.remove();
  backdrop.querySelector('#crSave').onclick=async ()=>{ await submitEditCrf(backdrop, crfId); };
}
async function submitEditCrf(backdrop, crfId){
  const c=crfs.find(x=>x.id===crfId); if(!c) return toast('Job Order Record not found.');
  if(!canEditCrf(c)) return toast('Not permitted to edit this Job Order Record.');
  const patch={
    date_received: backdrop.querySelector('#crDate').value,
    time_received: backdrop.querySelector('#crTime').value||null,
    customer: backdrop.querySelector('#crCustomer').value.trim(),
    contact: backdrop.querySelector('#crContact').value.trim(),
    core_description: backdrop.querySelector('#crCore').value.trim(),
    model: backdrop.querySelector('#crModel').value.trim(),
    serial_no: backdrop.querySelector('#crSerial').value.trim(),
    quantity: parseInt(backdrop.querySelector('#crQty').value)||1,
    accessories: backdrop.querySelector('#crAcc').value.trim(),
    received_by: backdrop.querySelector('#crRecv').value.trim(),
    verified_by: backdrop.querySelector('#crVer').value.trim(),
    core_tagged: backdrop.querySelector('#crTagged').value==='true',
    condition_on_arrival: backdrop.querySelector('#crCond').value.trim() };
  const {error}=await sb.from('crf').update(patch).eq('id', crfId);
  if(error){ toast('Could not save: '+error.message); return; }
  const files=backdrop.querySelector('#crPhotos').files;
  if(files && files.length) await uploadCrfPhotos(crfId, files);
  backdrop.remove(); await loadCrfs(); render(); toast('Job Order Record '+(c.crf_no||'')+' updated.');
}
async function uploadCrfPhotos(crfId, files){
  for(const file of files){ try{
    const storage_path=await uploadFile(file, 'crf/'+crfId);
    if(!storage_path) continue;
    await sb.from('crf_photos').insert({crf_id:crfId, file_name:file.name, storage_path, uploaded_by:authUser.email});
  }catch(e){ toast('Photo failed: '+e.message); } }
}
async function copyCrfPhotosToWo(crfId, woId){
  const {data}=await sb.from('crf_photos').select('*').eq('crf_id', crfId);
  for(const ph of (data||[])){ await sb.from('documents').insert({work_order_id:woId, label:'Job Order Record Photo — '+(ph.file_name||''), file_name:ph.file_name, storage_path:ph.storage_path||null, data_url:ph.storage_path?null:ph.data_url, uploaded_by:ph.uploaded_by||authUser.email, status:'active'}); }
}
function createWoFromCrf(crfId){
  const c=crfs.find(x=>x.id===crfId); if(!c) return toast('Job Order Record not found.');
  showNewWoModal({ crf_id:c.id, crf_no:c.job_order_no||c.crf_no, customer:c.customer, description:c.core_description,
    model:c.model, serial_no:c.serial_no, contact:c.contact, date_received:c.date_received, quantity:c.quantity,
    record_type:c.record_type||'CORE', no_core_reason:c.no_core_reason||null, wo_type:'STANDARD' });
}

/* ===================== Customers + WO edit ===================== */
async function loadCustomers(){ const {data}=await sb.from('customers').select('*').order('name'); customers = data||[]; }
async function loadSuppliers(){ const {data}=await sb.from('suppliers').select('*').order('name'); suppliers = data||[]; }
function customersDatalist(){ return `<datalist id="custDatalist">${customers.map(c=>`<option value="${esc(c.name)}">`).join('')}</datalist>`; }
async function submitAddCustomer(){
  if(!canManageCustomers()) return toast('Not permitted to add customers.');
  const name=document.getElementById('newCustName').value.trim(); if(!name) return toast('Enter a customer name.');
  const {error}=await sb.from('customers').insert({ name,
    contact_person:document.getElementById('newCustContact').value.trim(),
    phone:document.getElementById('newCustPhone').value.trim(),
    email:document.getElementById('newCustEmail').value.trim() });
  if(error) return toast('Could not add: '+error.message);
  await loadCustomers(); render();
}
async function updateCustomerFieldDb(id, field, value){ if(!canManageCustomers()) return toast('Not permitted.'); const patch={}; patch[field]=value; await sb.from('customers').update(patch).eq('id', id); await loadCustomers(); }
async function removeCustomerDb(id){ if(!canManageCustomers()) return toast('Not permitted.'); await sb.from('customers').delete().eq('id', id); await loadCustomers(); render(); }
async function downloadCustomerTemplate(){
  const wb=new ExcelJS.Workbook(); const ws=wb.addWorksheet('Customers');
  styleHeaderRow(ws.addRow(['Name','Account No','Contact Person','Phone','Email','TIN','Payment Terms','Address','Notes']));
  ws.addRow(['BHP','CUST-001','John Doe','+675 7000 0000','john@bhp.com','TIN123','30 days','Port Moresby','']);
  ws.addRow(['Ok Tedi Mining','CUST-002','Jane Smith','+675 7111 1111','jane@oktedi.com','TIN456','30 days','Tabubil, Western Province','']);
  setColumnWidths(ws,20); borderAllUsed(ws);
  await downloadWorkbook(wb, 'Customer_Upload_Template.xlsx');
}
async function importCustomers(inputEl){
  if(!canManageCustomers()) return toast('Not permitted to import customers.');
  const f=inputEl && inputEl.files && inputEl.files[0]; if(!f) return;
  toast('Reading file...');
  try{
    let rows=[]; const nm=(f.name||'').toLowerCase();
    if(nm.endsWith('.csv')){ const text=await f.text(); rows=text.split(/\r?\n/).filter(l=>l.trim()).map(l=>l.split(',').map(c=>c.replace(/^"|"$/g,'').trim())); }
    else { const buf=await f.arrayBuffer(); const wb=new ExcelJS.Workbook(); await wb.xlsx.load(buf); const ws=wb.worksheets[0]; if(!ws){ toast('No sheet found.'); return; } ws.eachRow(r=>{ rows.push(r.values.slice(1).map(c=>(c&&c.text!=null)?c.text:(c!=null?c:''))); }); }
    if(!rows.length){ toast('File is empty.'); return; }
    let hi=rows.findIndex(r=>r.map(c=>String(c||'').toLowerCase()).some(c=>c.includes('name')));
    if(hi<0) hi=0;
    const header=rows[hi].map(c=>String(c||'').toLowerCase().trim());
    const find=(...keys)=>{ for(const k of keys){ const idx=header.findIndex(h=>h.includes(k)); if(idx>=0) return idx; } return -1; };
    const ci={ name:find('name'), account:find('account','customer no','code'), contact:find('contact'), phone:find('phone','mobile','tel'), email:find('email','e-mail'), tin:find('tin','tax'), terms:find('payment','terms'), address:find('address'), notes:find('notes','remark') };
    if(ci.name<0){ toast('Could not find a Name column. Use the template.'); return; }
    let ins=0,upd=0;
    for(let i=hi+1;i<rows.length;i++){ const r=rows[i]||[]; const name=String(r[ci.name]||'').trim(); if(!name) continue;
      const g=k=> ci[k]>=0?String(r[ci[k]]||'').trim():'';
      const rec={ name, account_no:g('account'), contact_person:g('contact'), phone:g('phone'), email:g('email'), tin:g('tin'), payment_terms:g('terms'), address:g('address'), notes:g('notes') };
      const ex=customers.find(x=>String(x.name||'').toLowerCase()===name.toLowerCase());
      if(ex){ const upd_={}; ['account_no','contact_person','phone','email','tin','payment_terms','address','notes'].forEach(k=>{ if(rec[k]) upd_[k]=rec[k]; }); await sb.from('customers').update(upd_).eq('id',ex.id); upd++; }
      else { await sb.from('customers').insert(rec); ins++; }
    }
    await loadCustomers(); render();
    toast('Import done — '+ins+' added, '+upd+' updated.');
  }catch(e){ toast('Import failed: '+e.message); }
  if(inputEl) inputEl.value='';
}
/* ---- Suppliers: template / import / export ---- */
async function downloadSupplierTemplate(){
  const wb=new ExcelJS.Workbook(); const ws=wb.addWorksheet('Suppliers');
  styleHeaderRow(ws.addRow(['Name','Contact Person','Phone','Email','Address']));
  ws.addRow(['Hydraulic Supplies Ltd','Peter Kila','+675 7200 0000','sales@hydsupplies.com.pg','Lae, Morobe Province']);
  ws.addRow(['Seal & Gasket PNG','Mary Aire','+675 7300 0000','orders@sealgasket.pg','Port Moresby, NCD']);
  ws.addRow(['','(add your suppliers below — Name is the match key)','','','']);
  setColumnWidths(ws,24); borderAllUsed(ws);
  await downloadWorkbook(wb, 'Supplier_Upload_Template.xlsx');
}
async function exportSuppliersToExcel(){
  const wb=new ExcelJS.Workbook(); const ws=wb.addWorksheet('Suppliers');
  ws.addRow([settings.company_name||'Akaliko PNG Limited']).font={bold:true,size:14};
  ws.addRow(['Supplier List — as of', new Date().toLocaleString()]);
  ws.addRow([]);
  styleHeaderRow(ws.addRow(['Name','Contact Person','Phone','Email','Address']));
  suppliers.forEach(s=>ws.addRow([s.name,s.contact_person||'',s.phone||'',s.email||'',s.address||'']));
  setColumnWidths(ws,24); borderAllUsed(ws);
  await downloadWorkbook(wb, 'Suppliers.xlsx');
}
async function exportCustomersToExcel(){
  const wb=new ExcelJS.Workbook(); const ws=wb.addWorksheet('Customers');
  ws.addRow([settings.company_name||'Akaliko PNG Limited']).font={bold:true,size:14};
  ws.addRow(['Customer List — as of', new Date().toLocaleString()]);
  ws.addRow([]);
  styleHeaderRow(ws.addRow(['Name','Account No','Contact Person','Phone','Email','TIN','Payment Terms','Address','Notes']));
  customers.forEach(c=>ws.addRow([c.name,c.account_no||'',c.contact_person||'',c.phone||'',c.email||'',c.tin||'',c.payment_terms||'',c.address||'',c.notes||'']));
  setColumnWidths(ws,20); borderAllUsed(ws);
  await downloadWorkbook(wb, 'Customers.xlsx');
}
async function importSuppliers(inputEl){
  if(!canManageSuppliers()) return toast('Not permitted to import suppliers.');
  const f=inputEl && inputEl.files && inputEl.files[0]; if(!f) return;
  toast('Reading file...');
  try{
    let rows=[]; const nm=(f.name||'').toLowerCase();
    if(nm.endsWith('.csv')){ const text=await f.text(); rows=text.split(/\r?\n/).filter(l=>l.trim()).map(l=>l.split(',').map(c=>c.replace(/^"|"$/g,'').trim())); }
    else { const buf=await f.arrayBuffer(); const wb=new ExcelJS.Workbook(); await wb.xlsx.load(buf); const ws=wb.worksheets[0]; if(!ws){ toast('No sheet found.'); return; } ws.eachRow(r=>{ rows.push(r.values.slice(1).map(c=>(c&&c.text!=null)?c.text:(c!=null?c:''))); }); }
    if(!rows.length){ toast('File is empty.'); return; }
    let hi=rows.findIndex(r=>r.map(c=>String(c||'').toLowerCase()).some(c=>c.includes('name')));
    if(hi<0) hi=0;
    const header=rows[hi].map(c=>String(c||'').toLowerCase().trim());
    const find=(...keys)=>{ for(const k of keys){ const idx=header.findIndex(h=>h.includes(k)); if(idx>=0) return idx; } return -1; };
    const ci={ name:find('name'), contact:find('contact'), phone:find('phone','mobile','tel'), email:find('email','e-mail'), address:find('address') };
    if(ci.name<0){ toast('Could not find a Name column. Use the template.'); return; }
    let ins=0,upd=0;
    for(let i=hi+1;i<rows.length;i++){ const r=rows[i]||[]; const name=String(r[ci.name]||'').trim(); if(!name) continue;
      if(name.startsWith('(')) continue;   // skip the template hint row
      const g=k=> ci[k]>=0?String(r[ci[k]]||'').trim():'';
      const rec={ name, contact_person:g('contact'), phone:g('phone'), email:g('email'), address:g('address') };
      const ex=suppliers.find(x=>String(x.name||'').toLowerCase()===name.toLowerCase());
      if(ex){ const u={}; ['contact_person','phone','email','address'].forEach(k=>{ if(rec[k]) u[k]=rec[k]; }); u.updated_at=nowISO();
        const {error}=await sb.from('suppliers').update(u).eq('id',ex.id); if(!error) upd++; }
      else { const {error}=await sb.from('suppliers').insert(rec); if(!error) ins++; }
    }
    await loadSuppliers(); render();
    toast('Import done — '+ins+' added, '+upd+' updated.');
  }catch(e){ toast('Import failed: '+e.message); }
  if(inputEl) inputEl.value='';
}

/* Flat-Rate Register removed (2026-07-21): Part 3 fees are typed directly
   (description + amount). The flat_rates table stays in the DB untouched. */
async function updateProfileFieldDb(id, field, value){
  if(!canManageSettings()) return toast('Admin only.');
  const patch={}; patch[field] = (field==='is_active')? !!value : value;
  const {error}=await sb.from('profiles').update(patch).eq('id', id);
  if(error) return toast('Could not update user: '+error.message);
  await loadProfiles(); render();
}
async function saveRepairPerm(area, role, on){
  if(!canManageSettings()) return toast('Admin only.');
  const cur=repairPerms(); let arr=Array.isArray(cur[area])?cur[area].slice():[];
  if(on){ if(!arr.includes(role)) arr.push(role); } else { arr=arr.filter(r=>r!==role); }
  cur[area]=arr;
  await saveSetting('repair_permissions', JSON.stringify(cur));
  render();
}
async function toggleUserRole(id, role, on){
  if(!canManageSettings()) return toast('Admin only.');
  const u=profiles.find(x=>x.id===id); if(!u) return;
  let rs=(Array.isArray(u.roles)&&u.roles.length)? u.roles.slice() : (u.role?[u.role]:[]);
  if(on){ if(!rs.includes(role)) rs.push(role); } else { rs=rs.filter(x=>x!==role); }
  const {error}=await sb.from('profiles').update({roles:rs, role:rs[0]||null}).eq('id', id);
  if(error) return toast('Could not update roles: '+error.message);
  await loadProfiles(); render();
}
async function updateWoDb(id, patch){ patch.updated_at=nowISO(); const {error}=await sb.from('work_orders').update(patch).eq('id', id); if(error){ toast('Could not save: '+error.message); return; } await loadWorkOrders(); if(currentWO && currentWO.wo && currentWO.wo.id===id) await loadWoBundle(id); render(); }
function showEditWoModal(id){
  const wo = (currentWO && currentWO.wo && currentWO.wo.id===id) ? currentWO.wo : workOrders.find(w=>w.id===id);
  if(!wo) return toast('Work order not found.');
  const val=f=> wo[f]!=null ? String(wo[f]).replace(/"/g,'&quot;') : '';
  const backdrop=document.createElement('div'); backdrop.className='modal-backdrop';
  backdrop.innerHTML=`<div class="modal wide"><h2>Edit Work Order ${esc(wo.wo_number)}</h2>
    <div class="grid grid-2">
      <div class="field"><label>Description</label><input id="ewDesc" value="${val('description')}"></div>
      <div class="field"><label>Customer</label><input id="ewCustomer" list="custDatalist" value="${val('customer')}"></div>
      <div class="field"><label>Unit</label><input id="ewUnit" value="${val('unit')}"></div>
      <div class="field"><label>Component</label><input id="ewComponent" value="${val('component')}"></div>
      <div class="field"><label>Part number</label><input id="ewPartNo" value="${val('part_number')}"></div>
      <div class="field"><label>Material no.</label><input id="ewMatNo" value="${val('material_no')}"></div>
      <div class="field"><label>RFQ #</label><input id="ewRfq" value="${val('rfq_no')}"></div>
      <div class="field"><label>OEM / Customer Serial</label><input id="ewSerial" value="${val('serial_no')}"></div>
      <div class="field"><label>Model</label><input id="ewModel" value="${val('model')}"></div>
      <div class="field"><label>Contact</label><input id="ewContact" value="${val('contact')}"></div>
      <div class="field"><label>Quantity</label><input id="ewQty" type="number" min="1" value="${wo.quantity||1}"></div>
      <div class="field"><label>Date received</label><input id="ewDateRecv" type="date" value="${val('date_received')}"></div>
    </div>
    <div class="field"><label>Scope of repair</label><textarea id="ewScope" rows="2">${esc(wo.scope_of_repair||'')}</textarea></div>
    ${customersDatalist()}
    <div class="btn-row"><button class="btn" id="ewSave">Save changes</button><button class="btn ghost" id="ewCancel">Cancel</button></div>
  </div>`;
  document.body.appendChild(backdrop);
  const g=id2=>backdrop.querySelector('#'+id2).value.trim();
  backdrop.querySelector('#ewCancel').onclick=()=>backdrop.remove();
  backdrop.querySelector('#ewSave').onclick=async()=>{
    const patch={ description:g('ewDesc'), customer:g('ewCustomer'), unit:g('ewUnit'), component:g('ewComponent'),
      part_number:g('ewPartNo'), material_no:g('ewMatNo'), rfq_no:g('ewRfq'), serial_no:g('ewSerial'),
      model:g('ewModel'), contact:g('ewContact'), quantity:parseInt(g('ewQty'))||1,
      date_received:g('ewDateRecv'), scope_of_repair:g('ewScope') };
    if(rrsc.ready && rrscNorm(patch.serial_no)!==(wo.product_sn||null)) patch.product_sn=rrscNorm(patch.serial_no);
    await updateWoDb(id, patch); backdrop.remove(); toast('Work Order updated.');
  };
}

function setSettingsTab(t){ state.settingsTab=t; render(); }

/* ===================== DAT - Disassembly (Incoming Cylinder Checklist) ===================== */
const DAT_COMPONENTS=['Rod','Barrel','Gland','Piston','Front Cap','End Cap','Retainer','Middle Tube','Rod Eye','Barrel Eye','Bushing/Bearing BE','Bushing/Bearing RE','Cushion Sleeve','Retainer/Clevis Bolt','Tie Bar','Gland Bolt','Washer','Piston Nut','Valve','Air Vent','Snap Ring','Pin Wiper','Seal Kit'];
// Just an autocomplete list for the Component field — the printed form (2026-07-28
// revision) has 42 genuinely blank component rows, so on-screen order = printed
// order and any wording is fine. See exportDatTemplate.
async function loadDats(){ const {data}=await sb.from('dat_disassembly').select('*'); dats = data||[]; }
function renderDisassemblyHTML(){
  const active=workOrders.filter(w=>w.wo_status==='IN PROGRESS' && stageApplies(w,'Disassembly'));
  const rows=active.map(w=>{ const d=dats.find(x=>x.work_order_id===w.id);
    const st=d? (d.status==='Complete'?colorBadge('Complete'):colorBadge('Draft')) : colorBadge('Not started');
    return `<tr>
      <td><button class="link" onclick="openWo(${w.id})">${esc(w.wo_number)}</button></td>
      <td>${esc(w.customer||'—')}</td><td>${esc(w.component||'—')}</td>
      <td>${fmtDate(w.date_disassembly)}</td><td>${st}</td>
      <td><button class="btn sm" onclick="showDatModal(${w.id})">DAT Checklist</button></td></tr>`;}).join('');
  return `
  <div class="page-header"><div><h2 class="page">Repair Process</h2>
    <div class="sub">Disassembly — DAT Incoming Cylinder Checklist (Doc DAT-DSY-001). Completing it stamps Date of Disassembly.</div></div></div>
  <div class="tabs" style="flex-wrap:wrap">${REPAIR_STAGES.map((st,i)=>`<button class="${st===state.repairStage?'active':''}" onclick="setRepairStageIdx(${i})">${esc(st)}</button>`).join('')}</div>
  <div class="card"><div class="card-title">Work orders in disassembly (${active.length})</div>
    <div class="table-wrap"><table>
    <thead><tr><th>WO #</th><th>Customer</th><th>Component</th><th>Date Disassembly</th><th>DAT</th><th>Action</th></tr></thead>
    <tbody>${rows||'<tr><td colspan="6"><div class="empty">No active work orders.</div></td></tr>'}</tbody>
    </table></div></div>`;
}
async function ensureDat(woId){
  let {data:hdr}=await sb.from('dat_disassembly').select('*').eq('work_order_id',woId).maybeSingle();
  if(!hdr){
    const ins=await sb.from('dat_disassembly').insert({work_order_id:woId, status:'Draft'}).select().single();
    if(ins.error){ toast('Could not open DAT: '+ins.error.message); return null; }
    hdr=ins.data;
    // Free-form: nothing is pre-loaded. Add exactly the components on this
    // cylinder, in any order — the 2026-07-28 DAT-DSY-001 letterhead (FORMS/DAT
    // FORM.xlsx) has 42 genuinely blank component rows, so Export (exportDatTemplate)
    // just places each on-screen line onto the next blank row, in order.
  }
  const {data:lines}=await sb.from('dat_disassembly_lines').select('*').eq('dat_id',hdr.id).order('sort_order');
  return {hdr, lines:lines||[]};
}
async function showDatModal(woId){
  const wo=workOrders.find(w=>w.id===woId); if(!wo) return;
  const res=await ensureDat(woId); if(!res) return; const {hdr,lines}=res;
  const backdrop=document.createElement('div'); backdrop.className='modal-backdrop';
  const lineRows=lines.map(l=>datLineRowHtml(l)).join('');
  backdrop.innerHTML=`<div class="modal wide" style="max-width:920px">
    <h2>DAT — Incoming Cylinder Checklist</h2>
    <p class="sub">${esc(wo.wo_number)} &middot; ${esc(wo.customer||'')} &middot; ${esc(wo.component||'')} &middot; ${esc(wo.model||'')} &nbsp; (Doc DAT-DSY-001)</p>
    <div class="grid grid-2">
      <div class="field"><label>No. of Hours *</label><input id="datHours" type="number" value="${hdr.no_of_hours!=null?hdr.no_of_hours:''}" onchange="updateDatHeader(${hdr.id},'no_of_hours',this.value)"></div>
      <div class="field"><label>Revision</label><input value="${esc(hdr.revision||'')}" onchange="updateDatHeader(${hdr.id},'revision',this.value)"></div>
    </div>
    <div class="table-wrap" style="max-height:340px;overflow:auto"><table>
      <thead><tr><th>Component</th><th>Part No.</th><th>Avail.</th><th>Qty Avail.</th><th>Qty Missing</th><th>Condition</th><th></th></tr></thead>
      <tbody id="datLinesBody">${lineRows}</tbody></table></div>
    <div style="margin-top:6px"><button class="btn sm ghost" onclick="addDatLine(${hdr.id})">+ Add component</button> <span class="small-text">Nothing is pre-loaded — add exactly the components on this cylinder, in any order (up to 42). Export prints exactly this list, on its own blank row. (Standard names are offered as you type, just for convenience.)</span></div>
    <datalist id="datCompList">${DAT_COMPONENTS.map(c=>`<option value="${esc(c)}"></option>`).join('')}</datalist>
    <div class="field"><label>Additional comments</label><textarea rows="2" onchange="updateDatHeader(${hdr.id},'additional_comments',this.value)">${esc(hdr.additional_comments||'')}</textarea></div>
    <div class="grid grid-2">
      <div class="field"><label>Prepared By (DAT Operator)</label><input value="${esc(hdr.prepared_by||'')}" onchange="updateDatHeader(${hdr.id},'prepared_by',this.value)"></div>
      <div class="field"><label>Sighted By (DAT Supervisor)</label><input value="${esc(hdr.sighted_by||'')}" onchange="updateDatHeader(${hdr.id},'sighted_by',this.value)"></div>
    </div>
    <div class="field"><label>Photos (select one or more)</label><input id="datPhotos" type="file" accept="image/*" multiple></div>
    <div class="btn-row" style="align-items:center">
      <button class="btn ghost" id="datSaveBtn">Save</button>
      <button class="btn" id="datComplete">Mark Complete (stamp Disassembly)</button>
      <button class="btn ghost" id="datExport">Export DAT (formatted)</button>
      <button class="btn ghost" id="datClose">Close</button>
      <span id="datSaveStatus" class="small-text" style="margin-left:auto;color:#1a7f37;font-weight:600"></span>
    </div></div>`;
  document.body.appendChild(backdrop);
  backdrop.querySelector('#datClose').onclick=()=>backdrop.remove();
  backdrop.querySelector('#datExport').onclick=()=>exportDatTemplate(woId);
  backdrop.querySelector('#datSaveBtn').onclick=()=>{ if(document.activeElement&&document.activeElement.blur) document.activeElement.blur(); setTimeout(()=>{ toast('All changes saved.'); _datSavedFlash(); },200); };
  backdrop.querySelector('#datComplete').onclick=async()=>{
    const _h=parseFloat((backdrop.querySelector('#datHours')||{}).value);
    if(!_h || _h<=0){ toast('Enter No. of Hours before marking complete.'); return; }
    const files=backdrop.querySelector('#datPhotos').files;
    if(files && files.length) await uploadWoDocs(woId, files, 'DAT Disassembly Photo');
    await completeDat(woId, hdr.id);
    backdrop.remove();
  };
}
function _datSavedFlash(){ const el=document.getElementById('datSaveStatus'); if(!el) return; el.textContent='Saved ✓ '+new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}); clearTimeout(el._t); el._t=setTimeout(()=>{ el.textContent=''; },4000); }
async function updateDatHeader(id, field, value){ if(!canEditDat()) return toast('You do not have permission to edit the DAT.'); let v=value; if(field==='no_of_hours') v=(value===''?null:Number(value)); const patch={}; patch[field]=v; patch.updated_at=nowISO(); const {error}=await sb.from('dat_disassembly').update(patch).eq('id',id); if(error) return toast('Could not save: '+error.message); _datSavedFlash(); }
async function updateDatLine(id, field, value){ if(!canEditDat()) return toast('You do not have permission to edit the DAT.'); let v=value; if(field==='qty_available'||field==='qty_missing') v=(value===''?null:Number(value)); const patch={}; patch[field]=v; const {error}=await sb.from('dat_disassembly_lines').update(patch).eq('id',id); if(error) return toast('Could not save: '+error.message); _datSavedFlash(); }
function datLineRowHtml(l){ return `<tr id="datLine-${l.id}">
    <td><input style="width:150px" list="datCompList" value="${esc(l.component||'')}" onchange="updateDatLine(${l.id},'component',this.value)"></td>
    <td><input style="width:90px" value="${esc(l.part_no||'')}" onchange="updateDatLine(${l.id},'part_no',this.value)"></td>
    <td><select onchange="updateDatLine(${l.id},'availability',this.value)"><option value="">-</option><option ${l.availability==='Yes'?'selected':''}>Yes</option><option ${l.availability==='No'?'selected':''}>No</option></select></td>
    <td><input type="number" min="0" style="width:70px;text-align:center" value="${l.qty_available!=null?l.qty_available:''}" onchange="updateDatLine(${l.id},'qty_available',this.value)"></td>
    <td><input type="number" min="0" style="width:70px;text-align:center" value="${l.qty_missing!=null?l.qty_missing:''}" onchange="updateDatLine(${l.id},'qty_missing',this.value)"></td>
    <td><input style="width:150px" value="${esc(l.condition||'')}" onchange="updateDatLine(${l.id},'condition',this.value)"></td>
    <td><button class="link" style="color:var(--danger)" onclick="deleteDatLine(${l.id})">✕</button></td>
  </tr>`; }
async function addDatLine(datId){ if(!canEditDat()) return toast('You do not have permission to edit the DAT.');
  const {data:rows}=await sb.from('dat_disassembly_lines').select('sort_order').eq('dat_id',datId).order('sort_order',{ascending:false}).limit(1);
  const nextSort=(rows&&rows[0]?rows[0].sort_order:0)+1;
  const {data:nl,error}=await sb.from('dat_disassembly_lines').insert({dat_id:datId, sort_order:nextSort, component:''}).select().single();
  if(error||!nl) return toast('Could not add: '+(error?error.message:''));
  const tb=document.getElementById('datLinesBody'); if(tb) tb.insertAdjacentHTML('beforeend', datLineRowHtml(nl));
  _datSavedFlash();
}
async function deleteDatLine(id){ if(!canEditDat()) return toast('You do not have permission to edit the DAT.');
  const ok=await confirmModal('Remove this component line from the DAT?'); if(!ok) return;
  const {error}=await sb.from('dat_disassembly_lines').delete().eq('id',id);
  if(error) return toast('Could not remove: '+error.message);
  const tr=document.getElementById('datLine-'+id); if(tr) tr.remove();
  _datSavedFlash();
}
async function completeDat(woId, datId){ if(!canEditDat()) return toast('You do not have permission to complete the DAT.');
  await sb.from('dat_disassembly').update({status:'Complete', updated_at:nowISO()}).eq('id',datId);
  await sb.from('work_orders').update({date_disassembly:todayISO(), updated_at:nowISO()}).eq('id',woId);
  await setStage(woId,'Disassembly',{status:'Done', date_out:todayISO()});
  await loadWorkOrders(); await loadDats(); render(); toast('DAT disassembly completed — Date of Disassembly stamped.');
}
async function uploadWoDocs(woId, files, label){
  for(const file of files){ try{
    const storage_path=await uploadFile(file, 'wo/'+woId);
    if(!storage_path) continue;
    await sb.from('documents').insert({work_order_id:woId, label:label+' — '+file.name, file_name:file.name, storage_path, uploaded_by:authUser.email, status:'active'});
  }catch(e){ toast('Photo failed: '+e.message); } }
}

/* ---- Job card: attach/label documents (Chroming, Honing, Polishing, Machining, Line Boring) ----
   Reuses the same 'documents' table + 'wo-files' bucket as the Documents tab.
   The stage is encoded as a "Stage: label" prefix so each stage's card only
   shows its own attachments, without needing a new DB column. */
const JC_DOC_STAGES=['Chroming','Honing','Polishing','Machining','Line Boring'];
async function _jcDocsFetch(woId, stage){
  const {data,error}=await sb.from('documents').select('id,label,file_name,uploaded_by,uploaded_at,status')
    .eq('work_order_id',woId).eq('status','active').ilike('label', stage+': %').order('uploaded_at',{ascending:false});
  if(error) return [];
  return data||[];
}
function _jcDocsRowsHtml(docs, stage){
  if(!docs.length) return '<div class="empty">No documents attached for this stage yet.</div>';
  return docs.map(d=>`<div class="doc-row">
    <div><strong>${esc(d.label.slice(stage.length+2))}</strong> <span class="small-text">(${esc(d.file_name)})</span>
      <div class="small-text">Uploaded by ${esc(d.uploaded_by)} on ${fmtDateTime(d.uploaded_at)}</div></div>
    <div class="btn-row"><button class="btn sm ghost" onclick="downloadDocument(${d.id})">View / Download</button></div>
  </div>`).join('');
}
async function jcRefreshDocs(){
  const {woId,stage}=window._jc||{}; if(!woId||!stage) return;
  const docs=await _jcDocsFetch(woId,stage);
  const el=document.getElementById('jcDocs'); if(el) el.innerHTML=_jcDocsRowsHtml(docs,stage);
}
async function jcAttachDoc(){
  const {woId,stage}=window._jc||{}; if(!woId||!stage) return;
  if(!canEditStage()) return toast('Your role cannot attach documents to this stage.');
  const labelEl=document.getElementById('jcDocLabel'), fileEl=document.getElementById('jcDocFile');
  const userLabel=(labelEl.value||'').trim();
  const files=fileEl.files;
  if(!files||!files.length) return toast('Choose a file.');
  toast('Uploading…');
  let okCount=0;
  for(const file of files){
    if(file.size > 25*1024*1024){ toast(file.name+' is larger than 25MB — please compress it first.'); continue; }
    try{
      const storage_path=await uploadFile(file,'wo/'+woId);
      if(!storage_path) continue;
      const label=stage+': '+(userLabel||file.name);
      const {error}=await sb.from('documents').insert({work_order_id:woId, label, file_name:file.name, storage_path, uploaded_by:authUser.email, status:'active'});
      if(error){ toast('Could not attach '+file.name+': '+error.message); continue; }
      okCount++;
    }catch(e){ toast('Upload failed: '+e.message); }
  }
  labelEl.value=''; fileEl.value='';
  await jcRefreshDocs();
  if(okCount) toast(okCount+' document(s) attached.');
}

async function exportDatToExcel(woId){
  const wo=workOrders.find(w=>w.id===woId);
  const res=await ensureDat(woId); if(!res) return; const {hdr,lines}=res;
  const wb=new ExcelJS.Workbook(); const ws=wb.addWorksheet('DAT Disassembly');
  ws.addRow([settings.company_name||'Akaliko PNG Limited']).font={bold:true,size:14};
  if(settings.company_address) ws.addRow([settings.company_address]);
  ws.addRow([]);
  const t=ws.addRow(['DISASSEMBLY, ASSEMBLY & TESTING (DAT) — INCOMING CYLINDER CHECKLIST']); t.font={bold:true,size:12};
  ws.addRow(['Document No:','DAT-DSY-001','','Revision:', hdr.revision||'']);
  ws.addRow([]);
  ws.addRow(['Work Order No.', wo?wo.wo_number:'', '', 'Make/Model', wo?(wo.model||''):'']);
  ws.addRow(['Component Name', wo?(wo.component||''):'', '', 'No. of Hours', hdr.no_of_hours!=null?hdr.no_of_hours:'']);
  ws.addRow(['Customer', wo?(wo.customer||''):'', '', 'Serial No', wo?(wo.serial_no||wo.wo_number):'']);
  ws.addRow([]);
  styleHeaderRow(ws.addRow(['Component','Part No.','Availability','Qty Available','Qty Missing','Condition']));
  lines.forEach(l=> ws.addRow([l.component, l.part_no||'', l.availability||'', l.qty_available!=null?l.qty_available:'', l.qty_missing!=null?l.qty_missing:'', l.condition||'']));
  ws.addRow([]);
  ws.addRow(['Additional Comments:', hdr.additional_comments||'']);
  ws.addRow([]);
  ws.addRow(['Prepared By (DAT Operator):', hdr.prepared_by||'', '', 'Sighted By (DAT Supervisor):', hdr.sighted_by||'']);
  setColumnWidths(ws,20); borderAllUsed(ws);
  await downloadWorkbook(wb, (wo?wo.wo_number:'DAT')+'_DAT_Disassembly.xlsx');
}

/* ===================== DAR (Damage Assessment Report) ===================== */
/* Summary seed: [main component, sub-component]. Sub-components are what the
   Excel printout captures; the main component groups them for findings and
   the component pages. A simple job just uses the rows as-is. */
const DAR_SUMMARY_COMPONENTS=[
  ['Rod','Rod'],['Rod','Rod eye'],['Rod','Bushing RE'],['Rod','Pin Wiper RE'],
  ['Barrel','Barrel RE'],['Barrel','Barrel BE'],['Barrel','Bushing BE'],['Barrel','Pin Wiper BE'],['Barrel','Air Vent'],
  ['Gland','Gland'],['Gland','Snap ring'],
  ['Piston','Piston'],['Piston','Piston Nut'],['Piston','Ball Steel'],['Piston','Grub screw'],
  ['Bolts','Socket bolt'],['Bolts','Cushion sleeve'],['Bolts','Seals'],
  ['General','Hydraulic oil']
];
const DAR_MAIN_COMPONENTS=['Rod','Barrel','Gland','Piston','Bolts','General'];
const DAR_DETAIL_COMPONENTS=['Rod','Barrel','Gland','Piston','Bolts'];
const DAR_MEAS={ 'Rod':['ROD OD (mm)','Chrome Length (mm)'], 'Barrel':['Bore ID (mm)','ID Length (mm)'], 'Gland':['Gland ID (mm)','ID Length (mm)'], 'Piston':['Piston OD (mm)',''], 'Bolts':['',''] };
/* Two-cell Standard Size (X / Y). Old single values load into X; the combined
   string is kept in .standard so the Excel export cell stays filled. */
function _stdCells(idp, o){ const sx=(o&&o.standard_x!=null)?o.standard_x:((o&&o.standard!=null)?o.standard:''); const sy=(o&&o.standard_y!=null)?o.standard_y:'';
  return `<div class="field"><label>Standard Size</label><div style="display:flex;gap:6px"><input id="${idp}X" class="meas-in" placeholder="X axis" value="${esc(sx)}"><input id="${idp}Y" class="meas-in" placeholder="Y axis" value="${esc(sy)}"></div></div>`; }
function _stdRead(bd, idp){ const x=bd.querySelector('#'+idp+'X').value.trim(), y=bd.querySelector('#'+idp+'Y').value.trim(); return {standard_x:x||null, standard_y:y||null, standard:[x,y].filter(Boolean).join(' / ')||null}; }
/* Per-DAR extra measurement rows for the engineered Rod/Barrel forms.
   The printed form has no spare cells, so these print inside the Inspection text. */
function _exMeasRow(m){ m=m||{}; return `<tr><td><input class="exm-t" style="width:150px" value="${esc(m.t||'')}" placeholder="Measurement"></td><td><input class="exm-x" type="number" style="width:80px" value="${m.x!=null?m.x:''}"></td><td><input class="exm-y" type="number" style="width:80px" value="${m.y!=null?m.y:''}"></td><td><button class="link" style="color:var(--danger)" onclick="this.closest('tr').remove()">✕</button></td></tr>`; }
function _exMeasCard(D){ return `<div class="card" style="background:var(--panel2)"><div class="card-title">Additional measurements <span class="small-text">— this DAR only; printed inside the Inspection text (no spare cells on the form)</span></div>
  <div class="table-wrap"><table class="meas-tbl"><thead><tr><th>Title</th><th>X</th><th>Y</th><th></th></tr></thead><tbody class="exmBody">${((D&&D.extra_meas)||[]).map(_exMeasRow).join('')}</tbody></table></div>
  <button class="btn sm ghost" onclick="this.closest('.card').querySelector('.exmBody').insertAdjacentHTML('beforeend', _exMeasRow({}))">+ Add measurement</button></div>`; }
function _exMeasCollect(bd){ return [...bd.querySelectorAll('.exmBody tr')].map(tr=>({t:tr.querySelector('.exm-t').value.trim(), x:(v=>v===''?null:Number(v))(tr.querySelector('.exm-x').value), y:(v=>v===''?null:Number(v))(tr.querySelector('.exm-y').value)})).filter(m=>m.t); }
function _exMeasText(D){ const e=(D&&D.extra_meas)||[]; if(!e.length) return ''; return 'EXTRA MEASUREMENTS: '+e.map(m=>m.t+' = '+(m.x!=null?m.x:'—')+(m.y!=null?(' / '+m.y):'')).join('; '); }
const PHOTO_AREAS={ Rod:[['main','Rod photos'],['eye','Rod Eye photos']], Barrel:[['main','Barrel photos'],['eye','Barrel Eye photos']], Gland:[['main','Photos']], Piston:[['main','Photos']], Bolts:[['main','Photos']] };
async function loadDars(){ const {data}=await sb.from('dar').select('*'); dars = data||[]; }
function renderInspectionHTML(){
  const active=workOrders.filter(w=>w.wo_status==='IN PROGRESS' && stageApplies(w,'Inspection'));
  const rows=active.map(w=>{ const d=dars.find(x=>x.work_order_id===w.id);
    const st=d? (d.status==='Complete'?colorBadge('Complete'):colorBadge('Draft')) : colorBadge('Not started');
    return `<tr>
      <td><button class="link" onclick="openWo(${w.id})">${esc(w.wo_number)}</button></td>
      <td>${esc(w.customer||'—')}</td><td>${esc(w.component||'—')}</td>
      <td>${fmtDate(w.date_inspection)}</td><td>${fmtDate(w.date_dar_received)}</td><td>${st}</td>
      <td><button class="btn sm" onclick="showDarModal(${w.id})">DAR</button></td></tr>`;}).join('');
  return `
  <div class="page-header"><div><h2 class="page">Repair Process</h2>
    <div class="sub">Inspection — Damage Assessment Report. Completing it stamps Date of Inspection + Date Rec'd of DAR.</div></div></div>
  <div class="tabs" style="flex-wrap:wrap">${REPAIR_STAGES.map((st,i)=>`<button class="${st===state.repairStage?'active':''}" onclick="setRepairStageIdx(${i})">${esc(st)}</button>`).join('')}</div>
  <div class="card"><div class="card-title">Work orders in inspection (${active.length})</div>
    <div class="table-wrap"><table>
    <thead><tr><th>WO #</th><th>Customer</th><th>Component</th><th>Date Insp.</th><th>DAR Rec'd</th><th>DAR</th><th>Action</th></tr></thead>
    <tbody>${rows||'<tr><td colspan="7"><div class="empty">No active work orders.</div></td></tr>'}</tbody>
    </table></div></div>`;
}
async function ensureDar(woId){
  let {data:hdr}=await sb.from('dar').select('*').eq('work_order_id',woId).maybeSingle();
  if(!hdr){
    const ins=await sb.from('dar').insert({work_order_id:woId, status:'Draft'}).select().single();
    if(ins.error){ toast('Could not open DAR: '+ins.error.message); return null; }
    hdr=ins.data;
    { const _seed=await sb.from('dar_summary_lines').insert(DAR_SUMMARY_COMPONENTS.map((c,i)=>({dar_id:hdr.id, sort_order:i, component:c[0], sub_component:c[1]})));
      if(_seed.error) await sb.from('dar_summary_lines').insert(DAR_SUMMARY_COMPONENTS.map((c,i)=>({dar_id:hdr.id, sort_order:i, component:c[1]}))); } // legacy fallback if sql/49 not yet run
    await sb.from('dar_components').insert(DAR_DETAIL_COMPONENTS.map((c,i)=>({dar_id:hdr.id, sort_order:i, component:c})));
  }
  const {data:summaryLines}=await sb.from('dar_summary_lines').select('*').eq('dar_id',hdr.id).order('sort_order');
  const {data:components}=await sb.from('dar_components').select('*').eq('dar_id',hdr.id).order('sort_order');
  return {hdr, summaryLines:summaryLines||[], components:components||[]};
}
function darRecalc(){
  let t=0; document.querySelectorAll('.darhrs').forEach(i=>{ t+=parseFloat(i.value)||0; });
  const el=document.getElementById('darHoursTotal'); if(el) el.textContent=t;
  const el2=document.getElementById('darTotalHours'); if(el2) el2.value=t;
}
function darShowPage(btn, name){
  const modal=btn.closest('.modal'); if(!modal) return;
  // Summary edits change the component findings panels — rebuild once, fresh
  // from the DB, when moving off the Summary after editing (keeps panels honest).
  if(window._darDirty && name!=='Summary' && window._darWoId){ window._darDirty=false; _reopenDar(window._darWoId, name); return; }
  modal.querySelectorAll('#darTabs button').forEach(b=>b.classList.toggle('active', b===btn));
  modal.querySelectorAll('.dar-page').forEach(pg=>pg.classList.toggle('active', pg.getAttribute('data-darpage')===name));
}
let _darEditOverride=false;
function _darLockedNow(){ return !!document.querySelector('[data-darlock="1"]'); }
function _darSavedFlash(){ const el=document.getElementById('darSaveStatus'); if(!el) return; el.textContent='Saved ✓ '+new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}); clearTimeout(el._t); el._t=setTimeout(()=>{ el.textContent=''; },4000); }
function _darApplyLock(root){
  root.querySelectorAll('.dar-page input,.dar-page select,.dar-page textarea').forEach(el=>el.disabled=true);
  root.querySelectorAll('.dar-page button').forEach(b=>{ const oc=b.getAttribute('onclick')||''; if(oc.includes('showCompDetail')) return; b.style.display='none'; });
  root.querySelectorAll('.dar-page label').forEach(l=>{ if(l.querySelector('input[type=file]')) l.style.display='none'; });
}
function _darLockSubModal(bd){ if(!_darLockedNow()) return; bd.querySelectorAll('input,select,textarea').forEach(el=>el.disabled=true); bd.querySelectorAll('button').forEach(b=>{ if(/save/i.test(b.id||'')) b.style.display='none'; }); }
function _darRecLabourList(){ return labourItems.filter(i=>!['disassembly','inspection'].includes((i.name||'').toLowerCase())); }
function _darRecOpts(cur){ return ['<option value="">— choose —</option>','<option value="RE-USE"'+(cur==='RE-USE'?' selected':'')+'>RE-USE (no labour)</option>','<option value="REPLACE"'+(cur==='REPLACE'?' selected':'')+'>REPLACE (parts)</option>',..._darRecLabourList().map(i=>'<option value="'+esc(i.name)+'"'+(cur===i.name?' selected':'')+'>'+esc(i.name)+'</option>')].join(''); }
function darSumRowHtml(l, woId){
  const rec=l.repair_recommendation||'';
  const isLabour=_darRecLabourList().some(i=>i.name===rec);
  const isReplace=(rec||'').toUpperCase()==='REPLACE';
  const pnCell=isReplace
    ? `<input list="darPartsList" style="width:150px" placeholder="type P/N to search…" value="${esc(l.part_no||'')}" onchange="darPartSearchPick(${l.id},this,${woId})">`
    : `<input style="width:90px" value="${esc(l.part_no||'')}" onchange="updateDarSummary(${l.id},'part_no',this.value)">`;
  const hrsCell=isLabour
    ? `<input type="number" step="0.25" min="0" style="width:60px" value="${l.hours!=null?l.hours:''}" onchange="updateDarSummary(${l.id},'hours',this.value)">`
    : '<span class="small-text">—</span>';
  const pr=(l.part_received||'').toUpperCase();
  return `<tr id="darSumRow-${l.id}">
      <td><input style="width:100px" value="${esc(l.sub_component!=null?l.sub_component:(l.component||''))}" onchange="updateDarSummary(${l.id},'sub_component',this.value)"></td>
      <td><input list="darMainComps" style="width:80px" value="${esc(l.component||'')}" onchange="updateDarSummary(${l.id},'component',this.value)"></td>
      <td>${pnCell}</td>
      <td><input type="number" min="0" oninput="if(Number(this.value)<0)this.value=''" style="width:50px" value="${l.qty!=null?l.qty:''}" onchange="updateDarSummary(${l.id},'qty',this.value)"></td>
      <td><select style="width:70px" onchange="updateDarSummary(${l.id},'part_received',this.value)"><option value="">—</option><option value="YES"${pr==='YES'?' selected':''}>YES</option><option value="NO"${pr==='NO'?' selected':''}>NO</option></select></td>
      <td><select style="width:150px" onchange="updateDarRec(${l.id},this.value,${woId})">${_darRecOpts(rec)}</select></td>
      <td>${hrsCell}</td>
      <td>${isLabour?`<input type="number" min="0" step="0.01" style="width:70px" placeholder="PGK" title="Estimated consumables COST for this repair (welding rods, gas...) — goes to production cost only, never quoted" value="${(l.consumables_cost!=null&&num(l.consumables_cost)!==0)?l.consumables_cost:''}" onchange="updateDarSummary(${l.id},'consumables_cost',this.value)"><input style="width:90px;display:block;margin-top:2px" placeholder="what?" value="${esc(l.consumables_note||'')}" onchange="updateDarSummary(${l.id},'consumables_note',this.value)">`:'<span class="small-text">—</span>'}</td>
      <td><input style="width:110px" value="${esc(l.comment||'')}" onchange="updateDarSummary(${l.id},'comment',this.value)"></td>
      <td><button class="link" style="color:var(--danger)" onclick="deleteDarSummaryLine(${l.id},${woId})">✕</button></td>
    </tr>`;
}
async function _darRefreshRow(id, woId){
  const {data:l}=await sb.from('dar_summary_lines').select('*').eq('id',id).single();
  const tr=document.getElementById('darSumRow-'+id);
  if(!tr || !l){ return _reopenDar(woId); }
  tr.outerHTML=darSumRowHtml(l, woId);
  _darSavedFlash();
}
async function showDarModal(woId){
  const wo=workOrders.find(w=>w.id===woId); if(!wo) return;
  const res=await ensureDar(woId); if(!res) return; const {hdr,summaryLines,components}=res;
  const {data:_darPhotos}=await sb.from('dar_photos').select('*').eq('dar_id',hdr.id).order('sort_order');
  const photos=await attachPhotoUrls(_darPhotos||[]);
  const darDocs=await _darDocsFetch(woId);
  const backdrop=document.createElement('div'); backdrop.className='modal-backdrop';
  const info=(lbl,val)=>`<div class="kv"><span class="muted">${lbl}</span><span>${esc(val||'—')}</span></div>`;
  // DB-backed lock (sql/52). Falls back to the old client-side rule pre-migration.
  const _locked=(hdr.locked!==undefined && hdr.locked!==null) ? !!hdr.locked : ((hdr.status==='Complete') && !_darEditOverride);
  window._darWoId=woId; window._darHdrId=hdr.id; window._darDirty=false;
  const sumRows=summaryLines.filter(l=>!_darIsCons(l)).map(darSumRowHtmlRO).join('');
  let total=0;
  // A component's findings live on the Summary page but belong visually here —
  // the estimator must be able to check "6h chroming" against the measurements
  // that justify it. Read-only: the Summary stays the single place to edit.
  const _norm=v=>String(v||'').trim().toLowerCase();
  const findingsFor=name=>summaryLines.filter(l=>_norm(l.component)===_norm(name));
  const compPages=components.map(cc=>{ total+=Number(cc.inspection_hours)||0; const m=DAR_MEAS[cc.component]||['Measure 1 (mm)','Measure 2 (mm)'];
    const fndAll=findingsFor(cc.component);
    const fnd=fndAll.filter(l=>!_darIsCons(l));
    const fndHrs=fnd.reduce((a,l)=>a+num(l.hours),0);
    const fndHtml=`<div class="card" style="margin-top:10px;border-left:3px solid var(--orange)">
      <div class="card-title">Repair lines for ${esc(cc.component)} <span class="small-text">— feed the Costing Worksheet (labour hours + REPLACE parts). Total repair hrs: ${fndHrs}</span></div>
      ${darCompLinesTableHtml(fnd, woId, cc.component)}
      ${(cc.applicable===false && fnd.length)?`<div class="note" style="background:#fff7ec;border:1px solid #f0d3a8;color:#8a5a12;padding:8px 10px;border-radius:6px;margin-top:8px"><b>Check this:</b> ${esc(cc.component)} is marked <b>not applicable</b>, yet it has repair lines that will be quoted.</div>`:''}
      <div class="note" style="margin-top:6px">Repair hrs are the fix time (chroming, honing, welding…) — separate from the inspection hours above.</div>
    </div>`;
    return {name:cc.component, html:`<div class="card" style="background:var(--panel2)">
      <div class="card-title">${esc(cc.component)} <label style="font-weight:400;font-size:12px;margin-left:8px"><input type="checkbox" class="darapp" data-comp="${esc(cc.component)}" ${cc.applicable?'checked':''} onchange="updateDarComponent(${cc.id},'applicable',this.checked)"> Applicable</label></div>
      <div class="inline-fields" style="flex-wrap:wrap;gap:8px;align-items:flex-end">
        <div class="field" style="width:150px"><label>Inspection hours <span class="small-text">(inspect, not repair)</span></label><input type="number" class="darhrs" data-comp="${esc(cc.component)}" value="${cc.inspection_hours!=null?cc.inspection_hours:''}" oninput="darRecalc()" onchange="updateDarComponent(${cc.id},'inspection_hours',this.value)"></div>
        ${m[0]?`<div class="field" style="width:150px"><label>${m[0]}</label><input type="number" value="${cc.meas1!=null?cc.meas1:''}" onchange="updateDarComponent(${cc.id},'meas1',this.value)"></div>`:''}
        ${m[1]?`<div class="field" style="width:150px"><label>${m[1]}</label><input type="number" value="${cc.meas2!=null?cc.meas2:''}" onchange="updateDarComponent(${cc.id},'meas2',this.value)"></div>`:''}
      </div>
      <div class="field"><label>Inspection</label><textarea rows="2" onchange="updateDarComponent(${cc.id},'inspection',this.value)">${esc(cc.inspection||'')}</textarea></div>
      <div class="field"><label>Remedy</label><textarea rows="2" onchange="updateDarComponent(${cc.id},'remedy',this.value)">${esc(cc.remedy||'')}</textarea></div>
      <div class="inline-fields" style="flex-wrap:wrap;gap:8px;align-items:center;margin:6px 0">
        <button class="btn sm ghost" onclick="showCompDetail(${cc.id},'${esc(cc.component)}')">Measurements / Detail</button>
        ${(PHOTO_AREAS[cc.component]||[]).map(pa=>{ const area=pa[0], plabel=pa[1];
          const ph=photos.filter(x=>x.component===cc.component && (x.area||'main')===area);
          return ph.length<4
            ? `<label class="btn sm ghost" style="cursor:pointer;margin:0">+ ${esc(plabel)}<input type="file" accept="image/*" style="display:none" onchange="addDarPhoto(${hdr.id},'${esc(cc.component)}','${area}',this,${woId})"></label>`
            : `<span class="small-text">${esc(plabel)}: max 4</span>`;
        }).join('')}
      </div>
      ${(PHOTO_AREAS[cc.component]||[]).map(pa=>{ const area=pa[0], plabel=pa[1];
        const ph=photos.filter(x=>x.component===cc.component && (x.area||'main')===area).sort((a,b)=>(a.sort_order||0)-(b.sort_order||0));
        return ph.length?`<div style="margin-top:4px"><span class="small-text">${esc(plabel)}:</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:2px">
          ${ph.map(pp=>`<span style="position:relative;display:inline-block"><img src="${pp._url||pp.data_url||''}" style="width:74px;height:54px;object-fit:cover;border:1px solid var(--line);border-radius:4px"><button title="remove" style="position:absolute;top:-8px;right:-8px;background:var(--danger);color:#fff;border:none;border-radius:50%;width:18px;height:18px;line-height:1;cursor:pointer" onclick="removeDarPhoto(${pp.id},${woId})">&times;</button></span>`).join('')}
          </div></div>`:'';
      }).join('')}
    </div>${fndHtml}`};});
  const _naWithFindings=components.filter(c=>c.applicable===false && findingsFor(c.component).length).map(c=>c.component);
  backdrop.innerHTML=`<div class="modal wide" data-darlock="${_locked?'1':'0'}" style="max-width:1000px;max-height:90vh;overflow:auto">
    <h2>Damage Assessment Report (DAR)${_locked?' <span class="small-text" style="color:#1a7f37;font-weight:700">✔ COMPLETED — LOCKED</span>':''}</h2>
    <p class="sub">${esc(wo.wo_number)} &middot; ${esc(wo.customer||'')} &middot; ${esc(wo.component||'')}</p>
    <div class="tabs" id="darTabs" style="flex-wrap:wrap">
      <button class="active" onclick="darShowPage(this,'Component Info')">Component Info</button>
      <button onclick="darShowPage(this,'Summary')">Summary</button>
      ${compPages.map(cp=>`<button onclick="darShowPage(this,'${esc(cp.name)}')">${esc(cp.name)}</button>`).join('')}
    </div>
    <datalist id="darPartsList">${inventory.map(it=>`<option value="${esc(it.sku||'')}">${esc(it.description||'')}</option>`).join('')}</datalist>
    <div class="dar-page active" data-darpage="Component Info">
      <div class="card"><div class="card-title">Component Information (from Work Order)</div>
        <div class="grid grid-2">
          ${info('Customer',wo.customer)}${info('Make & Model',wo.model)}
          ${info('AKALIKO W/O',wo.wo_number)}${info('Asset / Unit',wo.unit)}
          ${info('Customer PO',wo.po_number)}${info('Component',wo.component)}
          ${info('RFQ No',wo.rfq_no)}${info('Component Part No',wo.part_number)}
          ${info('Arrival Date',fmtDate(wo.date_received))}${info('Serial No',wo.serial_no||wo.wo_number)}
        </div>
        <div class="grid grid-2" style="margin-top:8px">
          <div class="field"><label>Report Date</label><input type="date" value="${hdr.report_date||''}" onchange="updateDarHeader(${hdr.id},'report_date',this.value)"></div>
          <div class="field"><label>Position</label><input value="${esc(hdr.position||'')}" onchange="updateDarHeader(${hdr.id},'position',this.value)"></div>
          <div class="field"><label>Total INSPECTION hours (auto — sum of the component pages)</label><input id="darTotalHours" type="number" value="${total}" readonly></div>
          <div class="field"><label>Bore ID (mm)</label><input type="number" value="${hdr.bore_id_mm!=null?hdr.bore_id_mm:''}" onchange="updateDarHeader(${hdr.id},'bore_id_mm',this.value)"></div>
          <div class="field"><label>Rod OD (mm)</label><input type="number" value="${hdr.rod_od_mm!=null?hdr.rod_od_mm:''}" onchange="updateDarHeader(${hdr.id},'rod_od_mm',this.value)"></div>
        </div>
        <div class="field"><label>Component History</label><textarea rows="2" onchange="updateDarHeader(${hdr.id},'component_history',this.value)">${esc(hdr.component_history||'')}</textarea></div>
        <div class="field"><label>Damage Summary &amp; Repair Recommendation <span class="small-text">(narrative — pricing comes from each component's repair lines)</span></label><textarea rows="3" onchange="updateDarHeader(${hdr.id},'damage_summary',this.value)">${esc(hdr.damage_summary||'')}</textarea></div>
      </div>
      <div class="card"><div class="card-title">Attached Documents <span class="small-text">— scanned DAT/DAR, inspection sheets, plating certs, delivery/parts docs</span></div>
        <div id="darDocs">${_darDocsRowsHtml(darDocs)}</div>
        <div class="inline-fields" style="margin-top:8px;flex-wrap:wrap;gap:8px">
          <div class="field" style="min-width:220px"><label>Label</label><input id="darDocLabel" type="text" placeholder="e.g. Signed DAR scan"></div>
          <div class="field"><label>File</label><input id="darDocFile" type="file" multiple></div>
          <button class="btn sm" onclick="darAttachDoc(${woId})">Attach</button>
        </div>
      </div>
    </div>
    <div class="dar-page" data-darpage="Summary">
      <div class="card"><div class="card-title">Damage Summary &amp; Repair Recommendation <span class="small-text">— read-only. Compiled from every component's repair lines; edit on each component tab.</span></div>
        ${_naWithFindings.length?`<div class="note" style="background:#fff7ec;border:1px solid #f0d3a8;color:#8a5a12;padding:8px 10px;border-radius:6px;margin-bottom:8px"><b>Check this:</b> ${esc(_naWithFindings.join(', '))} marked <b>not applicable</b> but still ${_naWithFindings.length>1?'have':'has'} repair lines below, which will be quoted.</div>`:''}
        <div class="note" style="margin-bottom:8px">This page is <b>locked</b>. Enter repair lines and consumables on each component tab (Rod, Barrel, Gland, Piston, Bolts); they roll up here automatically.</div>
        <div class="table-wrap" style="max-height:440px;overflow:auto"><table>
          <thead><tr><th>Sub Component</th><th>Component</th><th>P/N</th><th>Qty</th><th>Part Received</th><th>Repair Recommendation</th><th>Repair hrs</th><th>Comment</th></tr></thead>
          <tbody>${sumRows||'<tr><td colspan="8" class="small-text">No repair lines yet — add them on the component tabs.</td></tr>'}</tbody></table></div>
        <div class="note" style="margin-top:6px">Total inspection hours: <span id="darHoursTotal">${total}</span></div>
      </div>
    </div>
    ${compPages.map(cp=>`<div class="dar-page" data-darpage="${esc(cp.name)}">${cp.html}</div>`).join('')}
    <div class="btn-row" style="align-items:center">
      ${_locked
        ? (canEditDar()?`<button class="btn" id="darEdit">Edit (unlock)</button>`:'')
        : `<button class="btn ghost" id="darSaveBtn">Save</button>${hdr.status==='Complete'
            ? `<button class="btn" id="darRelock">Done editing — re-lock</button>`
            : `<button class="btn" id="darComplete">Mark Complete (stamp Inspection + DAR)</button>`}`}
      <button class="btn ghost" id="darExport">Export DAR (formatted)</button>
      <button class="btn ghost" id="darClose">Close</button>
      <span id="darSaveStatus" class="small-text" style="margin-left:auto;color:#1a7f37;font-weight:600"></span>
    </div></div>`;
  document.body.appendChild(backdrop);
  if(_locked) _darApplyLock(backdrop);
  backdrop.querySelector('#darClose').onclick=()=>{ _darEditOverride=false; backdrop.remove(); };
  backdrop.querySelector('#darExport').onclick=()=>exportDarTemplate(woId);
  const _darEditBtn=backdrop.querySelector('#darEdit');
  if(_darEditBtn) _darEditBtn.onclick=async()=>{ const {error}=await sb.from('dar').update({locked:false, updated_at:nowISO()}).eq('id',hdr.id); if(error&&!/locked/.test(error.message)){/* pre-52: column missing */} _darEditOverride=true; _reopenDar(woId); toast('DAR unlocked for editing (audited).'); };
  const _darSaveBtn=backdrop.querySelector('#darSaveBtn');
  if(_darSaveBtn) _darSaveBtn.onclick=()=>{ if(document.activeElement&&document.activeElement.blur) document.activeElement.blur(); setTimeout(()=>{ toast('All changes saved.'); _darSavedFlash(); },200); };
  const _darRelockBtn=backdrop.querySelector('#darRelock');
  if(_darRelockBtn) _darRelockBtn.onclick=async()=>{ await sb.from('dar').update({locked:true, updated_at:nowISO()}).eq('id',hdr.id); _darEditOverride=false; _reopenDar(woId); toast('DAR re-locked.'); };
  const _darCompleteBtn=backdrop.querySelector('#darComplete');
  if(_darCompleteBtn) _darCompleteBtn.onclick=async()=>{
    let _missing=[];
    backdrop.querySelectorAll('.darhrs').forEach(inp=>{ const comp=inp.dataset.comp;
      const chk=backdrop.querySelector('.darapp[data-comp="'+comp+'"]');
      const applicable = chk ? chk.checked : true;
      if(applicable && (parseFloat(inp.value)||0)<=0) _missing.push(comp);
    });
    if(_missing.length){ toast('Enter INSPECTION hours (or uncheck Applicable) for: '+_missing.join(', ')); return; }
    // A component marked N/A that still carries repair findings will be quoted —
    // let the estimator confirm rather than silently pricing it.
    if(_naWithFindings.length){
      const ok=await confirmModal(_naWithFindings.join(', ')+' marked NOT APPLICABLE but still have repair findings that will be quoted as labour. Continue?');
      if(!ok) return;
    }
    for(const inp of backdrop.querySelectorAll('.darphoto')){ if(inp.files && inp.files.length) await uploadWoDocs(woId, inp.files, 'DAR '+inp.dataset.comp+' Photo'); }
    await completeDar(woId, hdr.id);
    _darEditOverride=false;
    backdrop.remove();
  };
}
async function updateDarHeader(id, field, value){ if(!canEditDar()) return toast('You do not have permission to edit the DAR.'); if(_darLockedNow()) return toast('DAR is completed and locked — click Edit to unlock.'); const nums=['component_hour','smu_hour','bore_id_mm','rod_od_mm']; let v=value; if(nums.includes(field)) v=(value===''?null:Number(value)); const patch={}; patch[field]=v; patch.updated_at=nowISO(); await sb.from('dar').update(patch).eq('id',id); _darSavedFlash(); }
async function updateDarSummary(id, field, value){ if(!canEditDar()) return toast('You do not have permission to edit the DAR.'); if(_darLockedNow()) return toast('DAR is completed and locked — click Edit to unlock.'); let v=value; const numF=(field==='qty'||field==='hours'||field==='consumables_cost'); if(numF) v=(value===''?null:Number(value)); if(numF && v!=null && v<0){ toast('Value cannot be negative.'); v=0; } const patch={}; patch[field]=v; const {error}=await sb.from('dar_summary_lines').update(patch).eq('id',id); if(error) return toast('Not saved: '+error.message+(/consumables/.test(error.message)?' — run sql/52.':'')); window._darDirty=true; _darSavedFlash(); }
async function updateDarRec(id, value, woId){ if(!canEditDar()) return toast('You do not have permission to edit the DAR.'); if(_darLockedNow()) return toast('DAR is completed and locked — click Edit to unlock.');
  const patch={repair_recommendation:value};
  const isLabour=labourItems.some(i=>i.name===value && !['disassembly','inspection'].includes(i.name.toLowerCase()));
  const isReplace=(value||'').toUpperCase()==='REPLACE';
  if(!isLabour) patch.hours=null;
  if(!isReplace) patch.inventory_item_id=null;
  await sb.from('dar_summary_lines').update(patch).eq('id',id);
  window._darDirty=true;
  _darRefreshRow(id, woId);
}
async function darPartSearchPick(id, el, woId){ if(!canEditDar()) return toast('You do not have permission to edit the DAR.'); if(_darLockedNow()) return toast('DAR is completed and locked — click Edit to unlock.');
  const val=(el.value||'').trim();
  if(!val){ await sb.from('dar_summary_lines').update({inventory_item_id:null, part_no:null}).eq('id',id); return _darRefreshRow(id, woId); }
  const low=val.toLowerCase();
  const item=inventory.find(i=>(i.sku||'').toLowerCase()===low)
    || inventory.find(i=>((i.sku||'')+' — '+(i.description||'')).toLowerCase()===low)
    || inventory.find(i=>(i.description||'').toLowerCase()===low);
  if(!item){ toast('No inventory item matches "'+val+'" — pick a P/N from the suggestions.'); el.focus(); return; }
  await sb.from('dar_summary_lines').update({inventory_item_id:item.id, part_no:item.sku||''}).eq('id',id);
  window._darDirty=true;
  _darRefreshRow(id, woId);
}
async function addDarSummaryLine(darId, woId){ if(!canEditDar()) return toast('You do not have permission to edit the DAR.'); if(_darLockedNow()) return toast('DAR is completed and locked — click Edit to unlock.');
  const {data:rows}=await sb.from('dar_summary_lines').select('sort_order').eq('dar_id',darId).order('sort_order',{ascending:false}).limit(1);
  const nextSort=(rows&&rows[0]?rows[0].sort_order:0)+1;
  const {data:nl,error}=await sb.from('dar_summary_lines').insert({dar_id:darId, sort_order:nextSort, component:''}).select().single();
  if(error||!nl) return _reopenDar(woId);
  const tb=document.getElementById('darSumBody');
  if(tb){ tb.insertAdjacentHTML('beforeend', darSumRowHtml(nl, woId)); window._darDirty=true; _darSavedFlash(); } else _reopenDar(woId);
}
async function deleteDarSummaryLine(id, woId){ if(!canEditDar()) return toast('You do not have permission to edit the DAR.'); if(_darLockedNow()) return toast('DAR is completed and locked — click Edit to unlock.');
  await sb.from('dar_summary_lines').delete().eq('id',id);
  const tr=document.getElementById('darSumRow-'+id);
  if(tr){ tr.remove(); window._darDirty=true; _darSavedFlash(); } else _reopenDar(woId);
}

/* ===== Pricing moved onto each COMPONENT page; Summary is a locked read-only compiled view =====
   Repair lines and consumables are all dar_summary_lines rows tagged by `component`.
   A consumable is flagged repair_recommendation='CONSUMABLE' (inventory-sourced, cost-only, never quoted). */
const DAR_CONS_REC='CONSUMABLE';
function _darIsCons(l){ return (l.repair_recommendation||'').toUpperCase()===DAR_CONS_REC; }

// Editable repair-line row for a COMPONENT page (no Component column, no consumables column).
function darCompLineRowHtml(l, woId, component){
  const rec=l.repair_recommendation||'';
  const isLabour=_darRecLabourList().some(i=>i.name===rec);
  const isReplace=(rec||'').toUpperCase()==='REPLACE';
  const pnCell=isReplace
    ? `<input list="darPartsList" style="width:150px" placeholder="type P/N to search…" value="${esc(l.part_no||'')}" onchange="darPartSearchPickC(${l.id},this,${woId},'${esc(component)}')">`
    : `<input style="width:90px" value="${esc(l.part_no||'')}" onchange="updateDarSummary(${l.id},'part_no',this.value)">`;
  const hrsCell=isLabour
    ? `<input type="number" step="0.25" min="0" style="width:60px" value="${l.hours!=null?l.hours:''}" onchange="updateDarSummary(${l.id},'hours',this.value)">`
    : '<span class="small-text">—</span>';
  const pr=(l.part_received||'').toUpperCase();
  return `<tr id="darSumRow-${l.id}">
      <td><input style="width:110px" value="${esc(l.sub_component!=null?l.sub_component:'')}" onchange="updateDarSummary(${l.id},'sub_component',this.value)"></td>
      <td>${pnCell}</td>
      <td><input type="number" min="0" oninput="if(Number(this.value)<0)this.value=''" style="width:50px" value="${l.qty!=null?l.qty:''}" onchange="updateDarSummary(${l.id},'qty',this.value)"></td>
      <td><select style="width:70px" onchange="updateDarSummary(${l.id},'part_received',this.value)"><option value="">—</option><option value="YES"${pr==='YES'?' selected':''}>YES</option><option value="NO"${pr==='NO'?' selected':''}>NO</option></select></td>
      <td><select style="width:150px" onchange="updateDarRecC(${l.id},this.value,${woId},'${esc(component)}')">${_darRecOpts(rec)}</select></td>
      <td>${hrsCell}</td>
      <td><input style="width:120px" value="${esc(l.comment||'')}" onchange="updateDarSummary(${l.id},'comment',this.value)"></td>
      <td><button class="link" style="color:var(--danger)" onclick="deleteDarCompLine(${l.id},${woId},'${esc(component)}')">✕</button></td>
    </tr>`;
}
function darCompLinesTableHtml(lines, woId, component){
  const rows=lines.map(l=>darCompLineRowHtml(l,woId,component)).join('');
  return `<div class="table-wrap"><table>
    <thead><tr><th>Sub Component</th><th>P/N</th><th>Qty</th><th>Part Received</th><th>Repair Recommendation</th><th>Repair hrs</th><th>Comment</th><th></th></tr></thead>
    <tbody>${rows}</tbody></table></div>
    <div style="margin-top:8px"><button class="btn sm ghost" onclick="addDarCompLine(${woId},'${esc(component)}')">+ Add repair line</button></div>`;
}
async function addDarCompLine(woId, component){
  if(!canEditDar()) return toast('You do not have permission to edit the DAR.'); if(_darLockedNow()) return toast('DAR is completed and locked — click Edit to unlock.');
  const darId=window._darHdrId;
  const {data:rows}=await sb.from('dar_summary_lines').select('sort_order').eq('dar_id',darId).order('sort_order',{ascending:false}).limit(1);
  const nextSort=(rows&&rows[0]?rows[0].sort_order:0)+1;
  const {error}=await sb.from('dar_summary_lines').insert({dar_id:darId, sort_order:nextSort, component});
  if(error) return toast('Could not add line: '+error.message);
  window._darDirty=true; _reopenDar(woId, component);
}
async function updateDarRecC(id, value, woId, component){
  if(!canEditDar()) return toast('You do not have permission to edit the DAR.'); if(_darLockedNow()) return toast('DAR is completed and locked — click Edit to unlock.');
  const patch={repair_recommendation:value};
  const isLabour=labourItems.some(i=>i.name===value && !['disassembly','inspection'].includes(i.name.toLowerCase()));
  const isReplace=(value||'').toUpperCase()==='REPLACE';
  if(!isLabour) patch.hours=null;
  if(!isReplace) patch.inventory_item_id=null;
  await sb.from('dar_summary_lines').update(patch).eq('id',id);
  window._darDirty=true; _reopenDar(woId, component);
}
async function darPartSearchPickC(id, el, woId, component){
  if(!canEditDar()) return toast('You do not have permission to edit the DAR.'); if(_darLockedNow()) return toast('DAR is completed and locked — click Edit to unlock.');
  const val=(el.value||'').trim();
  if(!val){ await sb.from('dar_summary_lines').update({inventory_item_id:null, part_no:null}).eq('id',id); return _reopenDar(woId, component); }
  const low=val.toLowerCase();
  const item=inventory.find(i=>(i.sku||'').toLowerCase()===low)
    || inventory.find(i=>((i.sku||'')+' — '+(i.description||'')).toLowerCase()===low)
    || inventory.find(i=>(i.description||'').toLowerCase()===low);
  if(!item){ toast('No inventory item matches "'+val+'" — pick a P/N from the suggestions.'); el.focus(); return; }
  await sb.from('dar_summary_lines').update({inventory_item_id:item.id, part_no:item.sku||''}).eq('id',id);
  window._darDirty=true; _reopenDar(woId, component);
}
async function deleteDarCompLine(id, woId, component){
  if(!canEditDar()) return toast('You do not have permission to edit the DAR.'); if(_darLockedNow()) return toast('DAR is completed and locked — click Edit to unlock.');
  await sb.from('dar_summary_lines').delete().eq('id',id);
  window._darDirty=true; _reopenDar(woId, component);
}

// Read-only compiled Summary row (repairs only — consumables excluded).
function darSumRowHtmlRO(l){
  return `<tr>
    <td>${esc(l.sub_component!=null?l.sub_component:(l.component||''))}</td>
    <td>${esc(l.component||'')}</td>
    <td>${esc(l.part_no||'')}</td>
    <td>${l.qty!=null?l.qty:''}</td>
    <td>${esc(l.part_received||'')}</td>
    <td><b>${esc(l.repair_recommendation||'')}</b></td>
    <td>${l.hours!=null?l.hours:''}</td>
    <td class="small-text">${esc(l.comment||'')}</td></tr>`;
}

// Consumables (cost-only, from inventory) for a component page.
function darConsRowsHtml(lines, woId, component){
  if(!lines.length) return '<span class="small-text" style="color:var(--muted)">None yet.</span>';
  return lines.map(l=>{ const it=inventory.find(i=>String(i.id)===String(l.inventory_item_id));
    return `<span style="display:inline-flex;align-items:center;gap:5px;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:2px 4px 2px 9px;font-size:12px">${esc(it?(it.description||it.sku):(l.part_no||'item'))} &times;${l.qty!=null?l.qty:1}<button title="remove" style="background:none;border:none;color:var(--danger);cursor:pointer;font-size:14px;line-height:1;padding:0 2px" onclick="removeDarConsumable(${l.id},${woId},'${esc(component)}')">&times;</button></span>`;}).join('');
}
async function addDarConsumable(woId, component){
  if(!canEditDar()) return toast('You do not have permission to edit the DAR.'); if(_darLockedNow()) return toast('DAR is completed and locked — click Edit to unlock.');
  const pnEl=document.getElementById('darConsPn-'+component), qtyEl=document.getElementById('darConsQty-'+component);
  const val=(pnEl&&pnEl.value||'').trim(); const qty=num(qtyEl&&qtyEl.value)||1;
  if(!val) return toast('Pick a consumable from inventory.');
  const low=val.toLowerCase();
  const item=inventory.find(i=>(i.sku||'').toLowerCase()===low)
    || inventory.find(i=>(i.description||'').toLowerCase()===low)
    || inventory.find(i=>((i.sku||'')+' — '+(i.description||'')).toLowerCase()===low);
  if(!item){ toast('No inventory item matches "'+val+'".'); return; }
  const darId=window._darHdrId;
  const {data:rows}=await sb.from('dar_summary_lines').select('sort_order').eq('dar_id',darId).order('sort_order',{ascending:false}).limit(1);
  const nextSort=(rows&&rows[0]?rows[0].sort_order:0)+1;
  const {error}=await sb.from('dar_summary_lines').insert({dar_id:darId, sort_order:nextSort, component, repair_recommendation:DAR_CONS_REC, inventory_item_id:item.id, part_no:item.sku||'', qty});
  if(error) return toast('Could not add consumable: '+error.message);
  window._darDirty=true; _reopenDar(woId, component);
}
async function removeDarConsumable(id, woId, component){
  if(!canEditDar()) return toast('You do not have permission to edit the DAR.'); if(_darLockedNow()) return toast('DAR is completed and locked — click Edit to unlock.');
  await sb.from('dar_summary_lines').delete().eq('id',id);
  window._darDirty=true; _reopenDar(woId, component);
}

/* ---- DAR: attach documents (reuses documents table + wo-files bucket, label prefix "DAR: ") ---- */
async function _darDocsFetch(woId){
  const {data,error}=await sb.from('documents').select('id,label,file_name,uploaded_by,uploaded_at,status')
    .eq('work_order_id',woId).eq('status','active').ilike('label','DAR: %').order('uploaded_at',{ascending:false});
  if(error) return []; return data||[];
}
function _darDocsRowsHtml(docs){
  if(!docs.length) return '<div class="empty">No documents attached to this DAR yet.</div>';
  return docs.map(d=>`<div class="doc-row"><div><strong>${esc(d.label.slice(5))}</strong> <span class="small-text">(${esc(d.file_name)})</span>
    <div class="small-text">Uploaded by ${esc(d.uploaded_by)} on ${fmtDateTime(d.uploaded_at)}</div></div>
    <div class="btn-row"><button class="btn sm ghost" onclick="downloadDocument(${d.id})">View / Download</button></div></div>`).join('');
}
async function darRefreshDocs(woId){ const el=document.getElementById('darDocs'); if(el) el.innerHTML=_darDocsRowsHtml(await _darDocsFetch(woId)); }
async function darAttachDoc(woId){
  if(!canEditDar()) return toast('You do not have permission to attach DAR documents.');
  const labelEl=document.getElementById('darDocLabel'), fileEl=document.getElementById('darDocFile');
  const userLabel=(labelEl.value||'').trim(); const files=fileEl.files;
  if(!files||!files.length) return toast('Choose a file.');
  toast('Uploading…'); let okCount=0;
  for(const file of files){
    if(file.size>25*1024*1024){ toast(file.name+' is larger than 25MB — please compress it first.'); continue; }
    try{ const storage_path=await uploadFile(file,'wo/'+woId); if(!storage_path) continue;
      const label='DAR: '+(userLabel||file.name);
      const {error}=await sb.from('documents').insert({work_order_id:woId, label, file_name:file.name, storage_path, uploaded_by:authUser.email, status:'active'});
      if(error){ toast('Could not attach '+file.name+': '+error.message); continue; } okCount++;
    }catch(e){ toast('Upload failed: '+e.message); }
  }
  labelEl.value=''; fileEl.value=''; await darRefreshDocs(woId);
  if(okCount) toast(okCount+' document(s) attached.');
}
async function addDarPhoto(darId, component, area, inputEl, woId){ if(!canEditDar()) return toast('You do not have permission to add DAR photos.'); if(_darLockedNow()) return toast('DAR is completed and locked — click Edit to unlock.');
  const f=inputEl.files&&inputEl.files[0]; if(!f) return;
  const {data:ex}=await sb.from('dar_photos').select('id').eq('dar_id',darId).eq('component',component).eq('area',area);
  if(ex && ex.length>=4){ toast('Up to 4 photos per area.'); return; }
  toast('Uploading photo...');
  const storage_path=await uploadFile(f, 'dar/'+darId+'/'+String(component).replace(/[^\w]+/g,'_'));
  if(!storage_path) return;
  const {error}=await sb.from('dar_photos').insert({dar_id:darId, component, area, sort_order:(ex?ex.length:0), storage_path});
  if(error){ toast('Photo upload failed: '+error.message); return; }
  _reopenDar(woId);
}
async function removeDarPhoto(id, woId){ if(!canEditDar()) return toast('You do not have permission to remove DAR photos.'); if(_darLockedNow()) return toast('DAR is completed and locked — click Edit to unlock.'); await sb.from('dar_photos').delete().eq('id',id); _reopenDar(woId); }
/* ---- Formal DAR damage summary: Labour + Parts (feeds Costing Worksheet) ---- */
async function refreshWoTotals(woId){
  const wo=workOrders.find(w=>w.id===woId);
  const [lab,prt,fee]=await Promise.all([
    sb.from('quote_labour_lines').select('*').eq('work_order_id',woId),
    sb.from('quote_parts_lines').select('*').eq('work_order_id',woId),
    sb.from('quote_flat_fees').select('*').eq('work_order_id',woId)]);
  const L=lab.data||[],P=prt.data||[],F=fee.data||[];
  const subLab=L.reduce((a,l)=>a+(l.flat_rate?0:num(l.amount)),0);
  const subFee=F.reduce((a,f)=>a+num(f.amount),0);
  const subParts=P.reduce((a,pp)=>a+(pp.flat_rate?0:num(pp.line_total)),0);
  const before=subLab+subFee+subParts;
  const gst=before*num(wo?wo.gst_pct:0);
  const grand=before+gst;
  const labCost=L.reduce((a,l)=>a+num(l.cost_amount),0);
  const partCost=P.reduce((a,pp)=>a+num(pp.qty)*num(pp.unit_cost),0);
  const totalCost=labCost+partCost; const margin=before-totalCost;
  const patch={quote_subtotal_labour:subLab,quote_subtotal_flatfees:subFee,quote_subtotal_parts:subParts,
    quote_gst_amount:gst,quoted_amount:grand,quote_total_cost:totalCost,quote_margin:margin,updated_at:nowISO()};
  await sb.from('work_orders').update(patch).eq('id',woId);
  if(wo) Object.assign(wo,patch);
  if(currentWO && currentWO.wo && currentWO.wo.id===woId) Object.assign(currentWO.wo,patch);
}
/* Locked stage labour: Disassembly (from DAT) always; Inspection (from DAR components) at costing stage. */
async function _upsertLocked(woId, wo, category, hours){
  const li=labourItems.find(i=>i.name && i.name.toLowerCase()===category.toLowerCase());
  const sell=li?num(li.sell_rate!=null?li.sell_rate:li.default_rate):0;
  const actual=li?num(li.actual_rate):0;
  const {data:ex}=await sb.from('quote_labour_lines').select('id').eq('work_order_id',woId).eq('locked',true).eq('category',category).limit(1);
  const existing=ex&&ex[0];
  if(num(hours)>0){
    const patch={category, item_name:category, description:'', hours:num(hours), rate:sell, actual_rate:actual, amount:num(hours)*sell, cost_amount:num(hours)*actual, locked:true};
    if(existing) await sb.from('quote_labour_lines').update(patch).eq('id',existing.id);
    else await sb.from('quote_labour_lines').insert(Object.assign({work_order_id:woId, revision_no:wo?(wo.quote_revision_no||0):0}, patch));
  } else if(existing){
    await sb.from('quote_labour_lines').delete().eq('id',existing.id);
  }
}
async function seedCostingFromDar(woId){
  // ADDITIVE seed: only inserts DAR items that are not already on the worksheet.
  // Never deletes or overwrites existing lines -> negotiation amendments stick (seed-once model).
  const wo=workOrders.find(w=>w.id===woId);
  const {data:darHdr}=await sb.from('dar').select('id').eq('work_order_id',woId).maybeSingle();
  if(!darHdr) return;
  const {data:lines}=await sb.from('dar_summary_lines').select('*').eq('dar_id',darHdr.id).order('sort_order');
  const L=lines||[];
  const recLabour=labourItems.filter(i=>!['disassembly','inspection'].includes((i.name||'').toLowerCase()));
  const labMap={};
  L.forEach(l=>{ const li=recLabour.find(i=>i.name===(l.repair_recommendation||'')); if(li){ labMap[li.name]=(labMap[li.name]||0)+num(l.hours); } });
  const {data:exLab}=await sb.from('quote_labour_lines').select('category').eq('work_order_id',woId);
  const haveCat=new Set((exLab||[]).map(x=>(x.category||'').toLowerCase()));
  for(const name of Object.keys(labMap)){
    if(haveCat.has(name.toLowerCase())) continue;
    const li=recLabour.find(i=>i.name===name); const sell=num(li.sell_rate!=null?li.sell_rate:li.default_rate), actual=num(li.actual_rate), hrs=labMap[name];
    await sb.from('quote_labour_lines').insert({work_order_id:woId, revision_no:wo?(wo.quote_revision_no||0):0, source:'DAR', category:name, item_name:name, description:'', hours:hrs, dar_hours:hrs, rate:sell, actual_rate:actual, amount:hrs*sell, cost_amount:hrs*actual, hrs_overridden:false, locked:false});
  }
  const {data:exPrt}=await sb.from('quote_parts_lines').select('dar_line_id').eq('work_order_id',woId);
  const haveLine=new Set((exPrt||[]).map(x=>String(x.dar_line_id)));
  for(const l of L){
    if((l.repair_recommendation||'').toUpperCase()==='REPLACE' && l.inventory_item_id && !haveLine.has(String(l.id))){
      const item=inventory.find(i=>String(i.id)===String(l.inventory_item_id)); if(!item) continue;
      const markup=num(wo?wo.parts_markup_pct:0), unit_sell=num(item.unit_cost)*(1+markup/100), qty=num(l.qty)||1;
      await sb.from('quote_parts_lines').insert({work_order_id:woId, revision_no:wo?(wo.quote_revision_no||0):0, source:'DAR', dar_line_id:l.id, inventory_item_id:item.id, part_no:item.sku||'', description:item.description, qty, unit_cost:item.unit_cost, markup_pct:markup, unit_sell_price:unit_sell, line_total:qty*unit_sell, flat_rate:false, qty_available_at_pick:item.qty_on_hand});
    }
  }
  // Estimated consumables (cost-only, from the DAR repair plan): one flat-rate
  // parts line — inside production cost and the parts variance ESTIMATE side,
  // never in the quoted price. Seed-once like everything else here.
  // Consumables: inventory-sourced (cost only, never quoted). Cost = qty x inventory unit_cost.
  // Legacy typed consumables_cost estimates are still summed in for older DARs.
  const consInv=L.filter(l=>(l.repair_recommendation||'').toUpperCase()==='CONSUMABLE');
  let consTotal=consInv.reduce((a,l)=>{ const it=inventory.find(i=>String(i.id)===String(l.inventory_item_id)); return a+(it?num(it.unit_cost)*(num(l.qty)||1):0); },0);
  consTotal += L.reduce((a,l)=>a+num(l.consumables_cost),0);
  if(consTotal>0){
    const {data:exCons}=await sb.from('quote_parts_lines').select('id').eq('work_order_id',woId).eq('part_no','CONS-EST').limit(1);
    if(!(exCons&&exCons.length)){
      const detail=[
        ...consInv.map(l=>{ const it=inventory.find(i=>String(i.id)===String(l.inventory_item_id)); return (it?(it.description||it.sku):(l.part_no||'item'))+' ×'+(num(l.qty)||1); }),
        ...L.filter(l=>num(l.consumables_cost)>0).map(l=>(l.sub_component||l.component||'?')+(l.consumables_note?(' ('+l.consumables_note+')'):''))
      ].join('; ');
      await sb.from('quote_parts_lines').insert({work_order_id:woId, revision_no:wo?(wo.quote_revision_no||0):0, source:'DAR', part_no:'CONS-EST', description:'Consumables (cost only — from DAR): '+detail, qty:1, unit_cost:consTotal, markup_pct:0, unit_sell_price:0, line_total:0, flat_rate:true});
    }
  }
}
async function resyncCostingFromDar(){
  if(!quoteEditable(currentWO.wo)) return toast('Worksheet is locked at this stage.');
  await seedCostingFromDar(currentWO.wo.id);
  await loadWoBundle(currentWO.wo.id); await recalcAndSaveQuoteTotals(); render();
  toast('Pulled any new items from the DAR (existing lines kept).');
}
async function syncLockedLabour(woId, includeInspection){
  const wo=workOrders.find(w=>w.id===woId);
  // Disassembly hours from the DAT
  let disHrs=0;
  const {data:dat}=await sb.from('dat_disassembly').select('no_of_hours').eq('work_order_id',woId).maybeSingle();
  if(dat) disHrs=num(dat.no_of_hours);
  await _upsertLocked(woId, wo, 'Disassembly', disHrs);
  if(includeInspection){
    // Inspection hours = sum of applicable DAR component inspection hours (finalised at costing stage)
    let insHrs=0;
    const {data:darHdr}=await sb.from('dar').select('id').eq('work_order_id',woId).maybeSingle();
    if(darHdr){
      const {data:comps}=await sb.from('dar_components').select('inspection_hours,applicable').eq('dar_id',darHdr.id);
      (comps||[]).forEach(c=>{ if(c.applicable!==false) insHrs+=num(c.inspection_hours); });
    }
    await _upsertLocked(woId, wo, 'Inspection', insHrs);
  }
}
async function _reopenDar(woId, targetPage){
  const act=document.querySelector('.dar-page.active'); const page=targetPage || (act?act.getAttribute('data-darpage'):null);
  const m1=document.querySelector('.modal-backdrop .modal'); const st=m1?m1.scrollTop:0;
  document.querySelectorAll('.modal-backdrop').forEach(b=>b.remove());
  await showDarModal(woId);
  if(page && page!=='Component Info'){
    const b=[...document.querySelectorAll('#darTabs button')].find(x=>(x.getAttribute('onclick')||'').includes("'"+page.replace(/'/g,"\\'")+"'"));
    if(b) b.click();
  }
  const m2=document.querySelector('.modal-backdrop .modal'); if(m2) m2.scrollTop=st;
}






async function updateDarComponent(id, field, value){ if(!canEditDar()) return toast('You do not have permission to edit the DAR.'); if(_darLockedNow()) return toast('DAR is completed and locked — click Edit to unlock.'); let v=value; if(field==='inspection_hours'||field==='meas1'||field==='meas2') v=(value===''?null:Number(value)); const patch={}; patch[field]=v; await sb.from('dar_components').update(patch).eq('id',id); _darSavedFlash(); }
async function completeDar(woId, darId){ if(!canEditDar()) return toast('You do not have permission to complete the DAR.');
  const {data:_comps}=await sb.from('dar_components').select('inspection_hours').eq('dar_id',darId);
  const _totalH=(_comps||[]).reduce((a,c)=>a+(Number(c.inspection_hours)||0),0);
  { const _p={status:'Complete', component_hour:_totalH, locked:true, updated_at:nowISO()};
    let {error:_ce}=await sb.from('dar').update(_p).eq('id',darId);
    if(_ce && /locked/.test(_ce.message)){ delete _p.locked; await sb.from('dar').update(_p).eq('id',darId); } } // pre-sql/52 fallback
  const wo=workOrders.find(w=>w.id===woId);
  const patch={date_dar_received:todayISO(), updated_at:nowISO()};
  if(wo && !wo.date_inspection) patch.date_inspection=todayISO();
  await sb.from('work_orders').update(patch).eq('id',woId);
  await setStage(woId,'Inspection',{status:'Done', date_out:todayISO()});
  await loadWorkOrders(); await loadDars(); render(); toast('DAR completed — Inspection + DAR dates stamped.');
}
async function exportDarToExcel(woId){
  const wo=workOrders.find(w=>w.id===woId);
  const res=await ensureDar(woId); if(!res) return; const {hdr,summaryLines,components}=res;
  const wb=new ExcelJS.Workbook(); const ws=wb.addWorksheet('DAR');
  ws.addRow([settings.company_name||'Akaliko PNG Limited']).font={bold:true,size:14};
  ws.addRow(['DAMAGE ASSESSMENT REPORT']).font={bold:true,size:12};
  ws.addRow([]);
  ws.addRow(['Customer', wo?wo.customer:'', '', 'Make & Model', wo?(wo.model||''):'']);
  ws.addRow(['AKALIKO W/O No', wo?wo.wo_number:'', '', 'Asset / Unit No', wo?(wo.unit||''):'']);
  ws.addRow(['Customer PO', wo?(wo.po_number||''):'', '', 'Component Name', wo?(wo.component||''):'']);
  ws.addRow(['RFQ No', wo?(wo.rfq_no||''):'', '', 'Component Part No', wo?(wo.part_number||''):'']);
  ws.addRow(['Arrival Date', wo?(wo.date_received||''):'', '', 'Serial No', wo?(wo.serial_no||wo.wo_number):'']);
  ws.addRow(['Report Date', hdr.report_date||'', '', 'Position', hdr.position||'']);
  ws.addRow(['Component Hour', hdr.component_hour!=null?hdr.component_hour:'', '', 'SMU Hour', hdr.smu_hour!=null?hdr.smu_hour:'']);
  ws.addRow(['Bore ID (mm)', hdr.bore_id_mm!=null?hdr.bore_id_mm:'', '', 'Rod OD (mm)', hdr.rod_od_mm!=null?hdr.rod_od_mm:'']);
  ws.addRow(['Component History', hdr.component_history||'']);
  if(hdr.damage_summary) ws.addRow(['Damage Summary & Repair Recommendation', hdr.damage_summary]);
  ws.addRow([]);
  ws.addRow(['DAMAGE SUMMARY & REPAIR RECOMMENDATION']).font={bold:true};
  styleHeaderRow(ws.addRow(['Sub Component','Component','P/N','Qty','Part Received','Repair Recommendation','Comment']));
  summaryLines.forEach(l=> ws.addRow([l.sub_component!=null?l.sub_component:(l.component||''),l.component||'',l.part_no||'',l.qty!=null?l.qty:'',l.part_received||'',l.repair_recommendation||'',l.comment||'']));
  ws.addRow([]);
  ws.addRow(['COMPONENT INSPECTIONS']).font={bold:true};
  let totalHrs=0;
  components.forEach(cc=>{ totalHrs+=Number(cc.inspection_hours)||0;
    ws.addRow([cc.component + (cc.applicable?'':'  (N/A)')]).font={bold:true};
    ws.addRow(['Inspection hours', cc.inspection_hours!=null?cc.inspection_hours:'']);
    ws.addRow(['Measurements', [cc.meas1,cc.meas2].filter(x=>x!=null&&x!=='').join(' / ')]);
    ws.addRow(['Inspection', cc.inspection||'']);
    ws.addRow(['Remedy', cc.remedy||'']);
    ws.addRow([]);
  });
  ws.addRow(['TOTAL INSPECTION HOURS', totalHrs]).font={bold:true};
  setColumnWidths(ws,20); borderAllUsed(ws);
  await downloadWorkbook(wb,(wo?wo.wo_number:'DAR')+'_DAR.xlsx');
}

function colorBadge(label){
  const t=(label||'').toLowerCase(); let c='b-grey';
  if(t.includes('complete')||t.includes('done')||t.includes('converted')) c='b-green';
  else if(t.includes('not started')||t.includes('awaiting')) c='b-gold';
  else if(t.includes('draft')||t.includes('in progress')||t.includes('in repair')||t.includes('po in progress')) c='b-blue';
  return `<span class="badge ${c}">${esc(label)}</span>`;
}

async function printDar(woId){
  const wo=workOrders.find(w=>w.id===woId); if(!wo) return;
  const res=await ensureDar(woId); if(!res) return; const {hdr,summaryLines,components}=res;
  const {data:docs}=await sb.from('documents').select('*').eq('work_order_id',woId).eq('status','active');
  const photosByComp={};
  await attachPhotoUrls(docs||[]);
  (docs||[]).forEach(d=>{ const m=(d.label||'').match(/^DAR (.+?) Photo/); const u=d._url||d.data_url; if(m && u){ (photosByComp[m[1]]=photosByComp[m[1]]||[]).push(u); } });
  await ensureTemplate('DAR_ASSETS');   // component drawings, loaded on demand
  const A=window.DAR_ASSETS||{};
  const drawings={ 'Rod':[A.barrel,A.rodBarrel].filter(Boolean), 'Barrel':[A.barrel].filter(Boolean) };
  const e=s=>(s==null?'':String(s)).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
  const sumRows=summaryLines.map(l=>`<tr><td>${e(l.sub_component!=null?l.sub_component:l.component)}</td><td>${e(l.component)}</td><td>${e(l.part_no)}</td><td>${l.qty!=null?l.qty:''}</td><td>${e(l.part_received)}</td><td>${e(l.repair_recommendation)}</td><td>${e(l.comment)}</td></tr>`).join('');
  const compHtml=components.map(cc=>{
    const dr=(drawings[cc.component]||[]).map(src=>`<img class="draw" src="${src}">`).join('');
    const ph=(photosByComp[cc.component]||[]).map(src=>`<img class="photo" src="${src}">`).join('');
    const m=(typeof DAR_MEAS!=='undefined'?DAR_MEAS[cc.component]:null)||['',''];
    const head=`<div class="hdr"><img class="logo" src="${A.logo||''}"><div class="co"><b>${e(settings.company_name||'AKALIKO PNG LIMITED')}</b><br>${e(settings.company_address||'')}</div></div>
      <h2>DAMAGE ASSESSMENT REPORT — ${e(cc.component)} ${cc.applicable?'':'(N/A)'}</h2>
      <table class="info"><tr><td><b>Customer:</b> ${e(wo.customer)}</td><td><b>AKALIKO W/O:</b> ${e(wo.wo_number)}</td><td><b>Serial:</b> ${e(wo.serial_no||wo.wo_number)}</td></tr></table>
      <p><b>Inspection hours:</b> ${cc.inspection_hours!=null?cc.inspection_hours:''} &nbsp; ${m[0]?('<b>'+e(m[0])+':</b> '+(cc.meas1!=null?cc.meas1:'')):''} &nbsp; ${m[1]?('<b>'+e(m[1])+':</b> '+(cc.meas2!=null?cc.meas2:'')):''}</p>`;
    if(cc.component==='Rod'){
      const D=cc.detail||{}, R=D.roughness||{}, S=D.straightness||{}, C=D.chrome||{}, SZ=D.sizing||{}, EY=D.eye||{}, ES=(EY.sizing||{});
      const pts=SZ.points||[], epts=ES.points||[];
      const szRows=[...Array(11)].map((_,i)=>{const pt=pts[i]||{};return `<tr><td>${i+1}</td><td>${pt.x!=null?pt.x:''}</td><td>${pt.y!=null?pt.y:''}</td></tr>`;}).join('');
      const eyRows=[...Array(4)].map((_,i)=>{const pt=epts[i]||{};return `<tr><td>${i+1}</td><td>${pt.x!=null?pt.x:''}</td><td>${pt.y!=null?pt.y:''}</td></tr>`;}).join('');
      const topTables=`
        <table class="mtab"><tr><th colspan="2">Roughness</th></tr><tr><td>Ra (&micro;m)</td><td>${R.ra!=null?R.ra:''}</td></tr></table>
        <table class="mtab" style="margin-top:4px"><tr><th colspan="2">Straightness (mm/1m) &mdash; Std Upper ${S.upper!=null?S.upper:'0.5'}</th></tr><tr><td>A</td><td>${S.A!=null?S.A:''}</td></tr><tr><td>B</td><td>${S.B!=null?S.B:''}</td></tr><tr><td>C</td><td>${S.C!=null?S.C:''}</td></tr><tr><td>D</td><td>${S.D!=null?S.D:''}</td></tr></table>
        <table class="mtab" style="margin-top:4px"><tr><th colspan="2">Chrome Thickness (&micro;m) &mdash; Min ${C.min!=null?C.min:50}/Max ${C.max!=null?C.max:250}</th></tr><tr><td>Average</td><td>${C.average!=null?C.average:''}</td></tr><tr><td>Min</td><td>${C.minv!=null?C.minv:''}</td></tr><tr><td>Max</td><td>${C.maxv!=null?C.maxv:''}</td></tr></table>`;
      return `<div class="page">${head}
        <div class="row2"><div class="col-l">${dr||''}</div><div class="col-r">${topTables}</div></div>
        <p><b>Inspection:</b> ${e(cc.inspection)}<br><b>Remedy:</b> ${e(cc.remedy)}</p>
        <div style="margin-top:4px"><b>Overall Sizing (${e(D.unit||'mm')})</b> &mdash; Standard Size: ${e(SZ.standard)}
          <table class="sizetab" style="width:55%"><tr><th>Point</th><th>X axis</th><th>Y axis</th></tr>${szRows}</table></div>
        <div style="margin-top:6px"><b>Rod Eye &mdash; Condition:</b> ${e(EY.condition)}<br><b>Effect:</b> ${e(EY.effect)}<br><b>Recommendation:</b> ${e(EY.recommendation)}
          <table class="sizetab" style="width:40%"><tr><th>Point</th><th>X axis</th><th>Y axis</th></tr>${eyRows}</table></div>
        ${ph?('<div class="photos"><b>Photos:</b><br>'+ph+'</div>'):''}
      </div>`;
    }
    return `<div class="page">${head}
      <p><b>Inspection:</b><br>${e(cc.inspection)}</p>
      <p><b>Remedy:</b><br>${e(cc.remedy)}</p>
      ${dr?('<div class="draws">'+dr+'</div>'):''}
      ${ph?('<div class="photos"><b>Photos:</b><br>'+ph+'</div>'):''}
    </div>`;
  }).join('');
  const html=`<!doctype html><html><head><meta charset="utf-8"><title>DAR ${e(wo.wo_number)}</title>
    <style>
      body{font-family:Arial,sans-serif;color:#111;margin:0;}
      .page{padding:22px 26px;page-break-after:always;}
      .hdr{display:flex;align-items:center;gap:14px;border-bottom:2px solid #0d2e4d;padding-bottom:8px;margin-bottom:10px;}
      .logo{height:44px;} .co{font-size:11px;color:#333;}
      h1{color:#0d2e4d;font-size:18px;margin:6px 0;} h2{color:#0d2e4d;font-size:15px;margin:6px 0;}
      table{border-collapse:collapse;width:100%;font-size:11.5px;margin:6px 0;}
      table.grid td,table.grid th{border:1px solid #999;padding:4px 6px;}
      th{background:#0d2e4d;color:#fff;} .info td{padding:2px 10px 2px 0;font-size:11.5px;}
      .draw{max-width:48%;border:1px solid #ccc;margin:4px;} .photo{max-width:31%;border:1px solid #ccc;margin:3px;vertical-align:top;}
      p{font-size:12px;margin:6px 0;} .draws{margin-top:6px;} .row2{display:flex;gap:12px;align-items:flex-start;} .col-l{flex:1;text-align:center;} .col-r{flex:1;} .mtab{width:100%;} .mtab td,.mtab th{border:1px solid #999;padding:3px 5px;font-size:11px;} .mtab th{background:#0d2e4d;color:#fff;} .sizetab td,.sizetab th{border:1px solid #999;padding:2px 4px;font-size:10.5px;text-align:center;} .sizetab th{background:#0d2e4d;color:#fff;}
    </style></head><body>
    <div class="page">
      <div class="hdr"><img class="logo" src="${A.logo||''}"><div class="co"><b>${e(settings.company_name||'AKALIKO PNG LIMITED')}</b><br>${e(settings.company_address||'')}</div></div>
      <h1>DAMAGE ASSESSMENT REPORT</h1>
      <table class="info">
        <tr><td><b>Customer:</b> ${e(wo.customer)}</td><td><b>Make & Model:</b> ${e(wo.model)}</td></tr>
        <tr><td><b>AKALIKO W/O:</b> ${e(wo.wo_number)}</td><td><b>Asset/Unit:</b> ${e(wo.unit)}</td></tr>
        <tr><td><b>Component:</b> ${e(wo.component)}</td><td><b>Part No:</b> ${e(wo.part_number)}</td></tr>
        <tr><td><b>RFQ:</b> ${e(wo.rfq_no)}</td><td><b>Serial:</b> ${e(wo.serial_no||wo.wo_number)}</td></tr>
        <tr><td><b>Arrival:</b> ${e(wo.date_received)}</td><td><b>Report Date:</b> ${e(hdr.report_date)}</td></tr>
      </table>
      <h2>Damage Summary &amp; Repair Recommendation</h2>
      <table class="grid"><thead><tr><th>Sub Component</th><th>Component</th><th>P/N</th><th>Qty</th><th>Part Received</th><th>Repair Recommendation</th><th>Comment</th></tr></thead><tbody>${sumRows}</tbody></table>
    </div>
    ${compHtml}
    </body></html>`;
  const win=window.open('','_blank');
  if(!win){ toast('Allow pop-ups to print the DAR.'); return; }
  win.document.write(html); win.document.close();
  setTimeout(()=>{ try{ win.focus(); win.print(); }catch(_){} }, 500);
}

async function showCompDetail(compId, compName){
  if(compName==='Barrel') return showBarrelDetail(compId);
  if(compName==='Gland'||compName==='Piston'||compName==='Bolts') return showChecklistDetail(compId, compName);
  if(compName!=='Rod'){ toast('No detail form for '+compName+'.'); return; }
  const {data:cc,error}=await sb.from('dar_components').select('*').eq('id',compId).single();
  if(error){ toast(error.message); return; }
  const D=cc.detail||{}, R=D.roughness||{}, S=D.straightness||{}, C=D.chrome||{}, SZ=D.sizing||{}, EY=D.eye||{}, ES=(EY.sizing||{});
  const pts=SZ.points||[], epts=ES.points||[];
  const g=(o,k,d)=> (o&&o[k]!=null)?o[k]:(d!=null?d:'');
  const szIn=[...Array(6)].map((_,r)=>{const i=r,j=r+6,a=pts[i]||{},b=pts[j]||{};return `<tr><td>${i+1}</td><td><input id="rdSx${i}" type="number" value="${a.x!=null?a.x:''}"></td><td><input id="rdSy${i}" type="number" value="${a.y!=null?a.y:''}"></td><td>${j+1}</td><td><input id="rdSx${j}" type="number" value="${b.x!=null?b.x:''}"></td><td><input id="rdSy${j}" type="number" value="${b.y!=null?b.y:''}"></td></tr>`;}).join('');
  const eyIn=[...Array(2)].map((_,r)=>{const i=r,j=r+2,a=epts[i]||{},b=epts[j]||{};return `<tr><td>${i+1}</td><td><input id="rdEx${i}" type="number" value="${a.x!=null?a.x:''}"></td><td><input id="rdEy${i}" type="number" value="${a.y!=null?a.y:''}"></td><td>${j+1}</td><td><input id="rdEx${j}" type="number" value="${b.x!=null?b.x:''}"></td><td><input id="rdEy${j}" type="number" value="${b.y!=null?b.y:''}"></td></tr>`;}).join('');
  const bd=document.createElement('div'); bd.className='modal-backdrop';
  bd.innerHTML=`<div class="modal wide" style="max-width:840px;max-height:90vh;overflow:auto">
    <h2>Rod — Measurements &amp; Detail</h2>
    <div class="grid grid-2">
      <div class="field"><label>Unit</label><select id="rdUnit"><option ${g(D,'unit','mm')==='mm'?'selected':''}>mm</option><option ${g(D,'unit')==='inch'?'selected':''}>inch</option></select></div>
      <div class="field"><label>Roughness Ra (&micro;m)</label><input id="rdRa" type="number" value="${g(R,'ra')}"></div>
    </div>
    <div class="card" style="background:var(--panel2)"><div class="card-title">Straightness (mm / 1 m)</div>
      <div class="inline-fields" style="flex-wrap:wrap;gap:8px">
        <div class="field" style="width:120px"><label>Standard Upper</label><input id="rdStrUpper" type="number" value="${g(S,'upper',0.5)}"></div>
        <div class="field" style="width:100px"><label>Point A</label><input id="rdStrA" type="number" value="${g(S,'A')}"></div>
        <div class="field" style="width:100px"><label>Point B</label><input id="rdStrB" type="number" value="${g(S,'B')}"></div>
        <div class="field" style="width:100px"><label>Point C</label><input id="rdStrC" type="number" value="${g(S,'C')}"></div>
        <div class="field" style="width:100px"><label>Point D</label><input id="rdStrD" type="number" value="${g(S,'D')}"></div>
      </div></div>
    <div class="card" style="background:var(--panel2)"><div class="card-title">Chrome Thickness (&micro;m)</div>
      <div class="inline-fields" style="flex-wrap:wrap;gap:8px">
        <div class="field" style="width:110px"><label>Tolerance Min</label><input id="rdChMin" type="number" value="${g(C,'min',50)}"></div>
        <div class="field" style="width:110px"><label>Tolerance Max</label><input id="rdChMax" type="number" value="${g(C,'max',250)}"></div>
        <div class="field" style="width:100px"><label>Average</label><input id="rdChAvg" type="number" value="${g(C,'average')}"></div>
        <div class="field" style="width:110px"><label>Measured Min</label><input id="rdChMinV" type="number" value="${g(C,'minv')}"></div>
        <div class="field" style="width:110px"><label>Measured Max</label><input id="rdChMaxV" type="number" value="${g(C,'maxv')}"></div>
      </div></div>
    <div class="card" style="background:var(--panel2)"><div class="card-title">Overall Sizing</div>
      ${_stdCells('rdSizeStd',SZ)}
      <div class="table-wrap" style="max-height:300px;overflow:auto"><table class="meas-tbl"><thead><tr><th>Point</th><th>X axis</th><th>Y axis</th><th>Point</th><th>X axis</th><th>Y axis</th></tr></thead><tbody>${szIn}</tbody></table></div>
    </div>
    <div class="card" style="background:var(--panel2)"><div class="card-title">Rod Eye</div>
      <div class="field"><label>Condition</label><textarea id="rdEyeCond" rows="2">${esc(g(EY,'condition'))}</textarea></div>
      <div class="field"><label>Effect</label><textarea id="rdEyeEff" rows="2">${esc(g(EY,'effect'))}</textarea></div>
      <div class="field"><label>Recommendation</label><textarea id="rdEyeRec" rows="2">${esc(g(EY,'recommendation'))}</textarea></div>
      ${_stdCells('rdEyeStd',ES)}
      <div class="table-wrap"><table class="meas-tbl"><thead><tr><th>Point</th><th>X axis</th><th>Y axis</th><th>Point</th><th>X axis</th><th>Y axis</th></tr></thead><tbody>${eyIn}</tbody></table></div>
    </div>
    <div class="btn-row"><button class="btn" id="rdSave">Save detail</button><button class="btn ghost" id="rdCancel">Cancel</button></div>
  </div>`;
  document.body.appendChild(bd);
  _darLockSubModal(bd);
  bd.querySelector('#rdCancel').onclick=()=>bd.remove();
  bd.querySelector('#rdSave').onclick=async()=>{
    if(!canEditDar()){ toast('You do not have permission to edit inspection detail.'); return; }
    const num=id=>{const v=bd.querySelector('#'+id).value; return v===''?null:Number(v);};
    const txt=id=>bd.querySelector('#'+id).value;
    const detail={
      unit: bd.querySelector('#rdUnit').value,
      roughness:{ ra:num('rdRa') },
      straightness:{ upper:num('rdStrUpper'), A:num('rdStrA'), B:num('rdStrB'), C:num('rdStrC'), D:num('rdStrD') },
      chrome:{ min:num('rdChMin'), max:num('rdChMax'), average:num('rdChAvg'), minv:num('rdChMinV'), maxv:num('rdChMaxV') },
      sizing:Object.assign(_stdRead(bd,'rdSizeStd'), { points:[...Array(12)].map((_,i)=>({x:num('rdSx'+i), y:num('rdSy'+i)})) }),
      eye:{ condition:txt('rdEyeCond'), effect:txt('rdEyeEff'), recommendation:txt('rdEyeRec'),
            sizing:Object.assign(_stdRead(bd,'rdEyeStd'), { points:[...Array(4)].map((_,i)=>({x:num('rdEx'+i), y:num('rdEy'+i)})) }) }
    };
    const {error}=await sb.from('dar_components').update({detail}).eq('id',compId);
    if(error){ toast('Save failed: '+error.message); return; }
    bd.remove(); toast('Rod detail saved.');
  };
}
/* Fallback lists if sql/49 hasn't been run yet (dar_meas_items table missing/empty). */
const DAR_CHECKS={ Gland:['Sizing','Oil Port','Collar'], Piston:['Sizing','Thread Condition'], Bolts:['Socket Bolts','Cushion Sleeve','Seal Kit','Bleeder'] };
/* Values saved under the OLD Bolts titles keep showing under the new ones. */
const DAR_CHECK_LEGACY={ 'Socket Bolts':'Gland Bolts', 'Cushion Sleeve':'Snap Ring', 'Seal Kit':'Retainer Bolts', 'Bleeder':'Retainer' };
/* Fixed cells on the printed form per component; items are written in order.
   Items beyond the printed slots go into the Others/Comments cell. */
const DAR_CHECK_CELLS={ Gland:['K61','K62','K63'], Piston:['K62','K63'], Bolts:['K61','K62','K63','K64'] };
let darMeasItems=[];
async function loadDarMeasItems(){ try{ const {data,error}=await sb.from('dar_meas_items').select('*').order('sort_order'); darMeasItems=error?[]:(data||[]); }catch(_e){ darMeasItems=[]; } }
async function submitAddDarMeasItem(){
  const comp=document.getElementById('newDmiComp').value, title=document.getElementById('newDmiTitle').value.trim();
  if(!title) return toast('Enter an item name.');
  const next=darMeasItems.filter(m=>m.component===comp).length+1;
  const {error}=await sb.from('dar_meas_items').insert({component:comp, title, sort_order:next});
  if(error) return toast('Could not add: '+error.message+(/does not exist/i.test(error.message)?' — run sql/49 first.':''));
  await loadDarMeasItems(); render();
}
async function updateDarMeasItemDb(id, field, value){
  const patch={}; patch[field]=(field==='sort_order')?num(value):value;
  const {error}=await sb.from('dar_meas_items').update(patch).eq('id',id);
  if(error) return toast('Update failed: '+error.message);
  await loadDarMeasItems();
}
async function removeDarMeasItemDb(id){
  const ok=await confirmModal('Remove this measurement item for all future DARs? Existing DAR values are kept.');
  if(!ok) return;
  await sb.from('dar_meas_items').delete().eq('id',id);
  await loadDarMeasItems(); render();
}
function darCheckItems(comp){ const t=darMeasItems.filter(m=>m.component===comp).map(m=>m.title); return t.length?t:(DAR_CHECKS[comp]||[]); }
function darCheckVal(checks, title){ if(checks[title]!=null) return checks[title]; const old=DAR_CHECK_LEGACY[title]; return (old&&checks[old]!=null)?checks[old]:''; }
function darChecklistCellWrites(comp, ch){ const cells=DAR_CHECK_CELLS[comp]||[]; const out=[]; darCheckItems(comp).forEach((title,i)=>{ if(i<cells.length) out.push([cells[i], darCheckVal(ch,title)]); }); return out; }
function darChecklistOverflowComments(comp, ch, comments){
  const cells=DAR_CHECK_CELLS[comp]||[]; const items=darCheckItems(comp);
  const extraDefined=items.slice(cells.length);
  const extraSaved=Object.keys(ch||{}).filter(t=>!items.includes(t) && !Object.values(DAR_CHECK_LEGACY).includes(t));
  const parts=[];
  [...extraDefined,...extraSaved].forEach(t=>{ const v=darCheckVal(ch,t); if(v) parts.push(t+': '+v); });
  const tail=parts.join(' · ');
  return [comments,tail].filter(Boolean).join(' — ');
}
async function showChecklistDetail(compId, compName){
  const {data:cc,error}=await sb.from('dar_components').select('*').eq('id',compId).single();
  if(error){ toast(error.message); return; }
  const D=cc.detail||{}, checks=D.checks||{};
  const items=darCheckItems(compName).slice();
  (D.extra_items||[]).forEach(t=>{ if(!items.includes(t)) items.push(t); });
  const printable=(DAR_CHECK_CELLS[compName]||[]).length;
  const opt=(v)=>['','NA','PASS','FAIL'].map(o=>`<option ${v===o?'selected':''}>${o}</option>`).join('');
  const rowHtml=(it,i)=>`<div class="field" style="width:145px"><label>${esc(it)}${i>=printable?' <span class="small-text">(in Comments)</span>':''}</label><select class="ckSel" data-title="${esc(it)}" style="width:100%">${opt(darCheckVal(checks,it))}</select></div>`;
  const bd=document.createElement('div'); bd.className='modal-backdrop';
  bd.innerHTML=`<div class="modal" style="max-width:640px;max-height:90vh;overflow:auto">
    <h2>${esc(compName)} — Measurements &amp; Detail</h2>
    <div class="card" style="background:var(--panel2)"><div class="card-title">Status <span class="small-text">— default items are managed in Settings</span></div>
      <div id="ckRows" style="display:flex;flex-wrap:wrap;gap:8px">${items.map(rowHtml).join('')}</div>
      <div style="margin-top:6px"><button class="btn sm ghost" id="ckAddItem">+ Add measurement (this DAR only)</button></div></div>
    <div class="field"><label>Others / Comments</label><textarea id="ckComments" rows="3">${esc(D.comments||'')}</textarea></div>
    <div class="btn-row"><button class="btn" id="ckSave">Save detail</button><button class="btn ghost" id="ckCancel">Cancel</button></div>
  </div>`;
  document.body.appendChild(bd);
  _darLockSubModal(bd);
  bd.querySelector('#ckAddItem').onclick=()=>{
    const t=prompt('Measurement / check name:'); if(!t) return;
    const title=t.trim(); if(!title) return;
    if([...bd.querySelectorAll('.ckSel')].some(s=>s.dataset.title.toLowerCase()===title.toLowerCase())) return toast('That item already exists.');
    bd.querySelector('#ckRows').insertAdjacentHTML('beforeend', rowHtml(title, 9999));
  };
  bd.querySelector('#ckCancel').onclick=()=>bd.remove();
  bd.querySelector('#ckSave').onclick=async()=>{
    if(!canEditDar()){ toast('You do not have permission to edit inspection detail.'); return; }
    const checksOut={}; const extra=[];
    bd.querySelectorAll('.ckSel').forEach(s=>{ const t=s.dataset.title, v=s.value; if(v) checksOut[t]=v; if(!darCheckItems(compName).includes(t)) extra.push(t); });
    const detail=Object.assign({}, D, {checks:checksOut, extra_items:extra, comments:bd.querySelector('#ckComments').value});
    const {error}=await sb.from('dar_components').update({detail}).eq('id',compId);
    if(error){ toast('Save failed: '+error.message); return; }
    bd.remove(); toast(compName+' detail saved.');
  };
}
async function showBarrelDetail(compId){
  const {data:cc,error}=await sb.from('dar_components').select('*').eq('id',compId).single();
  if(error){ toast(error.message); return; }
  const D=cc.detail||{}, SZ=D.sizing||{}, EY=D.eye||{}, ES=(EY.sizing||{});
  const pts=SZ.points||[], epts=ES.points||[];
  const g=(o,k)=> (o&&o[k]!=null)?o[k]:'';
  const szIn=[...Array(7)].map((_,r)=>{const i=r,j=r+7,a=pts[i]||{};const left=`<td>${i+1}</td><td><input id="bSx${i}" type="number" value="${a.x!=null?a.x:''}"></td><td><input id="bSy${i}" type="number" value="${a.y!=null?a.y:''}"></td>`;let right=`<td></td><td></td><td></td>`;if(j<13){const b=pts[j]||{};right=`<td>${j+1}</td><td><input id="bSx${j}" type="number" value="${b.x!=null?b.x:''}"></td><td><input id="bSy${j}" type="number" value="${b.y!=null?b.y:''}"></td>`;}return `<tr>${left}${right}</tr>`;}).join('');
  const eyIn=[...Array(2)].map((_,r)=>{const i=r,j=r+2,a=epts[i]||{},b=epts[j]||{};return `<tr><td>${i+1}</td><td><input id="bEx${i}" type="number" value="${a.x!=null?a.x:''}"></td><td><input id="bEy${i}" type="number" value="${a.y!=null?a.y:''}"></td><td>${j+1}</td><td><input id="bEx${j}" type="number" value="${b.x!=null?b.x:''}"></td><td><input id="bEy${j}" type="number" value="${b.y!=null?b.y:''}"></td></tr>`;}).join('');
  const bd=document.createElement('div'); bd.className='modal-backdrop';
  bd.innerHTML=`<div class="modal wide" style="max-width:760px;max-height:90vh;overflow:auto">
    <h2>Barrel — Measurements &amp; Detail</h2>
    <div class="grid grid-2">
      <div class="field"><label>Unit</label><select id="bUnit"><option ${g(D,'unit')==='inch'?'':'selected'}>mm</option><option ${g(D,'unit')==='inch'?'selected':''}>inch</option></select></div>
      <div class="field"><label>Bore ID &Oslash; (mm)</label><input id="bBore" type="number" value="${g(D,'bore')}"></div>
      <div class="field"><label>ID Length (mm)</label><input id="bIdLen" type="number" value="${g(D,'idlen')}"></div>
    </div>
    <div class="card" style="background:var(--panel2)"><div class="card-title">Overall Sizing</div>
      ${_stdCells('bSizeStd',SZ)}
      <div class="table-wrap" style="max-height:300px;overflow:auto"><table class="meas-tbl"><thead><tr><th>Point</th><th>X axis</th><th>Y axis</th><th>Point</th><th>X axis</th><th>Y axis</th></tr></thead><tbody>${szIn}</tbody></table></div>
    </div>
    <div class="card" style="background:var(--panel2)"><div class="card-title">Barrel Eye</div>
      <div class="field"><label>Condition</label><textarea id="bEyeCond" rows="2">${esc(g(EY,'condition'))}</textarea></div>
      <div class="field"><label>Effect</label><textarea id="bEyeEff" rows="2">${esc(g(EY,'effect'))}</textarea></div>
      <div class="field"><label>Recommendation</label><textarea id="bEyeRec" rows="2">${esc(g(EY,'recommendation'))}</textarea></div>
      ${_stdCells('bEyeStd',ES)}
      <div class="table-wrap"><table class="meas-tbl"><thead><tr><th>Point</th><th>X axis</th><th>Y axis</th><th>Point</th><th>X axis</th><th>Y axis</th></tr></thead><tbody>${eyIn}</tbody></table></div>
    </div>
    <div class="btn-row"><button class="btn" id="bSave">Save detail</button><button class="btn ghost" id="bCancel">Cancel</button></div>
  </div>`;
  document.body.appendChild(bd);
  _darLockSubModal(bd);
  bd.querySelector('#bCancel').onclick=()=>bd.remove();
  bd.querySelector('#bSave').onclick=async()=>{
    if(!canEditDar()){ toast('You do not have permission to edit inspection detail.'); return; }
    const num=id=>{const v=bd.querySelector('#'+id).value; return v===''?null:Number(v);};
    const txt=id=>bd.querySelector('#'+id).value;
    const detail=Object.assign({}, D, {
      unit: bd.querySelector('#bUnit').value, bore:num('bBore'), idlen:num('bIdLen'),
      sizing:Object.assign(_stdRead(bd,'bSizeStd'), { points:[...Array(13)].map((_,i)=>({x:num('bSx'+i), y:num('bSy'+i)})) }),
      eye:{ condition:txt('bEyeCond'), effect:txt('bEyeEff'), recommendation:txt('bEyeRec'),
            sizing:Object.assign(_stdRead(bd,'bEyeStd'), { points:[...Array(4)].map((_,i)=>({x:num('bEx'+i), y:num('bEy'+i)})) }) }
    });
    const {error}=await sb.from('dar_components').update({detail}).eq('id',compId);
    if(error){ toast('Save failed: '+error.message); return; }
    bd.remove(); toast('Barrel detail saved.');
  };
}

async function exportDarTemplate(woId){
  if(typeof JSZip==='undefined'){ toast('Zip engine not loaded (refresh).'); return; }
  if(!await ensureTemplate('DAR_TEMPLATE_B64')) return;
  const wo=workOrders.find(w=>w.id===woId); if(!wo) return;
  const res=await ensureDar(woId); if(!res) return; const {hdr,summaryLines,components}=res;
  toast('Building DAR from template...');
  try{
    const totalH=components.reduce((a,c)=>a+(Number(c.inspection_hours)||0),0);
    const S=[['C10',wo.customer],['C11',wo.wo_number],['C12',wo.po_number],['C13',wo.rfq_no],['C14',wo.date_received],['C15',hdr.report_date],
      ['H10',wo.model],['H11',wo.unit],['H12',wo.component],['H13',wo.part_number],['H14',wo.serial_no||wo.wo_number],['H15',totalH],
      ['K13',hdr.position],['K14',hdr.bore_id_mm],['K15',hdr.rod_od_mm],['A21',hdr.component_history],['A28',hdr.damage_summary]];
    // Write the row label (col A) from the app so lines can never misalign with
    // the pre-printed template names. Sub-component shown, main in brackets when different.
    summaryLines.forEach((l,i)=>{ const r=34+i; if(r>52) return;
      const sub=l.sub_component!=null?l.sub_component:(l.component||'');
      const label=(l.component && l.component!==sub)?(sub+' ('+l.component+')'):sub;
      S.push(['A'+r,label],['C'+r,l.part_no],['D'+r,l.qty],['E'+r,l.part_received],['F'+r,l.repair_recommendation],['I'+r,l.comment]); });
    for(let r=34+summaryLines.length; r<=52; r++) S.push(['A'+r,'']); // blank leftover pre-printed names
    if(summaryLines.length>19) toast('Warning: '+(summaryLines.length-19)+' summary line(s) did not fit the printed form (19 rows max) — they are in the app but NOT on the printout.');
    const R=[]; const rod=components.find(c=>c.component==='Rod');
    if(rod){
      R.push(['C9',wo.customer],['C10',wo.wo_number],['C11',wo.po_number],['C12',wo.date_received],['C13',hdr.report_date],['H9','Rod'],['H10',wo.part_number],['H11',wo.model],['H12',wo.serial_no||wo.wo_number],['H13',rod.inspection_hours],['K11',hdr.rod_od_mm],
        ['C82',wo.customer],['C83',wo.wo_number],['C84',wo.po_number],['C85',wo.date_received],['C86',hdr.report_date],['H82','Rod'],['H83',wo.part_number],['H84',wo.model],['H85',wo.serial_no||wo.wo_number],['H86',rod.inspection_hours],['K84',hdr.rod_od_mm],
        ['A18',[rod.inspection,_exMeasText(rod.detail)].filter(Boolean).join('\n')],['A21',rod.remedy]);
      const D=rod.detail||{},Ro=D.roughness||{},St=D.straightness||{},C=D.chrome||{},SZ=D.sizing||{},EY=D.eye||{},ES=(EY.sizing||{});
      R.push(['J90',Ro.ra],['J96',St.A],['J97',St.B],['J98',St.C],['J99',St.D],['J102',C.average],['J103',C.minv],['J104',C.maxv],['C106',SZ.standard_x!=null?SZ.standard_x:SZ.standard],['E106',SZ.standard_y],
        ['A122',EY.condition],['A124',EY.effect],['A126',EY.recommendation],['C128',ES.standard_x!=null?ES.standard_x:ES.standard],['E128',ES.standard_y]);
      (SZ.points||[]).forEach((pt,i)=>{ if(i<12){ R.push(['C'+(108+i),pt.x],['E'+(108+i),pt.y]); if(i===11&&(pt.x!=null||pt.y!=null)) R.push(['A119',12]); } });
      (ES.points||[]).forEach((pt,i)=>{ if(i<4){ R.push(['C'+(130+i),pt.x],['E'+(130+i),pt.y]); } });
    }
    // ---- Barrel ----
    const B=[]; const bComp=components.find(c=>c.component==='Barrel');
    if(bComp){ const d=bComp.detail||{}, SZ=d.sizing||{}, EY=d.eye||{}, ES=(EY.sizing||{});
      B.push(['C9',wo.customer],['C10',wo.wo_number],['C11',wo.po_number],['C12',wo.date_received],['C13',hdr.report_date],
        ['H9','Barrel'],['H10',wo.part_number],['H11',wo.model],['H12',wo.serial_no||wo.wo_number],['H13',bComp.inspection_hours],
        ['K11',d.bore],['K12',d.idlen],['C99',SZ.standard_x!=null?SZ.standard_x:SZ.standard],['E99',SZ.standard_y],['A116',EY.condition],['A118',EY.effect],['A120',EY.recommendation],['C122',ES.standard_x!=null?ES.standard_x:ES.standard],['E122',ES.standard_y],
        ['A18',[bComp.inspection,_exMeasText(d)].filter(Boolean).join('\n')],['A21',bComp.remedy]);
      B.push(['C77',wo.customer],['C78',wo.wo_number],['C79',wo.po_number],['C80',wo.date_received],['C81',hdr.report_date],['H77','Barrel'],['H78',wo.part_number],['H79',wo.model],['H80',wo.serial_no||wo.wo_number],['H81',bComp.inspection_hours],['K79',d.bore],['K80',d.idlen]);
      (SZ.points||[]).forEach((pt,i)=>{ if(i<13){ B.push(['C'+(101+i),pt.x],['E'+(101+i),pt.y]); } });
      (ES.points||[]).forEach((pt,i)=>{ if(i<4){ B.push(['C'+(124+i),pt.x],['E'+(124+i),pt.y]); } });
    }
    // ---- Gland ----
    const G=[]; const gComp=components.find(c=>c.component==='Gland');
    if(gComp){ const d=gComp.detail||{}, ch=d.checks||{};
      G.push(['C9',wo.customer],['C10',wo.wo_number],['C11',wo.po_number],['C12',wo.date_received],['C13',hdr.report_date],
        ['H9','Gland'],['H10',wo.part_number],['H11',wo.model],['H12',wo.serial_no||wo.wo_number],['H13',gComp.inspection_hours],
        ['K11',gComp.meas1],['A18',gComp.inspection],['A21',gComp.remedy]);
      if(gComp.meas2!=null) G.push(['I12','ID LENGTH (mm)'],['K12',gComp.meas2]);
      G.push(...darChecklistCellWrites('Gland', ch));
      { const _cm=darChecklistOverflowComments('Gland', ch, d.comments); if(_cm) G.push(['I65',_cm]); }
    }
    // ---- Piston (header cells are formulas -> only hours + checks) ----
    const Pi=[]; const pComp=components.find(c=>c.component==='Piston');
    if(pComp){ const d=pComp.detail||{}, ch=d.checks||{};
      Pi.push(['C9',wo.customer],['C10',wo.wo_number],['C11',wo.po_number],['C12',wo.date_received],['C13',hdr.report_date],
        ['H9','Piston'],['H10',wo.part_number],['H11',wo.model],['H12',wo.serial_no||wo.wo_number],
        ['H13',pComp.inspection_hours],['A18',pComp.inspection],['A21',pComp.remedy]);
      Pi.push(...darChecklistCellWrites('Piston', ch));
      { const _cm=darChecklistOverflowComments('Piston', ch, d.comments); if(_cm) Pi.push(['I66',_cm]); }
    }
    // ---- Bolts ----
    const Bo=[]; const boComp=components.find(c=>c.component==='Bolts');
    if(boComp){ const d=boComp.detail||{}, ch=d.checks||{};
      Bo.push(['C9',wo.customer],['C10',wo.wo_number],['C11',wo.po_number],['C12',wo.date_received],['C13',hdr.report_date],
        ['H9','Bolts'],['H10',wo.part_number],['H11',wo.model],['H12',wo.serial_no||wo.wo_number],['H13',boComp.inspection_hours],
        ['A18',boComp.inspection],['A21',boComp.remedy]);
      Bo.push(...darChecklistCellWrites('Bolts', ch));
      { const _cm=darChecklistOverflowComments('Bolts', ch, d.comments); if(_cm) Bo.push(['I66',_cm]); }
    }
    // ---- Photos: place up to 4 per area into each sheet's picture region (2x2 grid) ----
    const {data:_photoRows}=await sb.from('dar_photos').select('*').eq('dar_id',hdr.id).order('sort_order');
    const REG={ 'Rod|main':[0,24,8,42],'Rod|eye':[0,44,8,62],'Barrel|main':[0,25,8,42],'Barrel|eye':[0,48,8,64],'Gland|main':[0,26,7,56],'Piston|main':[0,26,7,54],'Bolts|main':[0,24,8,49] };
    const _byKey={}; (_photoRows||[]).forEach(pr=>{ const k=pr.component+'|'+(pr.area||'main'); (_byKey[k]=_byKey[k]||[]).push(pr); });
    const imgs=[]; const _embedJobs=[];
    Object.keys(_byKey).forEach(k=>{ const box=REG[k]; if(!box) return; const c0=box[0],r0=box[1],c1=box[2],r1=box[3]; const cm=Math.floor((c0+c1)/2), rm=Math.floor((r0+r1)/2);
      const quad=[[c0,r0,cm,rm],[cm,r0,c1,rm],[c0,rm,cm,r1],[cm,rm,c1,r1]]; const sheet=k.split('|')[0];
      _byKey[k].slice(0,4).forEach((pr,i)=>{ const q=quad[i];
        _embedJobs.push({row:pr, sheet, q}); }); });
    for(const j of _embedJobs){
      const im=await photoBase64(j.row); if(!im) continue;
      imgs.push({sheet:j.sheet, b64:im.b64, ext:im.ext, fromCol:j.q[0],fromRow:j.q[1],toCol:j.q[2],toRow:j.q[3]});
    }
    const blob=await fillTemplateSurgical(window.DAR_TEMPLATE_B64,{Summary:S, Rod:R, Barrel:B, Gland:G, Piston:Pi, Bolts:Bo}, undefined, imgs);
    dlBlob(blob, wo.wo_number+'_DAR.xlsx');
    toast('DAR exported — matches your template (drawings intact).');
  }catch(e){ toast('DAR export failed: '+e.message); }
}

// 2026-07-28 letterhead (FORMS/DAT FORM.xlsx), rows 10-51: each row has its own
// pair of real checkbox shapes (drawing1.xml <xdr:sp> rectangles) sitting over
// the pre-printed "...Yes...No" text in column D — checking one means stamping
// an X onto that shape, NOT overwriting the D-cell text (which would blank out
// whichever label isn't chosen). Map = excel row -> {yes shape id, no shape id},
// extracted directly from the template's drawing1.xml. Do not hand-edit; if the
// template file changes, these ids must be re-extracted.
const DAT_AVAIL_BOX_IDS={
  10:{yes:1144,no:1135},11:{yes:1136,no:1137},12:{yes:1138,no:1139},13:{yes:1140,no:1141},
  14:{yes:1142,no:1143},15:{yes:1145,no:1146},16:{yes:1151,no:1158},17:{yes:1159,no:1160},
  18:{yes:1161,no:1162},19:{yes:1163,no:1164},20:{yes:1165,no:1166},21:{yes:1167,no:1168},
  22:{yes:1169,no:1170},23:{yes:1171,no:1172},24:{yes:1173,no:1174},25:{yes:1175,no:1176},
  26:{yes:1180,no:1187},27:{yes:1188,no:1189},28:{yes:1190,no:1191},29:{yes:1192,no:1193},
  30:{yes:1194,no:1195},31:{yes:1196,no:1197},32:{yes:1198,no:1199},33:{yes:2,no:4},
  34:{yes:5,no:6},35:{yes:7,no:8},36:{yes:9,no:10},37:{yes:11,no:12},38:{yes:13,no:14},
  39:{yes:15,no:16},40:{yes:17,no:18},41:{yes:19,no:20},42:{yes:21,no:22},43:{yes:23,no:24},
  44:{yes:25,no:26},45:{yes:27,no:28},46:{yes:29,no:30},47:{yes:31,no:32},48:{yes:33,no:34},
  49:{yes:35,no:36},50:{yes:37,no:38},51:{yes:39,no:40}
};
// Qty Available (column E) is centered on every row EXCEPT these — the template
// itself has inconsistent styling across three separate style ids, none of
// which have a matching centered twin except one:
//   - rows 24-32: style 16 (general/left) -> swap to style 15, its identical-
//     bordered centered twin that's already in the template.
//   - rows 33-50: style 63 (general/left) -> no centered twin exists, so we
//     clone it (border+font preserved, horizontal:center added) as new style
//     id 115.
//   - row 51: style 13 (general/left, unique closing bottom-border) -> also no
//     twin, cloned as new style id 114.
// New ids assume the template's cellXfs count is 114 (2026-07-28 file, verified
// via direct XML inspection). If FORMS/DAT FORM.xlsx is ever replaced again,
// re-derive DAT_E_STYLE_SWAP / DAT_E_STYLE_CLONE_XFS from the new file — do not
// hand-edit blind.
const DAT_E_STYLE_SWAP={
  24:15,25:15,26:15,27:15,28:15,29:15,30:15,31:15,32:15,
  33:115,34:115,35:115,36:115,37:115,38:115,39:115,40:115,41:115,42:115,43:115,44:115,45:115,46:115,47:115,48:115,49:115,50:115,
  51:114
};
const DAT_E_STYLE_CLONE_XFS=[
  '<xf numFmtId="0" fontId="12" fillId="0" borderId="35" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>', // -> id 114 (row 51, was style 13)
  '<xf numFmtId="0" fontId="12" fillId="0" borderId="41" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>'  // -> id 115 (rows 33-50, was style 63)
];
async function exportDatTemplate(woId){
  if(typeof JSZip==='undefined'){ toast('Zip engine not loaded (refresh).'); return; }
  if(!await ensureTemplate('DAT_TEMPLATE_B64')) return;
  const wo=workOrders.find(w=>w.id===woId); if(!wo) return;
  const res=await ensureDat(woId); if(!res) return; const {hdr,lines}=res;
  toast('Building DAT from template...');
  try{
    // 42 genuinely blank component rows (10-51), no fixed names — straight
    // positional fill, in whatever order the lines are on screen.
    const MAX_ROWS=42;
    const E=[['I1','DAT-DSY-001'],['I3',hdr.revision],['H5',wo.wo_number],['H6',wo.model],['H7',wo.component],['H8',hdr.no_of_hours]];
    const printable=lines.filter(l=>l.component||l.part_no||l.qty_available!=null||l.qty_missing!=null||l.availability||l.condition);
    const fits=printable.slice(0,MAX_ROWS), overflow=printable.slice(MAX_ROWS);
    const ticks=[];
    fits.forEach((l,i)=>{
      const r=10+i;
      E.push(['A'+r,l.component],['C'+r,l.part_no],['E'+r,l.qty_available,DAT_E_STYLE_SWAP[r]],['F'+r,l.qty_missing],['H'+r,l.condition]);
      // D{r} is left untouched — it already carries the printed "Yes ... No"
      // placeholder text; we tick the matching checkbox shape instead.
      const box=DAT_AVAIL_BOX_IDS[r];
      if(box){ if(l.availability==='Yes') ticks.push(box.yes); else if(l.availability==='No') ticks.push(box.no); }
    });
    E.push(['E53',hdr.prepared_by],['H53',hdr.sighted_by]);
    let commentsText=hdr.additional_comments||'';
    let overflowTxt='';
    if(overflow.length){
      overflowTxt=overflow.map(l=>l.component||'(unnamed)').join(', ');
      commentsText=(commentsText?commentsText+' — ':'')+'Also on this cylinder (form only has '+MAX_ROWS+' rows): '+overflowTxt;
    }
    if(commentsText) E.push(['A52','Additional Comments: '+commentsText]);
    const blob=await fillTemplateSurgical(window.DAT_TEMPLATE_B64,{'Incoming Cylinder Checklist':E}, ticks, null, DAT_E_STYLE_CLONE_XFS);
    dlBlob(blob, wo.wo_number+'_DAT_Disassembly.xlsx');
    toast(overflow.length
      ? overflow.length+' component(s) beyond the form\'s '+MAX_ROWS+' rows were listed in Additional Comments instead: '+overflowTxt
      : 'DAT exported — matches your template (drawings intact).');
  }catch(e){ toast('DAT export failed: '+e.message); }
}

/* ===================== Template fill (surgical, preserves drawings) ===================== */
function dlBlob(blob,name){ const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download=name; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url); }
function _colNum(c){ let n=0; for(const ch of c) n=n*26+(ch.charCodeAt(0)-64); return n; }
function _escX(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
function setCellXml(xml,ref,value,styleOverride){
  const mm=ref.match(/^([A-Z]+)(\d+)$/); if(!mm) return xml; const col=mm[1], row=mm[2], colNum=_colNum(col);
  const isNum=(typeof value==='number')||/^-?\d+(\.\d+)?$/.test(String(value).trim());
  const rowRe=new RegExp('<row r="'+row+'"[^>]*>'); const m=rowRe.exec(xml);
  const mk=st=> isNum ? '<c r="'+ref+'"'+st+'><v>'+value+'</v></c>'
                      : '<c r="'+ref+'"'+st+' t="inlineStr"><is><t xml:space="preserve">'+_escX(value)+'</t></is></c>';
  const ov=styleOverride!=null?(' s="'+styleOverride+'"'):null;
  if(!m) return xml;
  const cellRe=new RegExp('<c r="'+ref+'"([^>]*?)(/>|>[\\s\\S]*?</c>)');
  const cm=cellRe.exec(xml);
  if(cm){ const sM=cm[1].match(/\ss="\d+"/); return xml.slice(0,cm.index)+mk(ov!=null?ov:(sM?sM[0]:''))+xml.slice(cm.index+cm[0].length); }
  const rowStart=m.index+m[0].length; const endIdx=xml.indexOf('</row>',rowStart); if(endIdx===-1) return xml;
  const inner=xml.slice(rowStart,endIdx); let insertAt=endIdx;
  for(const c of inner.matchAll(/<c r="([A-Z]+)\d+"/g)){ if(_colNum(c[1])>colNum){ insertAt=rowStart+c.index; break; } }
  return xml.slice(0,insertAt)+mk(ov!=null?ov:'')+xml.slice(insertAt);
}
function tickBoxXml(xml,id){ const i=xml.indexOf('<xdr:cNvPr id="'+id+'"'); if(i<0) return xml; const e=xml.indexOf('</xdr:spPr>',i); if(e<0) return xml; const pos=e+'</xdr:spPr>'.length; const tx='<xdr:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="900" b="1"/><a:t>X</a:t></a:r></a:p></xdr:txBody>'; return xml.slice(0,pos)+tx+xml.slice(pos); }
async function fillTemplateSurgical(b64, editsBySheet, tickShapeIds, images, styleAppendXf){
  const bin=atob(b64); const bytes=new Uint8Array(bin.length); for(let i=0;i<bin.length;i++) bytes[i]=bin.charCodeAt(i);
  const zip=await JSZip.loadAsync(bytes.buffer);
  const wbxml=await zip.file('xl/workbook.xml').async('string');
  const rels=await zip.file('xl/_rels/workbook.xml.rels').async('string');
  const ridToTarget={};
  for(const rel of rels.matchAll(/<Relationship\b[^>]*>/g)){ const tag=rel[0]; const id=(tag.match(/Id="(rId\d+)"/)||[])[1]; const tgt=(tag.match(/Target="([^"]+)"/)||[])[1]; if(id&&tgt) ridToTarget[id]=tgt; }
  const nameToFile={};
  for(const sh of wbxml.matchAll(/<sheet\b[^>]*?\/?>/g)){ const tag=sh[0]; const nm=(tag.match(/name="([^"]+)"/)||[])[1]; const rid=(tag.match(/r:id="(rId\d+)"/)||[])[1]; if(nm&&rid){ const t=ridToTarget[rid]||''; nameToFile[nm]='xl/'+t.replace(/^\/?xl\//,''); } }
  // Append any style clones the caller needs (e.g. a centered variant of a
  // border-only style) BEFORE cells reference them by index.
  if(styleAppendXf && styleAppendXf.length && zip.file('xl/styles.xml')){
    let stx=await zip.file('xl/styles.xml').async('string');
    const cm=/<cellXfs count="(\d+)">/.exec(stx);
    if(cm){
      const newCount=parseInt(cm[1],10)+styleAppendXf.length;
      stx=stx.replace(cm[0], '<cellXfs count="'+newCount+'">');
      stx=stx.replace('</cellXfs>', styleAppendXf.join('')+'</cellXfs>');
      zip.file('xl/styles.xml', stx);
    }
  }
  for(const sheet in editsBySheet){
    const f=nameToFile[sheet]; if(!f||!zip.file(f)) continue;
    let xml=await zip.file(f).async('string');
    for(const edit of editsBySheet[sheet]){ const ref=edit[0], val=edit[1], sOv=edit[2]; if(val!=null && val!=='') xml=setCellXml(xml,ref,val,sOv); }
    zip.file(f,xml);
  }
  if(tickShapeIds && tickShapeIds.length){
    const df='xl/drawings/drawing1.xml';
    if(zip.file(df)){ let dx=await zip.file(df).async('string'); tickShapeIds.forEach(id=>{ dx=tickBoxXml(dx,id); }); zip.file(df,dx); }
  }
  // ---- Embed photos into sheet drawings (media + rels + twoCellAnchor) ----
  if(images && images.length){
    let ct=await zip.file('[Content_Types].xml').async('string');
    if(!/Extension="jpeg"/.test(ct)) ct=ct.replace('</Types>','<Default Extension="jpeg" ContentType="image/jpeg"/></Types>');
    if(!/Extension="jpg"/.test(ct))  ct=ct.replace('</Types>','<Default Extension="jpg" ContentType="image/jpeg"/></Types>');
    zip.file('[Content_Types].xml', ct);
    const drawCache={}; let gk=0;
    for(const im of images){
      const wsf=nameToFile[im.sheet]; if(!wsf||!zip.file(wsf)) continue;
      const wsx=await zip.file(wsf).async('string');
      const dm=wsx.match(/<drawing r:id="(rId\d+)"\s*\/>/); if(!dm) continue;
      const wsrelf=wsf.replace(/worksheets\/([^/]+)$/,'worksheets/_rels/$1.rels');
      let dfile=null;
      if(zip.file(wsrelf)){ const wsr=await zip.file(wsrelf).async('string');
        const tm=wsr.match(new RegExp('Id="'+dm[1]+'"[^>]*Target="([^"]+)"'));
        if(tm) dfile='xl/'+tm[1].replace(/^\.\.\//,'');
      }
      if(!dfile||!zip.file(dfile)) continue;
      if(!drawCache[dfile]){
        const relsPath=dfile.replace(/drawings\/([^/]+)$/,'drawings/_rels/$1.rels');
        drawCache[dfile]={ xml:await zip.file(dfile).async('string'), relsPath,
          rels: zip.file(relsPath)? await zip.file(relsPath).async('string')
            : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>' };
      }
      const dc=drawCache[dfile];
      gk++; const ext=(im.ext||'png').toLowerCase();
      const mediaName='photo_'+Date.now()+'_'+gk+'.'+ext;
      const bin=atob(im.b64); const arr=new Uint8Array(bin.length); for(let i=0;i<bin.length;i++) arr[i]=bin.charCodeAt(i);
      zip.file('xl/media/'+mediaName, arr);
      const rid='rId'+(9000+gk);
      dc.rels=dc.rels.replace('</Relationships>','<Relationship Id="'+rid+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/'+mediaName+'"/></Relationships>');
      const anc='<xdr:twoCellAnchor editAs="oneCell">'
        +'<xdr:from><xdr:col>'+im.fromCol+'</xdr:col><xdr:colOff>38100</xdr:colOff><xdr:row>'+im.fromRow+'</xdr:row><xdr:rowOff>19050</xdr:rowOff></xdr:from>'
        +'<xdr:to><xdr:col>'+im.toCol+'</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>'+im.toRow+'</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>'
        +'<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="'+(6000+gk)+'" name="Photo '+gk+'"/>'
        +'<xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>'
        +'<xdr:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="'+rid+'"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>'
        +'<xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>';
      dc.xml=dc.xml.replace('</xdr:wsDr>', anc+'</xdr:wsDr>');
    }
    for(const dfile in drawCache){ const dc=drawCache[dfile]; zip.file(dfile,dc.xml); zip.file(dc.relsPath,dc.rels); }
  }
  // We may have replaced formula cells with literals -> drop the stale calcChain so Excel rebuilds it
  // (otherwise Excel shows a "problem with content / recover" prompt), and force a recalc on open.
  if(zip.file('xl/calcChain.xml')){
    zip.remove('xl/calcChain.xml');
    const ctf='[Content_Types].xml';
    if(zip.file(ctf)){ let ct=await zip.file(ctf).async('string'); ct=ct.replace(/<Override[^>]*calcChain\.xml"[^>]*\/>/g,''); zip.file(ctf,ct); }
    const wrf='xl/_rels/workbook.xml.rels';
    if(zip.file(wrf)){ let wr=await zip.file(wrf).async('string'); wr=wr.replace(/<Relationship[^>]*Target="calcChain\.xml"[^>]*\/>/g,''); zip.file(wrf,wr); }
  }
  { const wf='xl/workbook.xml';
    if(zip.file(wf)){ let wbx=await zip.file(wf).async('string');
      if(/<calcPr[^>]*\/>/.test(wbx)) wbx=wbx.replace(/<calcPr([^>]*?)\/>/, (m,a)=> a.includes('fullCalcOnLoad')?m:'<calcPr'+a+' fullCalcOnLoad="1"/>');
      else if(/<calcPr[^>]*>/.test(wbx)) wbx=wbx.replace(/<calcPr([^>]*?)>/, (m,a)=> a.includes('fullCalcOnLoad')?m:'<calcPr'+a+' fullCalcOnLoad="1">');
      else wbx=wbx.replace('</workbook>','<calcPr fullCalcOnLoad="1"/></workbook>');
      zip.file(wf,wbx);
    }
  }
  return await zip.generateAsync({type:'blob', mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}

/* ===================== Expose entry point ===================== */
window.WIP = { boot };
