// Must be the first import: validates configuration and fails fast if invalid.
import { env } from "./config/env.js";
import express from "express";
import helmet from "helmet";

const app = express();

const PORT = env.PORT;

// Middleware
app.use(helmet());
app.use(express.json());

// Health API
app.get("/api/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
  });
});

// Start server
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});