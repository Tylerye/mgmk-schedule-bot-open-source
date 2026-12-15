import { state, words, haptic } from "../model.js";
import { button, Card, confirmAction, EmptyState, icon, LargeTitle, make, showToast } from "../ui.js";
import { back, closeSheet, Sheet } from "../nav.js";
import { api } from "../app.js";
import { voteQueue } from "../votes.js";

export function reviewsScreen(parent) {
  const en = state.lang === "en", w = words();
  const goBack = button(null, "back", back);
  goBack.append(icon("back"), make("span", w.back));
  const editor = make("div", null, "idea-editor"), list = make("div", null, "idea-wall");
  parent.append(goBack, LargeTitle(en ? "Reviews" : "Отзывы"), editor, list);
  let rows = [], owner = false, posted = false, saving = false;
  const report = error => showToast(error?.status === 429 ? w.busy : error?.status === 403
    ? (en ? "Check your consent and permissions" : "Проверь согласие и права доступа") : w.unavailable);
  const votes = voteQueue(async (id, on) => {
    const data = await api("reviews", { op: "vote", id, on });
    return data.reviews.find(row => row.id === id);
  }, paint, error => { report(error); if (error?.status === 404) void load(); });

  function take(data, revision) {
    owner = data.owner;
    posted = data.posted;
    rows = votes.merge(data.reviews, revision, rows);
    paint();
  }
  async function load() {
    list.replaceChildren(EmptyState(w.loading));
    const before = votes.revision();
    try {
      take(await api("reviews", { op: "list" }), before);
      compose();
    } catch {
      list.replaceChildren(EmptyState(w.unavailable), button(w.retryUpdate, "secondary", load));
    }
  }
  function compose() {
    if (posted) {
      editor.replaceChildren(make("p", en ? "You can post again tomorrow" : "Следующий отзыв можно оставить завтра", "card-note"));
      return;
    }
    const start = button(en ? "Write a review" : "Написать отзыв", "primary idea-start", () => {
      const field = make("textarea"), card = Card();
      field.placeholder = en ? "How is the bot working for you?" : "Как тебе бот? Что удобно, а что мешает?";
      field.maxLength = 300;
      field.rows = 4;
      card.classList.add("idea-compose");
      const foot = make("div", null, "idea-foot"), count = make("span", null, "idea-count");
      const cancel = button(null, "icon-button", compose);
      cancel.append(icon("close")); cancel.setAttribute("aria-label", w.back);
      foot.append(make("p", en ? "Public, without your name. No personal details." : "Все увидят текст без имени. Не пиши личные данные", "idea-note"), count, cancel);
      const send = button(en ? "Publish" : "Опубликовать", "primary idea-send", async () => {
        if (saving || send.disabled) return;
        saving = field.disabled = send.disabled = cancel.disabled = true;
        const before = votes.revision();
        try {
          take(await api("reviews", { op: "add", text: field.value.trim() }), before);
          haptic("success"); compose();
        } catch (error) {
          if (error.status === 409) { posted = true; compose(); void load(); }
          else if (error.status === 400) showToast(w.ideaShort(5));
          else report(error);
        } finally { saving = field.disabled = cancel.disabled = false; update(); }
      });
      function update() {
        const length = Array.from(field.value.trim()).length;
        count.textContent = length + "/300";
        send.disabled = saving || length < 5 || length > 300;
      }
      field.oninput = update; update();
      card.append(foot, field, send);
      editor.replaceChildren(card);
      field.focus();
    });
    start.prepend(icon("plus"));
    editor.replaceChildren(start, make("p", en ? "One review per day. No edits." : "Один отзыв в день. После публикации можно только удалить", "card-note"));
  }
  function manage(item) {
    const label = item.mine ? (en ? "Delete review" : "Удалить отзыв") : (en ? "Hide review" : "Скрыть отзыв");
    Sheet(label, host => {
      const remove = button(label, "secondary danger", async () => {
        closeSheet(true);
        if (!await confirmAction(label + "?", label)) return;
        const before = votes.revision();
        try {
          take(await api("reviews", { op: "remove", id: item.id }), before);
          haptic("success");
        } catch (error) { report(error); }
      });
      host.append(make("p", item.text, "sheet-lead idea-quote"), remove);
    });
  }
  function row(item) {
    const card = make("article", null, "card idea"), body = make("div", null, "idea-body");
    const tags = make("div", null, "idea-tags");
    tags.append(make("small", item.day.split("-").reverse().join("."), "idea-note"));
    if (item.mine) tags.append(make("span", en ? "Yours" : "Твой отзыв", "tag"));
    body.append(make("p", item.text, "idea-text"), tags);
    const side = make("div", null, "idea-side");
    const heart = button(null, "idea-vote" + (item.voted ? " on" : ""), () => { haptic("select"); votes.toggle(item); });
    heart.setAttribute("aria-pressed", String(item.voted));
    heart.setAttribute("aria-label", (item.mine ? w.ideaVotes : item.voted ? w.ideaUnvote : w.ideaVote) + " · " + item.votes);
    heart.disabled = item.mine;
    heart.append(icon("heart"), make("b", String(item.votes)));
    side.append(heart);
    if (owner || item.mine) {
      const more = button(null, "idea-more", () => manage(item));
      more.setAttribute("aria-label", en ? "Review actions" : "Действия с отзывом");
      more.append(icon("more")); side.append(more);
    }
    card.append(body, side);
    return card;
  }
  function paint() {
    list.replaceChildren(...(rows.length ? rows.map(row) : [EmptyState(en ? "No reviews yet" : "Отзывов пока нет")]));
  }
  void load();
}
