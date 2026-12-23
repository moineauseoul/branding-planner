/* Branding Planner — 투두 리스트 (일자별 투두 · 상단 고정 · 반복 업무 · 업무 일정 연동)
   로그인 없이 누구나 작성/수정 (todos, todo_recurring 테이블) */
(function(){
  "use strict";
  const BP = window.BP;
  if(!BP) return;

  const OWNERS = ["수진","지민","유나"];
  const OWNER_KEY = { "수진":"sujin", "지민":"jimin", "유나":"yuna" };
  const STATUS = [["waiting","대기중"],["progress","진행중"],["done","완료"]];
  const STATUS_LABEL = Object.fromEntries(STATUS);
  const DEPT_SHORT = { etc:"BR", mkt:"MKT", md:"MD", offline:"OFF", plan:"PLAN", global:"GLB", cs:"CS" };
  const DEPT_ORDER = ["etc","mkt","md","offline","plan","global","cs"];
  const WD = ["일","월","화","수","목","금","토"];
  const TRASH_DAYS = 7;
  const CATCHUP_DAYS = 62;      // 반복 업무: 접속하지 않은 날도 최대 두 달까지 거슬러 생성

  const $ = id => document.getElementById(id);
  const esc = BP.escapeHtml;
  let todos = [];
  let rules = [];
  let loaded = false, started = false;
  let range = load("bp_todo_range", "all");
  let layout = load("bp_todo_layout", "mixed");
  const openDates = new Set();      // 사용자가 펼친 지난 날짜
  const closedDates = new Set();    // 사용자가 접은 오늘/미래 날짜
  const recurOpen = new Set();      // 반복 업무 영역 펼친 담당자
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
  function weekRange(){ const t = today(); const start = addDays(t, -dow(t)); return [start, addDays(start, 6)]; }
  function daysInMonth(s){ const d = new Date(s.slice(0,7)+"-01T00:00:00Z"); d.setUTCMonth(d.getUTCMonth()+1); d.setUTCDate(0); return d.getUTCDate(); }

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
    const [t, r] = await Promise.all([
      sb().from("todos").select("*"),
      sb().from("todo_recurring").select("*")
    ]);
    if(t.error || r.error){
      const err = t.error || r.error;
      $("todo-board").innerHTML = `<div class="todo-loading">투두 리스트를 불러오지 못했어요.${/relation|does not exist|schema/i.test(err.message||"") ? "<br>Supabase에서 01_schema.sql을 먼저 실행해주세요." : ""}</div>`;
      return false;
    }
    todos = t.data || [];
    rules = r.data || [];
    loaded = true;
    purgeTrash();
    return true;
  }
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
    sb().channel("todo-recurring-changes")
      .on("postgres_changes", { event:"*", schema:"public", table:"todo_recurring" }, p=>{
        if(p.eventType==="DELETE") rules = rules.filter(x=>x.id!==p.old.id);
        else upsertLocal(rules, p.new);
        scheduleRender();
      }).subscribe();
  }

  /* ---------- 반복 업무 자동 생성 (중복은 DB 고유 규칙이 막음) ---------- */
  function ruleMatches(r, d){
    const w = dow(d);
    if(r.freq==="daily") return true;
    if(r.freq==="weekdays") return w>=1 && w<=5;
    if(r.freq==="weekly") return (r.weekdays||[]).includes(w);
    if(r.freq==="monthly"){
      const day = +d.slice(8,10), want = r.month_day||1, last = daysInMonth(d);
      return day===want || (want>last && day===last);
    }
    return false;
  }
  let generating = false;
  async function generateRecurring(){
    if(generating || !loaded) return;
    generating = true;
    const t = today();
    let created = 0;
    try{
      for(const r of rules.slice()){
        if(r.paused) continue;
        let from = r.generated_until ? addDays(r.generated_until, 1) : r.start_date;
        if(from < r.start_date) from = r.start_date;
        if(from < addDays(t, -CATCHUP_DAYS)) from = addDays(t, -CATCHUP_DAYS);
        let to = t;
        if(r.end_date && r.end_date < to) to = r.end_date;
        if(from > to) continue;
        for(let d = from; d <= to; d = addDays(d, 1)){
          if(!ruleMatches(r, d)) continue;
          if(todos.some(x=> x.recurring_id===r.id && x.recur_date===d)) continue;
          const row = { id:uid(), owner:r.owner, date:d, dept:r.dept||null, title:r.title, due:addDays(d, r.due_offset||0),
                        status:"waiting", recurring_id:r.id, recur_date:d, sort:Date.now()+created };
          const { data, error } = await sb().from("todos").insert(row).select().single();
          if(error){ if(error.code!=="23505") console.warn("반복 업무 생성 실패", error.message); continue; }   // 23505 = 다른 사람이 먼저 생성
          upsertLocal(todos, data); created++;
        }
        if(r.generated_until !== to){
          r.generated_until = to;
          await sb().from("todo_recurring").update({ generated_until: to }).eq("id", r.id);
        }
      }
    } finally { generating = false; }
    if(created) render();
  }

  /* ---------- 렌더 ---------- */
  let renderQueued = false;
  function scheduleRender(){ if(renderQueued) return; renderQueued = true; requestAnimationFrame(()=>{ renderQueued = false; render(); }); }
  const visible = ()=> todos.filter(x=> !x.deleted_at);
  function counts(list){ return `${list.filter(x=>x.status==="done").length}/${list.length}`; }
  function sortRows(a, b){ return (a.sort||0)-(b.sort||0) || String(a.created_at||"").localeCompare(String(b.created_at||"")); }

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
    document.querySelectorAll(".todo-layout-btn").forEach(b=> b.classList.toggle("active", b.dataset.layout===layout));
    document.querySelectorAll(".todo-range-btn").forEach(b=> b.classList.toggle("active", b.dataset.range===range));
    board.innerHTML = "";
    OWNERS.forEach(o=> board.appendChild(renderPanel(o)));
    if(keep){
      const el = board.querySelector(`[data-todo-field="${keep.field}"][data-id="${keep.id}"]`);
      if(el){ el.value = keep.value; autoGrow(el); el.focus(); try{ el.setSelectionRange(keep.s, keep.e); }catch(_){} }
    }
  }

  function renderPanel(owner){
    const panel = document.createElement("section");
    panel.className = "todo-panel";
    panel.dataset.owner = OWNER_KEY[owner];
    const mine = visible().filter(x=> x.owner===owner);
    const t = today();
    const todayList = mine.filter(x=> !x.pinned && x.date===t);

    const head = document.createElement("div");
    head.className = "todo-panel-head";
    head.innerHTML = `<h3>${owner}</h3><span class="todo-count" title="오늘 완료 / 전체">오늘 ${counts(todayList)}</span>`;
    const tools = document.createElement("div");
    tools.className = "todo-panel-tools";
    tools.appendChild(iconBtn("가져오기", "업무 일정에서 기존 일정 가져오기", ()=> openImport(owner), "txt"));
    head.appendChild(tools);
    panel.appendChild(head);

    // 표 머리
    const cols = document.createElement("div");
    cols.className = "todo-cols";
    cols.innerHTML = `<span>부서</span><span>업무</span><span>마감</span><span>진행</span><span></span>`;
    panel.appendChild(cols);

    // PINNED TASK
    const pinned = mine.filter(x=> x.pinned).sort(sortRows);
    const pinSec = section("PINNED TASK", "상단 고정 업무", pinned, { pinned:true, owner });
    pinSec.classList.add("is-pinned");
    panel.appendChild(pinSec);

    // RECURRING TASK (기본 접힘)
    panel.appendChild(recurSection(owner));

    // 일자별
    let dates = [...new Set(mine.filter(x=>!x.pinned).map(x=>x.date))];
    if(!dates.includes(t)) dates.push(t);
    const [ws, we] = weekRange();
    dates = dates.filter(d=> range==="all" ? true : range==="today" ? d===t : (d>=ws && d<=we));
    dates.sort((a,b)=> b.localeCompare(a));     // 최신 날짜가 위
    dates.forEach(d=>{
      const rows = mine.filter(x=> !x.pinned && x.date===d).sort(sortRows);
      panel.appendChild(section(d, null, rows, { date:d, owner }));
    });
    if(range!=="all"){
      const older = mine.filter(x=> !x.pinned && !dates.includes(x.date)).length;
      if(older){
        const more = document.createElement("button");
        more.type = "button"; more.className = "todo-older";
        more.textContent = `다른 날짜 업무 ${older}개 · 전체 보기`;
        more.addEventListener("click", ()=>{ range = "all"; save("bp_todo_range", range); render(); });
        panel.appendChild(more);
      }
    }
    return panel;
  }

  function section(key, label, rows, ctx){
    const t = today();
    const sec = document.createElement("div");
    sec.className = "todo-sec";
    const isDate = !!ctx.date;
    const open = !isDate ? true : (ctx.date >= t ? !closedDates.has(ctx.date) : openDates.has(ctx.date));
    const head = document.createElement("button");
    head.type = "button";
    head.className = "todo-sec-head" + (isDate && ctx.date===t ? " is-today" : "") + (open ? " open" : "");
    if(isDate){
      const rel = ctx.date===t ? " · 오늘" : ctx.date===addDays(t,-1) ? " · 어제" : ctx.date===addDays(t,1) ? " · 내일" : "";
      head.innerHTML = `<span class="caret">▸</span><b>${md(ctx.date)} (${WD[dow(ctx.date)]})${rel}</b><span class="todo-sec-count">${rows.length ? counts(rows) : ""}</span>`;
      head.addEventListener("click", ()=>{
        if(ctx.date >= t){ closedDates.has(ctx.date) ? closedDates.delete(ctx.date) : closedDates.add(ctx.date); }
        else { openDates.has(ctx.date) ? openDates.delete(ctx.date) : openDates.add(ctx.date); }
        render();
      });
    } else {
      head.classList.add("static");
      head.innerHTML = `<b>${key}</b><span class="todo-sec-sub">${label||""}</span><span class="todo-sec-count">${rows.length ? counts(rows) : ""}</span>`;
    }
    sec.appendChild(head);
    if(!open) return sec;
    const body = document.createElement("div");
    body.className = "todo-rows";
    rows.forEach(r=> body.appendChild(row(r)));
    const add = document.createElement("button");
    add.type = "button"; add.className = "todo-add";
    add.textContent = ctx.pinned ? "+ 고정 업무 추가" : "+ 업무 추가";
    add.addEventListener("click", ()=> addTodo(ctx));
    body.appendChild(add);
    sec.appendChild(body);
    return sec;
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
    pin: '<svg viewBox="0 0 16 16"><path d="M9.5 1.8l4.7 4.7-2 .6-2.3 2.3.3 3.1-1.2 1.2-2.6-2.6-3.4 3.4M6.4 10.5L3.8 7.9 5 6.7l3.1.3 2.3-2.3z"/></svg>',
    more: '<svg viewBox="0 0 16 16"><circle cx="3.5" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="12.5" cy="8" r="1.2"/></svg>'
  };

  function row(t){
    const el = document.createElement("div");
    el.className = "todo-row" + (t.highlight ? " is-hl" : "") + (t.status==="done" ? " is-done" : "");
    el.dataset.id = t.id;

    // 부서
    const dept = document.createElement("button");
    dept.type = "button";
    dept.className = "todo-dept" + (t.dept ? " dept-"+t.dept : " empty");
    dept.textContent = t.dept ? (DEPT_SHORT[t.dept]||t.dept) : "—";
    dept.title = t.dept ? (BP.DEPT_LABEL[t.dept]||t.dept) : "유관부서 선택";
    dept.addEventListener("click", e=>{ e.stopPropagation(); openPop(dept, [["", "없음"], ...DEPT_ORDER.map(k=>[k, `${DEPT_SHORT[k]} · ${BP.DEPT_LABEL[k]}`])], t.dept||"", v=> patchTodo(t, { dept: v||null }).then(render)); });

    // 제목 (긴 제목도 줄바꿈해서 다 보이게)
    const titleWrap = document.createElement("div");
    titleWrap.className = "todo-title-wrap";
    if(t.recurring_id){ const i = document.createElement("span"); i.className = "todo-badge recur"; i.textContent = "↻"; i.title = "반복 업무로 생성"; titleWrap.appendChild(i); }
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
    requestAnimationFrame(()=> autoGrow(title));
    titleWrap.appendChild(title);

    // 마감일
    const due = document.createElement("button");
    due.type = "button";
    const overdue = t.due && t.status!=="done" && t.due < today();
    due.className = "todo-due" + (t.due ? "" : " empty") + (overdue ? " overdue" : "");
    due.textContent = t.due ? md(t.due) : "—";
    due.title = t.due ? `마감 ${t.due}` + (overdue ? " · 지남" : "") : "마감일 선택";
    due.addEventListener("click", e=>{ e.stopPropagation(); pickDate(due, t.due, v=> patchTodo(t, { due: v||null }).then(render), true); });

    // 진행도
    const st = document.createElement("button");
    st.type = "button";
    st.className = "todo-status s-"+t.status;
    st.textContent = STATUS_LABEL[t.status]||"대기중";
    st.title = "진행도 변경";
    st.addEventListener("click", e=>{ e.stopPropagation(); openPop(st, STATUS, t.status, v=> patchTodo(t, { status:v }).then(render)); });

    // 아이콘
    const icons = document.createElement("div");
    icons.className = "todo-icons";
    const hl = iconBtn(ICON.hl, t.highlight ? "하이라이트 해제" : "중요 업무 하이라이트", ()=> patchTodo(t, { highlight: !t.highlight }).then(render));
    hl.classList.toggle("on", !!t.highlight); hl.classList.add("hl");
    const pin = iconBtn(ICON.pin, t.pinned ? "고정 해제 (원래 날짜로 돌아가요)" : "상단에 고정", ()=> patchTodo(t, { pinned: !t.pinned }).then(render));
    pin.classList.toggle("on", !!t.pinned); pin.classList.add("pin");
    const more = iconBtn(ICON.more, "더보기", (e, b)=> rowMenu(b, t));
    icons.append(hl, pin, more);

    el.append(dept, titleWrap, due, st, icons);
    return el;
  }
  function autoGrow(ta){ ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; }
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

  async function addTodo(ctx){
    const t = today();
    const row = { id:uid(), owner:ctx.owner, date: ctx.date || t, pinned: !!ctx.pinned, title:"", status:"waiting", sort:Date.now() };
    const local = Object.assign({ _fresh:true, created_at:new Date().toISOString(), highlight:false }, row);
    todos.push(local);
    render();
    const ta = document.querySelector(`.todo-title[data-id="${row.id}"]`);
    if(ta) ta.focus();
    const res = await saving(sb().from("todos").insert(row));
    if(res.error){ todos = todos.filter(x=>x.id!==row.id); render(); }
  }

  /* ---------- 행 메뉴: 이월 · 반복 설정 · 삭제 ---------- */
  function rowMenu(anchor, t){
    const items = [];
    if(!t.pinned){
      items.push(["next", "다음 날로 이동"]);
      items.push(["pick", "날짜 지정해서 이동…"]);
    }
    items.push(["hl", t.highlight ? "하이라이트 해제" : "하이라이트"]);
    items.push(["pin", t.pinned ? "고정 해제" : "상단에 고정"]);
    if(t.recurring_id && rules.some(r=>r.id===t.recurring_id)) items.push(["recur", "반복 설정 수정 (이 날짜부터)"]);
    items.push(["del", "삭제", "danger"]);
    openPop(anchor, items, null, async v=>{
      if(v==="next") await moveTo(t, addDays(t.date, 1));
      else if(v==="pick") pickDate(anchor, t.date, d=> d && moveTo(t, d));
      else if(v==="hl") await patchTodo(t, { highlight: !t.highlight });
      else if(v==="pin") await patchTodo(t, { pinned: !t.pinned });
      else if(v==="recur") openRecur(t.owner, rules.find(r=>r.id===t.recurring_id), t.date);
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
  async function deleteTodo(t){
    if(t.recurring_id && rules.some(r=>r.id===t.recurring_id && !r.paused)){
      return openPop(document.querySelector(`.todo-row[data-id="${t.id}"] .todo-icon:last-child`) || document.body,
        [["one","이 날짜 업무만 삭제"],["future","이 날짜부터 반복 중단","danger"]], null, async v=>{
          if(v==="one") await softDelete(t);
          if(v==="future") await stopRecurFrom(rules.find(r=>r.id===t.recurring_id), t.recur_date || t.date);
          render();
        });
    }
    await softDelete(t); render();
  }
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

  /* ---------- 반복 업무 영역 + 설정 ---------- */
  function freqText(r){
    if(r.freq==="daily") return "매일";
    if(r.freq==="weekdays") return "평일";
    if(r.freq==="weekly") return "매주 " + (r.weekdays||[]).slice().sort((a,b)=>((a+6)%7)-((b+6)%7)).map(w=>WD[w]).join("·");
    if(r.freq==="monthly") return `매월 ${r.month_day}일`;
    return "";
  }
  function recurSection(owner){
    const mine = rules.filter(r=> r.owner===owner && !(r.end_date && r.end_date < today() && r.paused));
    const sec = document.createElement("div");
    sec.className = "todo-sec todo-recur";
    const open = recurOpen.has(owner);
    const head = document.createElement("button");
    head.type = "button";
    head.className = "todo-sec-head" + (open ? " open" : "");
    head.innerHTML = `<span class="caret">▸</span><b>RECURRING TASK</b><span class="todo-sec-sub">반복 업무</span><span class="todo-sec-count">${mine.length||""}</span>`;
    head.addEventListener("click", ()=>{ open ? recurOpen.delete(owner) : recurOpen.add(owner); render(); });
    sec.appendChild(head);
    if(!open) return sec;
    const body = document.createElement("div");
    body.className = "todo-rows";
    mine.forEach(r=>{
      const ended = r.end_date && r.end_date < today();
      const el = document.createElement("div");
      el.className = "recur-row" + (r.paused ? " paused" : "") + (ended ? " ended" : "");
      el.innerHTML = `<span class="todo-dept ${r.dept ? "dept-"+r.dept : "empty"}">${r.dept ? (DEPT_SHORT[r.dept]||"") : "—"}</span>
        <span class="recur-title">${esc(r.title)}</span>
        <span class="recur-freq-text">${freqText(r)}${r.due_offset ? ` · 마감 +${r.due_offset}일` : ""}${r.end_date ? ` · ~${md(r.end_date)}` : ""}${r.paused ? " · 일시 중지" : ended ? " · 종료" : ""}</span>`;
      const icons = document.createElement("div"); icons.className = "todo-icons always";
      icons.appendChild(iconBtn(r.paused ? "재개" : "중지", r.paused ? "반복 재개" : "반복 일시 중지", ()=> togglePause(r), "txt"));
      icons.appendChild(iconBtn("수정", "반복 설정 수정 (오늘부터 적용)", ()=> openRecur(owner, r, today()), "txt"));
      el.appendChild(icons);
      body.appendChild(el);
    });
    const add = document.createElement("button");
    add.type = "button"; add.className = "todo-add"; add.textContent = "+ 반복 업무 추가";
    add.addEventListener("click", ()=> openRecur(owner, null));
    body.appendChild(add);
    sec.appendChild(body);
    return sec;
  }
  async function togglePause(r){
    const fields = r.paused
      ? { paused:false, generated_until: addDays(today(), -1) }   // 중지했던 기간은 건너뛰고 오늘부터 다시 생성
      : { paused:true };
    Object.assign(r, fields);
    await saving(sb().from("todo_recurring").update(fields).eq("id", r.id));
    if(!r.paused) await generateRecurring();
    render();
  }

  let recurEditing = null, recurFrom = null, recurFreq = "daily";
  const recurDays = new Set();
  function fillDeptSelect(sel){
    sel.innerHTML = `<option value="">없음</option>` + DEPT_ORDER.map(k=>`<option value="${k}">${BP.DEPT_LABEL[k]}</option>`).join("");
  }
  fillDeptSelect($("recur-dept"));
  $("recur-days").innerHTML = [1,2,3,4,5,6,0].map(w=>`<button type="button" class="recur-day" data-w="${w}">${WD[w]}</button>`).join("");
  $("recur-days").addEventListener("click", e=>{
    const b = e.target.closest(".recur-day"); if(!b) return;
    const w = +b.dataset.w; recurDays.has(w) ? recurDays.delete(w) : recurDays.add(w); syncRecurUI();
  });
  document.querySelectorAll(".recur-freq-btn").forEach(b=> b.addEventListener("click", ()=>{ recurFreq = b.dataset.freq; syncRecurUI(); }));
  function syncRecurUI(){
    document.querySelectorAll(".recur-freq-btn").forEach(b=> b.classList.toggle("active", b.dataset.freq===recurFreq));
    $("recur-days").hidden = recurFreq!=="weekly";
    $("recur-monthday").hidden = recurFreq!=="monthly";
    document.querySelectorAll(".recur-day").forEach(b=> b.classList.toggle("on", recurDays.has(+b.dataset.w)));
  }
  function openRecur(owner, r, fromDate){
    recurEditing = r || null;
    recurFrom = r ? (fromDate || today()) : null;
    $("recur-modal-title").textContent = r ? "반복 업무 수정" : "반복 업무 추가";
    $("recur-owner").value = r ? r.owner : owner;
    $("recur-dept").value = r ? (r.dept||"") : "";
    $("recur-title").value = r ? r.title : "";
    recurFreq = r ? r.freq : "daily";
    recurDays.clear(); (r ? (r.weekdays||[]) : [dow(today())]).forEach(w=> recurDays.add(w));
    $("recur-month-day").value = r ? (r.month_day||1) : +today().slice(8,10);
    $("recur-start").value = r ? r.start_date : today();
    $("recur-end").value = r ? (r.end_date||"") : "";
    $("recur-due").value = String(r ? (r.due_offset||0) : 0);
    if(![...$("recur-due").options].some(o=>o.value===$("recur-due").value)){
      const o = document.createElement("option"); o.value = String(r.due_offset); o.textContent = `생성일 +${r.due_offset}일`; $("recur-due").appendChild(o); $("recur-due").value = o.value;
    }
    $("recur-scope").hidden = !r;
    if(r) $("recur-scope").innerHTML = `<b>${md(recurFrom)}</b>부터 생성되는 업무에 적용돼요. 이미 완료한 업무 기록은 그대로 남아요.<br><span>그 날짜 하나만 바꾸려면 리스트에서 바로 수정하세요.</span>`;
    $("recur-owner").disabled = !!r;
    $("recur-delete-btn").hidden = !r;
    syncRecurUI();
    BP.openModal("recur-modal");
    setTimeout(()=> $("recur-title").focus(), 30);
  }
  $("recur-form").addEventListener("submit", async e=>{
    e.preventDefault();
    const title = $("recur-title").value.trim(); if(!title) return;
    if(recurFreq==="weekly" && !recurDays.size){ BP.toast("반복할 요일을 하나 이상 골라주세요"); return; }
    const fields = {
      title, dept: $("recur-dept").value || null, freq: recurFreq,
      weekdays: recurFreq==="weekly" ? [...recurDays].sort() : [],
      month_day: recurFreq==="monthly" ? Math.min(31, Math.max(1, +$("recur-month-day").value||1)) : null,
      start_date: $("recur-start").value || today(), end_date: $("recur-end").value || null,
      due_offset: +$("recur-due").value || 0
    };
    if(fields.end_date && fields.end_date < fields.start_date){ BP.toast("종료일이 시작일보다 빠를 수 없어요"); return; }
    if(recurEditing){
      const r = recurEditing, from = recurFrom;
      const startChanged = fields.start_date !== r.start_date;
      Object.assign(r, fields);
      if(startChanged) r.generated_until = null, fields.generated_until = null;
      const res = await saving(sb().from("todo_recurring").update(Object.assign({ updated_at:new Date().toISOString() }, fields)).eq("id", r.id));
      if(res.error) return;
      // 이 날짜부터 이미 만들어진 미완료 업무에도 반영
      const targets = todos.filter(x=> x.recurring_id===r.id && !x.deleted_at && x.status!=="done" && (x.recur_date||x.date) >= from);
      for(const x of targets){
        const d = x.recur_date || x.date;
        if(!ruleMatches(r, d) || (r.end_date && d > r.end_date) || d < r.start_date){ await patchTodo(x, { deleted_at:new Date().toISOString() }); continue; }
        await patchTodo(x, { title:r.title, dept:r.dept, due:addDays(d, r.due_offset||0) });
      }
    } else {
      const row = Object.assign({ id:uid(), owner:$("recur-owner").value, paused:false, generated_until:null }, fields);
      const res = await saving(sb().from("todo_recurring").insert(row).select().single());
      if(res.error) return;
      upsertLocal(rules, res.data || row);
      recurOpen.add(row.owner);
    }
    BP.closeModal("recur-modal");
    await generateRecurring();
    render();
  });
  $("recur-delete-btn").addEventListener("click", async ()=>{
    const r = recurEditing; if(!r) return;
    if(!confirm(`'${r.title}' 반복을 종료하고 삭제할까요?\n이미 만들어진 업무 기록은 그대로 남고, 앞으로는 생성되지 않아요.`)) return;
    BP.closeModal("recur-modal");
    // 오늘 이후의 미완료 업무만 정리, 과거 기록은 유지
    const future = todos.filter(x=> x.recurring_id===r.id && !x.deleted_at && x.status!=="done" && (x.recur_date||x.date) > today());
    for(const x of future) await patchTodo(x, { deleted_at:new Date().toISOString() });
    rules = rules.filter(x=>x.id!==r.id);
    await saving(sb().from("todo_recurring").delete().eq("id", r.id));
    render();
  });
  async function stopRecurFrom(r, d){
    if(!r) return;
    const end = addDays(d, -1);
    Object.assign(r, { end_date: end });
    await saving(sb().from("todo_recurring").update({ end_date:end }).eq("id", r.id));
    const targets = todos.filter(x=> x.recurring_id===r.id && !x.deleted_at && x.status!=="done" && (x.recur_date||x.date) >= d);
    for(const x of targets) await patchTodo(x, { deleted_at:new Date().toISOString(), pinned:false });
    BP.toast(`${md(d)}부터 반복을 중단했어요`);
  }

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
  document.querySelectorAll(".todo-layout-btn").forEach(b=> b.addEventListener("click", ()=>{ layout = b.dataset.layout; save("bp_todo_layout", layout); render(); }));
  document.querySelectorAll(".todo-range-btn").forEach(b=> b.addEventListener("click", ()=>{ range = b.dataset.range; save("bp_todo_range", range); render(); }));

  /* ---------- 시작 ---------- */
  let lastDay = today();
  async function start(){
    if(started) return;
    started = true;
    if(!(await loadAll())){ started = false; return; }
    render();
    subscribe();
    await generateRecurring();
    // 날짜가 바뀌면(자정) 반복 업무 생성 + 오늘 섹션 갱신
    setInterval(()=>{ const t = today(); if(t!==lastDay){ lastDay = t; generateRecurring().then(render); } }, 60000);
    document.addEventListener("visibilitychange", ()=>{ if(document.visibilityState==="visible"){ const t = today(); if(t!==lastDay){ lastDay = t; generateRecurring().then(render); } } });
  }
  BP.onReady(start);
  document.addEventListener("bp:tab", e=>{ if(e.detail==="todo"){ if(!started) BP.onReady(start); render(); } });
})();
