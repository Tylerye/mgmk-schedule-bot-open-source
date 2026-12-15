import { state, words, haptic } from "../model.js";
import { button, Card, confirmAction, EmptyState, icon, LargeTitle, make, Segmented, showToast } from "../ui.js";
import { back, closeSheet, push, Sheet, switchTab } from "../nav.js";
import { api, say } from "../app.js";

// The idea wall: a short public suggestion, one vote per idea, the most
// supported on top. The list is read only when this screen opens, never with
// the timetable, so it costs nothing to people who do not open it.
const wall = { items: null, owner: false, min: 5, limit: 300, replyLimit: 500, loading: false, failed: false, loadedAt: 0, draft: "", sending: false, voting: new Set() };
let listHost = null, filter = "open";
const length = text => Array.from(text.trim()).length;

// The server answer replaces the list. After a vote the order stays as the
// person sees it, so the idea does not jump away from under the finger.
function take(result, keepOrder = false) {
  if (!result?.ok || !Array.isArray(result.ideas)) return;
  wall.owner = Boolean(result.owner);
  wall.min = result.min ?? wall.min; wall.limit = result.limit ?? wall.limit; wall.replyLimit = result.replyLimit ?? wall.replyLimit;
  if (keepOrder && wall.items) {
    const fresh = new Map(result.ideas.map(idea => [idea.id, idea]));
    const kept = wall.items.filter(idea => fresh.has(idea.id)).map(idea => fresh.get(idea.id));
    wall.items = [...kept, ...result.ideas.filter(idea => !kept.some(item => item.id === idea.id))];
  } else wall.items = result.ideas;
  wall.loadedAt = Date.now();
}
async function load() {
  if (wall.loading) return;
  wall.loading = true; wall.failed = false;
  paintList();
  try { take(await api("ideas", { op: "list" })); }
  catch { wall.failed = true; }
  finally { wall.loading = false; paintList(); }
}
async function send(body, keepOrder) {
  take(await api("ideas", body), keepOrder);
}

function BackButton() {
  const el = button(null, "back", back);
  el.append(icon("back"), make("span", words().back));
  return el;
}

export function ideasScreen(parent, root = false) {
  const w = words();
  listHost = make("div", null, "idea-wall");
  parent.append(...(root ? [] : [BackButton()]), LargeTitle(w.ideas), Composer(listHost), listHost);
  paintList();
  // The screen is also redrawn when a short note appears; that must not refetch.
  if (!wall.loading && Date.now() - wall.loadedAt > 30000) void load();
}

function Composer(list) {
  const w = words(), card = Card(), field = make("textarea");
  const host = make("div", null, "idea-editor");
  const open = button(null, "primary idea-start", () => {
    field.value = wall.draft;
    update();
    showEditor(true);
    field.focus({ preventScroll: true });
  });
  open.append(icon("plus"), make("span", w.ideasLead));
  card.classList.add("idea-compose");
  field.maxLength = wall.limit;
  field.rows = 3;
  field.placeholder = w.ideaPlaceholder;
  field.value = wall.draft;
  field.setAttribute("aria-label", w.ideaSend);
  const count = make("span", null, "idea-count"), submit = button(w.ideaSend, "primary idea-send", post);
  const update = () => {
    wall.draft = field.value;
    count.textContent = length(field.value) + "/" + wall.limit;
    field.disabled = wall.sending;
    submit.disabled = wall.sending || length(field.value) < wall.min;
  };
  field.oninput = update;
  update();
  const foot = make("div", null, "idea-foot");
  foot.append(make("p", w.ideaPublic, "idea-note"), count);
  const cancel = button(null, "icon-button", () => showEditor(false));
  cancel.setAttribute("aria-label", w.back);
  cancel.append(icon("close"));
  foot.append(cancel);
  card.append(foot, field, submit);
  // Keep the list out of the scroll range while Telegram resizes for the
  // keyboard. An incoming list response can still update it in place.
  function showEditor(editing) {
    list.hidden = editing;
    host.replaceChildren(editing ? card : open);
  }
  showEditor(Boolean(wall.draft));
  return host;
  async function post() {
    const text = field.value.trim();
    if (wall.sending) return;
    if (length(text) < wall.min) { say(w.ideaShort(wall.min)); return; }
    wall.sending = true; update();
    try {
      await send({ op: "add", text });
      filter = "open";
      wall.draft = ""; field.value = "";
      haptic("success");
      showEditor(false);
      showToast(w.ideaSent);
    } catch (error) {
      wall.sending = false;
      say(error?.status === 429 ? w.ideaLimit : error?.status === 400 ? w.ideaShort(wall.min) : w.failed);
    } finally {
      wall.sending = false;
      update();
      paintList();
    }
  }
}

