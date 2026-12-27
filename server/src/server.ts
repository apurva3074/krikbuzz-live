// Must be the first import: validates configuration and fails fast if invalid.
import { env } from "./config/env.js";
import { createApp } from "./app.js";
import { initPasswordHashing } from "./lib/password.js";
import { databasePoolSummary, disconnectDatabases, prisma, simulatorPrisma } from "./lib/prisma.js";
import { createFeedManager } from "./modules/realtime/realtime.feed.js";
import { attachRealtimeGateway } from "./modules/realtime/realtime.gateway.js";
import { createPredictionRepository } from "./modules/predictions/predictions.repository.js";
import { startBallNotificationListenerFromEnv } from "./modules/realtime/realtime.listener.js";
import { startSimulatorLeadership } from "./modules/simulator/simulator.leadership.js";
import { createSimulatorOrchestrator } from "./modules/simulator/simulator.orchestrator.js";
import { createSimulatorRepository } from "./modules/simulator/simulator.repository.js";
import { createPlayerDirectory } from "./modules/teams/players.directory.js";
import { startServer } from "./startServer.js";
import { createAiClientFromEnv, describeAiProvider } from "./modules/ai/ai.factory.js";
import { createCommentaryQueue } from "./modules/commentary/commentary.queue.js";
import { shouldComment } from "./modules/commentary/commentary.selection.js";
import { createCommentaryRepository } from "./modules/commentary/commentary.repository.js";

/** Error class and code only (e.g. "Error (EADDRINUSE)"); never messages or values. */
function describeStartupError(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const code = (error as { code?: unknown }).code;
  return `${error.name}${typeof code === "string" ? ` (${code})` : ""}`;
}

