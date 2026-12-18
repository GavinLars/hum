import { SERVER_VERSION, loadServerConfig, startServer } from "./index.js";

const config = loadServerConfig();
const running = startServer(config);

console.log(
  `hum server v${SERVER_VERSION} listening on http://${config.host}:${config.port} (auth=${running.humApp.auth.enabled ? "enabled" : "disabled"})`,
);

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down hum server...`);
  try {
    await running.close();
    process.exit(0);
  } catch (err) {
    console.error("Error during shutdown:", err);
    process.exit(1);
  }
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
