/* Branding Planner — 업무 일정 · 메모 · 공통 기능 */
(function(){
  "use strict";
  const SUPABASE_URL = "https://fwntfkwdtftthnzqzonq.supabase.co";
  const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZ3bnRma3dkdGZ0dGhuenF6b25xIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODg1MDIyNDYsImV4cCI6MjEwNDA3ODI0Nn0.hzVI8bkYGyFMtTyi8Iplg_Avww-VuDszbnM4OTAR5vo";
  let sb;
  let publicPlanner;
  let plannerReady = false;

  const DEPT_LABEL = { md:"온라인 MD", online:"온라인 MD", offline:"오프라인 MD", mkt:"마케팅", plan:"상품기획", global:"글로벌", etc:"브랜딩", cs:"CS" };
  const PRIORITY_LABEL = { high:"높음", mid:"보통", low:"낮음" };
  const STATUS_LABEL = { waiting:"대기중", progress:"진행중", done:"완료" };
  const TEAM = ["수진","지민","유나"];
  const LINK_TYPE_LABEL = { slack:"슬랙", sheet:"구글 시트", drive:"구글 드라이브", etc:"기타" };
  const WEEKDAY = ["일","월","화","수","목","금","토"];

  // ---- DB row <-> 앱 내부 객체 형태 변환 ----
  function scheduleRowToObj(row){
    return { id:row.id, title:row.title, content:row.content||"",
             startDate:row.start_date, endDate:row.end_date, color:row.color, category:row.category||null, shareCc:!!row.share_cc,
             createdAt: row.created_at ? new Date(row.created_at).getTime() : Date.now() };
  }
  function scheduleObjToRow(s){
    return { id:s.id, title:s.title, content:s.content||"", start_date:s.startDate, end_date:s.endDate, color:s.color, category:s.category||null, share_cc:!!s.shareCc };
  }
  function requestRowToObj(row){
    return { id:row.id, dept:(row.dept==="online" ? "md" : row.dept), requester:row.requester||"", title:row.title, content:row.content||"",
             links: row.links||[], due: row.due||"", assignee: row.assignee||"",
             assignees: Array.isArray(row.assignees) ? row.assignees : [],
             startDate: row.start_date||"", doneAt: row.done_at||"",
             priority: row.priority||"mid", status: row.status||"waiting",
             createdAt: row.created_at ? new Date(row.created_at).getTime() : Date.now() };
  }
  function requestObjToRow(r){
    return { id:r.id, dept:(r.dept==="online" ? "md" : r.dept), requester:r.requester||"", title:r.title, content:r.content||"",
             links: r.links||[], due: r.due ? r.due : null, assignee: r.assignee||"",
             assignees: r.assignees||[], start_date: r.startDate ? r.startDate : null,
             done_at: r.doneAt ? r.doneAt : null,
             priority: r.priority||"mid", status: r.status||"waiting" };
  }
  // 담당자: 복수 담당자(assignees) + 예전 자유 입력값 중 팀원이 아닌 이름(기타)
  // 쉼표·슬래시 등으로 나누고, 띄어쓰기는 '수진 지민'처럼 팀원 이름끼리일 때만 나눔 ('외주 디자이너'는 그대로)
  // 성까지 쓴 이름·'브랜딩파트'는 팀원 이름으로 자동 인식 (서수진→수진, 이지민→지민, 전유나→유나, 브랜딩파트→3명)
  function normalizeNameText(text){
    return String(text||"")
      .replace(/브랜딩\s*(파트|팀)/g, "수진, 지민, 유나")
      .replace(/서수진/g,"수진").replace(/이지민/g,"지민").replace(/전유나/g,"유나");
  }
  function splitNames(text){
    const out = [];
    normalizeNameText(text).split(/[,/·&+]+/).map(x=>x.trim()).filter(Boolean).forEach(piece=>{
      const words = piece.split(/\s+/);
      if(words.length>1 && words.every(w=>TEAM.includes(w))) out.push(...words); else out.push(piece);
    });
    return [...new Set(out)];
  }
  function otherAssignees(r){ return splitNames(r.assignee).filter(n=>!TEAM.includes(n)); }
  function requestTeam(r){
    if(r.assignees && r.assignees.length) return r.assignees.filter(n=>TEAM.includes(n));
    return splitNames(r.assignee).filter(n=>TEAM.includes(n));   // SQL 실행 전 예전 데이터 호환
  }
  function assigneeLabel(r){
    const names = [...requestTeam(r), ...otherAssignees(r)];
    return [...new Set(names)].join(", ");
  }
  function schemaHint(error){
    return /start_date|assignees|done_at|column/i.test(error && error.message || "")
      ? "\n\nSupabase에서 01_schema.sql을 먼저 실행해주세요." : "";
  }
  function memoRowToObj(row){
    return { id:row.id, content:row.content, color:row.color, rotation: row.rotation||0,
             createdAt: row.created_at ? new Date(row.created_at).getTime() : Date.now() };
  }
  function memoObjToRow(m){
    return { id:m.id, content:m.content, color:m.color, rotation:m.rotation||0 };
  }

  let state = { schedules:[], requests:[], memos:[] };
  let isOwner = false;
  let current = new Date();
  current.setHours(0,0,0,0);
  let selectedDate = fmtDate(current);
  let reqDeptFilter = "all";
  // 업무 일정 필터 (캘린더·리스트 공통)
  const workFilter = { assignee:"all", status:"all", showSchedules:true };
  let workMode = (()=>{ try{ return localStorage.getItem("bp_work_mode")==="list" ? "list" : "calendar"; }catch(e){ return "calendar"; } })();
  let reqSearchQuery = "";
  let editingScheduleId = null;
  let editingRequestId = null;
  let detailContext = null; // { type:'schedule'|'request', id }
  const readyCallbacks = [];
  const LEGACY_COLOR_HEX = {
    amber:"#D9822B", rose:"#C2568B", green:"#2F9E44", violet:"#7048E8",
    blue:"#1C7ED6", gray:"#868E96", red:"#E03131", teal:"#0C8599"
  };
  const DEFAULT_SCHEDULE_COLOR = "#D9822B";
  let selectedScheduleColor = DEFAULT_SCHEDULE_COLOR;

  function resolveScheduleColor(color){
    if(!color) return DEFAULT_SCHEDULE_COLOR;
    if(/^#[0-9A-Fa-f]{6}$/.test(color)) return color;
    return LEGACY_COLOR_HEX[color] || DEFAULT_SCHEDULE_COLOR;
  }
  function readableTextColor(hex){
    const c = hex.replace("#","");
    const r = parseInt(c.substring(0,2),16), g = parseInt(c.substring(2,4),16), b = parseInt(c.substring(4,6),16);
    const yiq = (r*299 + g*587 + b*114) / 1000;
    return yiq >= 150 ? "#1A1A1A" : "#FFFFFF";
  }
  function setColorInputs(hex){
    document.getElementById("sch-color-input").value = hex;
    document.getElementById("sch-color-hex").value = hex.toUpperCase();
  }
  document.getElementById("sch-color-input").addEventListener("input", e=>{
    selectedScheduleColor = e.target.value;
    document.getElementById("sch-color-hex").value = e.target.value.toUpperCase();
  });
  document.getElementById("sch-color-hex").addEventListener("input", e=>{
    const v = e.target.value.trim();
    if(/^#[0-9A-Fa-f]{6}$/.test(v)){
      selectedScheduleColor = v;
      document.getElementById("sch-color-input").value = v;
    }
  });

  /* ---------------- 일정 카테고리(컬러칩) - Content Calendar와 동일한 패턴/저장소 공유 ---------------- */
  const CATEGORY_DEFS = [
    { key:"branding",  label:"브랜딩",   def:"#A47C91" },
    { key:"marketing", label:"마케팅",   def:"#C49B65" },
    { key:"online",    label:"온라인",   def:"#7898B5" },
    { key:"offline",   label:"오프라인", def:"#7D9B89" },
    { key:"product",   label:"상품기획", def:"#9186AE" },
    { key:"etc",       label:"기타",     def:"#AAAAAA" }
  ];
  // 컬러칩은 Supabase app_settings 테이블(key: category_colors)에 저장 — 두 앱이 같은 행을 공유합니다.
  // localStorage는 첫 화면을 빠르게 그리기 위한 캐시로만 사용합니다.
  const CATEGORY_STORAGE_KEY = "cc_category_colors_v2";
  const CATEGORY_SETTINGS_KEY = "category_colors";
  const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
  let categoryColors = {};
  let categorySaveTimer = null;
  let lastLocalCategoryEdit = 0;
  let categoryChannelReady = false;
  (function loadCategoryColors(){
    let saved = {};
    try{ saved = JSON.parse(localStorage.getItem(CATEGORY_STORAGE_KEY) || "{}"); }catch(e){ saved = {}; }
    CATEGORY_DEFS.forEach(c=>{ categoryColors[c.key] = HEX_RE.test(saved[c.key]||"") ? saved[c.key] : c.def; });
  })();
  function cacheCategoryColors(){
    try{ localStorage.setItem(CATEGORY_STORAGE_KEY, JSON.stringify(categoryColors)); }catch(e){}
  }
  function applyCategoryColorMap(map){
    let changed = false;
    CATEGORY_DEFS.forEach(c=>{
      const v = map && HEX_RE.test(map[c.key]||"") ? map[c.key] : null;
      if(v && categoryColors[c.key] !== v){ categoryColors[c.key] = v; changed = true; }
    });
    if(changed) cacheCategoryColors();
    return changed;
  }
  async function pushCategoryColors(){
    if(!sb) return;
    const { error } = await sb.from("app_settings").upsert({
      key: CATEGORY_SETTINGS_KEY, value: Object.assign({}, categoryColors), updated_at: new Date().toISOString()
    });
    if(error) console.warn("컬러칩 저장 실패:", error.message);
  }
  function saveCategoryColors(){
    lastLocalCategoryEdit = Date.now();
    cacheCategoryColors();
    clearTimeout(categorySaveTimer);
    categorySaveTimer = setTimeout(pushCategoryColors, 500); // 컬러 피커 드래그 중엔 모았다가 한 번만 저장
  }
  function onCategoryColorsChanged(){
    renderScheduleCategoryChips();
    renderScheduleCategoryEditPanel();
    if(selectedScheduleCategory){
      selectedScheduleColor = categoryColors[selectedScheduleCategory];
      setColorInputs(selectedScheduleColor);
    }
    renderCalendar();
  }
  async function syncCategoryColors(){
    if(!sb) return;
    if(!categoryChannelReady){
      categoryChannelReady = true;
      sb.channel("app-settings-changes")
        .on("postgres_changes", { event:"*", schema:"public", table:"app_settings" }, payload=>{
          const row = payload.new;
          if(!row || row.key !== CATEGORY_SETTINGS_KEY) return;
          if(Date.now() - lastLocalCategoryEdit < 2000) return; // 내가 방금 바꾼 값의 메아리는 무시
          if(applyCategoryColorMap(row.value)) onCategoryColorsChanged();
        }).subscribe();
    }
    const { data, error } = await sb.from("app_settings").select("value").eq("key", CATEGORY_SETTINGS_KEY).maybeSingle();
    if(error){ console.warn("컬러칩 불러오기 실패:", error.message); return; }
    if(!data){ pushCategoryColors(); return; } // 아직 공용 값이 없으면 현재 색으로 처음 등록
    if(applyCategoryColorMap(data.value)) onCategoryColorsChanged();
  }
  // 카테고리가 지정된 일정은 현재 컬러칩 색을 따르고, '직접 지정' 일정만 저장된 색을 씁니다.
  function scheduleDisplayColor(s){
    if(s && s.category && categoryColors[s.category]) return categoryColors[s.category];
    return resolveScheduleColor(s && s.color);
  }

  let selectedScheduleCategory = null; // null = 직접 지정("없음")

  function setManualScheduleColorEnabled(enabled){
    document.getElementById("sch-color-input").disabled = !enabled;
    document.getElementById("sch-color-hex").disabled = !enabled;
  }

  function selectScheduleCategory(key){
    selectedScheduleCategory = key;
    renderScheduleCategoryChips();
    if(key){
      selectedScheduleColor = categoryColors[key];
      setColorInputs(selectedScheduleColor);
      setManualScheduleColorEnabled(false);
    } else {
      setManualScheduleColorEnabled(true);
    }
  }

  function renderScheduleCategoryChips(){
    const row = document.getElementById("sch-category-chip-row");
    row.innerHTML = "";
    const noneChip = document.createElement("div");
    noneChip.className = "category-chip" + (selectedScheduleCategory===null ? " sel" : "");
    noneChip.innerHTML = `<span class="cat-dot" style="background:transparent;border:1px solid var(--line-strong);"></span>없음(직접 지정)`;
    noneChip.addEventListener("click", ()=> selectScheduleCategory(null));
    row.appendChild(noneChip);
    CATEGORY_DEFS.forEach(c=>{
      const chip = document.createElement("div");
      chip.className = "category-chip" + (selectedScheduleCategory===c.key ? " sel" : "");
      chip.innerHTML = `<span class="cat-dot" style="background:${categoryColors[c.key]};"></span>${c.label}`;
      chip.addEventListener("click", ()=> selectScheduleCategory(c.key));
      row.appendChild(chip);
    });
  }

  function renderScheduleCategoryEditPanel(){
    const panel = document.getElementById("sch-cat-edit-panel");
    panel.innerHTML = "";
    CATEGORY_DEFS.forEach(c=>{
      const row = document.createElement("div");
      row.className = "cat-edit-row";
      const input = document.createElement("input");
      input.type = "color";
      input.value = categoryColors[c.key];
      input.addEventListener("input", ()=>{
        categoryColors[c.key] = input.value;
        saveCategoryColors();
        renderScheduleCategoryChips();
        if(selectedScheduleCategory === c.key){
          selectedScheduleColor = input.value;
          setColorInputs(input.value);
        }
        renderCalendar();
      });
      const label = document.createElement("label");
      label.textContent = c.label;
      row.appendChild(label);
      row.appendChild(input);
      panel.appendChild(row);
    });
  }
  renderScheduleCategoryEditPanel();
  renderScheduleCategoryChips();

  document.getElementById("sch-cat-edit-toggle").addEventListener("click", ()=>{
    document.getElementById("sch-cat-edit-panel").classList.toggle("open");
  });

  let currentLinks = []; // [{type, url}] - 요청 모달에서 편집 중인 링크 목록

  /* ================= 메모 보드 ================= */
  const MEMO_COLORS = [
    ["#D0EBFF","하늘색"],["#F1F3F5","연회색"],["#D3F9D8","연두색"],
    ["#FFF3B0","노란색"],["#FFD6E8","분홍색"],["#E5DBFF","연보라색"]
  ];
  const DEFAULT_MEMO_COLOR = MEMO_COLORS[0][0];
  const memoAccent = color=>/^#[a-f0-9]{6}$/i.test(color ?? "") ? color : DEFAULT_MEMO_COLOR;
  let selectedMemoColor = DEFAULT_MEMO_COLOR;
  let editingMemoId = null;

  function renderMemoColorPicker(){
    const picker = document.getElementById("memo-color-picker");
    picker.innerHTML = "";
    const colors=MEMO_COLORS.some(([color])=>color===selectedMemoColor)
      ? MEMO_COLORS : [...MEMO_COLORS,[selectedMemoColor,"기존 색상"]];
    for(const [color,label] of colors){
      const active=selectedMemoColor===color;
      const button=document.createElement("button");
      button.type="button";
      button.className="memo-swatch";
      button.style.setProperty("--memo-accent",memoAccent(color));
      button.setAttribute("aria-label",label);
      button.setAttribute("aria-pressed",String(active));
      button.title=label;
      const chip=document.createElement("span");
      chip.setAttribute("aria-hidden","true");
      chip.textContent=active?"✓":"";
      button.appendChild(chip);
      button.addEventListener("click",()=>{
        selectedMemoColor=color;
        renderMemoColorPicker();
        picker.querySelector('[aria-pressed="true"]').focus();
      });
      picker.appendChild(button);
    }
  }

  function openMemoModalForCreate(){
    editingMemoId = null;
    document.getElementById("memo-modal-title").textContent = "메모 추가";
    document.getElementById("memo-content").value = "";
    selectedMemoColor = DEFAULT_MEMO_COLOR;
    renderMemoColorPicker();
    openModal("memo-modal");
  }
  function openMemoModalForEdit(m){
    editingMemoId = m.id;
    document.getElementById("memo-modal-title").textContent = "메모 수정";
    document.getElementById("memo-content").value = m.content||"";
    selectedMemoColor = m.color || DEFAULT_MEMO_COLOR;
    renderMemoColorPicker();
    openModal("memo-modal");
  }
  document.getElementById("open-memo-modal").addEventListener("click", openMemoModalForCreate);

  document.getElementById("memo-form").addEventListener("submit", async e=>{
    e.preventDefault();
    const content = document.getElementById("memo-content").value.trim();
    if(!content) return;
    if(editingMemoId){
      const { error } = await sb.from("memos").update({ content, color:selectedMemoColor }).eq("id", editingMemoId);
      if(error){ alert("저장 실패: "+error.message); return; }
    } else {
      const row = memoObjToRow({
        id: uid(),
        content,
        color: selectedMemoColor,
        rotation: 0
      });
      const { error } = await sb.from("memos").insert(row);
      if(error){ alert("저장 실패: "+error.message); return; }
    }
    editingMemoId = null;
    closeModal("memo-modal");
  });

  function renderMemos(){
    const board = document.getElementById("memo-board");
    document.getElementById("memo-count").textContent = state.memos.length+"개";
    board.innerHTML = "";
    if(state.memos.length===0){
      const empty = document.createElement("p");
      empty.className = "memo-empty";
      empty.textContent = "등록된 메모가 없어요.";
      board.appendChild(empty);
      return;
    }
    for(const m of [...state.memos].sort((a,b)=>b.createdAt-a.createdAt)){
      const note = document.createElement("article");
      note.className = "memo-note"+(plannerReady?" is-editable":"");
      note.style.setProperty("--memo-accent",memoAccent(m.color));
      const body = document.createElement("div");
      body.className = "memo-card-content";
      body.innerHTML = RTE.html(m.content);
      note.appendChild(body);
      const footer = document.createElement("footer");
      footer.className = "memo-card-footer";
      const date = document.createElement("time");
      date.className = "memo-date";
      date.dateTime = fmtDate(new Date(m.createdAt));
      date.textContent = date.dateTime.replaceAll("-", ".");
      footer.appendChild(date);
  
      if(plannerReady){
        const actions = document.createElement("div");
        actions.className = "memo-card-actions";
        const edit = actionBtn("수정",()=>openMemoModalForEdit(m));
        edit.setAttribute("aria-label","메모 수정");
        const remove = actionBtn("삭제",async ()=>{
          const { error } = await sb.from("memos").delete().eq("id",m.id);
          if(error) alert("삭제 실패: "+error.message);
        });
        remove.className = "memo-delete";
        remove.setAttribute("aria-label","메모 삭제");
        actions.append(edit,remove);
        footer.appendChild(actions);
        note.addEventListener("click", event=>{
          if(event.target.closest("button, a")||window.getSelection()?.isCollapsed===false) return;
          openMemoModalForEdit(m);
        });
      }
      note.appendChild(footer);
      board.appendChild(note);
    }
  }

  function renderLinkRows(){
    const wrap = document.getElementById("req-links-list");
    wrap.innerHTML = "";
    currentLinks.forEach((link, idx)=>{
      const row = document.createElement("div");
      row.className = "link-row";

      const select = document.createElement("select");
      Object.keys(LINK_TYPE_LABEL).forEach(key=>{
        const opt = document.createElement("option");
        opt.value = key;
        opt.textContent = LINK_TYPE_LABEL[key];
        select.appendChild(opt);
      });
      select.value = link.type;
      select.addEventListener("change", e=>{ currentLinks[idx].type = e.target.value; });

      const input = document.createElement("input");
      input.type = "url";
      input.value = link.url;
      input.addEventListener("input", e=>{ currentLinks[idx].url = e.target.value; });

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "link-remove";
      removeBtn.textContent = "✕";
      removeBtn.addEventListener("click", ()=>{
        currentLinks.splice(idx, 1);
        renderLinkRows();
      });

      row.appendChild(select);
      row.appendChild(input);
      row.appendChild(removeBtn);
      wrap.appendChild(row);
    });
  }
  document.getElementById("req-add-link").addEventListener("click", ()=>{
    currentLinks.push({ type:"slack", url:"" });
    renderLinkRows();
  });

  function fmtDate(d){
    const y=d.getFullYear(), m=String(d.getMonth()+1).padStart(2,'0'), day=String(d.getDate()).padStart(2,'0');
    return `${y}-${m}-${day}`;
  }
  function todayStr(){ return fmtDate(new Date()); }
  function dueUrgency(due, status){
    if(!due || status==="done") return "none";
    const t = todayStr();
    if(due < t) return "overdue";
    const td = new Date(t+"T00:00:00");
    const tomorrow = new Date(td);
    tomorrow.setDate(td.getDate()+1);
    if(due === t || due === fmtDate(tomorrow)) return "soon";
    return "none";
  }
  function uid(){ return Date.now().toString(36)+Math.random().toString(36).slice(2,7); }
  function escapeHtml(str){
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }
  function stripHtml(html){
    const div = document.createElement("div");
    div.innerHTML = html || "";
    return div.textContent || "";
  }

  /* ================= 리치 텍스트 (굵게/기울임/밑줄/취소선 + 자주 쓰는 이모지) ================= */
  const RTE = (function(){
    const HTML_RE = /<(b|i|u|s|strong|em|strike|del|br|div|p)[\s>\/]/i;
    const EMOJI_KEY = "fav_emojis_v1", EMOJI_MAX = 10;
    const EMOJI_DEFAULT = ["✅","📌","❗","⭐","🔥"];
    const instances = [];
    let memEmojis = null;

    function esc(s){ return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;"); }
    function looksHtml(s){ return HTML_RE.test(s||""); }
    const MAP = { b:"b", strong:"b", i:"i", em:"i", u:"u", s:"s", strike:"s", del:"s", br:"br", div:"div", p:"div" };
    function walk(src, dst){
      src.childNodes.forEach(n=>{
        if(n.nodeType===3){ dst.appendChild(document.createTextNode(n.nodeValue)); return; }
        if(n.nodeType!==1) return;
        const tag = n.tagName.toLowerCase();
        if(tag==="script" || tag==="style") return;
        const to = MAP[tag];
        if(!to){ walk(n, dst); return; }          // 허용하지 않는 태그는 벗겨내고 내용만 유지
        const el = document.createElement(to);
        if(to!=="br") walk(n, el);
        dst.appendChild(el);
      });
    }
    function sanitize(html){
      const doc = new DOMParser().parseFromString("<body>"+(html||"")+"</body>", "text/html");
      const out = document.createElement("div");
      walk(doc.body, out);
      return out.innerHTML;
    }
    function toHtml(v){
      if(v==null || v==="") return "";
      v = String(v);
      return looksHtml(v) ? sanitize(v) : esc(v).replace(/\r?\n/g,"<br>");
    }
    function toText(v){
      if(!looksHtml(v)) return v||"";
      const d = document.createElement("div");
      d.innerHTML = sanitize(v);
      d.querySelectorAll("br").forEach(b=> b.replaceWith("\n"));
      d.querySelectorAll("div").forEach(b=> b.insertAdjacentText("afterend","\n"));
      return d.textContent;
    }
    function trimEnd(h){ return h.replace(/(\s|<br>|<div><br><\/div>|<div><\/div>)+$/,""); }

    function getEmojis(){
      try{
        const raw = localStorage.getItem(EMOJI_KEY);
        if(raw){ const a = JSON.parse(raw); if(Array.isArray(a)) return a.slice(0,EMOJI_MAX); }
      }catch(e){}
      return memEmojis ? memEmojis.slice() : EMOJI_DEFAULT.slice();
    }
    function setEmojis(a){
      memEmojis = a.slice(0,EMOJI_MAX);
      try{ localStorage.setItem(EMOJI_KEY, JSON.stringify(memEmojis)); }catch(e){}
      instances.forEach(i=> i.renderPanel());
    }

    function mount(ta){
      if(!ta || ta._rx) return;
      const wrap = document.createElement("div");
      wrap.className = "rx-wrap";
      wrap.innerHTML = `
        <div class="rx-toolbar">
          <button type="button" class="rx-btn" data-cmd="bold" title="굵게"><b>B</b></button>
          <button type="button" class="rx-btn" data-cmd="italic" title="기울임"><i>I</i></button>
          <button type="button" class="rx-btn" data-cmd="underline" title="밑줄"><u>U</u></button>
          <button type="button" class="rx-btn" data-cmd="strikeThrough" title="취소선"><s>S</s></button>
          <span class="rx-sep"></span>
          <button type="button" class="rx-btn rx-emoji-btn" title="자주 쓰는 이모지">😀</button>
        </div>
        <div class="rx-emoji-panel" style="display:none;"></div>
        <div class="rx-editor rx-empty" contenteditable="true" role="textbox" aria-multiline="true"></div>`;
      ta.parentNode.insertBefore(wrap, ta);
      ta.style.display = "none";
      ta._rx = true;
      const ed = wrap.querySelector(".rx-editor");
      const panel = wrap.querySelector(".rx-emoji-panel");
      ed.dataset.ph = ta.getAttribute("placeholder") || "";
      ed.style.minHeight = (ta.dataset.minh || (ta.id==="post-caption" ? 160 : (ta.rows>=5 ? 120 : 90))) + "px";

      const syncEmpty = ()=> ed.classList.toggle("rx-empty", !ed.textContent.trim());
      Object.defineProperty(ta, "value", {
        configurable:true,
        get(){ const h = trimEnd(sanitize(ed.innerHTML)); return toText(h).trim() ? h : ""; },
        set(v){ ed.innerHTML = toHtml(v); syncEmpty(); }
      });
      ed.addEventListener("input", syncEmpty);
      ed.addEventListener("paste", e=>{
        e.preventDefault();
        const t = (e.clipboardData || window.clipboardData).getData("text/plain");
        document.execCommand("insertText", false, t);
      });
      const applyDisabled = ()=>{
        const dis = ta.hasAttribute("disabled");
        ed.contentEditable = dis ? "false" : "true";
        wrap.classList.toggle("rx-disabled", dis);
      };
      new MutationObserver(applyDisabled).observe(ta, { attributes:true, attributeFilter:["disabled"] });
      applyDisabled();

      /* 서식 버튼 */
      let saved = null;
      const saveRange = ()=>{
        const sel = window.getSelection();
        if(sel.rangeCount && ed.contains(sel.anchorNode)) saved = sel.getRangeAt(0).cloneRange();
      };
      ["keyup","mouseup","blur"].forEach(ev=> ed.addEventListener(ev, saveRange));
      document.addEventListener("selectionchange", ()=>{ if(document.activeElement===ed) saveRange(); });
      const refreshActive = ()=>{
        wrap.querySelectorAll(".rx-btn[data-cmd]").forEach(b=>{
          let on = false;
          try{ on = document.activeElement===ed && document.queryCommandState(b.dataset.cmd); }catch(e){}
          b.classList.toggle("on", !!on);
        });
      };
      document.addEventListener("selectionchange", ()=>{ if(document.activeElement===ed) refreshActive(); });
      wrap.querySelectorAll(".rx-btn[data-cmd]").forEach(btn=>{
        btn.addEventListener("mousedown", e=> e.preventDefault());
        btn.addEventListener("click", ()=>{
          ed.focus();
          document.execCommand(btn.dataset.cmd, false, null);
          refreshActive();
        });
      });

      /* 이모지 패널 */
      let editMode = false, editIdx = -1;
      function insertEmoji(em){
        ed.focus();
        const sel = window.getSelection();
        if(saved){ sel.removeAllRanges(); sel.addRange(saved); }
        else { const r = document.createRange(); r.selectNodeContents(ed); r.collapse(false); sel.removeAllRanges(); sel.addRange(r); }
        document.execCommand("insertText", false, em);
        saveRange(); syncEmpty();
      }
      function renderPanel(){
        const list = getEmojis();
        panel.innerHTML = `
          <div class="rx-emoji-list"></div>
          <div class="rx-emoji-foot">
            <input type="text" class="rx-emo-input" maxlength="8" placeholder="이모지 입력">
            <button type="button" class="rx-mini primary rx-emo-save"></button>
            <button type="button" class="rx-mini rx-emo-cancel" style="display:none;">취소</button>
            <button type="button" class="rx-mini rx-emo-edit">${editMode ? "편집 완료" : "편집"}</button>
            <span class="rx-count">${list.length}/${EMOJI_MAX}</span>
          </div>
          <div class="rx-hint">${editMode ? "이모지를 누르면 수정, ✕를 누르면 삭제돼요." : "이모지를 누르면 커서 위치에 들어가요."}</div>`;
        const box = panel.querySelector(".rx-emoji-list");
        list.forEach((em, i)=>{
          const b = document.createElement("button");
          b.type = "button"; b.className = "rx-emo" + (editMode && editIdx===i ? " sel" : "");
          b.textContent = em;
          if(editMode){
            const x = document.createElement("span"); x.className = "rx-x"; x.textContent = "✕";
            x.addEventListener("click", ev=>{ ev.stopPropagation(); const a = getEmojis(); a.splice(i,1); editIdx = -1; setEmojis(a); });
            b.appendChild(x);
          }
          b.addEventListener("mousedown", e=> e.preventDefault());
          b.addEventListener("click", ()=>{
            if(editMode){ editIdx = i; renderPanel(); const inp = panel.querySelector(".rx-emo-input"); inp.value = em; inp.focus(); }
            else insertEmoji(em);
          });
          box.appendChild(b);
        });
        if(!list.length){ box.innerHTML = '<span style="color:#8A8A8A;">등록된 이모지가 없어요. 아래에서 추가해 주세요.</span>'; }
        const inp = panel.querySelector(".rx-emo-input");
        const saveBtn = panel.querySelector(".rx-emo-save");
        const cancelBtn = panel.querySelector(".rx-emo-cancel");
        const editing = editMode && editIdx>=0;
        saveBtn.textContent = editing ? "수정" : "추가";
        cancelBtn.style.display = editing ? "" : "none";
        if(!editing && list.length>=EMOJI_MAX){ saveBtn.disabled = true; inp.disabled = true; inp.placeholder = "최대 10개"; }
        const commit = ()=>{
          const v = inp.value.trim();
          if(!v) return;
          const a = getEmojis();
          if(editing) a[editIdx] = v; else if(a.length<EMOJI_MAX) a.push(v); else return;
          editIdx = -1; setEmojis(a);
        };
        saveBtn.addEventListener("click", commit);
        inp.addEventListener("keydown", e=>{ if(e.key==="Enter"){ e.preventDefault(); e.stopPropagation(); commit(); } });
        cancelBtn.addEventListener("click", ()=>{ editIdx = -1; renderPanel(); });
        panel.querySelector(".rx-emo-edit").addEventListener("click", ()=>{ editMode = !editMode; editIdx = -1; renderPanel(); });
      }
      wrap.querySelector(".rx-emoji-btn").addEventListener("mousedown", e=> e.preventDefault());
      wrap.querySelector(".rx-emoji-btn").addEventListener("click", ()=>{
        const open = panel.style.display === "none";
        panel.style.display = open ? "" : "none";
        if(open){ editMode = false; editIdx = -1; renderPanel(); }
      });
      instances.push({ renderPanel: ()=>{ if(panel.style.display !== "none") renderPanel(); } });
    }
    return { mount, html: toHtml, text: toText, sanitize };
  })();

  /* 입력칸에 서식 도구 연결 */
  ["req-content","sch-content","memo-content"].forEach(id=> RTE.mount(document.getElementById(id)));
  const reqEditor = document.getElementById("req-content");

  /* ---------------- TABS ---------------- */
  document.querySelectorAll(".tab-btn").forEach(btn=>{
    btn.addEventListener("click", ()=>{
      document.querySelectorAll(".tab-btn").forEach(b=>b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach(p=>p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById("tab-"+btn.dataset.tab).classList.add("active");
      if(btn.dataset.tab==="work" && workMode==="calendar") renderCalendar();
      // 지금 보는 탭을 주소(#todo 등)와 브라우저에 기억 → 새로고침해도 같은 탭으로
      try{ history.replaceState(null, "", btn.dataset.tab==="work" ? location.pathname + location.search : "#"+btn.dataset.tab); }catch(e){}
      try{ localStorage.setItem("bp_tab", btn.dataset.tab); }catch(e){}
      document.dispatchEvent(new CustomEvent("bp:tab", { detail: btn.dataset.tab }));
    });
  });
  // 새로고침 · 처음 열 때: 주소의 #탭 → 없으면 마지막으로 보던 탭 (모든 탭 스크립트가 준비된 뒤 실행)
  function restoreTab(){
    let want = (location.hash||"").replace(/^#/, "");
    if(!want){ try{ want = localStorage.getItem("bp_tab") || ""; }catch(e){} }
    const btn = want && document.querySelector(`.tab-btn[data-tab="${CSS.escape(want)}"]`);
    if(btn && !btn.classList.contains("active")) btn.click();
  }
  if(document.readyState==="loading") document.addEventListener("DOMContentLoaded", restoreTab);
  else setTimeout(restoreTab, 0);
  window.addEventListener("hashchange", ()=>{ const b = document.querySelector(`.tab-btn[data-tab="${CSS.escape((location.hash||"").replace(/^#/, ""))}"]`); if(b && !b.classList.contains("active")) b.click(); });

  /* ---------------- MODAL HELPERS ---------------- */
  function openModal(id){ document.getElementById(id).classList.add("open"); }
  function closeModal(id){ document.getElementById(id).classList.remove("open"); }

  /* ESC 키로 열려 있는 모달 닫기 */
  document.addEventListener("keydown", e=>{
    if(e.key !== "Escape") return;
    document.querySelectorAll(".modal-overlay.open").forEach(m=> closeModal(m.id));
  });
  document.querySelectorAll("[data-close]").forEach(btn=>{
    btn.addEventListener("click", ()=> closeModal(btn.dataset.close));
  });

  /* ---------------- DATA HELPERS (schedule + request 통합) ---------------- */
  function scheduleActiveOn(s, dateStr){
    const start = s.startDate || s.date;
    const end = s.endDate || start;
    return dateStr >= start && dateStr <= end;
  }
  function filtersActive(){
    return workFilter.assignee!=="all" || reqDeptFilter!=="all" || workFilter.status!=="all" || !!reqSearchQuery.trim();
  }
  function textMatch(...parts){
    const q = reqSearchQuery.trim().toLowerCase();
    return !q || parts.some(p=> p && stripHtml(String(p)).toLowerCase().includes(q));
  }
  function requestPasses(r){
    if(workFilter.assignee!=="all" && !requestTeam(r).includes(workFilter.assignee)) return false;
    if(reqDeptFilter!=="all" && r.dept!==reqDeptFilter) return false;
    if(workFilter.status!=="all" && r.status!==workFilter.status) return false;
    return textMatch(r.title, r.content, r.requester, assigneeLabel(r));
  }
  function schedulePasses(s){
    if(!workFilter.showSchedules) return false;
    return textMatch(s.title, s.content);
  }
  function itemsForDate(dateStr){
    const items = [];
    state.schedules.filter(s=>schedulePasses(s) && scheduleActiveOn(s, dateStr)).forEach(s=>{
      items.push({ id:s.id, color:scheduleDisplayColor(s), title:s.title, source:"schedule", done:false,
                   startDate:s.startDate||s.date, endDate:s.endDate });
    });
    state.requests.filter(r=>r.due===dateStr && requestPasses(r)).forEach(r=>{
      items.push({ id:r.id, dept:r.dept, title:r.title, source:"request", done:r.status==="done" });
    });
    return items;
  }
  function tagClassFor(it){
    return "dept-"+it.dept;
  }

  /* ================= CALENDAR ================= */
  const monthTitleEl = document.getElementById("month-title");
  const monthGridEl = document.getElementById("month-grid");
  const dayPanelEl = document.getElementById("selected-day-panel");
  const dayPanelDateEl = document.getElementById("panel-date");

  function moveMonth(delta){
    current = new Date(current.getFullYear(), current.getMonth()+delta, 1);
    const today = todayStr();
    selectedDate = today.startsWith(fmtDate(current).slice(0,7)) ? today : fmtDate(current);
    renderCalendar();
  }
  document.getElementById("prev-btn").addEventListener("click", ()=>moveMonth(-1));
  document.getElementById("next-btn").addEventListener("click", ()=>moveMonth(1));
  document.getElementById("today-btn").addEventListener("click", ()=>{
    current = new Date();
    current.setHours(0,0,0,0);
    selectedDate = fmtDate(current);
    renderCalendar();
  });

  function openSelectedDay(date, reveal=false){
    selectedDate = date;
    renderMonth();
    if(reveal){
      dayPanelEl.scrollIntoView({block:"nearest",inline:"nearest"});
      dayPanelDateEl.focus({preventScroll:true});
    }
  }
  function openSelectedSchedule(){
    openScheduleModalForCreate(selectedDate);
  }
  document.getElementById("open-schedule-modal").addEventListener("click", openSelectedSchedule);
  document.getElementById("panel-add-schedule").addEventListener("click", openSelectedSchedule);

  function dayPreviews(cell, date, {maxItems,items,hiddenSegments}){
    const wrap = cell.querySelector(".day-items");
    items.slice(0,maxItems).forEach(it=>{
      const tag = document.createElement("button");
      tag.type = "button";
      if(it.source==="schedule"){
        tag.className = "day-item-tag" + (it.done?" done-item":"");
        tag.style.background = it.color;
        tag.style.color = readableTextColor(it.color);
      } else {
        tag.className = "day-item-tag request-tag "+tagClassFor(it) + (it.done?" done-item":"");
      }
      const req = it.source==="request" ? state.requests.find(r=>r.id===it.id) : null;
      const team = req ? requestTeam(req) : [];
      if(team.length){   // 담당자가 여러 명이어도 하나의 일정 · 이름만 복수 표시
        tag.innerHTML = `<span class="tag-title">${escapeHtml(it.title)}</span><span class="tag-who">${escapeHtml(team.join("·"))}</span>`;
      } else tag.textContent = it.title;
      tag.title = it.title + (req && assigneeLabel(req) ? ` · 담당 ${assigneeLabel(req)}` : "");
      tag.addEventListener("click", event=>{
        event.stopPropagation();
        openDetail(it.source,it.id);
      });
      makeDraggable(tag, it.source, it.id, date);
      wrap.appendChild(tag);
    });
    const extra = items.length - maxItems + hiddenSegments;
    if(extra<=0) return;
    const more = document.createElement("button");
    more.type = "button";
    more.className = "day-more";
    more.textContent = `+${extra}건`;
    more.setAttribute("aria-label",`${date} 일정 ${extra}건 더 보기`);
    more.addEventListener("click",event=>{
      event.stopPropagation();
      openSelectedDay(date,true);
    });
    wrap.appendChild(more);
  }

  function openScheduleModalForCreate(dateStr){
    editingScheduleId = null;
    document.getElementById("schedule-modal-title").textContent = "일정 추가";
    document.getElementById("schedule-form").reset();
    document.getElementById("sch-start").value = dateStr;
    document.getElementById("sch-end").value = "";
    selectedScheduleColor = DEFAULT_SCHEDULE_COLOR;
    setColorInputs(selectedScheduleColor);
    selectScheduleCategory(null);
    document.getElementById("sch-share-cc").checked = false;
    openModal("schedule-modal");
  }
  function openScheduleModalForEdit(s){
    editingScheduleId = s.id;
    document.getElementById("schedule-modal-title").textContent = "일정 수정";
    document.getElementById("sch-title").value = s.title||"";
    document.getElementById("sch-content").value = s.content||"";
    document.getElementById("sch-start").value = s.startDate||s.date||"";
    document.getElementById("sch-end").value = (s.endDate && s.endDate!==(s.startDate||s.date)) ? s.endDate : "";
    document.getElementById("sch-share-cc").checked = !!s.shareCc;
    if(s.category && CATEGORY_DEFS.some(c=>c.key===s.category)){
      selectScheduleCategory(s.category);
    } else {
      selectedScheduleColor = scheduleDisplayColor(s);
      setColorInputs(selectedScheduleColor);
      selectScheduleCategory(null);
    }
    openModal("schedule-modal");
  }

  /* ================= 토스트 (되돌리기 · 저장 상태) ================= */
  const toastEl = document.getElementById("bp-toast");
  const toastMsg = document.getElementById("bp-toast-msg");
  const toastAction = document.getElementById("bp-toast-action");
  let toastTimer = null;
  function toast(msg, action, ms=4000){
    toastMsg.textContent = msg;
    toastAction.hidden = !action;
    toastAction.onclick = null;
    if(action){ toastAction.textContent = action.label; toastAction.onclick = ()=>{ hideToast(); action.run(); }; }
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    if(ms) toastTimer = setTimeout(hideToast, ms);
  }
  function hideToast(){ toastEl.classList.remove("show"); }

  /* ================= 캘린더 드래그로 날짜 이동 (수진 로그인 · PC) ================= */
  function addDays(dateStr, n){
    if(!dateStr) return dateStr;
    const d = new Date(dateStr+"T00:00:00"); d.setDate(d.getDate()+n); return fmtDate(d);
  }
  function daysBetween(a, b){ return Math.round((Date.parse(b+"T00:00:00Z")-Date.parse(a+"T00:00:00Z"))/86400000); }
  let dragInfo = null;
  function canDrag(){ return isOwner && plannerReady && !window.matchMedia("(max-width:760px)").matches; }
  function makeDraggable(el, type, id, fromDate){
    if(!canDrag()) return;
    el.draggable = true;
    el.classList.add("is-draggable");
    el.addEventListener("dragstart", e=>{
      let from = fromDate;
      if(!from){   // 기간 막대: 잡은 위치의 날짜 칸 찾기
        const hit = document.elementsFromPoint(e.clientX, e.clientY).find(n=> n.classList && n.classList.contains("day-cell") && n.dataset.date);
        const s = state.schedules.find(x=>x.id===id);
        from = hit ? hit.dataset.date : (s && (s.startDate||s.date));
      }
      dragInfo = { type, id, from };
      e.dataTransfer.effectAllowed = "move";
      try{ e.dataTransfer.setData("text/plain", id); }catch(_){}
      requestAnimationFrame(()=> el.classList.add("dragging"));
    });
    el.addEventListener("dragend", ()=>{
      el.classList.remove("dragging"); dragInfo = null;
      document.querySelectorAll(".day-cell.drop-target").forEach(c=>c.classList.remove("drop-target"));
    });
  }
  function makeDropTarget(cell, dateStr){
    cell.addEventListener("dragover", e=>{ if(!dragInfo) return; e.preventDefault(); e.dataTransfer.dropEffect="move"; cell.classList.add("drop-target"); });
    cell.addEventListener("dragleave", ()=> cell.classList.remove("drop-target"));
    cell.addEventListener("drop", e=>{
      if(!dragInfo) return;
      e.preventDefault(); cell.classList.remove("drop-target");
      const info = dragInfo; dragInfo = null;
      const delta = daysBetween(info.from, dateStr);
      if(delta) moveItem(info.type, info.id, delta);
    });
  }
  async function moveItem(type, id, delta, isUndo=false){
    if(type==="schedule"){
      const s = state.schedules.find(x=>x.id===id); if(!s) return;
      const before = { startDate:s.startDate||s.date, endDate:s.endDate||s.startDate||s.date };
      const after = { startDate:addDays(before.startDate,delta), endDate:addDays(before.endDate,delta) };   // 기간 유지
      Object.assign(s, after); renderCalendar(); renderWeekSummary();
      const { error } = await sb.from("schedules").update({ start_date:after.startDate, end_date:after.endDate }).eq("id", id);
      if(error){ Object.assign(s, before); renderCalendar(); toast("날짜 이동 실패 · "+error.message); return; }
      if(!isUndo) toast(`'${s.title}' → ${after.startDate.slice(5).replace("-",".")}`+(after.endDate!==after.startDate?` ~ ${after.endDate.slice(5).replace("-",".")}`:"")+"로 옮겼어요",
        { label:"되돌리기", run:()=> moveItem(type, id, -delta, true) }, 8000);
      else toast("되돌렸어요");
    } else {
      const r = state.requests.find(x=>x.id===id); if(!r || !r.due) return;
      const before = { due:r.due, startDate:r.startDate };
      const after = { due:addDays(r.due,delta), startDate: r.startDate ? addDays(r.startDate,delta) : r.startDate };
      Object.assign(r, after); renderCalendar(); renderRequests();
      const patch = { due:after.due };
      if(before.startDate) patch.start_date = after.startDate;
      const { error } = await sb.from("requests").update(patch).eq("id", id);
      if(error){ Object.assign(r, before); renderCalendar(); renderRequests(); toast("날짜 이동 실패 · "+error.message); return; }
      if(!isUndo) toast(`'${r.title}' 마감일을 ${after.due.slice(5).replace("-",".")}로 옮겼어요`,
        { label:"되돌리기", run:()=> moveItem(type, id, -delta, true) }, 8000);
      else toast("되돌렸어요");
    }
  }

  function renderCalendar(){
    renderMonth();
  }

  function renderMonth(){
    if(!monthGridEl.offsetWidth) return;
    monthTitleEl.textContent = `${current.getFullYear()}년 ${current.getMonth()+1}월`;
    monthGridEl.innerHTML = "";
    const barsLayer = document.getElementById("month-bars-layer");
    barsLayer.innerHTML = "";

    const year = current.getFullYear(), month = current.getMonth();
    const firstDay = new Date(year, month, 1);
    const startOffset = firstDay.getDay(); // 일요일 시작
    const daysInMonth = new Date(year, month+1, 0).getDate();
    const daysInPrevMonth = new Date(year, month, 0).getDate();
    const totalCells = Math.ceil((startOffset + daysInMonth)/7)*7;

    const cellByDate = {}; // dateStr -> cell element
    const previewsByDate = {};
    const weekDates = []; // 주 단위로 묶은 dateStr 배열들

    for(let i=0;i<totalCells;i++){
      const dayNum = i - startOffset + 1;
      let cellDate, muted=false, blank=false;
      if(dayNum < 1){
        cellDate = new Date(year, month-1, daysInPrevMonth + dayNum);
        muted = true;
      } else if(dayNum > daysInMonth){
        cellDate = new Date(year, month+1, dayNum - daysInMonth);
        muted = true; blank = true; // 다음 달 날짜는 미리 보여주지 않음
      } else {
        cellDate = new Date(year, month, dayNum);
      }
      const dateStr = fmtDate(cellDate);
      const dow = cellDate.getDay(); // 0=일 ... 6=토
      const isWeekend = dow===0 || dow===6;

      const weekIdx = Math.floor(i/7);
      if(!weekDates[weekIdx]) weekDates[weekIdx] = [];
      if(!blank) weekDates[weekIdx].push(dateStr); // 막대는 해당 월 끝에서 잘림

      const cell = document.createElement("div");
      cell.className = "day-cell" + (blank?" blank":"") + (muted?" muted":"") + (dateStr===todayStr()?" today":"") + (dateStr===selectedDate?" selected":"");
      cell.dataset.date = dateStr;
      cellByDate[dateStr] = cell;
      if(blank){ monthGridEl.appendChild(cell); continue; }

      const numEl = document.createElement("div");
      numEl.className = "day-num" + (isWeekend?" weekend":"");
      numEl.textContent = cellDate.getDate();
      cell.appendChild(numEl);

      previewsByDate[dateStr] = itemsForDate(dateStr).filter(it=>!(it.source==="schedule" && it.startDate!==it.endDate));
      const itemsWrap = document.createElement("div");
      itemsWrap.className = "day-items";
      cell.appendChild(itemsWrap);
      cell.addEventListener("click", ()=>openSelectedDay(dateStr));
      makeDropTarget(cell, dateStr);
      monthGridEl.appendChild(cell);
    }

    // ---- 기간(여러 날) 일정을 주 단위로 이어진 막대로 렌더링 ----
    const wrapRect = document.getElementById("month-grid-wrap").getBoundingClientRect();
    // 모바일(760px 이하)에서는 막대를 얇은 선, 일정은 점으로 표시해 칸을 단순하게
    const isMobileCal = window.matchMedia("(max-width:760px)").matches;
    const BAR_H = isMobileCal ? 4 : 24, BAR_GAP = 2, PREVIEW_ROW = isMobileCal ? 8 : 22;
    const BAR_INSET = isMobileCal ? 3 : 6;

    weekDates.forEach(week=>{
      const weekStart = week[0], weekEnd = week[week.length-1];
      const multiDaySchedules = state.schedules.filter(s=>{
        if(!schedulePasses(s)) return false;
        const start = s.startDate||s.date, end = s.endDate||start;
        return end!==start && start<=weekEnd && end>=weekStart;
      });
      // 주 시작일 기준 컬럼 인덱스로 클립
      const segments = multiDaySchedules.map(s=>{
        const start = s.startDate||s.date, end = s.endDate||start;
        const clipStart = start<weekStart ? weekStart : start;
        const clipEnd = end>weekEnd ? weekEnd : end;
        const startCol = week.indexOf(clipStart);
        const endCol = week.indexOf(clipEnd);
        return { schedule:s, startCol, endCol };
      }).sort((a,b)=> a.startCol - b.startCol || (b.endCol-b.startCol)-(a.endCol-a.startCol));

      // 레인 배정 (겹치지 않는 것끼리 같은 줄에)
      const lanes = []; // 각 레인: 마지막으로 배정된 endCol
      segments.forEach(seg=>{
        let laneIdx = lanes.findIndex(lastEnd=> lastEnd < seg.startCol);
        if(laneIdx===-1){ laneIdx = lanes.length; lanes.push(seg.endCol); }
        else{ lanes[laneIdx] = seg.endCol; }
        seg.lane = laneIdx;
      });
      const refCell = cellByDate[week[0]];
      const refWrap = refCell.querySelector(".day-items");
      const previewTop = refWrap.getBoundingClientRect().top;
      const baseTop = previewTop - wrapRect.top;
      const available = refCell.getBoundingClientRect().bottom - previewTop - 5;
      const laneHeight = BAR_H + BAR_GAP;
      const maxLanes = Math.max(0,Math.floor((available-PREVIEW_ROW)/laneHeight));
      const coverage = Array.from({length:week.length},()=>({lanes:0,hiddenSegments:0}));
      for(const segment of segments){
        for(let column=segment.startCol;column<=segment.endCol;column++){
          const day = coverage[column];
          if(segment.lane < maxLanes) day.lanes = Math.max(day.lanes,segment.lane+1);
          else day.hiddenSegments++;
        }
      }
      week.forEach((date,col)=>{
        const cell = cellByDate[date];
        const {lanes,hiddenSegments} = coverage[col];
        const items = previewsByDate[date];
        const barSpace = lanes*laneHeight;
        const room = available-barSpace;
        const cap = Math.max(0,Math.min(2,Math.floor(room/PREVIEW_ROW)));
        const more = hiddenSegments>0 || items.length>cap;
        const maxItems = isMobileCal ? Math.min(items.length,3)
          : Math.max(0,Math.min(items.length,2,Math.floor((room-(more?PREVIEW_ROW:0))/PREVIEW_ROW)));
        cell.querySelector(".day-items").style.marginTop = barSpace+"px";
        dayPreviews(cell,date,{maxItems,items,hiddenSegments});
      });

      segments.filter(seg=>seg.lane<maxLanes).forEach(seg=>{
        const startCell = cellByDate[week[seg.startCol]];
        const endCell = cellByDate[week[seg.endCol]];
        if(!startCell || !endCell) return;
        const startRect = startCell.getBoundingClientRect();
        const endRect = endCell.getBoundingClientRect();
        const s = seg.schedule;
        const color = scheduleDisplayColor(s);
        const bar = document.createElement("button");
        bar.type = "button";
        bar.className = "month-bar";
        bar.style.left = (startRect.left - wrapRect.left + BAR_INSET) + "px";
        bar.style.width = (endRect.right - startRect.left - BAR_INSET*2) + "px";
        bar.style.top = (baseTop + seg.lane*(BAR_H+BAR_GAP)) + "px";
        bar.style.background = color;
        bar.style.color = readableTextColor(color);
        bar.textContent = s.title;
        bar.title = s.title;
        bar.addEventListener("click", ()=> openDetail("schedule", s.id));
        makeDraggable(bar, "schedule", s.id, null);
        barsLayer.appendChild(bar);
      });
    });

    renderDayPanel();
  }

  function renderDayPanel(){
    const d = new Date(selectedDate+"T00:00:00");
    dayPanelDateEl.textContent =
      `${d.getFullYear()}년 ${d.getMonth()+1}월 ${d.getDate()}일 (${WEEKDAY[d.getDay()]})`;
    const listEl = document.getElementById("day-item-list");
    listEl.innerHTML = "";
    const items = itemsForDate(selectedDate);
    if(items.length===0){
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = "등록된 일정이 없어요.";
      listEl.appendChild(empty);
    } else {
      items.forEach(it=> listEl.appendChild(itemRow(it)));
    }
  }

  function itemRow(it){
    const row = document.createElement("div");
    row.className = "item-row";
    const main = document.createElement("div");
    main.className = "item-main";

    const title = document.createElement("div");
    title.className = "item-title" + (it.done?" done-item":"");
    const dotHtml = it.source==="schedule"
      ? `<span class="dept-dot" style="background:${it.color};"></span>`
      : `<span class="dept-dot ${tagClassFor(it)}"></span>`;
    const req = it.source==="request" ? state.requests.find(r=>r.id===it.id) : null;
    const who = req ? assigneeLabel(req) : "";
    title.innerHTML = dotHtml + `${escapeHtml(it.title)}` +
      (it.source==="request" ? `<span class="item-badge">요청</span>` : ``) +
      (who ? `<span class="item-badge item-who">${escapeHtml(who)}</span>` : ``) +
      (it.source==="schedule" && it.endDate && it.endDate!==it.startDate ? `<span class="item-badge">${it.startDate} ~ ${it.endDate}</span>` : ``);
    main.appendChild(title);
    row.appendChild(main);

    row.addEventListener("click", ()=> openDetail(it.source, it.id));
    return row;
  }

  document.getElementById("schedule-form").addEventListener("submit", async e=>{
    e.preventDefault();
    const title = document.getElementById("sch-title").value.trim();
    const start = document.getElementById("sch-start").value;
    if(!title || !start) return;
    let end = document.getElementById("sch-end").value;
    if(end && end < start) end = start;

    if(editingScheduleId){
      const row = scheduleObjToRow({
        id: editingScheduleId,
        title,
        content: document.getElementById("sch-content").value.trim(),
        startDate: start,
        endDate: end || start,
        color: selectedScheduleColor,
        category: selectedScheduleCategory,
        shareCc: document.getElementById("sch-share-cc").checked
      });
      delete row.id;
      const { error } = await sb.from("schedules").update(row).eq("id", editingScheduleId);
      if(error){ alert("저장 실패: "+error.message); return; }
    } else {
      const row = scheduleObjToRow({
        id: uid(),
        color: selectedScheduleColor,
        category: selectedScheduleCategory,
        shareCc: document.getElementById("sch-share-cc").checked,
        title,
        content: document.getElementById("sch-content").value.trim(),
        startDate: start,
        endDate: end || start
      });
      const { error } = await sb.from("schedules").insert(row);
      if(error){ alert("저장 실패: "+error.message); return; }
    }
    editingScheduleId = null;
    closeModal("schedule-modal");
  });

  /* ================= REQUESTS ================= */
  document.getElementById("open-request-modal").addEventListener("click", ()=>{
    openRequestModalForCreate();
  });
  /* ---------- 업무 일정: 보기 모드 + 필터 ---------- */
  function applyWorkMode(){
    document.querySelectorAll(".work-mode-btn").forEach(b=> b.classList.toggle("active", b.dataset.mode===workMode));
    document.getElementById("work-cal").hidden = workMode!=="calendar";
    document.getElementById("work-list").hidden = workMode!=="list";
    if(workMode==="calendar") renderCalendar(); else renderRequests();
  }
  document.querySelectorAll(".work-mode-btn").forEach(btn=>{
    btn.addEventListener("click", ()=>{
      workMode = btn.dataset.mode;
      try{ localStorage.setItem("bp_work_mode", workMode); }catch(e){}
      applyWorkMode();
    });
  });
  function refreshWork(){
    document.querySelectorAll("#assignee-filter .filter-chip").forEach(b=> b.classList.toggle("active", b.dataset.v===workFilter.assignee));
    document.getElementById("filter-reset").hidden = !filtersActive() && workFilter.showSchedules;
    renderRequests();
    renderCalendar();
  }
  document.querySelectorAll("#assignee-filter .filter-chip").forEach(btn=>{
    btn.addEventListener("click", ()=>{ workFilter.assignee = btn.dataset.v; refreshWork(); });
  });
  document.getElementById("dept-filter").addEventListener("change", e=>{ reqDeptFilter = e.target.value; refreshWork(); });
  document.getElementById("status-filter").addEventListener("change", e=>{ workFilter.status = e.target.value; refreshWork(); });
  document.getElementById("show-schedules").addEventListener("change", e=>{ workFilter.showSchedules = e.target.checked; refreshWork(); });
  document.getElementById("filter-reset").addEventListener("click", ()=>{
    Object.assign(workFilter, { assignee:"all", status:"all", showSchedules:true });
    reqDeptFilter = "all"; reqSearchQuery = "";
    document.getElementById("dept-filter").value = "all";
    document.getElementById("status-filter").value = "all";
    document.getElementById("show-schedules").checked = true;
    document.getElementById("req-search").value = "";
    refreshWork();
  });

  /* 담당자 복수 선택 */
  const assigneePickBtns = Array.from(document.querySelectorAll(".assignee-pick"));
  function setAssigneePicks(names){
    assigneePickBtns.forEach(b=>{ const on = names.includes(b.dataset.name); b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
  }
  function getAssigneePicks(){ return assigneePickBtns.filter(b=>b.classList.contains("on")).map(b=>b.dataset.name); }
  assigneePickBtns.forEach(b=> b.addEventListener("click", ()=>{
    const on = !b.classList.contains("on"); b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on));
  }));
  /* 진행 상태 · 실제 완료일 */
  const reqStatusEl = document.getElementById("req-status");
  function fillRequestStatus(status){ reqStatusEl.value = status||"waiting"; }

  function openRequestModalForCreate(){
    editingRequestId = null;
    document.getElementById("request-modal-title").textContent = "새 요청 추가";
    document.getElementById("request-form").reset();
    reqEditor.value = "";
    currentLinks = [];
    renderLinkRows();
    setAssigneePicks([]);
    fillRequestStatus("waiting");
    openModal("request-modal");
  }
  function openRequestModalForEdit(r){
    editingRequestId = r.id;
    document.getElementById("request-modal-title").textContent = "요청 수정";
    document.getElementById("req-dept").value = r.dept;
    document.getElementById("req-requester").value = r.requester||"";
    document.getElementById("req-title").value = r.title||"";
    reqEditor.value = r.content||"";
    document.getElementById("req-due").value = r.due||"";
    setAssigneePicks(requestTeam(r));
    document.getElementById("req-assignee").value = otherAssignees(r).join(", ");
    fillRequestStatus(r.status);
    currentLinks = r.links ? r.links.map(l=>({type:l.type||"etc", url:l.url||""})) : (r.url ? [{type:"etc", url:r.url}] : []);
    renderLinkRows();
    openModal("request-modal");
  }

  document.getElementById("request-form").addEventListener("submit", async e=>{
    e.preventDefault();
    const title = document.getElementById("req-title").value.trim();
    if(!title) return;
    const links = currentLinks
      .map(l=>({ type:l.type, url:(l.url||"").trim() }))
      .filter(l=>l.url);
    const contentHtml = reqEditor.value;
    const team = getAssigneePicks();
    const others = splitNames(document.getElementById("req-assignee").value).filter(n=>!team.includes(n));
    const due = document.getElementById("req-due").value || null;
    const status = reqStatusEl.value;     // 완료일은 DB가 상태 변경 시 자동 기록 (화면에는 표시하지 않음)
    const fields = {
      dept: document.getElementById("req-dept").value,
      requester: document.getElementById("req-requester").value.trim(),
      title, content: contentHtml, links, due,
      assignees: team,
      assignee: [...team, ...others].join(", "),     // 예전 방식과 호환되는 표시용 문자열
      status
    };

    if(editingRequestId){
      const { error } = await sb.from("requests").update(fields).eq("id", editingRequestId);   // 기존 우선순위·시작일 값은 건드리지 않음
      if(error){ alert("저장 실패: "+error.message+schemaHint(error)); return; }
    } else {
      const { error } = await sb.from("requests").insert(Object.assign({ id: uid(), priority:"mid" }, fields));
      if(error){ alert("저장 실패: "+error.message+schemaHint(error)); return; }
    }
    editingRequestId = null;
    closeModal("request-modal");
  });

  function requestCard(r){
    const urgency = dueUrgency(r.due, r.status);
    const card = document.createElement("div");
    card.className = "req-card" + (urgency==="overdue" ? " due-overdue" : urgency==="soon" ? " due-soon" : "");

    const top = document.createElement("div");
    top.className = "req-card-top";
    top.innerHTML = `
      <span class="req-dept-tag dept-${r.dept}">${DEPT_LABEL[r.dept]}</span>
    `;
    card.appendChild(top);

    const title = document.createElement("div");
    title.className = "req-title" + (r.status==="done" ? " done-item" : "");
    title.textContent = r.title;
    card.appendChild(title);

    const meta = document.createElement("div");
    meta.className = "req-card-meta";
    const assignee = document.createElement("span");
    const who = assigneeLabel(r);
    assignee.textContent = who ? "담당 "+who : "담당 미지정";
    meta.appendChild(assignee);
    if(r.due){
      const due = document.createElement("span");
      due.className = "req-due";
      due.textContent = "마감 " + r.due;
      meta.appendChild(due);
      const remaining = (Date.parse(r.due+"T00:00:00Z")-Date.parse(todayStr()+"T00:00:00Z"))/86400000;
      if(r.status!=="done" && Number.isFinite(remaining)){
        const counter = document.createElement("span");
        counter.className = "req-due-counter" + (urgency==="overdue"?" due-overdue":urgency==="soon"?" due-soon":"");
        counter.textContent = remaining===0?"D-Day":remaining>0?`D-${remaining}`:`D+${-remaining} · 지연`;
        meta.appendChild(counter);
      }
    }
    card.appendChild(meta);

    if(isOwner && plannerReady){
      const actions = document.createElement("div");
      actions.className = "req-actions";
      actions.addEventListener("click", e=> e.stopPropagation());

      if(r.status==="waiting"){
        actions.appendChild(actionBtn("진행중으로", ()=>updateStatus(r.id,"progress")));
      } else if(r.status==="progress"){
        actions.appendChild(actionBtn("대기로", ()=>updateStatus(r.id,"waiting")));
        actions.appendChild(actionBtn("완료로", ()=>updateStatus(r.id,"done")));
      } else {
        actions.appendChild(actionBtn("다시 열기", ()=>updateStatus(r.id,"progress")));
      }
      card.appendChild(actions);
    }

    card.addEventListener("click", ()=> openDetail("request", r.id));
    return card;
  }
  function actionBtn(label, onClick){
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  }
  async function updateStatus(id, status){
    const { error } = await sb.from("requests").update({ status }).eq("id", id);
    if(error) alert("상태 변경 실패: "+error.message);
  }

  function renderRequests(){
    const filtered = state.requests.filter(requestPasses);
    const byStatus = { waiting:[], progress:[], done:[] };
    filtered
      .slice()
      .sort((a,b)=> (a.due||"9999").localeCompare(b.due||"9999"))
      .forEach(r=> byStatus[r.status].push(r));

    ["waiting","progress","done"].forEach(status=>{
      const col = document.getElementById("col-"+status);
      col.closest(".col").hidden = workFilter.status!=="all" && workFilter.status!==status;
      col.innerHTML = "";
      if(byStatus[status].length===0){
        const empty = document.createElement("div");
        empty.className = "empty-note";
        empty.textContent = "아직 여기 있는 요청이 없어요.";
        col.appendChild(empty);
      } else {
        byStatus[status].forEach(r=> col.appendChild(requestCard(r)));
      }
    });
    requestStatusButtons.forEach(button=>{
      const status = button.dataset.mobileRequest;
      const count = byStatus[status].length;
      document.getElementById("count-"+status).textContent = count;
      button.querySelector("span").textContent = count;
    });
    renderWeekSummary();
  }
  const requestStatusButtons = Array.from(document.querySelectorAll("[data-mobile-request]"));
  const requestColumns = document.getElementById("request-columns");
  requestStatusButtons.forEach(button=>{
    button.addEventListener("click",()=>{
      requestColumns.dataset.mobileStatus = button.dataset.mobileRequest;
      requestStatusButtons.forEach(tab=>tab.setAttribute("aria-pressed",String(tab===button)));
    });
  });
  document.getElementById("req-search").addEventListener("input", e=>{
    reqSearchQuery = e.target.value;
    refreshWork();
  });

  /* ================= 이번 주 요약 (실제 오늘 기준, 캘린더 탭 상단) ================= */
  function renderWeekSummary(){
    const today = todayStr();
    const weekEnd = new Date(today+"T00:00:00");
    weekEnd.setDate(weekEnd.getDate()+6-weekEnd.getDay());
    const end = fmtDate(weekEnd);
    const open = state.requests.filter(r=>r.due && r.status!=="done").sort((a,b)=>a.due.localeCompare(b.due));
    const overdue = open.filter(r=>r.due<today);
    const upcoming = open.filter(r=>r.due>=today && r.due<=end);
    document.getElementById("week-due-count").textContent = upcoming.length;
    document.getElementById("week-late-count").textContent = overdue.length;
    const list = document.getElementById("week-summary-list");
    const entries = [...overdue,...upcoming];
    list.innerHTML = entries.length ? entries.map(r=>{
      const urgency = dueUrgency(r.due,r.status);
      const urgencyClass = urgency==="overdue"?" due-overdue":urgency==="soon"?" due-soon":"";
      return `<button type="button" class="week-summary-item">
        <span class="req-dept-tag dept-${r.dept}">${DEPT_LABEL[r.dept]}</span>
        <span class="week-summary-item-title${urgencyClass}">${escapeHtml(r.title)}</span>
        <span class="week-summary-item-due">${escapeHtml(r.due)}${urgency==="overdue"?" · 지연":""}</span>
      </button>`;
    }).join("") : `<div class="week-summary-empty">이번 주 마감 예정이거나 지연된 요청이 없어요.</div>`;
    list.querySelectorAll(".week-summary-item").forEach((btn,index)=>{
      btn.addEventListener("click", ()=>openDetail("request",entries[index].id));
    });
  }

  /* ================= DETAIL POPUP (일정/요청 공용) ================= */
  function detailStatusBtn(label, onClick){
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  }
  async function updateStatusAndRefresh(id, status){
    await updateStatus(id, status);
    openDetail("request", id);
  }
  function openDetail(type, id){
    const body = document.getElementById("detail-body");
    if(type==="schedule"){
      const s = state.schedules.find(x=>x.id===id);
      if(!s) return;
      detailContext = { type:"schedule", id };
      document.getElementById("detail-modal-title").textContent = "일정 상세";
      const start = s.startDate||s.date, end = s.endDate||start;
      body.innerHTML = `
        <div class="detail-title"><span class="dept-dot" style="width:10px;height:10px;background:${scheduleDisplayColor(s)};"></span>${escapeHtml(s.title)}</div>
        ${s.content ? `<div class="detail-content-label">내용</div><div class="detail-content-box rich">${RTE.html(s.content)}</div>` : ``}
        <div class="detail-meta-grid">
          <div class="detail-meta-cell${s.requester?"":" full"}"><div class="k">${end!==start ? "기간" : "날짜"}</div><div class="v">${end!==start ? `${start} ~ ${end}` : start}</div></div>
          ${s.requester ? `<div class="detail-meta-cell"><div class="k">요청자</div><div class="v">${escapeHtml(s.requester)}</div></div>` : ``}
        </div>
      `;
    } else {
      const r = state.requests.find(x=>x.id===id);
      if(!r) return;
      detailContext = { type:"request", id };
      document.getElementById("detail-modal-title").textContent = "요청 상세";
      const links = r.links && r.links.length ? r.links : (r.url ? [{type:"etc", url:r.url}] : []);
      const detailDueUrgency = dueUrgency(r.due, r.status);
      const linksHtml = links.map(l=>{
        const safeUrl = escapeHtml(l.url);
        return `<div class="detail-meta-cell"><div class="k">${LINK_TYPE_LABEL[l.type]||"기타"}</div><div class="v"><a href="${safeUrl}" target="_blank" rel="noopener noreferrer">바로가기</a></div></div>`;
      }).join("");
      body.innerHTML = `
        <div class="detail-top-chips">
          <span class="req-dept-tag dept-${r.dept}">${DEPT_LABEL[r.dept]}</span>
          <span class="status-pill status-${r.status}">${STATUS_LABEL[r.status]}</span>
        </div>
        <div class="detail-title${r.status==="done"?" done-item":""}">${escapeHtml(r.title)}</div>
        ${r.content && stripHtml(r.content).trim() ? `<div class="detail-content-label">내용</div><div class="detail-content-box rich">${RTE.html(r.content)}</div>` : ``}
        <div class="detail-meta-grid">
          ${r.requester ? `<div class="detail-meta-cell"><div class="k">요청자</div><div class="v">${escapeHtml(r.requester)}</div></div>` : ``}
          ${assigneeLabel(r) ? `<div class="detail-meta-cell"><div class="k">담당자</div><div class="v">${escapeHtml(assigneeLabel(r))}</div></div>` : ``}
          ${r.due ? `<div class="detail-meta-cell"><div class="k">마감일</div><div class="v"><span class="${detailDueUrgency==="overdue"?"due-overdue":detailDueUrgency==="soon"?"due-soon":""}">${r.due}${detailDueUrgency==="overdue"?" · 지연":detailDueUrgency==="soon"?" · 임박":""}</span></div></div>` : ``}
          ${linksHtml}
        </div>
        ${isOwner && plannerReady ? `<div class="req-actions detail-status-actions" id="detail-status-actions"></div>` : ``}
      `;
      if(isOwner && plannerReady){
        const statusBox = document.getElementById("detail-status-actions");
        if(r.status==="waiting"){
          statusBox.appendChild(detailStatusBtn("진행중으로", ()=>updateStatusAndRefresh(r.id,"progress")));
        } else if(r.status==="progress"){
          statusBox.appendChild(detailStatusBtn("대기로", ()=>updateStatusAndRefresh(r.id,"waiting")));
          statusBox.appendChild(detailStatusBtn("완료로", ()=>updateStatusAndRefresh(r.id,"done")));
        } else {
          statusBox.appendChild(detailStatusBtn("다시 열기", ()=>updateStatusAndRefresh(r.id,"progress")));
        }
      }
    }
    openModal("detail-modal");
  }

  document.getElementById("detail-edit-btn").addEventListener("click", ()=>{
    if(!detailContext) return;
    closeModal("detail-modal");
    if(detailContext.type==="schedule"){
      const s = state.schedules.find(x=>x.id===detailContext.id);
      if(s) openScheduleModalForEdit(s);
    } else {
      const r = state.requests.find(x=>x.id===detailContext.id);
      if(r) openRequestModalForEdit(r);
    }
  });
  document.getElementById("detail-dup-btn").addEventListener("click", ()=>{
    if(!detailContext) return;
    closeModal("detail-modal");
    if(detailContext.type==="schedule"){
      const s = state.schedules.find(x=>x.id===detailContext.id);
      if(!s) return;
      openScheduleModalForEdit(s);
      editingScheduleId = null;                                   // 저장하면 새 일정으로 추가 (원본은 그대로)
      document.getElementById("schedule-modal-title").textContent = "일정 복제";
    } else {
      const r = state.requests.find(x=>x.id===detailContext.id);
      if(!r) return;
      openRequestModalForEdit(r);
      editingRequestId = null;
      document.getElementById("request-modal-title").textContent = "요청 복제";
      fillRequestStatus("waiting");                               // 복제본은 대기중 · 완료일 없음
    }
  });
  document.getElementById("detail-delete-btn").addEventListener("click", async ()=>{
    if(!detailContext) return;
    if(!confirm("삭제할까요? 삭제 후에는 복구할 수 없습니다.")) return;
    const table = detailContext.type==="schedule" ? "schedules" : "requests";
    const { error } = await sb.from(table).delete().eq("id", detailContext.id);
    if(error){ alert("삭제 실패: "+error.message); return; }
    closeModal("detail-modal");
    detailContext = null;
  });

  /* ================= BACKUP (내보내기만 제공 — 공유 DB이므로 가져오기는 제공하지 않음) ================= */
  document.getElementById("export-btn").addEventListener("click", ()=>{
    const blob = new Blob([JSON.stringify(state, null, 2)], {type:"application/json"});
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `branding-planner-backup-${todayStr()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  /* ================= 인증 (로그인한 본인만 쓰기 가능) ================= */
  function applyOwnerUI(){
    document.querySelectorAll(".owner-only").forEach(el=>el.classList.toggle("owner-only-hidden", !isOwner || (!plannerReady && el.id!=="logout-btn")));
    document.getElementById("login-btn").style.display = isOwner ? "none" : "";
    renderCalendar();
    renderRequests();
    renderMemos();
  }

  document.getElementById("login-btn").addEventListener("click", ()=>{
    if(!sb) return;
    document.getElementById("login-form").reset();
    document.getElementById("login-error").style.display = "none";
    openModal("login-modal");
  });
  document.getElementById("logout-btn").addEventListener("click", async ()=>{
    await sb.auth.signOut();
  });
  document.getElementById("login-form").addEventListener("submit", async e=>{
    e.preventDefault();
    const email = document.getElementById("login-email").value.trim();
    const password = document.getElementById("login-password").value;
    const errEl = document.getElementById("login-error");
    errEl.style.display = "none";
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if(error){
      errEl.textContent = "로그인 실패: 이메일 또는 비밀번호를 확인해주세요.";
      errEl.style.display = "block";
      return;
    }
    closeModal("login-modal");
  });
  /* ================= 데이터 불러오기 + 실시간 동기화 ================= */
  let plannerCache;
  let showingCachedSchedules = false;
  let receivedSchedules = false;
  let publicScheduleRequest = 0;

  function openPlannerCache(){
    if(!plannerCache){
      plannerCache = new Promise((resolve,reject)=>{
        const request = indexedDB.open("folnua-branding-planner-preview",1);
        request.onupgradeneeded = ()=> request.result.createObjectStore("snapshots");
        request.onsuccess = ()=> resolve(request.result);
        request.onerror = request.onblocked = ()=> reject(request.error || Error("Planner cache unavailable"));
      });
    }
    return plannerCache;
  }

  async function restorePlannerSchedules(){
    try{
      const db = await openPlannerCache();
      const rows = await new Promise((resolve,reject)=>{
        const request = db.transaction("snapshots").objectStore("snapshots").get(SUPABASE_URL);
        request.onsuccess = ()=> resolve(request.result);
        request.onerror = ()=> reject(request.error);
      });
      if(receivedSchedules || !Array.isArray(rows)) return;
      state.schedules = rows;
      showingCachedSchedules = true;
      renderCalendar();
      updatePlannerConnection(!plannerRetry.hidden);
    }catch{
      // Browser storage is optional for the shared planner.
    }
  }

  async function fetchPlannerRows(client,table,mapRow){
    const {data,error} = await client.from(table).select("*");
    if(error) throw error;
    return (data || []).map(mapRow);
  }

  async function refreshPublicSchedules(){
    const requestId = ++publicScheduleRequest;
    const rows = await fetchPlannerRows(publicPlanner,"schedules",scheduleRowToObj);
    openPlannerCache().then(db=>{
      if(requestId===publicScheduleRequest){
        db.transaction("snapshots","readwrite").objectStore("snapshots").put(rows,SUPABASE_URL);
      }
    }).catch(()=>{
      // A storage failure does not block schedules from being shown.
    });
    return rows;
  }

  function showFreshSchedules(rows){
    receivedSchedules = true;
    showingCachedSchedules = false;
    state.schedules = rows;
    renderCalendar();
  }

  async function initialLoad(){
    const publicSchedules = refreshPublicSchedules();
    if(isOwner){
      publicSchedules.then(rows=>{
        if(!receivedSchedules) showFreshSchedules(rows);
      }).catch(error=>console.warn("조회용 일정 갱신 실패:",error));
    }
    const results = await Promise.allSettled([
      (isOwner ? fetchPlannerRows(sb,"schedules",scheduleRowToObj) : publicSchedules)
        .then(showFreshSchedules),
      fetchPlannerRows(sb,"requests",requestRowToObj).then(rows=>{
        state.requests = rows;
        renderRequests();
        renderCalendar();
      }),
      fetchPlannerRows(sb,"memos",memoRowToObj).then(rows=>{
        state.memos = rows;
        renderMemos();
      })
    ]);
    const failure = results.find(result=>result.status==="rejected");
    if(failure) throw failure.reason;
  }

  function applyRealtimeChange(arrName, mapFn, payload){
    const arr = state[arrName];
    if(payload.eventType === "INSERT"){
      if(!arr.find(x=>x.id===payload.new.id)) arr.push(mapFn(payload.new));
    } else if(payload.eventType === "UPDATE"){
      const idx = arr.findIndex(x=>x.id===payload.new.id);
      const obj = mapFn(payload.new);
      if(idx>-1) arr[idx] = obj; else arr.push(obj);
    } else if(payload.eventType === "DELETE"){
      state[arrName] = arr.filter(x=>x.id!==payload.old.id);
    }
  }

  function subscribePlanner(){
    sb.channel("schedules-changes")
      .on("postgres_changes", { event:"*", schema:"public", table:"schedules" }, payload=>{
        applyRealtimeChange("schedules", scheduleRowToObj, payload);
        renderCalendar();
        refreshPublicSchedules().catch(error=>console.warn("조회용 일정 갱신 실패:",error));
      }).subscribe();
    sb.channel("requests-changes")
      .on("postgres_changes", { event:"*", schema:"public", table:"requests" }, payload=>{
        applyRealtimeChange("requests", requestRowToObj, payload);
        renderRequests();
        renderCalendar();
      }).subscribe();
    sb.channel("memos-changes")
      .on("postgres_changes", { event:"*", schema:"public", table:"memos" }, payload=>{
        applyRealtimeChange("memos", memoRowToObj, payload);
        renderMemos();
      }).subscribe();
  }

  function loadPlannerSdk(){
    if(window.supabase?.createClient) return Promise.resolve(window.supabase);
    return new Promise((resolve,reject)=>{
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2";
      const timer = setTimeout(finish,10000);
      function finish(){
        clearTimeout(timer);
        script.onload = script.onerror = null;
        if(window.supabase?.createClient) resolve(window.supabase);
        else{
          script.remove();
          reject(Error("플래너 연결 도구를 불러오지 못했어요."));
        }
      }
      script.onload = script.onerror = finish;
      document.head.appendChild(script);
    });
  }

  /* ================= INIT ================= */
  const plannerConnection = document.getElementById("planner-connection");
  const plannerMessage = document.getElementById("planner-connection-message");
  const plannerRetry = document.getElementById("planner-retry");
  const plannerLogin = document.getElementById("login-btn");

  function updatePlannerConnection(failed=false){
    plannerRetry.hidden = !failed;
    if(showingCachedSchedules){
      plannerMessage.textContent = failed
        ? "마지막으로 불러온 일정을 표시 중이에요. 최신 데이터에 연결하지 못했어요."
        : "마지막으로 불러온 일정을 표시 중이에요. 최신 데이터를 확인하고 있어요.";
    }else{
      plannerMessage.textContent = failed
        ? "최신 데이터에 연결하지 못했어요. 연결을 다시 시도할 수 있어요."
        : "일정을 불러오는 중이에요.";
    }
  }

  async function connectPlanner(){
    updatePlannerConnection();
    try{
      if(!sb){
        const sdk = await loadPlannerSdk();
        sb = sdk.createClient(SUPABASE_URL,SUPABASE_ANON_KEY);
        publicPlanner = sdk.createClient(SUPABASE_URL,SUPABASE_ANON_KEY,{
          auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false,storageKey:"bp-preview-public"}
        });
        sb.auth.onAuthStateChange((_event,session)=>{
          isOwner = !!session;
          applyOwnerUI();
        });
      }
      const {data,error} = await sb.auth.getSession();
      if(error) throw error;
      isOwner = !!data.session;
      plannerLogin.disabled = false;
      await initialLoad();
      plannerReady = true;
      readyCallbacks.splice(0).forEach(fn=>{ try{ fn(); }catch(err){ console.error(err); } });
      subscribePlanner();
      syncCategoryColors();
      applyOwnerUI();
      plannerConnection.hidden = true;
    }catch(error){
      plannerReady = false;
      console.error("브랜딩 플래너 연결 실패:",error);
      applyOwnerUI();
      updatePlannerConnection(true);
    }
  }
  plannerLogin.disabled = true;
  applyWorkMode();
  plannerRetry.addEventListener("click",connectPlanner);
  applyOwnerUI();
  restorePlannerSchedules();
  connectPlanner();

  let resizeTimer = null;
  window.addEventListener("resize", ()=>{
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(renderCalendar, 200);
  });

  /* ================= 다른 탭 모듈(투두·타브랜드·회의록)과 공유하는 기능 ================= */
  window.BP = {
    get sb(){ return sb; },
    get isOwner(){ return isOwner; },
    get ready(){ return plannerReady; },
    state, DEPT_LABEL, STATUS_LABEL, TEAM,
    requestTeam, assigneeLabel, escapeHtml, stripHtml, uid, openModal, closeModal, toast,
    onReady(fn){ if(plannerReady) fn(); else readyCallbacks.push(fn); }
  };
})();
