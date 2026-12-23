import { state, words, haptic } from "../model.js";
import { button, Card, confirmAction, EmptyState, icon, LargeTitle, make, showToast } from "../ui.js";
import { back, closeSheet, Sheet } from "../nav.js";
import { api, requestId } from "../app.js";
import { voteQueue } from "../votes.js";
import { compressPhoto } from "../photo-compression.js";

const voteCooldown = { until: 0 };
const reviewPhotos = new Map();
export function forgetReviewPhotos() {
  for (const entry of reviewPhotos.values()) {
    void entry.then(url => URL.revokeObjectURL(url), () => {});
  }
  reviewPhotos.clear();
}

function reviewPhotoUrl(id, key, full = false) {
  const cacheKey = id + ":" + key + ":" + (full ? "full" : "thumb");
  if (!reviewPhotos.has(cacheKey)) {
    const pending = api("review-file", { id, key, ...(full && { full: true }) }, { blob: true, timeout: 45000 })
      .then(blob => URL.createObjectURL(blob));
    reviewPhotos.set(cacheKey, pending);
    pending.catch(() => { if (reviewPhotos.get(cacheKey) === pending) reviewPhotos.delete(cacheKey); });
  }
  return reviewPhotos.get(cacheKey);
}

function pickPhoto(callback) {
  const input = make("input");
  input.type = "file";
  input.accept = "image/jpeg,image/png,image/webp,image/heic";
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) callback(file);
  });
  input.click();
}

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
  }, paint, report, load, voteCooldown);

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
    const start = button(en ? "Write a review" : "Написать отзыв", "primary idea-start", openEditor);
    start.prepend(icon("plus"));
    editor.replaceChildren(start, make("p", en ? "One review per day. No edits." : "Один отзыв в день. После публикации можно только удалить", "card-note"));
  }
  function openEditor() {
    const card = Card();
    card.classList.add("idea-compose");
    const field = make("textarea");
    field.placeholder = en ? "How is the bot working for you?" : "Как тебе бот? Что удобно, а что мешает?";
    field.maxLength = 300;
    field.rows = 4;
    field.setAttribute("aria-label", en ? "Review" : "Отзыв");
    const foot = make("div", null, "idea-foot"), count = make("span", null, "idea-count");
    const cancel = button(null, "icon-button", () => { cleanupPhoto(); compose(); });
    cancel.append(icon("close")); cancel.setAttribute("aria-label", w.back);
    foot.append(make("p", en ? "Public, without your name. No personal details." : "Все увидят текст без имени. Не пиши личные данные", "idea-note"), count, cancel);
    const pick = make("div", null, "review-photo-pick"), preview = make("div", null, "thumbs review-photo-preview");
    const attach = button(null, "secondary review-photo-add", choose);
    attach.append(icon("picture"), make("span", en ? "Attach photo" : "Прикрепить фото"));
    pick.append(attach); preview.hidden = true;
    const send = button(en ? "Publish" : "Опубликовать", "primary idea-send", publish);
    let photo = null, photoUrl = null, preparing = false, token = null;

    function cleanupPhoto() {
      if (photoUrl) URL.revokeObjectURL(photoUrl);
      photoUrl = null;
    }
    function drawPhoto() {
      preview.replaceChildren();
      preview.hidden = !photo;
      pick.hidden = Boolean(photo);
      if (!photo) return;
      const tile = make("div", null, "thumb"), image = make("img");
      image.alt = ""; image.decoding = "async"; image.src = photoUrl;
      const drop = button(null, "thumb-x", () => {
        if (saving) return;
        photo = null; token = null;
        cleanupPhoto(); drawPhoto(); update();
      });
      drop.append(icon("close"));
      drop.setAttribute("aria-label", w.removeAttachment);
      tile.append(image, drop); preview.append(tile);
    }
    function update() {
      const length = Array.from(field.value.trim()).length;
      count.textContent = length + "/300";
      send.disabled = saving || preparing || length < 5 || length > 300;
      field.disabled = saving;
      cancel.disabled = saving || preparing;
      attach.disabled = saving || preparing;
    }
    function choose() {
      if (saving || preparing) return;
      pickPhoto(async file => {
        if (saving || preparing) return;
        if (!/^image\/(?:jpeg|png|webp|heic)$/iu.test(file.type) && !/\.(?:jpe?g|png|webp|heic)$/iu.test(file.name)) {
          showToast(en ? "Choose a JPEG, PNG, WebP or HEIC photo" : "Выбери фото JPEG, PNG, WebP или HEIC");
          return;
        }
        preparing = true; update();
        try {
          const prepared = await compressPhoto(file);
          if (prepared.size > 10 * 1024 * 1024) { showToast(w.tooBig); return; }
          cleanupPhoto();
          photo = prepared; photoUrl = URL.createObjectURL(prepared); token = null;
          drawPhoto();
        } catch { showToast(en ? "Couldn’t prepare the photo" : "Не получилось подготовить фото"); }
        finally { preparing = false; update(); }
      });
    }
    async function publish() {
      if (saving || preparing) return;
      const text = field.value.trim(), length = Array.from(text).length;
      if (length < 5) { showToast(w.ideaShort(5)); return; }
      saving = true; update();
      try {
        if (photo) {
          token ??= requestId();
          const form = new FormData();
          form.set("requestId", token);
          form.set("file", photo, photo.name || "photo.jpg");
          const uploaded = await api("review-media", null, { form });
          if (!uploaded?.ok) throw Object.assign(new Error("upload"), { status: 502, reason: "upload_rejected" });
        }
        const before = votes.revision();
        take(await api("reviews", { op: "add", text, ...(photo && { photo: token }) }), before);
        haptic("success");
        cleanupPhoto();
        compose();
      } catch (error) {
        if (error?.status === 409) {
          posted = true; cleanupPhoto(); compose(); void load();
        } else if (error?.status === 422) {
          token = null;
          showToast(en ? "The photo is stale. Publish again" : "Фото устарело. Опубликуй еще раз");
        } else if (error?.status === 413) showToast(w.tooBig);
        else if (error?.status === 429) showToast(w.busy);
        else if (error?.status === 400) showToast(w.ideaShort(5));
        else if (error?.status === 502 || error?.reason)
          showToast(en ? "Couldn’t upload the photo. Try again" : "Не получилось отправить фото. Попробуй еще раз");
        else report(error);
      } finally { saving = false; update(); }
    }
    field.oninput = update;
    update();
    card.append(foot, field, pick, preview, send);
    editor.replaceChildren(card);
    field.focus();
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
  function photoTile(item) {
    const label = en ? "Open review photo" : "Открыть фото отзыва";
    const open = button(null, "review-photo", () => openReviewPhoto(item));
    open.setAttribute("aria-label", label);
    const image = make("img");
    image.alt = ""; image.decoding = "async";
    open.append(image);
    reviewPhotoUrl(item.id, item.photo.key).then(url => { if (url) image.src = url; })
      .catch(() => open.classList.add("broken"));
    return open;
  }
  function openReviewPhoto(item) {
    Sheet(en ? "Review photo" : "Фото отзыва", host => {
      const image = make("img");
      image.className = "review-photo-full"; image.alt = en ? "Review photo" : "Фото отзыва"; image.hidden = true;
      const note = make("p", en ? "Loading photo…" : "Загружаем фото…", "idea-note");
      host.append(image, note);
      reviewPhotoUrl(item.id, item.photo.key, true).then(url => {
        if (!url) throw new Error("photo");
        image.src = url; image.hidden = false; note.remove();
      }).catch(() => { note.textContent = en ? "Couldn’t load the photo" : "Фото не загрузилось"; });
    });
  }
  function row(item) {
    const card = make("article", null, "card idea"), body = make("div", null, "idea-body");
    const tags = make("div", null, "idea-tags");
    tags.append(make("small", item.day.split("-").reverse().join("."), "idea-note"));
    if (item.mine) tags.append(make("span", en ? "Yours" : "Твой отзыв", "tag"));
    body.append(make("p", item.text, "idea-text"));
    if (item.photo) body.append(photoTile(item));
    body.append(tags);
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
