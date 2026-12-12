// Only these pilot accounts may enroll. Enrollment is permanently bound to a
// Telegram numeric ID; a recycled username cannot take over an enrolled seat.
export const TEACHERS = [
  { id: "teacher-one", name: "Примеров А. А.", username: "example_teacher_one" },
  { id: "teacher-two", name: "Учебный Б. Б.", username: "example_teacher_two" },
  { id: "teacher-three", name: "Тестовый В. В.", username: "example_teacher_three" },
  { id: "teacherfour", name: "Демонстрационная Г. Г.", username: "example_teacher_four", allowUsernameEnrollment: true, optionalSourceRow: true },
  { id: "teacher-five", name: "Образцовая Д. Д.", username: "example_teacher_five", enrollmentUserId: 10005, allowUsernameEnrollment: true, optionalSourceRow: true },
];

export function teacherNameKey(value) {
  return String(value).normalize("NFKC").toUpperCase().replace(/Ё/g, "Е").replace(/[^А-ЯA-Z]/g, "");
}

export function escapeHtml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
