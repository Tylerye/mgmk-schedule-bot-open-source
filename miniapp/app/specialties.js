const specialties = {
  МД: { ru:"Маркетинговая деятельность", en:"Marketing", confirmed:true },
  Д: { ru:"Производство и техническое обслуживание двигателей внутреннего сгорания", en:"Internal combustion engine production and maintenance", confirmed:true },
  ТМ: { ru:"Технологическое обеспечение машиностроительного производства", en:"Manufacturing engineering", confirmed:true },
  ТО: { ru:"Техническая эксплуатация технологического оборудования", en:"Industrial equipment operation", confirmed:true },
  ТС: { ru:"Техническое обслуживание и ремонт транспортных средств", en:"Vehicle maintenance and repair", confirmed:true },
  ТП: { ru:"ТО и ремонт транспортных средств (педагогическая деятельность)", en:"Vehicle maintenance and repair (vocational teaching)", confirmed:true },
  С: { ru:"Рабочие профессии", en:"Vocational trades", confirmed:true },
};
const visual = { A:"А", B:"В", C:"С", E:"Е", H:"Н", K:"К", M:"М", O:"О", P:"Р", T:"Т", X:"Х", Y:"У" };

export function specialtyCode(label) {
  const normal = label.normalize("NFKC").toUpperCase().replace(/[\s._-]+/gu,"").replace(/[ABCEHKMOPTXY]/gu,ch => visual[ch]);
  const suffix = (/^\d+(\p{L}+)$/u.exec(normal)?.[1] ?? "").replace(/К$/u, "");
  return /^С[АБТ][А-Я]?$/u.test(suffix) ? "С" : suffix;
}

export function specialtyLabel(code, lang) {
  return specialties[code]?.[lang] ?? code;
}
