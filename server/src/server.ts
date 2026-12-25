import express from "express";
import helmet from "helmet";

const app = express();

const PORT = process.env.PORT || 4000;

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