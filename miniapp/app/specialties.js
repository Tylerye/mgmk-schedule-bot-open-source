const specialties = {
  МД: { ru:"Маркетинговая деятельность", en:"Marketing", short:{ ru:"Маркетинг", en:"Marketing" }, confirmed:true },
  Д: { ru:"Производство и техническое обслуживание двигателей внутреннего сгорания", en:"Internal combustion engine production and maintenance", short:{ ru:"Двигатели (ДВС)", en:"Engines" }, confirmed:true },
  ТМ: { ru:"Технологическое обеспечение машиностроительного производства", en:"Manufacturing engineering", short:{ ru:"Машиностроение", en:"Manufacturing" }, confirmed:true },
  ТО: { ru:"Техническая эксплуатация технологического оборудования", en:"Industrial equipment operation", short:{ ru:"Оборудование", en:"Equipment" }, confirmed:true },
  ТС: { ru:"Техническое обслуживание и ремонт транспортных средств", en:"Vehicle maintenance and repair", short:{ ru:"Транспорт", en:"Vehicles" }, confirmed:true },
  ТП: { ru:"ТО и ремонт транспортных средств (педагогическая деятельность)", en:"Vehicle maintenance and repair (vocational teaching)", short:{ ru:"Транспорт · педагоги", en:"Vehicles · teaching" }, confirmed:true },
  С: { ru:"Рабочие профессии", en:"Vocational trades", short:{ ru:"Рабочие профессии", en:"Trades" }, confirmed:true },
};
const visual = { A:"А", B:"В", C:"С", E:"Е", H:"Н", K:"К", M:"М", O:"О", P:"Р", T:"Т", X:"Х", Y:"У" };

export function specialtyCode(label) {
  const normal = label.normalize("NFKC").toUpperCase().replace(/[\s._-]+/gu,"").replace(/[ABCEHKMOPTXY]/gu,ch => visual[ch]);
  const suffix = (/^\d+(\p{L}+)$/u.exec(normal)?.[1] ?? "").replace(/К$/u, "");
  return /^С[АБТ][А-Я]?$/u.test(suffix) ? "С" : suffix;
}

export function specialtyLabel(code, lang, compact = false) {
  return (compact ? specialties[code]?.short?.[lang] : null) ?? specialties[code]?.[lang] ?? code;
}
