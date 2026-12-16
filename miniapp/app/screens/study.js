import { longDate, state, words, findTask, today, nowTime, fold, dateLabel, haptic } from "../model.js";
import { Banner, button, Card, Chip, confirmAction, EmptyState, icon, LargeTitle, ListRow, locked, make, searchBox, SectionHeader, Segmented, showToast } from "../ui.js";
import { back, closeSheet, dirty, push, redraw, Sheet } from "../nav.js";
import { act, actSeries, refreshAttachmentConflict, render, requestId, say } from "../app.js";
import { attachments, draftThumb, healPhoto, pickFiles, storedPhoto, uploadAll } from "../media.js";
import { recentSubjects } from "../recent-classes.js";
import { assignmentDetails, hourName } from "../subjects.js";
import { OwlEmpty } from "../preview.js";

let filter = "active";
// The mark changes at once and the server confirms it in the background; a
// failure puts the task back. Both directions can be undone for five seconds.
function mark(id, group, done) {
  if (state.data?.group.id !== group || !findTask(id)) return;
  state.data = { ...state.data, homework: state.data.homework.map(task => task.id === id ? { ...task, done } : task) };
}
function send(id, group, done, onFail) {
  void act({ action: (done ? "hw:done:" : "hw:reopen:") + id }, null, { background: true, undo: () => { onFail?.(); mark(id, group, !done); } });
}
const uploading = item => item && !item.fromTeacher && state.upload?.item === item.id;
function taskButton(item, el) {
  locked(el);
  if (uploading(item)) el.disabled = true;
  return el;
}
function toggle(item, after) {
  if (uploading(item)) return;
  const group = state.data.group.id, finishing = !item.done, id = item.id;
  mark(id, group, finishing);
  haptic("success");
  after?.();
  render();
  const dismiss = showToast(words()[finishing ? "doneToast" : "reopenToast"], words().undo, () => {
    if (state.data?.group.id !== group || findTask(id)?.done !== finishing) return;
    mark(id, group, !finishing);
    render();
    send(id, group, !finishing);
  });
  send(id, group, finishing, dismiss);
}
// Preview (design A): an explicit "Done" button with a label instead of the
// circle, and a swipe to the left that asks to delete at once.
const REVEAL = 96;
const en = () => state.data.lang === "en";
const taskHintKey = "mgmk.hint.task";
const taskHintSeen = () => { try { return localStorage.getItem(taskHintKey) === "1"; } catch { return true; } };
function learnTaskSwipe() { try { localStorage.setItem(taskHintKey, "1"); } catch { /* Optional. */ } }
let openRow = null;
function closeOpenRow() { if (openRow) { openRow.style.transform = ""; openRow.closest(".task-swipe")?.classList.remove("open"); openRow = null; } }
function swipeToDelete(row, slide, onOpen) {
  let start = null, dx = 0, swiped = false;
  slide.addEventListener("pointerdown", e => {
    if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
    if (openRow && openRow !== slide) closeOpenRow();
    start = { x: e.clientX, y: e.clientY, base: openRow === slide ? -REVEAL : 0, moving: false };
  });
  slide.addEventListener("pointermove", e => {
    if (!start) return;
    const mx = e.clientX - start.x, my = e.clientY - start.y;
    if (!start.moving) {
      if (Math.abs(mx) < 10 && Math.abs(my) < 10) return;
      if (Math.abs(my) > Math.abs(mx)) { start = null; return; }
      start.moving = true;
      slide.setPointerCapture(e.pointerId);
      row.classList.add("swiping");
    }
    dx = Math.min(0, Math.max(-REVEAL * 1.25, start.base + mx));
    slide.style.transform = "translateX(" + dx + "px)";
  });
  const end = () => {
    const gesture = start; start = null;
    if (!gesture?.moving) return;
    row.classList.remove("swiping");
    swiped = true; setTimeout(() => { swiped = false; }, 0);
    const open = dx < -REVEAL / 2;
    slide.style.transform = open ? "translateX(" + -REVEAL + "px)" : "";
    row.classList.toggle("open", open);
    openRow = open ? slide : null;
    if (open) { haptic("select"); learnTaskSwipe(); document.querySelector(".task-hint")?.remove(); onOpen(); }
  };
  slide.addEventListener("pointerup", end);
  slide.addEventListener("pointercancel", end);
  slide.addEventListener("click", e => {
    if (swiped) { e.stopPropagation(); e.preventDefault(); return; }
    if (openRow === slide) { e.stopPropagation(); e.preventDefault(); closeOpenRow(); }
  }, true);
}
// Homework a teacher gave the group (preview). Done and hidden live on this
// device only; the task itself belongs to the teacher.
const teacherDoneKey = "mgmk.thw.done", teacherHiddenKey = "mgmk.thw.hidden";
const readSet = key => { try { return new Set(JSON.parse(localStorage.getItem(key)) ?? []); } catch { return new Set(); } };
const writeSet = (key, set) => { try { localStorage.setItem(key, JSON.stringify([...set].slice(-300))); } catch { /* Optional. */ } };
export function teacherTasks() {
  if (!state.data.preview) return [];
  const done = readSet(teacherDoneKey), hidden = readSet(teacherHiddenKey);
  return (state.data.teacherHomework ?? []).filter(item => !hidden.has(item.id)).map(item => ({ id: "t:" + item.id, raw: item.id,
    subject: hourName(item.hour, en()) ?? item.subject, text: assignmentDetails(item, en()),
    date: item.date, done: done.has(item.id), teacher: item.teacher, fromTeacher: true, media: [] }));
}
function flipTeacher(key, id, on) {
  const set = readSet(key);
  if (on) set.add(id); else set.delete(id);
  writeSet(key, set);
  redraw({ all: true });
}
function toggleTeacher(item) {
  flipTeacher(teacherDoneKey, item.raw, !item.done);
  haptic("success");
  showToast(words()[!item.done ? "doneToast" : "reopenToast"], words().undo, () => flipTeacher(teacherDoneKey, item.raw, item.done));
}
function hideTeacher(item) {
  closeOpenRow();
  flipTeacher(teacherHiddenKey, item.raw, true);
  showToast(en() ? "Hidden on this device" : "Скрыто на этом устройстве", words().undo, () => flipTeacher(teacherHiddenKey, item.raw, false));
}
export function openTeacherTask({ raw }) {
  push(parent => {
    const w = words(), backButton = button(null, "back", back);
    backButton.append(icon("back"), make("span", w.back));
    parent.append(backButton);
    const item = teacherTasks().find(task => task.raw === raw);
    if (!item) { parent.append(EmptyState(w.emptyHomework)); return; }
    const by = make("p", null, "task-teacher");
    by.append(icon("cap"), make("span", (en() ? "From " : "Задал(а) ") + item.teacher));
    parent.append(LargeTitle(item.subject, null, item.date ? dateLabel(item.date) : w.noDeadline), by, Card(make("p", item.text, "task-text")));
  });
}
function PreviewTaskRow(item) {
  const w = words(), row = make("div", null, "task-swipe"), slide = make("div", null, "task-row task-slide");
  const link = button(null, "task-open", () => item.fromTeacher ? openTeacherTask(item) : openTask(item.id)), main = make("span", null, "task-main");
  main.append(make("b", item.subject), make("small", item.text, item.fromTeacher ? "teacher-text" : ""));
  if (item.fromTeacher) { const by = make("span", null, "task-by"); by.append(icon("cap"), make("span", item.teacher)); main.append(by); }
  if (item.uncertainDate) main.append(make("small", en() ? "Check date in PDF" : "Сверь дату с PDF"));
  if (uploading(item)) main.append(make("small", words().uploading(state.upload.index, state.upload.total)));
  link.append(main);
  if (item.media?.length) link.append(make("small", String(item.media.length), "attachment-count"));
  slide.append(link);
  if (state.data.settings) {
    const done = taskButton(item, button(null, "done-pill" + (item.done ? " on" : ""), () => item.fromTeacher ? toggleTeacher(item) : toggle(item)));
    done.append(icon("check"), make("span", item.done ? (en() ? "Undo" : "Вернуть") : (en() ? "Done" : "Готово")));
    done.setAttribute("aria-label", w[item.done ? "reopenTask" : "markDone"] + " · " + item.subject);
    slide.append(done);
    // One gesture: the swipe itself asks "Delete?"; cancel slides the row back.
    let asking = false;
    const ask = async () => {
      if (item.fromTeacher) { hideTeacher(item); return; }
      if (asking || uploading(item)) return;
      asking = true;
      try {
        if (await confirmAction(w.sure, w.remove)) { closeOpenRow(); await act({ action: "hw:remove:" + item.id }, null); }
        else closeOpenRow();
      } finally { asking = false; }
    };
    const remove = taskButton(item, button(null, "task-delete", ask));
    remove.append(icon("trash"), make("span", item.fromTeacher ? (en() ? "Hide" : "Скрыть") : w.remove));
    row.append(remove);
    swipeToDelete(row, slide, ask);
  }
  row.append(slide);
  return row;
}
function TaskRow(item) {
  if (state.data.preview) return PreviewTaskRow(item);
  const row = make("div", null, "task-row");
  if (state.data.settings) {
    const check = taskButton(item, button(null, "check" + (item.done ? " on" : ""), () => toggle(item)));
    check.append(icon("check"));
    check.setAttribute("aria-label", words()[item.done ? "reopenTask" : "markDone"] + " · " + item.subject);
    row.append(check);
  }
  const link = button(null, "task-open", () => openTask(item.id)), main = make("span", null, "task-main");
  main.append(make("b", item.subject), make("small", item.text, item.fromTeacher ? "teacher-text" : ""));
  if (item.uncertainDate) main.append(make("small", state.data.lang === "en" ? "Check date in PDF" : "Сверь дату с PDF"));
  if (uploading(item)) main.append(make("small", words().uploading(state.upload.index, state.upload.total)));
  link.append(main);
  row.append(link);
  if (item.media?.length) {
    const count = make("small", String(item.media.length), "attachment-count");
    count.setAttribute("aria-label", words().attachments + " · " + item.media.length);
    link.append(count);
  }
  // The chevron says the row opens; only the circle marks it done.
  link.append(icon("chevron", "icon row-chevron"));
  return row;
}
function homeworkWarning(parent) {
  const { truncated, homework, homeworkTotal, lang } = state.data;
  if (!truncated || homework.length >= homeworkTotal) return;
  parent.append(Banner(lang === "en"
    ? "Showing " + homework.length + " of " + homeworkTotal + ". Open My homework in the bot chat for the full list"
    : "Показано " + homework.length + " из " + homeworkTotal + ". Весь список — в разделе «Мое ДЗ» в чате с ботом"));
}

