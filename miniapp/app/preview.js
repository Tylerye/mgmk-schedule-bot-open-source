import { webApp } from "./model.js";

let pending;
export let previewReady = false;
export let FIXED_TABS, owl, profileOwl, resetTabOrder, saveScene, saveTabOrder, saveTheme, scenePref, snowPref, tabOrder, themePref, sceneArt, OwlEmpty;
export let TeacherEntry, teacherSchedule, ThemeButton, openTeacherApply, TeacherWelcome, teacherGroups, teacherWeek;
export let teacherMode = () => false, winterSeason = () => false, snow = () => {}, holdSnow = () => {};
export let applyScheme = () => {
  const scheme = webApp?.colorScheme;
  if (scheme === "light" || scheme === "dark") {
    document.documentElement.style.colorScheme = scheme;
    document.documentElement.dataset.scheme = scheme;
  }
};

export function loadPreview() {
  return pending ??= Promise.all([import("./winter.js"), import("./screens/teacher.js")]).then(([winter, teacher]) => {
    ({ applyScheme, FIXED_TABS, owl, resetTabOrder, saveScene, saveTabOrder, saveTheme, scenePref, snow, snowPref, tabOrder,
      themePref, winterSeason, sceneArt, OwlEmpty, holdSnow, profileOwl } = winter);
    ({ TeacherEntry, teacherMode, teacherSchedule, ThemeButton, openTeacherApply, TeacherWelcome, teacherGroups, teacherWeek } = teacher);
    previewReady = true;
    applyScheme();
  });
}
