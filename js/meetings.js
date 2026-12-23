/* Branding Planner — 회의록 (MEETING NOTES)
   로그인 없이 누구나 작성/수정 (meetings, meeting_types 테이블) · 자동 저장 */
(function(){
  "use strict";
  const BP = window.BP;
  if(!BP) return;
  const $ = id => document.getElementById(id);
  const esc = s => BP.escapeHtml(String(s==null ? "" : s));
  const sb = ()=> BP.sb;
  const uid = ()=> BP.uid();
  const TEAM = ["수진","지민","유나"];
  const WD = ["일","월","화","수","목","금","토"];
  const SECTIONS = [
    ["agenda", "주요 안건", "이번 회의에서 다룰 안건"],
    ["discussion", "논의 내용", "논의한 내용을 자유롭게 기록"],
    ["decisions", "결정 사항", "결정된 내용 · 체크리스트로 정리"]
  ];

  let meetings = [], types = [];
  let loaded = false, started = false;
  let q = "", typeFilter = "all";
  let sortDesc = load("bp_meeting_sort", "desc") !== "asc";
  let currentId = null;

  function load(k, d){ try{ return localStorage.getItem(k) || d; }catch(e){ return d; } }
  function save(k, v){ try{ localStorage.setItem(k, v); }catch(e){} }
  function today(){ return new Intl.DateTimeFormat("en-CA", { timeZone:"Asia/Seoul" }).format(new Date()); }
  function dow(d){ return new Date(d+"T00:00:00Z").getUTCDay(); }
  function fmtDate(d){ if(!d) return ""; const [y,m,dd] = d.split("-"); return `${y}.${m}.${dd} (${WD[dow(d)]})`; }

  /* ---------- 서식 있는 텍스트: 허용한 태그만 남기기 (누구나 수정 가능한 데이터라 안전하게) ---------- */
  const ALLOWED = new Set(["P","DIV","BR","B","STRONG","I","EM","U","S","STRIKE","UL","OL","LI","A","SPAN"]);
  function safeHref(h){ const s = String(h||"").trim(); return /^https?:\/\//i.test(s) ? s : (/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(s) ? "https://"+s : ""); }
  function sanitize(html){
    const tpl = document.createElement("template");
    tpl.innerHTML = String(html||"");
    const walk = node=>{
      [...node.childNodes].forEach(ch=>{
        if(ch.nodeType===3) return;
        if(ch.nodeType!==1){ ch.remove(); return; }
        walk(ch);
        if(!ALLOWED.has(ch.tagName)){
          if(["SCRIPT","STYLE","IFRAME","OBJECT","EMBED","SVG","MATH","TEMPLATE"].includes(ch.tagName)) ch.remove();
          else ch.replaceWith(...ch.childNodes);
          return;
        }
        const keep = {};
        if(ch.tagName==="A"){ const h = safeHref(ch.getAttribute("href")); if(h){ keep.href = h; keep.target = "_blank"; keep.rel = "noopener noreferrer"; } }
        if(ch.tagName==="UL" && ch.classList.contains("mn-check")) keep.class = "mn-check";
        if(ch.tagName==="LI" && ch.hasAttribute("data-checked")) keep["data-checked"] = ch.getAttribute("data-checked")==="true" ? "true" : "false";
        [...ch.attributes].forEach(a=> ch.removeAttribute(a.name));
        Object.entries(keep).forEach(([k,v])=> ch.setAttribute(k, v));
      });
    };
    walk(tpl.content);
    return tpl.innerHTML;
  }
  const plain = html=>{ const d = document.createElement("div"); d.innerHTML = sanitize(html).replace(/<\/(li|p|div)>|<br\s*\/?>/gi, " $&"); return (d.textContent||"").replace(/\s+/g, " ").trim(); };
  const isBlank = html=> !plain(html) && !/data-checked/.test(html||"");

  // 기본 회의록 양식
  function template(){
    return {
      agenda: "<ul><li><br></li></ul>",
      discussion: "<ul><li><br></li></ul>",
      decisions: '<ul class="mn-check"><li data-checked="false"><br></li></ul>'
    };
  }

  /* ---------- 저장 상태 ---------- */
  let pending = 0, saveTimer = null;
  function setSave(state){
    const el = $("meeting-save"); if(!el) return;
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
    const [m, t] = await Promise.all([
      sb().from("meetings").select("*").order("date", { ascending:false }),
      sb().from("meeting_types").select("*").order("sort", { ascending:true })
    ]);
    if(m.error || t.error){
      console.error(m.error || t.error);
      $("meeting-list").innerHTML = `<div class="arc-empty">회의록을 불러오지 못했어요. 데이터베이스 설정(01_schema.sql)을 확인해 주세요.</div>`;
      return;
    }
    const prev = new Map(meetings.map(x=> [x.id, x]));
    meetings = (m.data||[]).map(x=>{
      // 내가 지금 고치고 있는(아직 저장 전) 회의록은 화면 값을 유지
      const p = prev.get(x.id);
      return (p && p._dirty) ? p : x;
    });
    types = (t.data||[]).sort((a,b)=> (a.sort||0)-(b.sort||0));
    loaded = true;
    renderList();
    const cur = current();
    if(cur && !editorBusy()) renderEditor();
    else if(!cur && currentId){ currentId = null; renderEditor(); }
  }
  let reloadTimer = null;
  function subscribe(){
    const again = ()=>{ clearTimeout(reloadTimer); reloadTimer = setTimeout(loadAll, 300); };
    try{
      sb().channel("meetings-changes")
        .on("postgres_changes", { event:"*", schema:"public", table:"meetings" }, again)
        .on("postgres_changes", { event:"*", schema:"public", table:"meeting_types" }, again)
        .subscribe();
    }catch(e){ console.warn(e); }
  }
  // 편집 중(포커스가 편집 영역 안)이면 다른 사람의 변경으로 화면을 다시 그리지 않음
  const editorBusy = ()=> { const ed = $("meeting-editor"); return ed && ed.contains(document.activeElement) && document.activeElement!==document.body; };
  const current = ()=> meetings.find(x=> x.id===currentId && !x.deleted_at) || null;

  /* ---------- 목록 ---------- */
  function visible(){
    const k = q.trim().toLowerCase();
    let list = meetings.filter(x=> !x.deleted_at);
    if(typeFilter!=="all") list = list.filter(x=> (x.type||"")===typeFilter);
    if(k) list = list.filter(x=> [x.title, x.type, (x.attendees||[]).join(" "), plain(x.agenda), plain(x.discussion), plain(x.decisions), (x.links||[]).map(l=> (l.label||"")+" "+(l.url||"")).join(" ")].join(" ").toLowerCase().includes(k));
    list.sort((a,b)=> (sortDesc ? -1 : 1) * (String(a.date).localeCompare(String(b.date)) || String(a.created_at||"").localeCompare(String(b.created_at||""))));
    return list;
  }
  function renderList(){
    if(!loaded) return;
    renderFilters();
    const box = $("meeting-list");
    const list = visible();
    const total = meetings.filter(x=> !x.deleted_at).length;
    $("meeting-count").textContent = `${total}개`;
    box.innerHTML = "";
    if(!list.length){
      box.innerHTML = `<div class="arc-empty">${total ? "조건에 맞는 회의록이 없어요." : "아직 작성한 회의록이 없어요.<br>'+ 새 회의록'으로 시작해 보세요."}</div>`;
      return;
    }
    list.forEach(m=>{
      const b = document.createElement("button");
      b.type = "button";
      b.className = "meeting-item" + (m.id===currentId ? " active" : "");
      b.dataset.id = m.id;
      const snippet = plain(m.decisions) || plain(m.agenda) || plain(m.discussion);
      b.innerHTML = `<span class="mi-top"><span class="mi-date">${esc(fmtDate(m.date))}</span>${m.type ? `<span class="mi-type">${esc(m.type)}</span>` : ""}</span>
        <span class="mi-title">${esc(m.title || "제목 없는 회의록")}</span>
        ${snippet ? `<span class="mi-snippet">${esc(snippet.slice(0, 90))}</span>` : ""}`;
      b.addEventListener("click", ()=> open(m.id));
      box.appendChild(b);
    });
  }
  function renderFilters(){
    const sel = $("meeting-type-filter");
    const names = types.map(t=> t.name);
    if(typeFilter!=="all" && !names.includes(typeFilter)) typeFilter = "all";
    sel.innerHTML = `<option value="all">유형 전체</option>` + names.map(n=> `<option value="${esc(n)}"${n===typeFilter ? " selected" : ""}>${esc(n)}</option>`).join("");
    const s = $("meeting-sort");
    s.textContent = sortDesc ? "최신순" : "오래된순";
    s.title = sortDesc ? "날짜 오래된 순으로 보기" : "날짜 최신 순으로 보기";
  }

  /* ---------- 편집 화면 ---------- */
  function open(id){
    flush();
    currentId = id;
    document.getElementById("tab-meetings").classList.toggle("is-editing", !!id);
    renderList(); renderEditor();
    const pane = $("meeting-editor"); if(pane) pane.scrollTop = 0;
  }
  function renderEditor(){
    const pane = $("meeting-editor");
    const m = current();
    document.getElementById("tab-meetings").classList.toggle("is-editing", !!m);
    if(!m){
      pane.innerHTML = `<div class="arc-empty meeting-placeholder">왼쪽에서 회의록을 고르거나 '+ 새 회의록'을 눌러 주세요.</div>`;
      return;
    }
    const typeNames = types.map(t=> t.name);
    if(m.type && !typeNames.includes(m.type)) typeNames.push(m.type);
    const others = (m.attendees||[]).filter(a=> !TEAM.includes(a));
    pane.innerHTML = `
      <div class="me-bar">
        <button type="button" class="arc-text-btn me-back" aria-label="목록으로">‹ 목록</button>
        <span class="arc-save" id="meeting-save" aria-live="polite"></span>
        <span class="me-bar-right">
          <button type="button" class="arc-text-btn" id="me-dup" title="이 회의록을 복제해서 새로 만들기">복제</button>
          <button type="button" class="arc-text-btn danger" id="me-del" title="회의록 삭제">삭제</button>
        </span>
      </div>
      <input type="text" class="me-title" id="me-title" placeholder="회의 제목" value="${esc(m.title||"")}" aria-label="회의 제목">
      <div class="me-meta">
        <label class="me-field"><span>날짜</span><input type="date" id="me-date" value="${esc(m.date||"")}"></label>
        <label class="me-field"><span>유형</span><select id="me-type"><option value="">선택 안 함</option>${typeNames.map(n=> `<option value="${esc(n)}"${n===m.type ? " selected" : ""}>${esc(n)}</option>`).join("")}</select></label>
        <div class="me-field me-att"><span>참석자</span>
          <span class="me-att-picks">${TEAM.map(n=> `<button type="button" class="arc-chip sm${(m.attendees||[]).includes(n) ? " active" : ""}" data-att="${n}" aria-pressed="${(m.attendees||[]).includes(n)}">${n}</button>`).join("")}</span>
          <input type="text" id="me-att-other" placeholder="그 외 참석자 (쉼표로 구분)" value="${esc(others.join(", "))}" aria-label="그 외 참석자">
        </div>
      </div>
      ${SECTIONS.map(([k, label, ph])=> `
        <section class="me-sec" data-sec="${k}">
          <h4>${label}</h4>
          <div class="mn-wrap">
            <div class="mn-toolbar" role="toolbar" aria-label="${label} 서식">
              <button type="button" class="mn-btn" data-cmd="bold" title="굵게 (Ctrl+B)"><b>B</b></button>
              <button type="button" class="mn-btn" data-cmd="insertUnorderedList" title="글머리 기호">•</button>
              <button type="button" class="mn-btn" data-cmd="insertOrderedList" title="번호 목록">1.</button>
              <button type="button" class="mn-btn" data-cmd="checklist" title="체크리스트">☑</button>
              <button type="button" class="mn-btn" data-cmd="link" title="링크 넣기">🔗</button>
              <span class="mn-linkbox" hidden><input type="url" placeholder="https:// 붙여넣고 Enter" aria-label="링크 주소"></span>
            </div>
            <div class="mn-editor" contenteditable="true" role="textbox" aria-multiline="true" aria-label="${label}" data-ph="${ph}" data-field="${k}">${sanitize(m[k]||"")}</div>
          </div>
        </section>`).join("")}
      <section class="me-sec">
        <h4>첨부 링크</h4>
        <div class="me-links" id="me-links"></div>
        <div class="me-link-add">
          <input type="url" id="me-link-url" placeholder="https:// 링크 주소" aria-label="링크 주소">
          <input type="text" id="me-link-label" placeholder="이름 (선택)" aria-label="링크 이름">
          <button type="button" class="arc-text-btn" id="me-link-add">+ 추가</button>
        </div>
      </section>`;
    bindEditor(m);
    renderLinks(m);
  }

  function renderLinks(m){
    const box = $("me-links"); if(!box) return;
    box.innerHTML = "";
    (m.links||[]).forEach((l, i)=>{
      const href = safeHref(l.url);
      if(!href) return;
      const r = document.createElement("div");
      r.className = "me-link";
      r.innerHTML = `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(href)}">${esc(l.label || href.replace(/^https?:\/\/(www\.)?/, ""))}</a>
        <button type="button" class="arc-icon" title="링크 빼기" aria-label="링크 빼기">✕</button>`;
      r.querySelector("button").addEventListener("click", ()=>{ m.links = (m.links||[]).filter((_, k)=> k!==i); renderLinks(m); queue(m, "links"); });
      box.appendChild(r);
    });
    if(!(m.links||[]).length) box.innerHTML = `<span class="arc-faint">등록된 링크가 없어요</span>`;
  }

  /* ---------- 자동 저장: 바뀐 칸만 0.8초 뒤 저장 ---------- */
  const dirty = new Map();   // id → Set(field)
  let flushTimer = null;
  function queue(m, field){
    m._dirty = true;
    if(!dirty.has(m.id)) dirty.set(m.id, new Set());
    dirty.get(m.id).add(field);
    setSave("saving");
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flush, 800);
  }
  function flush(){
    clearTimeout(flushTimer);
    const jobs = [...dirty.entries()]; dirty.clear();
    jobs.forEach(([id, fields])=>{
      const m = meetings.find(x=> x.id===id); if(!m) return;
      const payload = { updated_at: new Date().toISOString() };
      fields.forEach(f=> payload[f] = m[f]);
      m.updated_at = payload.updated_at;
      saving(sb().from("meetings").update(payload).eq("id", id)).then(res=>{
        if(!dirty.has(id)) m._dirty = false;
        if(res.error) setSave("error");
      });
    });
    renderList();
  }
  window.addEventListener("beforeunload", ()=> flush());
  document.addEventListener("visibilitychange", ()=>{ if(document.hidden) flush(); });

  function bindEditor(m){
    const pane = $("meeting-editor");
    pane.querySelector(".me-back").addEventListener("click", ()=> open(null));
    $("me-dup").addEventListener("click", ()=> duplicate(m));
    $("me-del").addEventListener("click", ()=> remove(m));
    const title = $("me-title");
    title.addEventListener("input", ()=>{ m.title = title.value; queue(m, "title"); });
    title.addEventListener("keydown", e=>{ if(e.key==="Enter" && !e.isComposing){ e.preventDefault(); pane.querySelector(".mn-editor").focus(); } });
    $("me-date").addEventListener("change", e=>{ if(!e.target.value) return; m.date = e.target.value; queue(m, "date"); });
    $("me-type").addEventListener("change", e=>{ m.type = e.target.value || null; queue(m, "type"); });
    const setAtt = ()=>{
      const picked = [...pane.querySelectorAll("[data-att].active")].map(b=> b.dataset.att);
      const others = $("me-att-other").value.split(/[,，、]/).map(s=> s.trim()).filter(Boolean).filter(s=> !TEAM.includes(s));
      m.attendees = [...new Set([...picked, ...others])];
      queue(m, "attendees");
    };
    pane.querySelectorAll("[data-att]").forEach(b=> b.addEventListener("click", ()=>{ b.classList.toggle("active"); b.setAttribute("aria-pressed", String(b.classList.contains("active"))); setAtt(); }));
    $("me-att-other").addEventListener("input", setAtt);
    const addLink = ()=>{
      const url = safeHref($("me-link-url").value);
      if(!url){ BP.toast("링크 주소를 확인해 주세요"); $("me-link-url").focus(); return; }
      m.links = [...(m.links||[]), Object.assign({ url }, $("me-link-label").value.trim() ? { label:$("me-link-label").value.trim() } : {})];
      $("me-link-url").value = ""; $("me-link-label").value = "";
      renderLinks(m); queue(m, "links");
      $("me-link-url").focus();
    };
    $("me-link-add").addEventListener("click", addLink);
    ["me-link-url","me-link-label"].forEach(id=> $(id).addEventListener("keydown", e=>{ if(e.key==="Enter" && !e.isComposing){ e.preventDefault(); addLink(); } }));
    pane.querySelectorAll(".mn-wrap").forEach(w=> mountEditor(w, m));
  }

  /* ---------- 간단한 서식 편집기 (굵게 · 글머리 · 번호 · 체크리스트 · 링크) ---------- */
  function mountEditor(wrap, m){
    const ed = wrap.querySelector(".mn-editor");
    const field = ed.dataset.field;
    const linkbox = wrap.querySelector(".mn-linkbox");
    const linkInput = linkbox.querySelector("input");
    let saved = null;
    const syncEmpty = ()=> ed.classList.toggle("is-empty", isBlank(ed.innerHTML));
    syncEmpty();
    const commit = ()=>{ syncEmpty(); m[field] = sanitize(ed.innerHTML); queue(m, field); };
    const saveRange = ()=>{ const s = window.getSelection(); if(s.rangeCount && ed.contains(s.anchorNode)) saved = s.getRangeAt(0).cloneRange(); };
    const restore = ()=>{ ed.focus(); if(saved){ const s = window.getSelection(); s.removeAllRanges(); s.addRange(saved); } };
    ["keyup","mouseup","input"].forEach(ev=> ed.addEventListener(ev, saveRange));
    ed.addEventListener("input", ()=>{ fixChecklist(ed); commit(); });
    ed.addEventListener("paste", e=>{
      e.preventDefault();
      const t = (e.clipboardData || window.clipboardData).getData("text/plain");
      document.execCommand("insertText", false, t);
    });
    // 체크리스트: 왼쪽 네모 클릭 → 완료 토글 / 링크 클릭 → 새 탭
    ed.addEventListener("click", e=>{
      const a = e.target.closest("a[href]");
      if(a && ed.contains(a)){ e.preventDefault(); window.open(a.href, "_blank", "noopener"); return; }
      const li = e.target.closest("ul.mn-check > li");
      if(li && ed.contains(li)){
        const r = li.getBoundingClientRect();
        if(e.clientX < r.left + 2){   // ::before 네모 영역 (li 왼쪽 바깥)
          li.dataset.checked = li.dataset.checked==="true" ? "false" : "true";
          commit();
        }
      }
    });
    ed.addEventListener("keydown", e=>{
      if(e.key==="Enter" && !e.isComposing){
        // 체크리스트에서 새 줄은 항상 '안 한 일'로 시작
        setTimeout(()=>{ const li = caretLi(ed); if(li && li.parentElement.classList.contains("mn-check") && !li.textContent.trim()) li.dataset.checked = "false"; commit(); }, 0);
      }
    });
    wrap.querySelectorAll(".mn-btn").forEach(btn=>{
      btn.addEventListener("mousedown", e=> e.preventDefault());
      btn.addEventListener("click", ()=>{
        const cmd = btn.dataset.cmd;
        if(cmd==="link"){
          saveRange();
          linkbox.hidden = !linkbox.hidden;
          wrap.classList.toggle("link-open", !linkbox.hidden);
          if(!linkbox.hidden){ linkInput.value = ""; linkInput.focus(); }
          return;
        }
        restore();
        if(cmd==="checklist") toggleChecklist(ed);
        else {
          document.execCommand(cmd, false, null);
          // 일반 목록으로 바꾸면 체크리스트 표시 제거
          if(cmd==="insertUnorderedList"){ const ul = caretList(ed); if(ul && ul.classList.contains("mn-check")){ ul.classList.remove("mn-check"); ul.querySelectorAll("li").forEach(li=> li.removeAttribute("data-checked")); } }
        }
        commit();
      });
    });
    linkInput.addEventListener("blur", ()=> setTimeout(()=>{ if(document.activeElement!==linkInput){ linkbox.hidden = true; wrap.classList.remove("link-open"); } }, 150));
    linkInput.addEventListener("keydown", e=>{
      if(e.key==="Escape"){ linkbox.hidden = true; wrap.classList.remove("link-open"); restore(); return; }
      if(e.key!=="Enter" || e.isComposing) return;
      e.preventDefault();
      const url = safeHref(linkInput.value);
      linkbox.hidden = true; wrap.classList.remove("link-open");
      restore();
      if(!url){ BP.toast("링크 주소를 확인해 주세요"); return; }
      const sel = window.getSelection();
      if(sel.isCollapsed) document.execCommand("insertHTML", false, `<a href="${esc(url)}">${esc(url)}</a>&nbsp;`);
      else document.execCommand("createLink", false, url);
      commit();
    });
  }
  function caretNode(ed){ const s = window.getSelection(); if(!s.rangeCount) return null; let n = s.anchorNode; if(n && n.nodeType===3) n = n.parentNode; return n && ed.contains(n) ? n : null; }
  function caretLi(ed){ const n = caretNode(ed); return n ? n.closest("li") : null; }
  function caretList(ed){ const n = caretNode(ed); return n ? n.closest("ul,ol") : null; }
  function toggleChecklist(ed){
    let ul = caretList(ed);
    if(ul && ul.tagName==="UL" && ul.classList.contains("mn-check")){
      ul.classList.remove("mn-check"); ul.querySelectorAll("li").forEach(li=> li.removeAttribute("data-checked"));
      return;
    }
    if(!ul || ul.tagName!=="UL"){ document.execCommand("insertUnorderedList", false, null); ul = caretList(ed); }
    if(ul && ul.tagName==="UL"){ ul.classList.add("mn-check"); ul.querySelectorAll(":scope > li").forEach(li=>{ if(!li.dataset.checked) li.dataset.checked = "false"; }); }
  }
  function fixChecklist(ed){
    ed.querySelectorAll("ul.mn-check > li:not([data-checked])").forEach(li=> li.dataset.checked = "false");
  }

  /* ---------- 추가 · 복제 · 삭제 ---------- */
  async function create(){
    flush();
    const t = today();
    const base = template();
    const row = { id: uid(), date: t, title: "", type: typeFilter!=="all" ? typeFilter : (types[0] ? types[0].name : null),
      attendees: [...TEAM], agenda: base.agenda, discussion: base.discussion, decisions: base.decisions, links: [],
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(), deleted_at: null };
    meetings.unshift(row);
    q = ""; $("meeting-search").value = "";
    open(row.id);
    setTimeout(()=> { const el = $("me-title"); if(el) el.focus(); }, 30);
    const res = await saving(sb().from("meetings").insert(stripLocal(row)));
    if(res.error){ meetings = meetings.filter(x=> x.id!==row.id); open(null); BP.toast("회의록을 만들지 못했어요. 다시 시도해 주세요"); }
  }
  async function duplicate(m){
    flush();
    const row = Object.assign({}, stripLocal(m), {
      id: uid(), date: today(), title: (m.title ? m.title + " (복제)" : "(복제)"),
      attendees: [...(m.attendees||[])], links: JSON.parse(JSON.stringify(m.links||[])),
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(), deleted_at: null, updated_by: null
    });
    meetings.unshift(row);
    open(row.id);
    const res = await saving(sb().from("meetings").insert(row));
    if(res.error){ meetings = meetings.filter(x=> x.id!==row.id); open(m.id); BP.toast("복제하지 못했어요. 다시 시도해 주세요"); return; }
    BP.toast("복제했어요 · 날짜는 오늘로 바뀌었어요");
  }
  async function remove(m){
    if(!confirm(`'${m.title || "제목 없는 회의록"}' 회의록을 삭제할까요?`)) return;
    flush();
    m.deleted_at = new Date().toISOString();
    open(null);
    await saving(sb().from("meetings").update({ deleted_at: m.deleted_at }).eq("id", m.id));
    BP.toast("회의록을 삭제했어요", { label:"되돌리기", run: async ()=>{ m.deleted_at = null; await saving(sb().from("meetings").update({ deleted_at:null }).eq("id", m.id)); open(m.id); } }, 7000);
  }
  const stripLocal = m=>{ const o = Object.assign({}, m); delete o._dirty; return o; };

  /* ---------- 회의 유형 관리 ---------- */
  function openTypes(){ renderTypeList(); BP.openModal("meeting-type-modal"); }
  function renderTypeList(){
    const box = $("meeting-type-list"); box.innerHTML = "";
    types.forEach((t, i)=>{
      const n = meetings.filter(x=> !x.deleted_at && x.type===t.name).length;
      const r = document.createElement("div");
      r.className = "arc-list-row";
      r.innerHTML = `<input type="text" value="${esc(t.name)}" aria-label="유형 이름"><span class="arc-faint">${n}개</span>
        <button type="button" class="arc-icon up" title="위로" aria-label="위로"${i===0 ? " disabled" : ""}>↑</button>
        <button type="button" class="arc-icon del" title="삭제" aria-label="삭제">✕</button>`;
      const inp = r.querySelector("input");
      inp.addEventListener("keydown", e=>{ if(e.key==="Enter"){ e.preventDefault(); inp.blur(); } if(e.key==="Escape"){ inp.value = t.name; inp.blur(); } });
      inp.addEventListener("blur", async ()=>{
        const v = inp.value.trim();
        if(!v || v===t.name){ inp.value = t.name; return; }
        if(types.some(x=> x!==t && x.name===v)){ BP.toast("같은 이름의 유형이 있어요"); inp.value = t.name; return; }
        const old = t.name; t.name = v;
        meetings.forEach(x=>{ if(x.type===old) x.type = v; });
        await saving(sb().from("meeting_types").update({ name:v }).eq("id", t.id));
        await saving(sb().from("meetings").update({ type:v }).eq("type", old));   // 이 유형의 회의록도 함께 이름 변경
        renderList(); renderTypeList(); if(current() && !editorBusy()) renderEditor();
      });
      r.querySelector(".up").addEventListener("click", async ()=>{
        const prev = types[i-1]; if(!prev) return;
        types[i-1] = t; types[i] = prev; types.forEach((x, k)=> x.sort = k);
        renderTypeList(); renderList();
        await saving(Promise.all([
          sb().from("meeting_types").update({ sort:t.sort }).eq("id", t.id),
          sb().from("meeting_types").update({ sort:prev.sort }).eq("id", prev.id)
        ]).then(rs=> rs.find(x=> x.error) || {}));
      });
      r.querySelector(".del").addEventListener("click", async ()=>{
        if(!confirm(n ? `'${t.name}' 유형을 삭제할까요? 이 유형의 회의록 ${n}개는 유형이 비워져요. (회의록 내용은 그대로예요)` : `'${t.name}' 유형을 삭제할까요?`)) return;
        types = types.filter(x=> x!==t);
        meetings.forEach(x=>{ if(x.type===t.name) x.type = null; });
        await saving(sb().from("meetings").update({ type:null }).eq("type", t.name));
        await saving(sb().from("meeting_types").delete().eq("id", t.id));
        renderList(); renderTypeList(); if(current() && !editorBusy()) renderEditor();
      });
      box.appendChild(r);
    });
  }
  async function addType(){
    const inp = $("meeting-type-new");
    const v = inp.value.trim(); if(!v) return;
    if(types.some(x=> x.name===v)){ BP.toast("이미 있는 유형이에요"); return; }
    const row = { id: uid(), name: v, sort: types.length };
    types.push(row); inp.value = "";
    renderTypeList(); renderList();
    const res = await saving(sb().from("meeting_types").insert(row));
    if(res.error){ types = types.filter(x=> x!==row); renderTypeList(); renderList(); }
  }

  /* ---------- 시작 ---------- */
  function bind(){
    $("meeting-search").addEventListener("input", e=>{ q = e.target.value; renderList(); });
    $("meeting-type-filter").addEventListener("change", e=>{ typeFilter = e.target.value; renderList(); });
    $("meeting-sort").addEventListener("click", ()=>{ sortDesc = !sortDesc; save("bp_meeting_sort", sortDesc ? "desc" : "asc"); renderList(); });
    $("meeting-add").addEventListener("click", create);
    $("meeting-types-manage").addEventListener("click", openTypes);
    $("meeting-type-add").addEventListener("click", addType);
    $("meeting-type-new").addEventListener("keydown", e=>{ if(e.key==="Enter" && !e.isComposing){ e.preventDefault(); addType(); } });
  }
  function start(){
    if(started) return; started = true;
    bind(); renderEditor(); loadAll(); subscribe();
  }
  document.addEventListener("bp:tab", e=>{ if(e.detail==="meetings") BP.onReady(start); else flush(); });
  if(document.querySelector('.tab-btn[data-tab="meetings"].active')) BP.onReady(start);
})();