export function study(parent) {
  const w = words(), tasks = [...state.data.homework, ...teacherTasks()], date = today();
  const add = state.data.settings ? button(null, "pill-button", () => editTask()) : null;
  add?.append(icon("plus"), make("span", w.record));
  parent.append(LargeTitle(w.study, add));
  homeworkWarning(parent);
  const content = make("div", null, "task-groups"), chips = make("div", null, "task-filters");
  const isLate = item => !item.done && item.date && item.date < date;
  function paint() {
    const late = tasks.filter(isLate).length, done = tasks.filter(item => item.done).length;
    chips.replaceChildren(Segmented([["active",w.activeTasks,tasks.length - late - done],
      ["late",w.late,late],["done",w.completed,done]], filter, id => { filter = id; paint(); }));
    const groups = new Map();
    for (const item of tasks.filter(i => filter === "done" ? i.done : filter === "late" ? isLate(i) : !i.done && !isLate(i))) {
      const key = item.date || ""; if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    content.replaceChildren();
    for (const key of [...groups.keys()].sort((a,b) => (a || "9999").localeCompare(b || "9999"))) {
      content.append(SectionHeader(key ? dateLabel(key) : w.noDeadline), Card(...groups.get(key).map(item => TaskRow(item))));
    }
    if (!groups.size) {
      const empty = EmptyState(w.emptyTasks[filter]);
      content.append(state.data.preview ? OwlEmpty(empty) : empty);
    }
  }
  paint(); parent.append(chips);
  if (state.data.preview && state.data.settings && tasks.length && !taskHintSeen()) {
    const hint = button(null, "task-hint", () => { learnTaskSwipe(); hint.remove(); });
    hint.append(icon("back"), make("span", en() ? "Swipe a task left to delete it" : "Смахни задание влево, чтобы удалить"), icon("close"));
    parent.append(hint);
  }
  parent.append(content);
}
export function openHomeworkDay(date) {
  push(parent => {
    const w = words();
    const backButton = button(null, "back", back);
    backButton.append(icon("back"), make("span", w.back));
    parent.append(backButton, LargeTitle(w.homework, null, longDate(date)));
    homeworkWarning(parent);
    const tasks = state.data.homework.filter(item => item.date === date);
    if (!tasks.length) parent.append(EmptyState(w.emptyHomework));
    else parent.append(Card(...tasks.map(TaskRow)));
  });
}
export function openTask(id) {
  push(parent => {
    const w = words(), item = findTask(id);
    const backButton = button(null, "back", back);
    backButton.append(icon("back"), make("span", w.back));
    parent.append(backButton);
    if (!item) { parent.append(EmptyState(w.emptyHomework)); return; }
    parent.append(LargeTitle(item.subject, null, item.date ? dateLabel(item.date) + (item.uncertainDate ? (state.data.lang === "en" ? " · check PDF" : " · сверь с PDF") : item.preliminary ? " · " + w.plan : "") : w.noDeadline),
      Card(make("p", item.text, "task-text")));
    if (!state.data.settings) return;
    const actions = make("div", null, "actions");
    actions.append(locked(button(w.edit, "primary", () => editTask(id))), taskButton(item, button(item.done ? w.reopenTask : w.markDone, "secondary", () => toggle(item, back))),
      taskButton(item, button(w.remove, "danger", async () => { if (await confirmAction(w.sure, w.remove)) await act({ action: "hw:remove:" + item.id }, back); })));
    const media = attachments(item);
    parent.append(actions);
    if (media) parent.append(media);
  }, { canRestore: () => Boolean(findTask(id)) });
}

function subjectStep(parent, draft, choose) {
  const near = recentSubjects(state.data,today(),nowTime()), list = make("div");
  const data = [...state.data.subjects ?? []].sort((a,b) => a.label.localeCompare(b.label, state.lang));
  const search = searchBox(draft.query, q => { draft.query = q; fill(); });
  function fill() {
    list.replaceChildren();
    let letter = "";
    for (const subject of data.filter(s => fold(s.label).includes(fold(draft.query)))) {
      const group = subject.label[0].toLocaleUpperCase();
      if (group !== letter) { letter = group; list.append(SectionHeader(letter)); }
      list.append(ListRow(subject.label, () => choose(subject)));
    }
    if (!list.childElementCount) list.append(EmptyState(words().nothingFound));
  }
  if (near.size) {
    parent.append(SectionHeader(words().soonClasses));
    for (const { subject, hint } of near.values()) {
      parent.append(ListRow(subject.label, () => choose(subject), hint));
    }
  }
  fill(); parent.append(search, list);
}
export function editTask(id) {
  const item = findTask(id), w = words();
  // Every change, attachments included, stays in the draft until "Save".
  const draft = { subject: null, stage: item ? "task" : "subject", date: item?.date ?? "", text: item?.text ?? "", files: [], drop: new Map(), query: "", ids: new Map() };
  let body;
  state.flash = "";
  function clearRemovalMarks() {
    draft.drop.clear();
    for (const id of draft.ids.keys()) if (id.startsWith('["hw:dropmedia:')) draft.ids.delete(id);
  }
  function repaint() { body.replaceChildren(); draw(body); }
  function draw(parent) {
    if (draft.stage === "subject") {
      subjectStep(parent, draft, s => {
        if (draft.subject?.key !== s.key) draft.date = s.dates?.[0]?.date || "";
        draft.subject = s; draft.stage = "task"; dirty(); repaint();
        body.closest(".sheet-body").scrollTop = 0;
      }); return;
    }
    const subject = item?.subject || draft.subject.label;
    parent.append(item ? SectionHeader(subject) : Card(ListRow(w.subject, () => { draft.stage = "subject"; repaint(); }, subject)));
    const text = make("textarea");
    text.maxLength = 1000; text.rows = 4; text.enterKeyHint = "enter"; text.placeholder = w.text;
    text.setAttribute("aria-label",w.text); text.value = draft.text;
    text.oninput = () => { draft.text = text.value; dirty(); };
    parent.append(text);
    parent.append(draftMedia(item && findTask(id), draft, repaint));
    if (!item?.done) {
      const dates = item?.dates || draft.subject?.dates || [], chips = make("div",null,"filters");
      const options = [...dates];
      if (!item) options.unshift({ date:"" });
      else if (item.date && !options.some(o => o.date === item.date)) options.unshift({date:item.date, preliminary:item.preliminary});
      for (const o of options) chips.append(Chip((o.date ? dateLabel(o.date) : w.noDeadline) + (o.preliminary ? " · " + w.plan : ""), draft.date === o.date, () => { draft.date = o.date; dirty(); repaint(); }));
      parent.append(SectionHeader(w.date), chips);
    }
    if (state.flash) parent.append(Banner(state.flash));
    const footer = make("div",null,"sheet-footer");
    footer.append(button(w.save, "primary", save));
    parent.append(footer);
    if (state.pending) parent.querySelectorAll("button,textarea").forEach(el => { el.disabled = true; });
  }
  async function save() {
    if (state.pending) return;
    const value = draft.text.trim();
    if (!value) return say(w.textFirst);
    const before = new Set(state.data.homework.map(i => i.id));
    // Compare with the task as the server has it now: after a failed save
    // some steps are already applied and must not run again.
    const current = item && findTask(id);
    if (item && !current) { closeSheet(true); return; }
    const steps = [];
    // The same step keeps its requestId while the sheet is open: if a reply
    // was lost after the server applied it, "Save" again is recognised as a
    // repeat instead of a second task or a second removal.
    const once = step => {
      const key = JSON.stringify([step.action, step.text, step.subject, step.date, step.drop]);
      if (!draft.ids.has(key)) draft.ids.set(key, requestId());
      return { ...step, requestId: draft.ids.get(key) };
    };
    if (!item) steps.push(once({ action:"hw:add", subject:draft.subject.key, date:draft.date || null, text:value }));
    else {
      if ([...draft.drop.values()].some(key => !key)) return refreshAttachmentConflict(clearRemovalMarks);
      if (value !== current.text) steps.push(once({ action:"hw:set", id:item.id, text:value }));
      if (draft.date && draft.date !== current.date) steps.push(once({ action:"hw:move:" + item.id + ":" + draft.date }));
      if (draft.drop.size) steps.push({ ...once({ action:"hw:dropmedia:" + item.id, drop:[...draft.drop] }),
        applied: () => draft.drop.clear() });
    }
    await actSeries(steps, async () => {
      const saved = item ? findTask(id) : state.data.homework.find(t => !before.has(t.id));
      closeSheet(true);
      if (saved && !item) openTask(saved.id);
      if (saved && draft.files.length) await uploadAll(saved, draft.files);
    }, { onConflict: clearRemovalMarks });
  }
  Sheet(item ? w.edit : w.newTask, parent => {
    body = make("div", null, "editor"); draw(body); parent.append(body);
  }, () => { for (const entry of draft.files) if (entry.url) URL.revokeObjectURL(entry.url); }, event => {
    if (event.target.closest("textarea,input,select,button,label,[contenteditable],[role='button']")) return;
    const field = document.activeElement;
    if (event.currentTarget.contains(field) && field.matches("textarea,input,select,[contenteditable]")) field.blur();
  });
}

// Attachments of the draft: saved ones can be marked for removal, new ones
// show from the phone. Nothing reaches the server before "Save".
function draftMedia(item, draft, repaint) {
  const w = words(), box = make("section", null, "media"), grid = make("div", null, "thumbs");
  box.append(make("h2", w.attachments));
  if (uploading(item)) {
    box.append(make("p", w.uploading(state.upload.index, state.upload.total), "upload-note"));
    return box;
  }
  const change = fn => () => { fn(); dirty(); repaint(); };
  const fileRow = (name, remove) => {
    const row = make("div", null, "file"), drop = button(null, "file-x", remove);
    drop.append(icon("close"));
    drop.setAttribute("aria-label", w.removeAttachment + " · " + name);
    row.append(make("span", null, "file-icon"), make("span", name, "file-name file-open"), drop);
    return row;
  };
  const kept = (item?.media ?? []).filter(file => !draft.drop.has(file.index) || draft.drop.get(file.index) !== file.key);
  for (const file of kept) {
    const remove = change(() => draft.drop.set(file.index, file.key));
    if (file.type === "photo") grid.append(draftThumb(storedPhoto(item, file.index), w.addPhoto, remove, () => healPhoto(item, file.index)));
    else grid.append(fileRow(file.name ?? w.files(1), remove));
  }
  for (const entry of draft.files) {
    const remove = change(() => { draft.files.splice(draft.files.indexOf(entry), 1); if (entry.url) URL.revokeObjectURL(entry.url); });
    if (entry.kind === "p") grid.append(draftThumb(entry.url ??= URL.createObjectURL(entry.file), entry.file.name, remove));
    else grid.append(fileRow(entry.file.name, remove));
  }
  if (grid.childElementCount) box.append(grid);
  const limits = state.data.mediaLimits ?? { p: 15, d: 5 }, actions = make("div", null, "actions");
  const count = kind => kept.filter(file => (file.type === "photo") === (kind === "p")).length + draft.files.filter(entry => entry.kind === kind).length;
  for (const [kind, label] of [["p", w.addPhoto], ["d", w.addFile]]) {
    const add = button("+ " + label, "secondary", () => pickFiles(kind, true, list => {
      draft.files.push(...list.map(file => ({ file, kind }))); dirty(); repaint();
    }));
    add.disabled = count(kind) >= limits[kind];
    actions.append(add);
  }
  box.append(actions);
  return box;
}