function paintList() {
  const w = words(), box = listHost;
  if (!box) return;
  box.replaceChildren();
  if (!wall.items) {
    if (wall.failed) {
      box.append(EmptyState(w.ideasFailed), button(w.ideasRetry, "secondary idea-retry", () => void load()));
    } else box.append(EmptyState(w.ideasLoading));
    return;
  }
  const groups = ["open", "planned", "done"].map(status => [status, wall.items.filter(idea => idea.status === status)]);
  const tabs = groups.map(([status, items]) => [status, w.ideaStatus[status], items.length]);
  const [, visible] = groups.find(([status]) => status === filter);
  box.append(Segmented(tabs, filter, value => { filter = value; paintList(); }),
    ...(visible.length ? visible.map(IdeaRow) : [EmptyState(w.ideaEmpty[filter])]));
}

function IdeaRow(idea) {
  const w = words(), row = make("article", null, "card idea" + (idea.status === "done" ? " done" : ""));
  const body = make("div", null, "idea-body");
  body.append(make("p", idea.text, "idea-text"));
  // The tab already says planned or done; only "yours" stays a tag.
  const tags = [idea.mine && w.ideaMine].filter(Boolean);
  if (tags.length) {
    const line = make("div", null, "idea-tags");
    line.append(...tags.map(tag => make("span", tag, "tag")));
    body.append(line);
  }
  if (idea.reply) {
    const reply = make("div", null, "idea-reply");
    reply.append(make("small", w.ideaReplyLabel), make("p", idea.reply));
    row.append(reply);
  }
  const side = make("div", null, "idea-side");
  const vote = button(null, "idea-vote" + (idea.voted ? " on" : ""), () => toggleVote(idea));
  vote.setAttribute("aria-pressed", String(idea.voted));
  const frozen = idea.status === "done";
  vote.setAttribute("aria-label", (frozen ? w.ideaVotes : idea.voted ? w.ideaUnvote : w.ideaVote) + " · " + idea.votes);
  vote.disabled = frozen || wall.voting.has(idea.id);
  vote.append(icon("heart"), make("b", String(idea.votes)));
  side.append(vote);
  if (idea.mine || wall.owner) {
    const more = button(null, "idea-more", () => manage(idea));
    more.setAttribute("aria-label", wall.owner ? w.ideaManage : w.ideaRemove);
    more.append(icon("more"));
    side.append(more);
  }
  row.prepend(body, side);
  return row;
}

async function toggleVote(idea) {
  if (idea.status === "done" || wall.voting.has(idea.id)) return;
  const on = !idea.voted, step = on ? 1 : -1;
  wall.voting.add(idea.id);
  // The heart answers at once; a failed save puts it back.
  idea.voted = on; idea.votes = Math.max(0, idea.votes + step);
  haptic("select");
  paintList();
  try { await send({ op: "vote", id: idea.id, on }, true); }
  catch (error) {
    idea.voted = !on; idea.votes = Math.max(0, idea.votes - step);
    if (error?.status === 409) void load();
    else if (error?.status === 404) { say(words().ideaGone); void load(); }
    else say(error?.status === 429 ? words().busy : words().failed);
  } finally { wall.voting.delete(idea.id); paintList(); }
}

