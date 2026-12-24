import { fail } from "./actions.ts";
import { main } from "./main.ts";

await main(process.env).catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
