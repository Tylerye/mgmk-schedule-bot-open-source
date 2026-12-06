import assert from "node:assert/strict";
import test from "node:test";
import { subjectId, subjectLabel } from "../miniapp/app/subjects.js";

test("the PDF, the weekly plan and homework show one name per subject", () => {
  assert.equal(subjectLabel("ФК и здоровье"), "Физкультура");
  assert.equal(subjectLabel("Физическая культура и здоровье"), "Физкультура");
  assert.equal(subjectLabel("ИНОСТР. ЯЗЫК"), "Иностранный язык");
  assert.equal(subjectLabel("МРСТАНКИ кп"), "Металлорежущие станки (курсовой)");
  assert.equal(subjectLabel("ТО И РЕМОНТ ДВС"), "ТО и ремонт ДВС", "unknown capitals read as a sentence");
  assert.equal(subjectLabel("Биология"), "Биология");
  // Subgroup choices and homework badges match subjects by id: the label keeps it.
  for (const name of ["ФК и здоровье", "ИНОСТР. ЯЗЫК", "МРСТАНКИ кп", "ТО И РЕМОНТ ДВС"]) assert.equal(subjectId(subjectLabel(name)), subjectId(name), name);
});