function manage(idea) {
  const w = words();
  Sheet(wall.owner ? w.ideaManage : w.ideaRemove, parent => {
    parent.append(make("p", idea.text, "sheet-lead idea-quote"));
    const list = make("div", null, "options");
    const option = (label, run) => {
      const item = button(null, "option", async () => { closeSheet(true); await run(); });
      item.append(make("strong", label));
      list.append(item);
    };
    if (wall.owner) {
      option(idea.reply ? w.ideaReplyEdit : w.ideaReply, () => answer(idea));
      if (idea.reply) option(w.ideaReplyRemove, () => change({ op: "reply", id: idea.id, text: "" }));
      for (const status of ["open", "planned", "done", "hidden"]) {
        if (status !== idea.status) option(w.ideaStatus[status], () => change({ op: "status", id: idea.id, status }));
      }
      option(w.ideaDelete, async () => {
        if (await confirmAction(w.ideaDeleteSure, w.remove)) await change({ op: "delete", id: idea.id });
      });
      list.lastChild.classList.add("danger");
    } else option(w.ideaRemove, async () => {
      if (await confirmAction(w.ideaRemoveSure, w.remove)) await change({ op: "remove", id: idea.id });
    });
    parent.append(list);
  });
}
// The owner's one public answer under an idea; saving again replaces it.
function answer(idea) {
  const w = words();
  // The menu sheet is still sliding away; the answer opens right after it.
  setTimeout(() => Sheet(w.ideaReply, parent => {
    parent.append(make("p", idea.text, "sheet-lead idea-quote"));
    const field = make("textarea");
    field.maxLength = wall.replyLimit; field.rows = 4;
    field.value = idea.reply ?? "";
    field.placeholder = w.ideaReplyPlaceholder;
    field.setAttribute("aria-label", w.ideaReplyLabel);
    const save = button(w.ideaReplySave, "primary idea-send", async () => {
      const text = field.value.trim();
      if (!text) return;
      save.disabled = true;
      try { await send({ op: "reply", id: idea.id, text }); haptic("success"); closeSheet(true); }
      catch (error) { save.disabled = false; say(error?.status === 404 ? w.ideaGone : w.failed); }
      finally { paintList(); }
    });
    field.oninput = () => { save.disabled = !field.value.trim() || field.value.trim() === idea.reply; };
    field.oninput();
    parent.append(field, save);
  }), 320);
}
async function change(body) {
  try {
    await send(body);
    if (body.op === "status" && body.status !== "hidden") filter = body.status;
    haptic("success");
  }
  catch (error) { say(error?.status === 404 ? words().ideaGone : words().failed); void load(); }
  finally { paintList(); }
}

// One announcement for everyone who can use the wall. It stays above the
// timetable until the cross is tapped; the choice is kept on this device.
const noticeKey = "mgmk.ideas.notice";
const noticeClosed = () => { try { return localStorage.getItem(noticeKey) === "1"; } catch { return false; } };
export function IdeasNotice() {
  if (!state.data?.ideas || noticeClosed()) return null;
  const w = words(), box = make("aside", null, "idea-notice"), text = make("div", null, "idea-notice-text");
  const mark = make("span", null, "idea-notice-mark");
  mark.append(icon("bulb"));
  text.append(make("strong", w.ideasNoticeTitle), make("p", w.ideasNoticeText));
  const open = button(w.ideasNoticeGo, "primary idea-notice-go", () => switchTab("profile", { root: true, then: () => push(ideasScreen) }));
  const close = button(null, "idea-notice-close", () => {
    try { localStorage.setItem(noticeKey, "1"); } catch { /* Shown again next time. */ }
    haptic("select");
    box.remove();
  });
  close.setAttribute("aria-label", w.close);
  close.append(icon("close"));
  box.append(mark, text, open, close);
  return box;
}
