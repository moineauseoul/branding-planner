/* Branding Planner — 투두 리스트 (일자별 투두 · 상단 고정 · 업무 일정 연동)
   로그인 없이 누구나 작성/수정 (todos 테이블) */
(function(){
  "use strict";
  const BP = window.BP;
  if(!BP) return;

  const OWNERS = ["수진","지민","유나"];
  const OWNER_KEY = { "수진":"sujin", "지민":"jimin", "유나":"yuna" };
  const STATUS = [["waiting","대기중"],["progress","진행중"],["done","완료"]];
  const STATUS_LABEL = Object.fromEntries(STATUS);
  // 투두에서 고를 수 있는 유관부서 (MD는 목록에서 빠졌지만, 기존에 MD로 저장된 업무는 그대로 MD로 보여요)
  // ON = 캘린더의 '온라인 MD'(md)와 같은 부서 · 잠깐 쓰였던 online 값도 ON으로 표시
  const DEPT_SHORT = { etc:"BR", mkt:"MKT", md:"ON", online:"ON", offline:"OFF", plan:"DESIGN", global:"GLB", cs:"CS" };
  const DEPT_NAME  = { etc:"브랜딩", mkt:"마케팅", md:"온라인 MD", online:"온라인 MD", offline:"오프라인 MD", plan:"상품기획", global:"글로벌", cs:"CS" };
  const DEPT_ORDER = ["etc","mkt","md","offline","plan","global","cs"];
  const deptOption = k => DEPT_SHORT[k]===DEPT_NAME[k] ? DEPT_SHORT[k] : `${DEPT_SHORT[k]} · ${DEPT_NAME[k]}`;
  const WD = ["일","월","화","수","목","금","토"];
  const TRASH_DAYS = 7;

  const $ = id => document.getElementById(id);
  const esc = BP.escapeHtml;
  let todos = [];
  let loaded = false, started = false;
  let range = "week";   // 투두에 처음 들어오면 항상 주간부터 (오늘·전체·날짜 지정은 누를 때만)
  let layout = load("bp_todo_layout2", "row");   // 기본: 수진 | 지민 | 유나 가로 3열
  const openDates = new Set();      // 사용자가 펼친 지난 날짜
  const closedDates = new Set();    // 사용자가 접은 오늘/미래 날짜
  const titleTimers = new Map();

  function load(k, d){ try{ return localStorage.getItem(k) || d; }catch(e){ return d; } }
  function save(k, v){ try{ localStorage.setItem(k, v); }catch(e){} }
  function uid(){ return BP.uid(); }

  /* ---------- 날짜 (한국 시간 기준) ---------- */
  const KST = new Intl.DateTimeFormat("en-CA", { timeZone:"Asia/Seoul", year:"numeric", month:"2-digit", day:"2-digit" });
  const today = ()=> KST.format(new Date());
  function addDays(s, n){ const d = new Date(s+"T00:00:00Z"); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); }
  function dow(s){ return new Date(s+"T00:00:00Z").getUTCDay(); }
  function md(s){ return s ? `${+s.slice(5,7)}.${s.slice(8,10)}` : ""; }
  // 주간: 이번 주 월요일 ~ 일요일 (한국 시간 기준)
  function weekRange(){ const t = today(); const start = addDays(t, -((dow(t)+6)%7)); return [start, addDays(start, 6)]; }
  // 날짜 지정: 하루 또는 기간 (조회 조건만 저장 — 업무 데이터는 건드리지 않음)
  let custom = (()=>{ const v = String(load("bp_todo_custom", "")); const m = v.match(/^(\d{4}-\d{2}-\d{2})~(\d{4}-\d{2}-\d{2})$/); return m ? { from:m[1], to:m[2] } : null; })();
  function setCustom(from, to){
    if(to < from) [from, to] = [to, from];
    custom = { from, to }; range = "custom";
    save("bp_todo_custom", `${from}~${to}`);
    render();
  }
  function daysBetween(a, b){ const out = []; for(let d = a; d <= b && out.length < 93; d = addDays(d, 1)) out.push(d); return out; }

  /* ---------- 저장 상태 표시 ---------- */
  let pending = 0, saveTimer = null;
  function saving(p){
    pending++; setSave("saving");
    return Promise.resolve(p).then(res=>{
      pending--;
      if(res && res.error){ setSave("error", res.error.message); console.error(res.error); }
      else if(pending===0) setSave("saved");
      return res;
    }, err=>{ pending--; setSave("error", err && err.message); throw err; });
  }
  function setSave(state, msg){
    const el = $("todo-save"); if(!el) return;
    clearTimeout(saveTimer);
    el.className = "todo-save is-"+state;
    el.textContent = state==="saving" ? "저장 중…" : state==="saved" ? "저장됨" : "저장 실패" + (msg ? " · "+msg : "");
    if(state==="saved") saveTimer = setTimeout(()=>{ el.textContent = ""; el.className = "todo-save"; }, 1800);
  }
  const sb = ()=> BP.sb;
  async function patchTodo(t, fields){
    Object.assign(t, fields);
    const res = await saving(sb().from("todos").update(fields).eq("id", t.id));
    return res;
  }

  /* ---------- 데이터 ---------- */
  function upsertLocal(arr, row){
    const i = arr.findIndex(x=>x.id===row.id);
    if(i>-1) arr[i] = Object.assign(arr[i], row); else arr.push(row);
  }
  async function loadAll(){
    const t = await sb().from("todos").select("*");
    if(t.error){
      const err = t.error;
      $("todo-board").innerHTML = `<div class="todo-loading">투두 리스트를 불러오지 못했어요.${/relation|does not exist|schema/i.test(err.message||"") ? "<br>Supabase에서 01_schema.sql을 먼저 실행해주세요." : ""}</div>`;
      return false;
    }
    todos = t.data || [];
    loaded = true;
    purgeTrash();
    carryOver();
    return true;
  }
  /* 자동 이월: 마감일이 있는데 그 날 완료하지 못한 업무(일정 가져오기 포함)는 오늘 날짜로 옮김
     - 완료된 업무, 마감일이 없는 업무, 📌 중요 업무, 휴지통 업무는 그대로
     - 여러 명이 동시에 열어도 결과가 같도록 '오늘'로만 옮김 (한국 시간 기준) */
  let carryDay = null;
  function carryOver(){
    const t = today();
    carryDay = t;
    const late = todos.filter(x=> !x.deleted_at && !x.pinned && x.due && x.status!=="done" && x.date && x.date < t);
    if(!late.length) return;
    late.forEach(x=>{ x.date = t; });
    saving(sb().from("todos").update({ date:t }).in("id", late.map(x=>x.id)));
    BP.toast(`완료하지 못한 업무 ${late.length}개를 오늘(${md(t)})로 옮겼어요`);
  }
  // 페이지를 켜 둔 채 날짜가 바뀌면(자정) 한 번 더 이월
  setInterval(()=>{ if(loaded && carryDay && today()!==carryDay){ carryOver(); render(); } }, 60000);
  function purgeTrash(){
    const limit = Date.now() - TRASH_DAYS*86400000;
    const old = todos.filter(x=> x.deleted_at && Date.parse(x.deleted_at) < limit);
    if(!old.length) return;
    todos = todos.filter(x=> !old.includes(x));
    sb().from("todos").delete().in("id", old.map(x=>x.id)).then(({error})=>{ if(error) console.warn("휴지통 정리 실패", error.message); });
  }
  function subscribe(){
    sb().channel("todos-changes")
      .on("postgres_changes", { event:"*", schema:"public", table:"todos" }, p=>{
        if(p.eventType==="DELETE") todos = todos.filter(x=>x.id!==p.old.id);
        else upsertLocal(todos, p.new);
        scheduleRender();
      }).subscribe();
  }

  /* ---------- 렌더 ---------- */
  let renderQueued = false;
  function scheduleRender(){ if(renderQueued) return; renderQueued = true; requestAnimationFrame(()=>{ renderQueued = false; render(); }); }
  const visible = ()=> todos.filter(x=> !x.deleted_at);
  const doneCount = list => list.filter(x=>x.status==="done").length;
  function sortRows(a, b){ return (a.sort||0)-(b.sort||0) || String(a.created_at||"").localeCompare(String(b.created_at||"")); }
  function rangeLabel(){
    const t = today();
    if(range==="today") return `${+t.slice(5,7)}월 ${+t.slice(8,10)}일 (${WD[dow(t)]})`;
    if(range==="week"){ const [s, e] = weekRange(); return `${md(s)} (${WD[dow(s)]}) – ${md(e)} (${WD[dow(e)]})`; }
    if(range==="custom" && custom){ const { from:s, to:e } = custom; return s===e ? `${md(s)} (${WD[dow(s)]})` : `${md(s)} (${WD[dow(s)]}) – ${md(e)} (${WD[dow(e)]})`; }
    return "전체 날짜";
  }

  function render(){
    const board = $("todo-board");
    if(!board || !loaded) return;
    // 입력 중인 칸은 유지 (실시간 반영 중에도 커서가 튀지 않게)
    const act = document.activeElement;
    let keep = null;
    if(act && act.dataset && act.dataset.todoField){
      keep = { id: act.dataset.id, field: act.dataset.todoField, value: act.value, s: act.selectionStart, e: act.selectionEnd };
    }
    board.dataset.layout = layout;
    document.querySelectorAll(".todo-layout-btn").forEach(b=>{ const on = b.dataset.layout===layout; b.classList.toggle("active", on); b.setAttribute("aria-pressed", String(on)); });
    document.querySelectorAll(".todo-range-btn").forEach(b=>{ const on = b.dataset.range===range; b.classList.toggle("active", on); b.setAttribute("aria-pressed", String(on)); });
    const lbl = $("todo-range-label"); if(lbl) lbl.textContent = rangeLabel();
    board.innerHTML = "";
    // 가로 3열(PC): 날짜별 행 하나에 수진·지민·유나 박스 → 같은 날짜는 같은 높이·같은 위치에서 시작
    const aligned = layout==="row" && !narrowMQ.matches;
    board.dataset.aligned = aligned ? "1" : "";
    if(aligned) renderAligned(board);
    else OWNERS.forEach(o=> board.appendChild(renderPanel(o)));
    if(keep){
      const el = board.querySelector(`[data-todo-field="${keep.field}"][data-id="${keep.id}"]`);
      if(el){ el.value = keep.value; autoGrow(el); el.focus(); try{ el.setSelectionRange(keep.s, keep.e); }catch(_){} }
    }
    requestAnimationFrame(()=> board.querySelectorAll(".todo-title").forEach(autoGrow));
  }

  // 좁은 화면(980px 이하)에서는 담당자별 세로 배치로 전환
  const narrowMQ = window.matchMedia("(max-width:980px)");
  narrowMQ.addEventListener ? narrowMQ.addEventListener("change", ()=> render()) : narrowMQ.addListener(()=> render());

  function panelHead(owner, mine){
    const t = today();
    const todayList = mine.filter(x=> !x.pinned && x.date===t);
    const done = doneCount(todayList), total = todayList.length;
    const head = document.createElement("header");
    head.className = "todo-panel-head";
    head.dataset.owner = OWNER_KEY[owner];
    head.innerHTML = `<h3>${owner}</h3><span class="tp-count" title="오늘 업무 ${total}개 중 ${done}개 완료">오늘 ${done}/${total} 완료</span>`;
    const imp = document.createElement("button");
    imp.type = "button"; imp.className = "todo-import-btn";
    imp.textContent = "일정 가져오기"; imp.title = "업무 일정에 등록된 일을 이 투두로 가져와요";
    imp.addEventListener("click", ()=> openImport(owner));
    head.appendChild(imp);
    return head;
  }
  function datesIn(list){
    const t = today();
    let dates = [...new Set(list.filter(x=>!x.pinned).map(x=>x.date))];
    if(!dates.includes(t)) dates.push(t);
    const [ws, we] = weekRange();
    if(range==="custom" && custom){
      // 지정한 날짜·기간은 업무가 없는 날도 박스를 보여줘서 미리 추가할 수 있게
      dates = daysBetween(custom.from, custom.to);
    } else if(range==="week"){
      // 주간: 월~일 7일을 업무가 없는 날도 모두 보여줘서 내일 이후 할 일을 미리 적을 수 있게 · 월→일 순서
      return daysBetween(ws, we);
    } else {
      dates = dates.filter(d=> range==="all" ? true : d===t);
    }
    return dates.sort((a,b)=> b.localeCompare(a));     // 최신 날짜가 위
  }
  function olderButton(list, dates){
    if(range==="all") return null;
    const older = list.filter(x=> !x.pinned && !dates.includes(x.date)).length;
    if(!older) return null;
    const more = document.createElement("button");
    more.type = "button"; more.className = "todo-older";
    more.textContent = `다른 날짜 업무 ${older}개 · 전체 보기`;
    more.addEventListener("click", ()=>{ range = "all"; render(); });
    return more;
  }
  // 날짜 기준 정렬 그리드: [헤더 3칸] 다음에 날짜마다 [수진 | 지민 | 유나] 박스 한 행
  // 업무가 없는 담당자도 그 날짜 박스를 보여줘서 줄을 맞춤. 높이는 그 행에서 가장 긴 박스에 맞춰 자동으로 늘어남
  function renderAligned(board){
    const all = visible();
    const by = Object.fromEntries(OWNERS.map(o=> [o, all.filter(x=> x.owner===o)]));
    OWNERS.forEach(o=> board.appendChild(panelHead(o, by[o])));
    const dates = datesIn(all);
    dates.forEach(d=>{
      OWNERS.forEach(o=>{
        const rows = by[o].filter(x=> !x.pinned && x.date===d).sort(sortRows);
        const pinned = by[o].filter(x=> x.pinned).sort(sortRows);
        board.appendChild(dateSection(d, rows, o, pinned));
      });
    });
    const more = olderButton(all, dates);
    if(more) board.appendChild(more);
  }

  function renderPanel(owner){
    const panel = document.createElement("section");
    panel.className = "todo-panel";
    panel.dataset.owner = OWNER_KEY[owner];
    const mine = visible().filter(x=> x.owner===owner);
    panel.appendChild(panelHead(owner, mine));
    const body = document.createElement("div");
    body.className = "todo-panel-body";
    // 📌 중요 업무: 원본 업무 하나를 모든 날짜 박스에서 같이 보여줌 (복제·새로 생성하지 않음)
    const pinned = mine.filter(x=> x.pinned).sort(sortRows);
    const dates = datesIn(mine);
    dates.forEach(d=>{
      const rows = mine.filter(x=> !x.pinned && x.date===d).sort(sortRows);
      body.appendChild(dateSection(d, rows, owner, pinned));
    });
    const more = olderButton(mine, dates);
    if(more) body.appendChild(more);
    panel.appendChild(body);
    return panel;
  }

  function dateSection(d, rows, owner, pinned){
    const t = today();
    // 오늘·미래, 그리고 '날짜 지정'으로 직접 고른 날짜는 기본으로 펼침 / 그 외 지난 날짜는 접힘
    const openByDefault = d >= t || range==="custom";
    const open = openByDefault ? !closedDates.has(d) : openDates.has(d);
    const sec = document.createElement("div");
    sec.className = "todo-sec todo-day" + (d===t ? " is-today" : "") + (d < t ? " is-past" : "") + (open ? "" : " is-closed");
    sec.dataset.date = d;
    sec.dataset.owner = OWNER_KEY[owner];
    const head = document.createElement("button");
    head.type = "button";
    head.className = "todo-sec-head" + (open ? " open" : "");
    head.setAttribute("aria-expanded", String(open));
    const rel = d===t ? "오늘" : d===addDays(t,-1) ? "어제" : d===addDays(t,1) ? "내일" : "";
    head.innerHTML = `<span class="caret" aria-hidden="true">▸</span><b>${md(d)} (${WD[dow(d)]})</b>`;
    head.title = rel;
    head.addEventListener("click", ()=>{
      if(openByDefault){ closedDates.has(d) ? closedDates.delete(d) : closedDates.add(d); }
      else { openDates.has(d) ? openDates.delete(d) : openDates.add(d); }
      render();
    });
    sec.appendChild(head);
    if(!open) return sec;
    // 중요 업무 (있을 때만) — 날짜 바로 아래
    if(pinned.length){
      const pins = document.createElement("div");
      pins.className = "todo-pins";
      pinned.forEach(p=> pins.appendChild(pinLine(p, d)));
      sec.appendChild(pins);
    }
    if(rows.length){
      const list = document.createElement("div");
      list.className = "todo-rows";
      rows.forEach(r=> list.appendChild(row(r)));
      sec.appendChild(list);
    }
    const key = `${owner}|${d}`;
    if(adder && adder.key===key){ sec.appendChild(addRow()); return sec; }
    const add = document.createElement("button");
    add.type = "button"; add.className = "todo-add";
    add.innerHTML = `<span aria-hidden="true">+</span> 업무 추가`;
    add.title = `${md(d)}에 업무 추가`;
    add.addEventListener("click", ()=> openAdder({ key, owner, date:d, pinned:false }));
    sec.appendChild(add);
    return sec;
  }

  // 중요 업무 한 줄: 📌 | 업무 제목  (부서·마감·진행은 숨김, 마우스를 올리면 완료·더보기)
  function pinLine(t, d){
    const el = document.createElement("div");
    el.className = "todo-pinline" + (t.status==="done" ? " is-done" : "") + (t.highlight ? " is-hl" : "");
    el.dataset.id = t.id;
    const pinBtn = document.createElement("button");
    pinBtn.type = "button"; pinBtn.className = "todo-pin-emoji";
    pinBtn.textContent = "📌";
    pinBtn.title = "중요 업무 해제 (원래 날짜의 리스트로 돌아가요)";
    pinBtn.setAttribute("aria-label", "중요 업무 해제");
    pinBtn.addEventListener("click", e=>{ e.stopPropagation(); unpin(t); });
    const ta = document.createElement("textarea");
    ta.className = "todo-title todo-pin-title"; ta.rows = 1; ta.value = t.title||"";
    ta.dataset.id = t.id; ta.dataset.todoField = "pin@"+d;    // 날짜 박스마다 따로 포커스 유지
    ta.setAttribute("aria-label", "중요 업무 제목");
    let timer = null;
    ta.addEventListener("input", ()=>{ autoGrow(ta); clearTimeout(timer); timer = setTimeout(()=> commitTitle(t, ta.value, false), 600); });
    ta.addEventListener("keydown", e=>{
      if(e.key==="Enter" && !e.shiftKey && !e.isComposing){ e.preventDefault(); ta.blur(); }
      if(e.key==="Escape"){ ta.value = t.title||""; ta.blur(); }
    });
    ta.addEventListener("blur", ()=>{ clearTimeout(timer); const v = ta.value.trim(); if(v && v!==(t.title||"")) commitTitle(t, v, true).then(render); else if(!v){ ta.value = t.title||""; } });
    const icons = document.createElement("div");
    icons.className = "todo-icons";
    const chk = iconBtn(ICON.check, t.status==="done" ? "완료 취소" : "완료로 표시", ()=> patchTodo(t, { status: t.status==="done" ? "waiting" : "done" }).then(render));
    chk.classList.add("chk"); chk.classList.toggle("on", t.status==="done");
    const more = iconBtn(ICON.more, "더보기", (e, b)=> openPop(b, [["unpin","중요 업무 해제"], ["hl", t.highlight ? "하이라이트 해제" : "하이라이트"], ["del","삭제","danger"]], null, async v=>{
      if(v==="unpin") return unpin(t);
      if(v==="hl"){ await patchTodo(t, { highlight: !t.highlight }); render(); }
      if(v==="del") return deleteTodo(t);
    }));
    more.classList.add("more");
    icons.append(chk, more);
    el.append(pinBtn, ta, icons);
    return el;
  }
  async function unpin(t){
    await patchTodo(t, { pinned:false });   // 원본 업무와 날짜는 그대로 → 원래 날짜 리스트로 돌아감
    render();
    BP.toast("중요 업무를 해제했어요", { label:"되돌리기", run: async ()=>{ await patchTodo(t, { pinned:true }); render(); } }, 6000);
  }

  function iconBtn(content, tip, onClick, kind){
    const b = document.createElement("button");
    b.type = "button";
    b.className = "todo-icon" + (kind==="txt" ? " txt" : "");
    b.title = tip; b.setAttribute("aria-label", tip);
    if(kind==="txt") b.textContent = content; else b.innerHTML = content;
    b.addEventListener("click", e=>{ e.stopPropagation(); onClick(e, b); });
    return b;
  }
  const ICON = {
    hl: '<svg viewBox="0 0 16 16"><path d="M10.5 2.5l3 3-6.8 6.8-3.6.6.6-3.6z"/><path d="M2 14.5h6"/></svg>',
    pin: '<svg viewBox="0 0 16 16"><path d="M5.5 2h5l-.8 4.2 2.3 2.3H4l2.3-2.3z"/><path d="M8 8.5V14"/></svg>',
    more: '<svg viewBox="0 0 16 16"><circle cx="3.5" cy="8" r="1.1"/><circle cx="8" cy="8" r="1.1"/><circle cx="12.5" cy="8" r="1.1"/></svg>',
    plus: '<svg viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9"/></svg>',
    check: '<svg viewBox="0 0 16 16"><path d="M3.5 8.4l3 3 6-6.4"/></svg>',
    x: '<svg viewBox="0 0 16 16"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>'
  };

  function row(t){
    const el = document.createElement("div");
    el.className = "todo-row" + (t.highlight ? " is-hl" : "") + (t.status==="done" ? " is-done" : "");
    el.dataset.id = t.id;

    // 완료 체크박스
    const chk = document.createElement("button");
    chk.type = "button";
    chk.className = "todo-check" + (t.status==="done" ? " on" : "");
    chk.setAttribute("role", "checkbox");
    chk.setAttribute("aria-checked", String(t.status==="done"));
    chk.title = t.status==="done" ? "완료 취소 (대기중으로)" : "완료로 표시";
    chk.innerHTML = ICON.check;
    chk.addEventListener("click", e=>{ e.stopPropagation(); patchTodo(t, { status: t.status==="done" ? "waiting" : "done" }).then(render); });

    // 부서
    const dept = document.createElement("button");
    dept.type = "button";
    dept.className = "todo-dept" + (t.dept ? " dept-"+t.dept : " empty");
    dept.textContent = t.dept ? (DEPT_SHORT[t.dept]||t.dept) : "부서";
    dept.title = t.dept ? `${DEPT_NAME[t.dept]||t.dept} · 클릭해서 변경` : "유관부서 선택";
    dept.addEventListener("click", e=>{ e.stopPropagation(); openPop(dept, [["", "없음"], ...DEPT_ORDER.map(k=>[k, deptOption(k)])], t.dept==="online" ? "md" : (t.dept||""), v=> patchTodo(t, { dept: v||null }).then(render)); });

    // 제목 (긴 제목도 줄바꿈해서 다 보이게)
    const titleWrap = document.createElement("div");
    titleWrap.className = "todo-title-wrap";
    if(t.request_id){ const i = document.createElement("span"); i.className = "todo-badge link"; i.textContent = "⇄"; i.title = "업무 일정과 연결됨 (제목·부서·마감일·진행 상태가 함께 바뀌어요)"; titleWrap.appendChild(i); }
    const title = document.createElement("textarea");
    title.className = "todo-title"; title.rows = 1; title.value = t.title||"";
    title.dataset.todoField = "title"; title.dataset.id = t.id;
    title.setAttribute("aria-label", "업무 제목");
    title.addEventListener("input", ()=>{
      autoGrow(title);
      clearTimeout(titleTimers.get(t.id));
      titleTimers.set(t.id, setTimeout(()=> commitTitle(t, title.value), 700));
    });
    title.addEventListener("keydown", e=>{ if(e.key==="Enter" && !e.isComposing){ e.preventDefault(); title.blur(); } if(e.key==="Escape"){ title.value = t.title||""; title.blur(); } });
    title.addEventListener("blur", ()=>{ clearTimeout(titleTimers.get(t.id)); commitTitle(t, title.value, true); });
    titleWrap.appendChild(title);

    // 마감일
    const due = document.createElement("button");
    due.type = "button";
    const overdue = t.due && t.status!=="done" && t.due < today();
    due.className = "todo-due" + (t.due ? "" : " empty") + (overdue ? " overdue" : "");
    due.textContent = t.due ? md(t.due) : "마감";
    due.title = t.due ? `마감 ${t.due}` + (overdue ? " · 지남" : "") + " · 클릭해서 변경" : "마감일 선택";
    due.addEventListener("click", e=>{ e.stopPropagation(); pickDate(due, t.due, v=> patchTodo(t, { due: v||null }).then(render), true); });

    // 진행 상태
    const st = document.createElement("button");
    st.type = "button";
    st.className = "todo-status s-"+t.status;
    st.innerHTML = `<i class="dot" aria-hidden="true"></i>${STATUS_LABEL[t.status]||"대기중"}`;
    st.title = "진행 상태 변경";
    st.addEventListener("click", e=>{ e.stopPropagation(); openPop(st, STATUS, t.status, v=> patchTodo(t, { status:v }).then(render)); });

    // 아이콘: 고정 · 형광펜 · 더보기
    const icons = document.createElement("div");
    icons.className = "todo-icons";
    const pin = iconBtn(ICON.pin, t.pinned ? "중요 업무 해제" : "중요 업무로 지정 (모든 날짜 박스 위에 표시)", ()=> patchTodo(t, { pinned: !t.pinned }).then(render));
    pin.classList.add("pin"); pin.classList.toggle("on", !!t.pinned);
    const hl = iconBtn(ICON.hl, t.highlight ? "하이라이트 해제" : "형광펜 하이라이트", ()=> patchTodo(t, { highlight: !t.highlight }).then(render));
    hl.classList.add("hl"); hl.classList.toggle("on", !!t.highlight);
    const more = iconBtn(ICON.more, "더보기 (이월·복제·삭제)", (e, b)=> rowMenu(b, t));
    more.classList.add("more");
    icons.append(pin, hl, more);

    el.append(chk, dept, titleWrap, due, st, icons);
    return el;
  }
  function autoGrow(ta){ if(!ta.isConnected) return; ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; }
  async function commitTitle(t, value, final){
    const v = value.trim();
    if(final && !v && t._fresh){   // 새로 추가했다가 비워둔 행은 지움
      todos = todos.filter(x=>x.id!==t.id); render();
      saving(sb().from("todos").delete().eq("id", t.id));
      return;
    }
    if(v === (t.title||"")) return;
    t._fresh = false;
    await patchTodo(t, { title: v });
  }

  /* ---------- 한 줄 입력 행: 부서 | 업무 제목 | 마감일 | 진행 | 등록 ---------- */
  // 담당자·업무 날짜는 입력 행이 놓인 담당자 영역과 날짜 섹션으로 자동 지정
  let adder = null;   // { key, owner, date, pinned, title, dept, due, status }
  function openAdder(ctx){
    adder = Object.assign({ title:"", dept:"", due:"", status:"waiting" }, ctx);
    if(ctx.date && ctx.date < today()) openDates.add(ctx.date);
    if(!ctx.pinned) closedDates.delete(ctx.date);
    render();
    focusAdder();
  }
  function closeAdder(){ adder = null; render(); }
  function focusAdder(){
    const el = document.querySelector('.todo-addrow .todo-add-title');
    if(el){ el.focus(); el.scrollIntoView({ block:"nearest" }); }
  }
  function addRow(){
    const a = adder;
    const el = document.createElement("div");
    el.className = "todo-addrow";
    el.setAttribute("role", "group");
    el.setAttribute("aria-label", "새 업무 입력");

    const mark = document.createElement("span");
    mark.className = "todo-add-mark"; mark.setAttribute("aria-hidden", "true"); mark.innerHTML = ICON.plus;

    const dept = document.createElement("select");
    dept.className = "todo-add-dept" + (a.dept ? " dept-"+a.dept : " empty");
    dept.title = "유관부서"; dept.setAttribute("aria-label", "유관부서");
    dept.innerHTML = `<option value="">부서</option>` + DEPT_ORDER.map(k=>`<option value="${k}">${DEPT_SHORT[k]}</option>`).join("");
    dept.value = a.dept;
    dept.addEventListener("change", ()=>{ a.dept = dept.value; dept.className = "todo-add-dept" + (a.dept ? " dept-"+a.dept : " empty"); });

    const title = document.createElement("input");
    title.type = "text"; title.className = "todo-add-title";
    title.placeholder = "업무 제목을 입력하고 Enter";
    title.setAttribute("aria-label", "업무 제목");
    title.dataset.todoField = "addtitle"; title.dataset.id = "__add";
    title.value = a.title;
    title.addEventListener("input", ()=>{ a.title = title.value; ok.disabled = !title.value.trim(); });

    const due = document.createElement("button");
    due.type = "button";
    const paintDue = ()=>{ due.className = "todo-add-due" + (a.due ? "" : " empty"); due.textContent = a.due ? md(a.due) : "마감"; due.title = a.due ? `마감일 ${a.due} · 클릭해서 변경` : "마감일 선택 (미지정 가능)"; };
    paintDue();
    due.setAttribute("aria-label", "마감일");
    due.addEventListener("click", e=>{ e.stopPropagation(); pickDate(due, a.due, v=>{ a.due = v||""; paintDue(); due.focus(); }, true); });

    const st = document.createElement("select");
    st.setAttribute("aria-label", "진행 상태"); st.title = "진행 상태";
    st.innerHTML = STATUS.map(([k,l])=>`<option value="${k}">${l}</option>`).join("");
    st.value = a.status;
    const paintSt = ()=>{ st.className = "todo-add-status s-"+a.status; };
    paintSt();
    st.addEventListener("change", ()=>{ a.status = st.value; paintSt(); });

    const icons = document.createElement("div");
    icons.className = "todo-icons";
    const ok = iconBtn(ICON.check, "등록 (Enter)", ()=> submitAdder());
    ok.classList.add("todo-add-ok");
    ok.disabled = !a.title.trim();
    const cancel = iconBtn(ICON.x, "취소 (Esc)", ()=> closeAdder());
    cancel.classList.add("todo-add-cancel");
    icons.append(ok, cancel);

    el.addEventListener("keydown", e=>{
      if(e.key==="Escape"){ e.preventDefault(); e.stopPropagation(); closeAdder(); return; }
      if(e.key==="Enter" && e.target===title){
        if(e.isComposing || e.keyCode===229) return;   // 한글 조합 중 Enter는 무시
        e.preventDefault(); submitAdder();
      }
    });
    el.append(mark, dept, title, due, st, icons);
    return el;
  }
  let adderBusy = false;
  async function submitAdder(){
    const a = adder; if(!a || adderBusy) return;
    const title = (a.title||"").trim();
    if(!title){ BP.toast("업무 제목을 입력해 주세요"); focusAdder(); return; }
    adderBusy = true;
    // 등록 후 입력 행은 그대로: 제목 비우고 진행 상태는 대기중, 부서·마감일은 직전 값 유지
    a.title = ""; const status = a.status; a.status = "waiting";
    const inp = document.querySelector('.todo-addrow .todo-add-title'); if(inp) inp.value = "";
    try{
      await addTodo({ owner:a.owner, date:a.date, pinned:a.pinned }, { title, dept:a.dept||null, due:a.due||null, status });
    } finally { adderBusy = false; }
    if(adder===a) focusAdder();
  }
  // 입력 행 밖을 클릭했을 때 제목이 비어 있으면 입력 행을 닫음 (적던 내용이 있으면 유지)
  // (클릭한 버튼의 동작이 먼저 실행되도록 닫기는 한 박자 늦게)
  document.addEventListener("click", e=>{
    if(!adder || adder.title.trim()) return;
    if(e.target.closest(".todo-addrow, .todo-add, .todo-pin-add, #todo-pop")) return;
    const a = adder;
    setTimeout(()=>{ if(adder===a && !a.title.trim()){ adder = null; render(); } }, 0);
  }, true);

  async function addTodo(ctx, extra){
    const t = today();
    const row = Object.assign({ id:uid(), owner:ctx.owner, date: ctx.date || t, pinned: !!ctx.pinned, title:"", status:"waiting", sort:Date.now() }, extra||{});
    const local = Object.assign({ _fresh: !row.title, created_at:new Date().toISOString(), highlight:false }, row);
    todos.push(local);
    if(ctx.date && ctx.date < t) openDates.add(ctx.date);
    render();
    if(!row.title){ const ta = document.querySelector(`.todo-title[data-id="${row.id}"]`); if(ta) ta.focus(); }
    const res = await saving(sb().from("todos").insert(row));
    if(res.error){ todos = todos.filter(x=>x.id!==row.id); render(); }
    return local;
  }

  /* ---------- 행 메뉴: 이월 · 복제 · 삭제 ---------- */
  function rowMenu(anchor, t){
    const items = [];
    if(!t.pinned){
      items.push(["next", "다음 날로 이동"]);
      items.push(["pick", "날짜 지정해서 이동…"]);
    }
    items.push(["dup", "복제"]);
    items.push(["del", "삭제", "danger"]);
    openPop(anchor, items, null, async v=>{
      if(v==="next") await moveTo(t, addDays(t.date, 1));
      else if(v==="pick") pickDate(anchor, t.date, d=> d && moveTo(t, d));
      else if(v==="dup"){
        // 같은 날짜에 복사본 추가 (진행 상태는 대기중, 업무 일정 연결은 복사하지 않음)
        await addTodo({ owner:t.owner, date:t.date, pinned:t.pinned }, { title:t.title, dept:t.dept||null, due:t.due||null, sort:(t.sort||Date.now())+0.5 });
        BP.toast("복제했어요");
      }
      else if(v==="del") return deleteTodo(t);
      render();
    });
  }
  async function moveTo(t, d){
    if(!d || d===t.date) return;
    const from = t.date;
    await patchTodo(t, { date:d });      // 같은 업무를 옮김 (복사 아님) · 마감일은 그대로
    render();
    BP.toast(`'${t.title||"업무"}'를 ${md(d)}로 옮겼어요`, { label:"되돌리기", run: async ()=>{ await patchTodo(t, { date:from }); render(); } }, 7000);
  }
  async function deleteTodo(t){ await softDelete(t); render(); }
  async function softDelete(t){
    const now = new Date().toISOString();
    await patchTodo(t, { deleted_at: now, request_id: null, pinned:false });   // 연결 해제 후 휴지통으로
    BP.toast("휴지통으로 옮겼어요", { label:"되돌리기", run: async ()=>{ await patchTodo(t, { deleted_at:null }); render(); } }, 6000);
  }

  /* ---------- 공용 팝업 (선택 메뉴 / 날짜) ---------- */
  const pop = $("todo-pop");
  let popClose = null, popAnchor = null;
  function placePop(anchor){
    popAnchor = anchor;
    const r = anchor.getBoundingClientRect();
    pop.hidden = false;
    const w = pop.offsetWidth, h = pop.offsetHeight;
    let left = Math.min(r.left, window.innerWidth - w - 8), top = r.bottom + 4;
    if(top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 4);
    pop.style.left = Math.max(8, left) + "px"; pop.style.top = top + "px";
  }
  function closePop(){ pop.hidden = true; pop.innerHTML = ""; popAnchor = null; if(popClose){ document.removeEventListener("mousedown", popClose, true); popClose = null; } }
  function armClose(){
    popClose = e=>{ if(!pop.contains(e.target)) closePop(); };
    setTimeout(()=> document.addEventListener("mousedown", popClose, true), 0);
  }
  function openPop(anchor, items, current, onPick){
    closePop();
    items.forEach(([v, label, kind])=>{
      const b = document.createElement("button");
      b.type = "button";
      b.className = "todo-pop-item" + (v===current ? " sel" : "") + (kind==="danger" ? " danger" : "");
      b.textContent = label;
      b.addEventListener("click", ()=>{ closePop(); onPick(v); });
      pop.appendChild(b);
    });
    placePop(anchor); armClose();
  }
  function pickDate(anchor, value, onPick, allowClear){
    closePop();
    const inp = document.createElement("input");
    inp.type = "date"; inp.value = value||""; inp.className = "todo-pop-date";
    const ok = document.createElement("button"); ok.type = "button"; ok.className = "todo-pop-ok"; ok.textContent = "확인";
    ok.addEventListener("click", ()=>{ const v = inp.value; closePop(); onPick(v); });
    inp.addEventListener("keydown", e=>{ if(e.key==="Enter") ok.click(); });
    const rowEl = document.createElement("div"); rowEl.className = "todo-pop-daterow"; rowEl.append(inp, ok);
    pop.appendChild(rowEl);
    if(allowClear && value){
      const clr = document.createElement("button"); clr.type = "button"; clr.className = "todo-pop-item"; clr.textContent = "마감일 지우기";
      clr.addEventListener("click", ()=>{ closePop(); onPick(""); });
      pop.appendChild(clr);
    }
    placePop(anchor); armClose();
    setTimeout(()=>{ inp.focus(); try{ inp.showPicker && inp.showPicker(); }catch(_){} }, 30);
  }
  document.addEventListener("keydown", e=>{ if(e.key==="Escape" && !pop.hidden) closePop(); });
  // 스크롤하면 메뉴가 버튼을 따라감 (버튼이 사라졌으면 닫기)
  window.addEventListener("scroll", ()=>{
    if(pop.hidden) return;
    if(popAnchor && popAnchor.isConnected) placePop(popAnchor); else closePop();
  }, true);

  /* ---------- 업무 일정 가져오기 ---------- */
  let importOwner = null;
  function openImport(owner){
    importOwner = owner;
    $("import-modal-title").textContent = `${owner} 투두로 기존 일정 가져오기`;
    $("import-search").value = "";
    renderImport();
    BP.openModal("import-modal");
    setTimeout(()=> $("import-search").focus(), 30);
  }
  function renderImport(){
    const list = $("import-list"); if(!list || !importOwner) return;
    const q = $("import-search").value.trim().toLowerCase();
    const hideDone = $("import-hide-done").checked;
    const reqs = (BP.state.requests||[]).filter(r=>{
      if(hideDone && r.status==="done") return false;
      if(!q) return true;
      return [r.title, BP.assigneeLabel(r), BP.DEPT_LABEL[r.dept], r.requester].join(" ").toLowerCase().includes(q);
    }).sort((a,b)=>{
      const am = BP.requestTeam(a).includes(importOwner) ? 0 : 1, bm = BP.requestTeam(b).includes(importOwner) ? 0 : 1;
      return am-bm || (a.due||"9999").localeCompare(b.due||"9999");
    });
    list.innerHTML = "";
    if(!reqs.length){ list.innerHTML = `<div class="empty-note">가져올 업무 일정이 없어요.</div>`; return; }
    reqs.forEach(r=>{
      const linked = todos.some(x=> x.request_id===r.id && x.owner===importOwner && !x.deleted_at);
      const el = document.createElement("div");
      el.className = "import-row" + (linked ? " linked" : "");
      el.innerHTML = `<span class="todo-dept dept-${r.dept}">${DEPT_SHORT[r.dept]||""}</span>
        <span class="import-title">${esc(r.title)}</span>
        <span class="import-meta">${esc(BP.assigneeLabel(r)||"담당 미지정")}${r.due ? " · 마감 "+md(r.due) : ""} · ${STATUS_LABEL[r.status]||""}</span>`;
      const b = document.createElement("button");
      b.type = "button"; b.className = "import-add"; b.disabled = linked;
      b.textContent = linked ? "추가됨" : "추가";
      b.addEventListener("click", ()=> importRequest(r, b));
      el.appendChild(b);
      list.appendChild(el);
    });
  }
  $("import-search").addEventListener("input", renderImport);
  $("import-hide-done").addEventListener("change", renderImport);
  async function importRequest(r, btn){
    btn.disabled = true;
    const row = { id:uid(), owner:importOwner, date:today(), dept:r.dept||null, title:r.title, due:r.due||null,
                  status: r.status||"waiting", request_id:r.id, sort:Date.now() };
    const res = await saving(sb().from("todos").insert(row).select().single());
    if(res.error){
      btn.disabled = false;
      if(res.error.code==="23505"){ btn.textContent = "추가됨"; btn.disabled = true; setSave("saved"); BP.toast("이미 추가된 업무예요"); }
      return;
    }
    upsertLocal(todos, res.data || row);
    btn.textContent = "추가됨";
    btn.closest(".import-row").classList.add("linked");
    render();
  }

  /* ---------- 휴지통 ---------- */
  function renderTrash(){
    const list = $("todo-trash-list");
    const items = todos.filter(x=>x.deleted_at).sort((a,b)=> String(b.deleted_at).localeCompare(String(a.deleted_at)));
    list.innerHTML = "";
    if(!items.length){ list.innerHTML = `<div class="empty-note">휴지통이 비어 있어요.</div>`; return; }
    items.forEach(t=>{
      const left = Math.max(0, TRASH_DAYS - Math.floor((Date.now()-Date.parse(t.deleted_at))/86400000));
      const el = document.createElement("div");
      el.className = "trash-row";
      el.innerHTML = `<span class="trash-owner">${t.owner}</span><span class="trash-title">${esc(t.title||"(제목 없음)")}</span><span class="trash-meta">${md(t.date)} · ${left}일 남음</span>`;
      const restore = document.createElement("button"); restore.type = "button"; restore.className = "import-add"; restore.textContent = "복구";
      restore.addEventListener("click", async ()=>{ await patchTodo(t, { deleted_at:null }); renderTrash(); render(); });
      const del = document.createElement("button"); del.type = "button"; del.className = "trash-del"; del.textContent = "완전 삭제";
      del.addEventListener("click", async ()=>{
        if(!confirm("완전히 삭제할까요? 되돌릴 수 없어요.")) return;
        todos = todos.filter(x=>x.id!==t.id);
        await saving(sb().from("todos").delete().eq("id", t.id));
        renderTrash(); render();
      });
      el.append(restore, del);
      list.appendChild(el);
    });
  }
  $("todo-trash-btn").addEventListener("click", ()=>{ renderTrash(); BP.openModal("todo-trash-modal"); });

  /* ---------- 툴바 ---------- */
  document.querySelectorAll(".todo-layout-btn").forEach(b=> b.addEventListener("click", ()=>{ layout = b.dataset.layout; save("bp_todo_layout2", layout); render(); }));
  document.querySelectorAll(".todo-range-btn").forEach(b=> b.addEventListener("click", ()=>{
    if(b.dataset.range==="custom"){
      if(!custom){ const t = today(); custom = { from:t, to:t }; save("bp_todo_custom", `${t}~${t}`); }
      range = "custom"; render();
      openCalendar(document.querySelector('.todo-range-btn[data-range="custom"]'));
      return;
    }
    range = b.dataset.range; render(); if(range==="week") scrollToToday();
  }));
  const rl = $("todo-range-label");
  if(rl) rl.addEventListener("click", ()=>{ if(range==="custom") openCalendar(rl); });

  /* ---------- 날짜 지정 달력: 첫 클릭 = 하루 조회(바로 반영), 두 번째 클릭 = 기간 끝(바로 반영 후 닫힘) ---------- */
  function openCalendar(anchor){
    closePop();
    const t = today();
    let view = (custom ? custom.from : t).slice(0,7);       // YYYY-MM
    let picking = false;                                     // 시작일을 고른 뒤 종료일을 기다리는 중
    const box = document.createElement("div");
    box.className = "todo-cal";
    const draw = ()=>{
      const [y, m] = view.split("-").map(Number);
      const first = `${view}-01`;
      const lead = (dow(first)+6)%7;                         // 월요일 시작
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const sel = custom || { from:"", to:"" };
      let cells = "";
      for(let i=0;i<lead;i++) cells += `<span></span>`;
      for(let dd=1; dd<=last; dd++){
        const d = `${view}-${String(dd).padStart(2,"0")}`;
        const cls = ["todo-cal-day"];
        if(d===t) cls.push("is-today");
        if(sel.from && d>=sel.from && d<=sel.to) cls.push("in");
        if(d===sel.from) cls.push("from");
        if(d===sel.to) cls.push("to");
        const w = dow(d); if(w===0) cls.push("sun"); if(w===6) cls.push("sat");
        cells += `<button type="button" class="${cls.join(" ")}" data-d="${d}">${dd}</button>`;
      }
      box.innerHTML = `<div class="todo-cal-head"><button type="button" class="todo-cal-nav" data-nav="-1" aria-label="이전 달">‹</button><b>${y}년 ${m}월</b><button type="button" class="todo-cal-nav" data-nav="1" aria-label="다음 달">›</button></div>
        <div class="todo-cal-grid todo-cal-wd">${["월","화","수","목","금","토","일"].map(w=>`<span>${w}</span>`).join("")}</div>
        <div class="todo-cal-grid">${cells}</div>
        <div class="todo-cal-hint">${picking ? "종료일을 선택하세요 · 하루만 보려면 같은 날짜를 한 번 더" : "날짜를 누르면 바로 조회돼요 · 기간은 시작일 → 종료일 순서로"}</div>`;
    };
    box.addEventListener("click", e=>{
      e.stopPropagation();
      const nav = e.target.closest("[data-nav]");
      if(nav){ const [y, m] = view.split("-").map(Number); const dt = new Date(Date.UTC(y, m-1+Number(nav.dataset.nav), 1)); view = dt.toISOString().slice(0,7); draw(); return; }
      const day = e.target.closest("[data-d]"); if(!day) return;
      const d = day.dataset.d;
      if(!picking){ picking = true; setCustom(d, d); draw(); }
      else { picking = false; setCustom(custom.from, d); closePop(); }
    });
    draw();
    pop.appendChild(box);
    placePop(anchor); armClose();
  }

  /* ---------- 시작 ---------- */
  let lastDay = today();
  async function start(){
    if(started) return;
    started = true;
    if(!(await loadAll())){ started = false; return; }
    render();
    scrollToToday();
    subscribe();
    // 날짜가 바뀌면(자정) 오늘 섹션 갱신
    setInterval(()=>{ const t = today(); if(t!==lastDay){ lastDay = t; render(); } }, 60000);
    document.addEventListener("visibilitychange", ()=>{ if(document.visibilityState==="visible"){ if(carryDay && today()!==carryDay) carryOver(); const t = today(); if(t!==lastDay){ lastDay = t; render(); } } });
  }
  BP.onReady(start);
  document.body.dataset.tab = (document.querySelector(".tab-btn.active")||{dataset:{}}).dataset.tab || "work";
  // 오늘 박스가 화면 위쪽에 오도록 스크롤 (주간 보기에서 지난 날짜가 위에 있을 때)
  function scrollToToday(){
    requestAnimationFrame(()=>{
      const box = document.querySelector("#todo-board .todo-day.is-today");
      if(!box || document.body.dataset.tab!=="todo") return;
      const top = box.getBoundingClientRect().top + window.scrollY;
      const head = document.querySelector("#todo-board .todo-panel-head");
      const headH = head ? head.getBoundingClientRect().height + 14 : 0;
      if(range==="week" && box.getBoundingClientRect().top > window.innerHeight * 0.45) window.scrollTo({ top: Math.max(0, top - headH - 70), behavior:"smooth" });
    });
  }
  document.addEventListener("bp:tab", e=>{
    document.body.dataset.tab = e.detail;
    if(e.detail==="todo"){ if(!started) BP.onReady(start); render(); scrollToToday(); }
  });
})();
