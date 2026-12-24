import { warning } from "./actions.ts";
import { post } from "./post.ts";

// The review is over by now, so this never fails the job.
await post(process.env).catch((error: unknown) => warning(error instanceof Error ? error.message : String(error)));
