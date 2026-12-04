import { state, words, findTask, today, nowTime, fold, dateLabel, format, noon, lessonsOf } from "../model.js";
import { Banner, button, Card, Chip, EmptyState, LargeTitle, ListRow, locked, make, searchBox, SectionHeader, Segmented } from "../ui.js";
import { back, closeSheet, dirty, push, Sheet } from "../nav.js";
import { act, actSeries, say } from "../app.js";
import { attachments, pickFiles, uploadAll } from "../media.js";
import { subjectId } from "../subjects.js";

let filter = "active";
const toggle = item => act({ action: (item.done ? "hw:reopen:" : "hw:done:") + item.id });
export function TaskRow(item, compact = false) {
  const row = make("div", null, "task-row");
  if (state.data.settings) {
    const check = locked(button(item.done ? "✓" : "", "check", () => toggle(item)));
    check.setAttribute("aria-label", words()[item.done ? "reopenTask" : "markDone"] + " · " + item.subject);
    row.append(check);
  }
  const link = button(null, "task-main", () => openTask(item.id));
  link.append(make("b", item.subject), make("small", compact ? (item.date ? dateLabel(item.date) : words().noDeadline) : item.text));
  row.append(link);
  if (!compact && item.media?.length) {
    const count = make("small", String(item.media.length), "attachment-count");
    count.setAttribute("aria-label", words().attachments + " · " + item.media.length);
    row.append(count);
  }
  return row;
}
export function study(parent) {
  const w = words(), tasks = state.data.homework, date = today();
  const add = state.data.settings ? button("+", "add", () => editTask()) : null;
  add?.setAttribute("aria-label", w.newTask);
  parent.append(LargeTitle(w.study, add), Segmented([["hw",w.homework]], "hw", () => {}));
  const content = make("div"), chips = make("div", null, "filters");
  const isLate = item => !item.done && item.date && item.date < date;
  function paint() {
    chips.replaceChildren();
    for (const [id,label] of [["active",w.activeTasks],["late",w.late + " " + tasks.filter(isLate).length],["done",w.completed]])
      chips.append(Chip(label, filter === id, () => { filter = id; paint(); }));
    const groups = new Map();
    for (const item of tasks.filter(i => filter === "done" ? i.done : filter === "late" ? isLate(i) : !i.done && !isLate(i))) {
      const key = item.date || ""; if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    content.replaceChildren();
    for (const key of [...groups.keys()].sort((a,b) => (a || "9999").localeCompare(b || "9999"))) {
      content.append(SectionHeader(key ? dateLabel(key) : w.noDeadline), Card(...groups.get(key).map(item => TaskRow(item))));
    }
    if (!groups.size) content.append(EmptyState(w.emptyHomework));
  }
  paint(); parent.append(chips, content);
}
export function openTask(id) {
  push(parent => {
    const w = words(), item = findTask(id);
    parent.append(button(w.back, "back", back));
    if (!item) { parent.append(EmptyState(w.emptyHomework)); return; }
    parent.append(LargeTitle(item.subject, null, item.date ? dateLabel(item.date) + (item.preliminary ? " · " + w.plan : "") : w.noDeadline),
      Card(make("p", item.text, "task-text")));
    if (!state.data.settings) return;
    const actions = make("div", null, "actions");
    actions.append(locked(button(w.edit, "primary", () => editTask(id))), locked(button(item.done ? w.reopenTask : w.markDone, "secondary", () => toggle(item))),
      locked(button(w.remove, "danger", () => { if (window.confirm(w.sure)) act({ action: "hw:remove:" + item.id }, back); })));
    parent.append(actions, attachments(item, Boolean(state.pending)));
  });
}

function nearSubjects() {
  const result = new Map(), date = today(), time = nowTime();
  const byName = new Map((state.data.subjects ?? []).map(s => [subjectId(s.label), s]));
  for (const day of [...state.data.week.days].sort((a,b) => a.date.localeCompare(b.date))) {
    if (day.date < date) continue;
    for (const lesson of lessonsOf(day)) {
      if (day.date === date && lesson.end <= time) continue;
      for (const variant of [lesson, ...lesson.variants ?? []]) {
        const subject = byName.get(subjectId(variant.subject));
        if (subject && !result.has(subject.key)) result.set(subject.key, {
          subject, hint: format({ weekday: "short" }).format(noon(day.date)) + " · " + words().lessonNo(lesson.number)
        });
        if (result.size === 6) return result;
      }
    }
  }
  return result;
}
function subjectStep(parent, draft, choose) {
  const near = nearSubjects(), list = make("div");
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
      const row = ListRow(subject.label, () => choose(subject)); row.append(make("small", hint)); parent.append(row);
    }
  }
  fill(); parent.append(search, list);
}
export function editTask(id) {
  const item = findTask(id), w = words();
  const draft = { subject: null, stage: item ? "task" : "subject", date: item?.date ?? "", text: item?.text ?? "", files: [], query: "" };
  let body;
  state.flash = "";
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
    parent.append(item ? SectionHeader(subject) : button(subject + " ›", "link", () => { draft.stage = "subject"; repaint(); }));
    const text = make("textarea");
    text.maxLength = 1000; text.rows = 4; text.enterKeyHint = "done"; text.placeholder = w.text;
    text.setAttribute("aria-label",w.text); text.value = draft.text;
    text.oninput = () => { draft.text = text.value; dirty(); };
    text.onkeydown = e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); text.blur(); } };
    parent.append(text);
    const files = make("div",null,"actions");
    for (const entry of draft.files) files.append(button(entry.file.name + " ×", "chip", () => {
      draft.files.splice(draft.files.indexOf(entry),1); dirty(); repaint();
    }));
    for (const [kind,label] of [["p",w.addPhoto],["d",w.addFile]]) files.append(button("+ " + label, "secondary", () => pickFiles(kind,true,list => {
      draft.files.push(...list.map(file => ({file,kind}))); dirty(); repaint();
    })));
    parent.append(files);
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
    const steps = [];
    if (!item) steps.push({ action:"hw:add", subject:draft.subject.key, date:draft.date || null, text:value });
    else {
      if (value !== item.text) steps.push({ action:"hw:set", id:item.id, text:value });
      if (draft.date && draft.date !== item.date) steps.push({ action:"hw:move:" + item.id + ":" + draft.date });
    }
    await actSeries(steps, async () => {
      const saved = item ? findTask(id) : state.data.homework.find(t => !before.has(t.id));
      closeSheet(true);
      if (saved && !item) openTask(saved.id);
      if (saved && draft.files.length) await uploadAll(saved, draft.files);
    });
  }
  Sheet(item ? w.edit : w.newTask, parent => {
    body = make("div", null, "editor"); draw(body); parent.append(body);
  });
}
