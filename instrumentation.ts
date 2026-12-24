/** Runs once when the server process starts. The Node part is in its own file, so the edge build never pulls it in. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./instrumentation-node");
  }
}
