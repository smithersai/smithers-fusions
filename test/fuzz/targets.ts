import { target as cli } from "./cli.fuzz";
import { target as coerce } from "./coerce.fuzz";
import { target as engine } from "./engine.fuzz";
import { target as fusion } from "./fusion.fuzz";
import type { FuzzTarget } from "./harness";
import { target as outputs } from "./outputs.fuzz";
import { target as routing } from "./routing.fuzz";

/** Every fuzz target, in campaign order (pure targets first, the smithers-backed one last). */
export const targets: FuzzTarget[] = [engine, coerce, routing, outputs, cli, fusion];
