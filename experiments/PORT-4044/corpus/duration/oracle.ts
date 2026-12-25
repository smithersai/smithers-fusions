import type { Rng } from "../../bench/oracle";
const UNITS = ["d", "h", "m", "s", "ms"];
export default (m: any, r: Rng): unknown =>
  Array.from({ length: 30 }, () => {
    let text = r.int(0, 3) === 0 ? "-" : "";
    const ordered = r.int(0, 2) > 0;
    for (const u of UNITS) {
      if (r.int(0, 1) === 0) continue;
      text += `${r.int(0, 120)}${r.int(0, 2) === 0 ? `.${r.int(0, 99)}` : ""}${ordered ? u : UNITS[r.int(0, 4)]}`;
    }
    if (r.int(0, 6) === 0) text += ["", " ", "7", "x", "-", "."][r.int(0, 5)];
    try {
      return [text, m.parseDuration(text)];
    } catch (e: any) {
      return [text, `!${e.name}`];
    }
  });
