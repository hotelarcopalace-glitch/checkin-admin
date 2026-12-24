/** Server start, Node runtime only (instrumentation.ts). */
import { kotPushBoot } from "@/lib/kot-push";

try {
  // Staff KOT: take over the delay alarm's phone list from the process this one replaces (lib/kot-push-keep.ts)
  kotPushBoot();
} catch (e) {
  // the alarm's list is then simply empty, as after any restart before: never a reason not to start
  console.error("[kot-push] the hand-over at start failed:", e instanceof Error ? e.message : "unknown error");
}
