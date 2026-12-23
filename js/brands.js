/* Branding Planner — 타브랜드 리스트 (BRAND ARCHIVE)
   참고 브랜드 인스타그램 계정 아카이브 · 로그인 없이 누구나 작성/수정 (brands, brand_categories 테이블) */
(function(){
  "use strict";
  const BP = window.BP;
  if(!BP) return;
  const $ = id => document.getElementById(id);
  const esc = s => BP.escapeHtml(String(s==null ? "" : s));
  const sb = ()=> BP.sb;
  const uid = ()=> BP.uid();

  let brands = [], cats = [];
  let loaded = false, started = false;
  let q = "", catFilter = "all", favOnly = false;
  let sort = load("bp_brand_sort", "recent");
  let editing = null;        // 모달에서 수정 중인 브랜드 (새 브랜드면 null)

  function load(k, d){ try{ return localStorage.getItem(k) || d; }catch(e){ return d; } }
  function save(k, v){ try{ localStorage.setItem(k, v); }catch(e){} }

  /* ---------- 계정명 · URL 정리 ---------- */
  // "@folnua_official", "instagram.com/folnua_official/", "https://www.instagram.com/folnua_official?igsh=.." → "folnua_official"
  function normHandle(v){
    let s = String(v||"").trim();
    const m = s.match(/instagram\.com\/([^/?#\s]+)/i);
    if(m) s = m[1];
    return s.replace(/^@+/, "").replace(/\/+$/, "").trim();
  }
  const handleKey = h => normHandle(h).toLowerCase();
  function igUrl(b){
    if(b.ig_url && /^https?:\/\//i.test(b.ig_url)) return b.ig_url;
    const h = normHandle(b.ig_handle);
    return h ? `https://www.instagram.com/${encodeURIComponent(h)}/` : "";
  }
  function safeUrl(u){
    const s = String(u||"").trim();
    if(!s) return "";
    if(/^https?:\/\//i.test(s)) return s;
    if(/^[\w.-]+\.[a-z]{2,}/i.test(s)) return "https://" + s;
    return "";
  }

  /* ---------- 저장 상태 표시 ---------- */
  let pending = 0, saveTimer = null;
  function setSave(state){
    const el = $("brand-save"); if(!el) return;
    clearTimeout(saveTimer);
    el.className = "arc-save" + (state ? " is-"+state : "");
    el.textContent = state==="saving" ? "저장 중…" : state==="saved" ? "저장됨" : state==="error" ? "저장 실패 · 다시 시도해 주세요" : "";
    if(state==="saved") saveTimer = setTimeout(()=> setSave(""), 1800);
  }
  async function saving(p){
    pending++; setSave("saving");
    let res;
    try{ res = await p; }catch(e){ res = { error:e }; }
    pending--;
    if(res && res.error){ console.error(res.error); setSave("error"); }
    else if(!pending) setSave("saved");
    return res || {};
  }

  /* ---------- 불러오기 · 실시간 ---------- */
  async function loadAll(){
    const [b, c] = await Promise.all([
      sb().from("brands").select("*").order("created_at", { ascending:false }),
      sb().from("brand_categories").select("*").order("sort", { ascending:true })
    ]);
    if(b.error || c.error){
      console.error(b.error || c.error);
      const list = $("brand-list");
      if(list) list.innerHTML = `<div class="arc-empty">타브랜드 리스트를 불러오지 못했어요. 데이터베이스 설정(01_schema.sql)을 확인해 주세요.</div>`;
      return;
    }
    brands = b.data || [];
    cats = (c.data || []).sort((x,y)=> (x.sort||0)-(y.sort||0) || String(x.name).localeCompare(String(y.name)));
    loaded = true;
    render();
  }
  let reloadTimer = null;
  function subscribe(){
    const again = ()=>{ clearTimeout(reloadTimer); reloadTimer = setTimeout(loadAll, 250); };
    try{
      sb().channel("brands-changes")
        .on("postgres_changes", { event:"*", schema:"public", table:"brands" }, again)
        .on("postgres_changes", { event:"*", schema:"public", table:"brand_categories" }, again)
        .subscribe();
    }catch(e){ console.warn(e); }
  }

  /* ---------- 목록 ---------- */
  function visible(){
    const k = q.trim().toLowerCase();
    let list = brands.filter(b=> !b.deleted_at);
    if(catFilter==="none") list = list.filter(b=> !b.category);
    else if(catFilter!=="all") list = list.filter(b=> b.category===catFilter);
    if(favOnly) list = list.filter(b=> b.favorite);
    if(k) list = list.filter(b=> [b.name, b.ig_handle, normHandle(b.ig_handle)].join(" ").toLowerCase().includes(k));
    if(sort==="name") list.sort((a,b)=> String(a.name||a.ig_handle).localeCompare(String(b.name||b.ig_handle), "ko"));
    else list.sort((a,b)=> String(b.created_at||"").localeCompare(String(a.created_at||"")));
    return list;
  }
  const ICON = {
    star: '<svg viewBox="0 0 16 16"><path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z"/></svg>',
    link: '<svg viewBox="0 0 16 16"><path d="M6.6 9.4l2.8-2.8"/><path d="M7.3 4.6l1-1a2.6 2.6 0 013.7 3.7l-1 1"/><path d="M8.7 11.4l-1 1a2.6 2.6 0 01-3.7-3.7l1-1"/></svg>',
    ext: '<svg viewBox="0 0 16 16"><path d="M9.5 2.5h4v4"/><path d="M13.5 2.5L7.5 8.5"/><path d="M12 9.5v3a1 1 0 01-1 1H3.5a1 1 0 01-1-1V5a1 1 0 011-1h3"/></svg>',
    more: '<svg viewBox="0 0 16 16"><circle cx="3.5" cy="8" r="1.1"/><circle cx="8" cy="8" r="1.1"/><circle cx="12.5" cy="8" r="1.1"/></svg>'
  };

  function render(){
    if(!loaded) return;
    renderFilters();
    const list = $("brand-list"); if(!list) return;
    const rows = visible();
    const total = brands.filter(b=> !b.deleted_at).length;
    $("brand-count").textContent = `${total}개`;
    list.innerHTML = "";
    if(!rows.length){
      list.innerHTML = `<div class="arc-empty">${total ? "조건에 맞는 브랜드가 없어요." : "아직 등록된 브랜드가 없어요. 오른쪽 위 '+ 브랜드 추가'로 시작해 보세요."}</div>`;
      return;
    }
    const head = document.createElement("div");
    head.className = "brand-row brand-head";
    head.innerHTML = `<span></span><span>브랜드</span><span>인스타그램</span><span>카테고리</span><span>참고 포인트</span><span>게시물</span><span></span>`;
    list.appendChild(head);
    rows.forEach(b=> list.appendChild(row(b)));
  }

  function renderFilters(){
    const box = $("brand-cats"); if(!box) return;
    const used = new Set(brands.filter(b=> !b.deleted_at).map(b=> b.category||""));
    const items = [["all","전체"], ...cats.map(c=> [c.name, c.name])];
    if(used.has("")) items.push(["none","미분류"]);
    if(catFilter!=="all" && !items.some(([v])=> v===catFilter)) catFilter = "all";
    box.innerHTML = "";
    items.forEach(([v, label])=>{
      const b = document.createElement("button");
      b.type = "button"; b.className = "arc-chip" + (catFilter===v ? " active" : "");
      b.textContent = label;
      b.setAttribute("aria-pressed", String(catFilter===v));
      b.addEventListener("click", ()=>{ catFilter = v; render(); });
      box.appendChild(b);
    });
    const fav = $("brand-fav-only");
    fav.classList.toggle("active", favOnly); fav.setAttribute("aria-pressed", String(favOnly));
    $("brand-sort").value = sort;
  }

  function row(b){
    const el = document.createElement("div");
    el.className = "brand-row" + (b.favorite ? " is-fav" : "");
    el.dataset.id = b.id;

    const star = document.createElement("button");
    star.type = "button"; star.className = "arc-icon brand-star" + (b.favorite ? " on" : "");
    star.innerHTML = ICON.star;
    star.title = b.favorite ? "즐겨찾기 해제" : "즐겨찾기";
    star.setAttribute("aria-label", star.title);
    star.setAttribute("aria-pressed", String(!!b.favorite));
    star.addEventListener("click", e=>{ e.stopPropagation(); patch(b, { favorite: !b.favorite }); });

    const name = document.createElement("button");
    name.type = "button"; name.className = "brand-name";
    name.textContent = b.name || normHandle(b.ig_handle) || "(이름 없음)";
    name.title = "클릭해서 수정";
    name.addEventListener("click", ()=> openEditor(b));

    const h = normHandle(b.ig_handle), url = igUrl(b);
    const ig = document.createElement(url ? "a" : "span");
    ig.className = "brand-ig";
    if(url){ ig.href = url; ig.target = "_blank"; ig.rel = "noopener noreferrer"; ig.title = "새 탭에서 인스타그램 열기"; }
    ig.innerHTML = h ? `@${esc(h)}<span class="brand-ext" aria-hidden="true">${ICON.ext}</span>` : `<span class="arc-faint">—</span>`;

    const cat = document.createElement("span");
    cat.className = "brand-cat";
    cat.textContent = b.category || "";

    const note = document.createElement("span");
    note.className = "brand-note";
    note.textContent = b.note || "";
    note.title = b.note || "";

    const posts = (Array.isArray(b.post_urls) ? b.post_urls : []).map(p=> typeof p==="string" ? { url:p } : p).filter(p=> safeUrl(p && p.url));
    const pb = document.createElement("button");
    pb.type = "button"; pb.className = "brand-posts" + (posts.length ? "" : " empty");
    pb.innerHTML = posts.length ? `${ICON.link}<span>${posts.length}</span>` : "";
    pb.title = posts.length ? "참고 게시물 링크 보기" : "";
    pb.disabled = !posts.length;
    pb.addEventListener("click", e=>{ e.stopPropagation(); openPosts(pb, posts); });

    const more = document.createElement("button");
    more.type = "button"; more.className = "arc-icon brand-more";
    more.innerHTML = ICON.more; more.title = "더보기"; more.setAttribute("aria-label", "더보기");
    more.addEventListener("click", e=>{ e.stopPropagation(); openMenu(more, [["edit","수정"], ["del","삭제","danger"]], v=>{ if(v==="edit") openEditor(b); else removeBrand(b); }); });

    el.append(star, name, ig, cat, note, pb, more);
    el.addEventListener("dblclick", e=>{ if(!e.target.closest("a,button")) openEditor(b); });
    return el;
  }

  async function patch(b, fields){
    Object.assign(b, fields, { updated_at:new Date().toISOString() });
    render();
    const res = await saving(sb().from("brands").update(Object.assign({}, fields, { updated_at:b.updated_at })).eq("id", b.id));
    if(res.error) loadAll();
    return res;
  }
  async function removeBrand(b){
    if(!confirm(`'${b.name || normHandle(b.ig_handle)}' 브랜드를 삭제할까요?`)) return;
    const now = new Date().toISOString();
    await patch(b, { deleted_at: now });
    BP.toast("브랜드를 삭제했어요", { label:"되돌리기", run: ()=> patch(b, { deleted_at:null }) }, 7000);
  }

  /* ---------- 작은 팝업 (더보기 · 게시물 링크) ---------- */
  let popEl = null, popOff = null;
  function closePop(){ if(popEl){ popEl.remove(); popEl = null; } if(popOff){ document.removeEventListener("mousedown", popOff, true); popOff = null; } }
  function showPop(anchor, el){
    closePop();
    el.classList.add("arc-pop");
    document.body.appendChild(el); popEl = el;
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight;
    let left = Math.min(r.right - w, window.innerWidth - w - 8); left = Math.max(8, left);
    let top = r.bottom + 4; if(top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 4);
    el.style.left = left + "px"; el.style.top = top + "px";
    popOff = e=>{ if(!el.contains(e.target) && e.target!==anchor) closePop(); };
    setTimeout(()=> document.addEventListener("mousedown", popOff, true), 0);
  }
  function openMenu(anchor, items, onPick){
    const el = document.createElement("div");
    items.forEach(([v, label, kind])=>{
      const b = document.createElement("button");
      b.type = "button"; b.className = "arc-pop-item" + (kind==="danger" ? " danger" : "");
      b.textContent = label;
      b.addEventListener("click", ()=>{ closePop(); onPick(v); });
      el.appendChild(b);
    });
    showPop(anchor, el);
  }
  function openPosts(anchor, posts){
    const el = document.createElement("div");
    el.classList.add("brand-post-pop");
    posts.forEach((p, i)=>{
      const a = document.createElement("a");
      a.className = "arc-pop-item"; a.href = safeUrl(p.url); a.target = "_blank"; a.rel = "noopener noreferrer";
      a.textContent = p.memo ? p.memo : `게시물 ${i+1} · ${safeUrl(p.url).replace(/^https?:\/\/(www\.)?/, "").slice(0, 38)}`;
      a.title = safeUrl(p.url);
      a.addEventListener("click", ()=> closePop());
      el.appendChild(a);
    });
    showPop(anchor, el);
  }
  document.addEventListener("keydown", e=>{ if(e.key==="Escape") closePop(); });
  window.addEventListener("scroll", closePop, true);

  /* ---------- 추가 · 수정 모달 ---------- */
  function catOptions(current){
    const names = cats.map(c=> c.name);
    if(current && !names.includes(current)) names.push(current);
    return `<option value="">미분류</option>` + names.map(n=> `<option value="${esc(n)}"${n===current ? " selected" : ""}>${esc(n)}</option>`).join("");
  }
  function postRow(p){
    const r = document.createElement("div");
    r.className = "brand-post-edit";
    r.innerHTML = `<input type="url" class="bp-url" placeholder="https://www.instagram.com/p/..." value="${esc(p && p.url || "")}" aria-label="참고 게시물 URL">
      <input type="text" class="bp-memo" placeholder="메모 (선택)" value="${esc(p && p.memo || "")}" aria-label="게시물 메모">
      <button type="button" class="arc-icon bp-del" title="이 링크 빼기" aria-label="이 링크 빼기">✕</button>`;
    r.querySelector(".bp-del").addEventListener("click", ()=> r.remove());
    return r;
  }
  function openEditor(b){
    editing = b || null;
    $("brand-modal-title").textContent = b ? "브랜드 수정" : "브랜드 추가";
    $("brand-name").value = b ? (b.name||"") : "";
    $("brand-handle").value = b ? normHandle(b.ig_handle) : "";
    $("brand-url").value = b ? (b.ig_url||"") : "";
    $("brand-cat").innerHTML = catOptions(b ? b.category : (catFilter!=="all" && catFilter!=="none" ? catFilter : ""));
    $("brand-note").value = b ? (b.note||"") : "";
    $("brand-fav").checked = b ? !!b.favorite : false;
    const posts = $("brand-posts-edit"); posts.innerHTML = "";
    const list = b && Array.isArray(b.post_urls) ? b.post_urls.map(p=> typeof p==="string" ? { url:p } : p) : [];
    (list.length ? list : [{}]).forEach(p=> posts.appendChild(postRow(p)));
    $("brand-dup").hidden = true;
    $("brand-delete").hidden = !b;
    BP.openModal("brand-modal");
    setTimeout(()=> (b ? $("brand-note") : $("brand-name")).focus(), 30);
  }
  function findDup(handle, selfId){
    const k = handleKey(handle);
    if(!k) return null;
    return brands.find(x=> x.id!==selfId && handleKey(x.ig_handle)===k) || null;
  }
  function checkDup(){
    const d = findDup($("brand-handle").value, editing && editing.id);
    const box = $("brand-dup");
    if(d && !d.deleted_at){
      box.hidden = false;
      box.innerHTML = `이미 등록된 계정이에요 · <b>${esc(d.name || normHandle(d.ig_handle))}</b> <button type="button" class="arc-link" id="brand-dup-open">그 브랜드 열기</button>`;
      $("brand-dup-open").addEventListener("click", ()=> openEditor(d));
    } else box.hidden = true;
    return d;
  }
  async function submitEditor(e){
    e.preventDefault();
    const name = $("brand-name").value.trim();
    const handle = normHandle($("brand-handle").value);
    if(!name && !handle){ BP.toast("브랜드명이나 인스타그램 계정을 입력해 주세요"); $("brand-name").focus(); return; }
    const dup = checkDup();
    if(dup && !dup.deleted_at){ $("brand-handle").focus(); return; }
    const urlIn = safeUrl($("brand-url").value);
    const posts = [...document.querySelectorAll("#brand-posts-edit .brand-post-edit")].map(r=> ({ url: safeUrl(r.querySelector(".bp-url").value), memo: r.querySelector(".bp-memo").value.trim() })).filter(p=> p.url).map(p=> p.memo ? p : { url:p.url });
    const fields = {
      name, ig_handle: handle,
      ig_url: urlIn || (handle ? `https://www.instagram.com/${handle}/` : ""),
      category: $("brand-cat").value || null,
      note: $("brand-note").value.trim(),
      post_urls: posts,
      favorite: $("brand-fav").checked,
      updated_at: new Date().toISOString()
    };
    if(dup && dup.deleted_at){
      // 예전에 삭제한 같은 계정이 남아 있으면 그 기록을 비우고 새로 저장
      await saving(sb().from("brands").delete().eq("id", dup.id));
      brands = brands.filter(x=> x.id!==dup.id);
    }
    if(editing){
      const res = await patch(editing, fields);
      if(res.error){ if(res.error.code==="23505") BP.toast("이미 등록된 계정이에요"); return; }
    } else {
      const row = Object.assign({ id: uid(), created_at: new Date().toISOString(), deleted_at:null }, fields);
      brands.unshift(row); render();
      const res = await saving(sb().from("brands").insert(row));
      if(res.error){
        brands = brands.filter(x=> x.id!==row.id); render();
        BP.toast(res.error.code==="23505" ? "이미 등록된 계정이에요" : "저장하지 못했어요. 다시 시도해 주세요");
        return;
      }
    }
    BP.closeModal("brand-modal");
  }

  /* ---------- 카테고리 관리 ---------- */
  function openCats(){
    renderCatList();
    BP.openModal("brand-cat-modal");
  }
  function renderCatList(){
    const box = $("brand-cat-list"); box.innerHTML = "";
    cats.forEach((c, i)=>{
      const n = brands.filter(b=> !b.deleted_at && b.category===c.name).length;
      const r = document.createElement("div");
      r.className = "arc-list-row";
      r.innerHTML = `<input type="text" value="${esc(c.name)}" aria-label="카테고리 이름"><span class="arc-faint">${n}개</span>
        <button type="button" class="arc-icon up" title="위로" aria-label="위로"${i===0 ? " disabled" : ""}>↑</button>
        <button type="button" class="arc-icon del" title="삭제" aria-label="삭제">✕</button>`;
      const inp = r.querySelector("input");
      const commit = async ()=>{
        const v = inp.value.trim();
        if(!v || v===c.name){ inp.value = c.name; return; }
        if(cats.some(x=> x!==c && x.name.toLowerCase()===v.toLowerCase())){ BP.toast("같은 이름의 카테고리가 있어요"); inp.value = c.name; return; }
        const old = c.name; c.name = v;
        brands.forEach(b=>{ if(b.category===old) b.category = v; });
        await saving(sb().from("brand_categories").update({ name:v }).eq("id", c.id));
        await saving(sb().from("brands").update({ category:v }).eq("category", old));   // 이 카테고리의 브랜드도 함께 이름 변경
        render(); renderCatList();
      };
      inp.addEventListener("keydown", e=>{ if(e.key==="Enter"){ e.preventDefault(); inp.blur(); } if(e.key==="Escape"){ inp.value = c.name; inp.blur(); } });
      inp.addEventListener("blur", commit);
      r.querySelector(".up").addEventListener("click", async ()=>{
        const prev = cats[i-1]; if(!prev) return;
        cats[i-1] = c; cats[i] = prev;
        cats.forEach((x, k)=> x.sort = k);
        renderCatList(); render();
        await saving(Promise.all([
          sb().from("brand_categories").update({ sort:c.sort }).eq("id", c.id),
          sb().from("brand_categories").update({ sort:prev.sort }).eq("id", prev.id)
        ]).then(rs=> rs.find(x=> x.error) || {}));
      });
      r.querySelector(".del").addEventListener("click", async ()=>{
        if(!confirm(n ? `'${c.name}' 카테고리를 삭제할까요? 이 카테고리의 브랜드 ${n}개는 '미분류'가 돼요.` : `'${c.name}' 카테고리를 삭제할까요?`)) return;
        cats = cats.filter(x=> x!==c);
        brands.forEach(b=>{ if(b.category===c.name) b.category = null; });
        await saving(sb().from("brands").update({ category:null }).eq("category", c.name));
        await saving(sb().from("brand_categories").delete().eq("id", c.id));
        render(); renderCatList();
      });
      box.appendChild(r);
    });
  }
  async function addCat(){
    const inp = $("brand-cat-new");
    const v = inp.value.trim().toUpperCase();
    if(!v) return;
    if(cats.some(x=> x.name.toLowerCase()===v.toLowerCase())){ BP.toast("이미 있는 카테고리예요"); return; }
    const row = { id: uid(), name: v, sort: cats.length };
    cats.push(row); inp.value = "";
    renderCatList(); render();
    const res = await saving(sb().from("brand_categories").insert(row));
    if(res.error){ cats = cats.filter(x=> x!==row); renderCatList(); render(); }
  }

  /* ---------- 시작 ---------- */
  function bind(){
    $("brand-search").addEventListener("input", e=>{ q = e.target.value; render(); });
    $("brand-fav-only").addEventListener("click", ()=>{ favOnly = !favOnly; render(); });
    $("brand-sort").addEventListener("change", e=>{ sort = e.target.value; save("bp_brand_sort", sort); render(); });
    $("brand-add").addEventListener("click", ()=> openEditor(null));
    $("brand-cats-manage").addEventListener("click", openCats);
    $("brand-form").addEventListener("submit", submitEditor);
    $("brand-handle").addEventListener("input", ()=> checkDup());
    $("brand-handle").addEventListener("blur", ()=>{ const v = $("brand-handle").value; if(/instagram\.com/i.test(v) && !$("brand-url").value) $("brand-url").value = safeUrl(v); $("brand-handle").value = normHandle(v); checkDup(); });
    $("brand-post-add").addEventListener("click", ()=>{ const r = postRow({}); $("brand-posts-edit").appendChild(r); r.querySelector("input").focus(); });
    $("brand-delete").addEventListener("click", async ()=>{ if(!editing) return; const b = editing; BP.closeModal("brand-modal"); await removeBrand(b); });
    $("brand-cat-add").addEventListener("click", addCat);
    $("brand-cat-new").addEventListener("keydown", e=>{ if(e.key==="Enter"){ e.preventDefault(); addCat(); } });
  }
  function start(){
    if(started) return; started = true;
    bind(); loadAll(); subscribe();
  }
  document.addEventListener("bp:tab", e=>{ if(e.detail==="brands") BP.onReady(start); });
  // 처음부터 이 탭이 열려 있는 경우
  if(document.querySelector('.tab-btn[data-tab="brands"].active')) BP.onReady(start);
})();