try {
  // The simulator persists and recovers on its own pool; realtime reads use
  // the main pool, so they can never starve simulator writes. Constructing
  // these touches no database.
  const simulatorRepository = createSimulatorRepository(simulatorPrisma);
  const realtimeRepository = createSimulatorRepository(prisma);
  // Player names for every ball event (REST history, replays, live balls): one
  // cache on the main pool, shared by the HTTP routes and the feeds.
  const players = createPlayerDirectory(prisma);
  // Predictions and leaderboards on the main pool: submissions lock the same
  // MatchState row as the simulator's ball transactions (on its own pool).
  const predictions = createPredictionRepository(prisma);
  // One AI client for commentary, chat moderation and Ask the Match (null = AI off).
  const ai = createAiClientFromEnv(env);
  console.log(`[ai] ${describeAiProvider(env)}`);
  // Commentary lines are written on the main pool, after each ball's own
  // transaction committed: never on the simulator's pool, never in its path.
  const commentary = createCommentaryRepository(prisma);
  const commentaryQueue = ai === null ? null : createCommentaryQueue({ ai, store: commentary, players });
  // The demo match runs only while this process holds simulator leadership.
  // POST /api/matches/:id/simulate hands it manual deliveries (503 unless it is running here).
  const orchestrator = createSimulatorOrchestrator({
    repository: simulatorRepository,
    random: Math.random,
    retryRandom: Math.random,
    // Queues AI commentary for committed balls (all, or only key ones: COMMENTARY_BALLS);
    // returns at once and can never delay or fail a tick.
    onDeliveryPersisted:
      commentaryQueue === null
        ? undefined
        : (delivery) => {
            if (shouldComment(env.COMMENTARY_BALLS, delivery)) commentaryQueue.enqueue(delivery);
          },
  });

  // Initialises the login dummy hash BEFORE the server accepts requests.
  const server = await startServer({
    initPasswordHashing,
    createApp: () =>
      createApp({
        matches: {
          store: realtimeRepository,
          commands: orchestrator,
          players,
          commentary,
          maxConcurrentHistoryReads: env.HTTP_MAX_CONCURRENT_BALL_HISTORY_READS,
        },
        predictions,
        ai,
      }),
    port: env.PORT,
  });

  for (const line of databasePoolSummary) console.log(`[database] ${line}`);
  // Never throws: without a usable DIRECT_DATABASE_URL it logs an error and
  // returns null, and the HTTP server keeps running.
  const leadership = startSimulatorLeadership({
    directDatabaseUrl: env.DIRECT_DATABASE_URL,
    onLeader: (signal) => orchestrator.run(signal),
  });

  // Per-match feeds on this instance: they read deliveries from PostgreSQL
  // when notified and serve the WebSocket gateway's subscribers, with
  // bounded replays and one admission budget for subscribers' reads.
  const feeds = createFeedManager({
    store: realtimeRepository,
    players,
    // Leaderboards sent to live subscribers after a settlement (one read per match per instance).
    leaderboard: predictions,
    retryRandom: Math.random,
    limits: {
      maxRecoveryBacklog: env.WS_MAX_RECOVERY_BACKLOG,
      maxConcurrentReads: env.WS_MAX_CONCURRENT_DB_READS,
      maxReadWaiters: env.WS_MAX_DB_READ_WAITERS,
    },
  });
  // Every instance listens for ball notifications on its own connection,
  // independently of leadership. Never throws and never blocks startup: it
  // retries in the background, and without a usable DIRECT_DATABASE_URL it
  // logs an error and returns null.
  const listener = startBallNotificationListenerFromEnv({
    directDatabaseUrl: env.DIRECT_DATABASE_URL,
    retryRandom: Math.random,
    onNotification: (notification) => feeds.onNotification(notification),
    // Starts the read and returns: never holds up the ball notifications behind it.
    onLeaderboardNotification: (notification) => feeds.onLeaderboardNotification(notification),
    // Chat notifications carry the committed message: broadcast without a database read.
    onChatNotification: (message) => feeds.onChatNotification(message),
    // Commentary notifications carry the line: broadcast without a database read.
    onCommentaryNotification: (line) => feeds.onCommentaryNotification(line),
    onConnected: (event) => {
      if (event.reconnect) console.log("[realtime-listener] reconnected: catching up active feeds");
      feeds.onListenerConnected(event);
    },
  });
  void listener?.ready.then((ready) => {
    if (ready) console.log("[realtime-listener] ready");
  });

  // WebSocket upgrades on the same HTTP server (/ws). Refused with 503 while
  // live notifications are unavailable (no listener, or reconnecting), and
  // limited per instance, per client address and per user.
  const gateway = attachRealtimeGateway({
    server,
    feeds,
    isLiveAvailable: () => listener?.isListening ?? false,
    isOverloaded: () => feeds.isSaturated(),
    allowedOrigins: env.WS_ALLOWED_ORIGINS,
    // Browser pages on localhost may connect outside production only.
    allowLocalhostOrigins: env.NODE_ENV !== "production",
    trustedProxyHops: env.WS_TRUSTED_PROXY_HOPS,
    limits: {
      maxConnections: env.WS_MAX_CONNECTIONS,
      maxUnauthenticated: env.WS_MAX_UNAUTHENTICATED,
      maxConnectionsPerUser: env.WS_MAX_CONNECTIONS_PER_USER,
      maxConnectionsPerIp: env.WS_MAX_CONNECTIONS_PER_IP,
      maxUnauthenticatedPerIp: env.WS_MAX_UNAUTHENTICATED_PER_IP,
      maxUpgradesPerIpPerMinute: env.WS_MAX_UPGRADES_PER_IP_PER_MINUTE,
    },
  });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down`);
    // Force exit if connections do not drain in time.
    setTimeout(() => process.exit(1), 10_000).unref();
    // 1. The gateway refuses new upgrades and closes every client with 1001
    //    (unsubscribing it), so no socket keeps server.close() waiting.
    // 2. Stop listening and release leadership (each bounded: at most ~5 s);
    //    feeds stop after the listener, so no notification reaches a stopped feed.
    // 3. Close the HTTP server and both database pools.
    const stopRealtime = gateway
      .close()
      .catch(() => {})
      .then(() => listener?.stop())
      .then(() => feeds.stop());
    void Promise.allSettled([stopRealtime, leadership?.stop(), commentaryQueue?.stop()])
      .finally(() => {
        server.close(() => {
          void disconnectDatabases().finally(() => process.exit(0));
        });
      });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
} catch (error) {
  console.error(`[startup] Server failed to start: ${describeStartupError(error)}. Exiting.`);
  await disconnectDatabases();
  process.exitCode = 1;
}
